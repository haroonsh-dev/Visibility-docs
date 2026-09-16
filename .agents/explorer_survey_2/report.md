# Architectural Survey Report: Authentication, Multi-Tenancy & Tenant Context in API Gateway

**Agent**: `explorer_survey_2`  
**Target Codebase**: `/Users/haroonshahid/visbility-docs/api-gateway`  
**Date**: 2026-09-04  
**Scope**: Authentication mechanisms, Organization & API token models, Tenant Context & `AsyncLocalStorage` architecture, Existing isolation middleware/utilities.

---

## Executive Summary

The `api-gateway` is an Express 5 + TypeScript + MongoDB (Mongoose) service providing API endpoints, AI orchestrations, document management, and background jobs.

1. **Authentication**: Currently divided into (a) User JWT authentication via `Authorization: Bearer <token>` or `?token=` query param (`src/middleware/auth.ts`), and (b) Public Agent API token authentication via `X-Agent-Key` or `Bearer <token>` (`src/middleware/agentApiAuth.ts`) utilizing the `AgentApiToken` collection. The standard API key header `x-api-key` is **not currently handled or permitted in CORS**, and `VISIBILITY_API_TOKEN` is **not yet implemented**.
2. **Organization & Token Models**:
   - `Organization` (`src/models/Organization.ts`) models tenants via a unique string `organizationId` (e.g. `org_seed_1741000000`), status, settings (`financeSettings`, `complianceSettings`, `workflowSettings`), but **does not directly contain an API token field**.
   - API tokens for organizations are stored in a dedicated collection: `AgentApiToken` (`src/models/AgentApiToken.ts`), keyed by `organizationId`, storing `token` (formatted as `vdag_<48 hex chars>`), `tokenId` (`aat_<16 hex chars>`), and status.
3. **Tenant Context & AsyncLocalStorage**:
   - `AsyncLocalStorage` is **currently not used anywhere** in the codebase (0 references).
   - Tenant context in Express is currently passed manually via `req.user` (`AuthUser` interface from `src/services/accessScope.ts`).
   - For the MCP server, `AsyncLocalStorage` is essential because MCP transports (both `stdio` without HTTP request objects and `SSE` with multiplexed client sessions) run tool callbacks outside traditional Express middleware cascades.
4. **Tenant Isolation Utilities**:
   - Query isolation is enforced by `buildDocumentFilter()` and `canAccessDocument()` in `src/services/accessScope.ts`, which inject `{ organizationId: user.organizationId }` into all MongoDB queries.
   - Vector partitions and Pinecone namespaces are resolved by `resolveAiOrganizationId()` in `src/services/aiServiceClient.ts` (`organizationId || "personal_" + userId`).
   - Feature entitlements and storage limits are governed by `src/services/planService.ts`.

---

## 1. Existing Authentication Mechanisms & Token Validation

### 1.1 User JWT Authentication (`src/middleware/auth.ts`)
- **File**: `/Users/haroonshahid/visbility-docs/api-gateway/src/middleware/auth.ts` (lines 16–73)
- **Mechanism**:
  - Extracts token from `Authorization: Bearer <token>` header or `req.query.token`.
  - Verifies JWT using `verifyAccessToken(token)` (`src/utils/jwt.ts`).
  - Finds active user in MongoDB: `User.findOne({ userId: decoded.userId, status: 'active' })`.
  - Attaches `req.user` with role, permissions, and `organizationId`.
  - Helper middleware: `authorize(...roles)` and `requirePermission(permission)`.

### 1.2 Agent API Service Principal Authentication (`src/middleware/agentApiAuth.ts`)
- **File**: `/Users/haroonshahid/visbility-docs/api-gateway/src/middleware/agentApiAuth.ts` (lines 7–86)
- **Mechanism**:
  - Extracts key using `extractAgentApiKey(req)`:
    - Header: `req.headers['x-agent-key']`
    - Header: `req.headers.authorization` (`Bearer <token>`)
    - Body: `req.body.apiKey`, `req.body.token`, `req.body.agentKey`, or `req.body.key`
    - Query: `req.query.key` or `req.query.apiKey`
  - Validates key using timing-safe comparison `secureTokenMatch`:
    ```ts
    const row = await AgentApiToken.findOne({ token: provided, isActive: true });
    if (!row || !secureTokenMatch(row.token, provided)) { ... }
    ```
  - Verifies active organization:
    ```ts
    const org = await Organization.findOne({
        organizationId: row.organizationId,
        status: 'active',
    }).lean();
    ```
  - Populates `req.user` as a synthetic org admin principal:
    ```ts
    req.user = {
        userId: `agent_api:${row.organizationId}`,
        username: 'agent-api',
        email: org.contactEmail || undefined,
        role: 'admin',
        organizationId: row.organizationId,
        permissions: { ...DEFAULT_ADMIN_PERMISSIONS },
        primaryDepartmentId: null,
        orgRoleId: null,
        accountType: 'agent_api',
        agentApiTokenId: row.tokenId,
    };
    ```

### 1.3 Integration Ingest Authentication (`src/services/integrationIngestAuth.ts`)
- **File**: `/Users/haroonshahid/visbility-docs/api-gateway/src/services/integrationIngestAuth.ts` (lines 43–92)
- **Mechanism**: Supports `integration_key` (`X-Integration-Key` header), `bearer_token`, `basic_auth`, `custom_header`, and `query_key`.
- Uses `crypto.timingSafeEqual` for secret validation against `IntegrationConnection`.

### 1.4 Gaps Identified for MCP Requirements
1. **`x-api-key` header**:
   - Neither `auth.ts` nor `agentApiAuth.ts` currently inspect `x-api-key`.
   - `app.ts` (line 47–55) does not include `x-api-key` in `cors` `allowedHeaders`. Any browser-based MCP client sending `x-api-key` would be rejected by CORS preflight unless added.
2. **`Authorization: Bearer <token>` query parameter**:
   - In `auth.ts` line 19–22, `req.query.token` is supported, but not `req.query.authorization` or query bearer strings.
   - For SSE connections (`EventSource` in browsers does not support custom headers), web agents typically connect with `?token=<token>` or `?apiKey=<token>` or `Authorization: Bearer <token>` in query parameter.
3. **`VISIBILITY_API_TOKEN`**:
   - Stdio mode needs to read `process.env.VISIBILITY_API_TOKEN` or `--token <token>`.
   - This must resolve against the database (or in offline/demo mode, resolve an active organization) to establish the tenant identity.

---

## 2. Database Models & Storage Architecture

### 2.1 `Organization` Model (`src/models/Organization.ts`)
- **File**: `/Users/haroonshahid/visbility-docs/api-gateway/src/models/Organization.ts` (lines 1–77)
- **Interface**:
  ```ts
  export interface IOrganization extends Document {
      organizationId: string; // Unique primary ID, e.g. "org_seed_1741000000"
      organizationName: string; // e.g. "Acme Exports"
      contactEmail?: string;
      status: 'active' | 'inactive';
      subscriptionPlan?: string; // 'free' | 'starter' | 'growth' | 'enterprise'
      openRemoteRealm?: string | null;
      groqApiKey?: string | null; // For upstream LLM calls, not tenant auth
      financeSettings?: {
          baseCurrency?: string;
          vendorAliases?: Record<string, string>;
          clientAliases?: Record<string, string>;
          fyStartMonth?: number;
          fxRates?: Record<string, number>;
      };
      complianceSettings?: {
          expiryWarningDays?: number;
          requiredDocTypes?: string[];
          severityAliases?: Record<string, string>;
          standardAliases?: Record<string, string>;
      };
      workflowSettings?: {
          autoApprovalThreshold?: number; // default: 1000
          requirePoMatchForAutoApproval?: boolean; // default: true
          duplicateCheckEnabled?: boolean; // default: true
          criticalExpiryDays?: number; // default: 30
          warningExpiryDays?: number; // default: 90
          autoShortlistMinScore?: number; // default: 75
          slackWebhookUrl?: string | null;
          alertEmail?: string | null;
      };
      createdAt: Date;
      updatedAt: Date;
  }
  ```
- **Crucial Note**: The `Organization` collection schema **does not contain an API token field**. API tokens are linked relationally through `AgentApiToken.organizationId`.

### 2.2 `AgentApiToken` Model (`src/models/AgentApiToken.ts`)
- **File**: `/Users/haroonshahid/visbility-docs/api-gateway/src/models/AgentApiToken.ts` (lines 1–32)
- **Interface**:
  ```ts
  export interface IAgentApiToken extends Document {
      tokenId: string; // "aat_" + 16 hex chars
      organizationId: string; // Indexed, unique: true
      token: string; // "vdag_" + 48 hex chars, unique: true
      label: string; // default "Agent API"
      isActive: boolean; // default true
      lastUsedAt?: Date | null;
      createdAt: Date;
      updatedAt: Date;
  }
  ```
- **Generation Logic** (`src/controllers/agentApiController.ts`, line 23–25):
  ```ts
  function generateAgentApiKey(): string {
      return `vdag_${crypto.randomBytes(24).toString('hex')}`;
  }
  ```

### 2.3 `Document` Model & Workflow Storage (`src/models/Document.ts`)
- **File**: `/Users/haroonshahid/visbility-docs/api-gateway/src/models/Document.ts` (lines 12–39)
- **Key Fields**:
  - `documentId`: unique string identifier
  - `organizationId`: string, indexed for tenant isolation
  - `uploadedBy`: userId string
  - `status`: `'uploaded' | 'processing' | 'ready' | 'failed' | 'review'`
  - `classification`: string (e.g. `'invoice'`, `'certificate'`, `'resume'`)
  - `metadata`: `Schema.Types.Mixed`, containing:
    - `metadata.workflowExecution`: `WorkflowExecutionResult` (`stage: 'auto_approved' | 'pending_approval' | 'shortlisted' | 'flagged' | 'completed' | 'failed'`)
    - `metadata.extracted_data`: extracted key-value fields
    - `metadata.phase3Agent`: designated domain agent
    - `metadata.aiOrgId`: AI service partition identifier
  - `storagePath`: local filesystem path to original binary

### 2.4 Upstream LLM `ApiKey` Model (`src/models/ApiKey.ts`)
- Stores API keys for LLM providers (Groq, OpenAI, Anthropic, Gemini). This is **not** for tenant auth.

---

## 3. Tenant Context & AsyncLocalStorage Architecture for MCP

### 3.1 Current Status: No AsyncLocalStorage
- A search across `api-gateway` confirmed that `AsyncLocalStorage` is currently **not present**.
- All tenant isolation relies on `req.user` passed as arguments from Express route controllers to services:
  - `buildDocumentFilter(user: AuthUser, extra, options)`
  - `resolveAiOrganizationId(user: { organizationId?: string | null; userId: string })`
  - `getAgentFleetSnapshot(user: AuthUser)`
  - `recordActivityFromReq(req: Request, ...)`

### 3.2 Why MCP Requires AsyncLocalStorage
1. **Stdio Transport**:
   - Runs as a persistent CLI process communicating over `process.stdin` and `process.stdout`.
   - There is no Express request/response object.
   - All MCP tool executions (`ask_agent`, `search_documents`, `execute_workflow_decision`, etc.) need access to the active organization and user context.
2. **SSE Transport**:
   - In SSE, clients connect via `GET /api/mcp/sse` and post JSON-RPC commands to `POST /api/mcp/messages?sessionId=...`.
   - The `@modelcontextprotocol/sdk` handles messages through registered request handlers (e.g., `server.setRequestHandler(CallToolRequestSchema, async (request) => ...)`).
   - In a multi-tenant server handling concurrent SSE client sessions from different organizations, tool handler callbacks must know which tenant initiated the call.
   - `AsyncLocalStorage` maintains execution context across asynchronous hops without polluting tool function signatures or risking cross-tenant data leaks.

### 3.3 Proposed AsyncLocalStorage Design (`src/mcp/context.ts`)

```ts
import { AsyncLocalStorage } from 'node:async_hooks';
import { AuthUser } from '../services/accessScope';
import { IOrganization } from '../models/Organization';

export interface McpTenantContext {
    organizationId: string;
    organization: IOrganization | Record<string, any>;
    user: AuthUser;
    token: string;
    transport: 'stdio' | 'sse';
    sessionId?: string;
}

export const mcpContextStorage = new AsyncLocalStorage<McpTenantContext>();

export function getMcpContext(): McpTenantContext {
    const ctx = mcpContextStorage.getStore();
    if (!ctx) {
        throw new Error('Tenant context missing: MCP call executed outside active tenant scope');
    }
    return ctx;
}

export function getOptionalMcpContext(): McpTenantContext | undefined {
    return mcpContextStorage.getStore();
}
```

### 3.4 Token Resolution Helper (`src/mcp/auth.ts`)
To satisfy both `AgentApiToken` records and direct organization matching (including demo/test modes):

```ts
export async function resolveMcpTenant(token: string): Promise<McpTenantContext> {
    const cleanToken = String(token || '').trim();
    if (!cleanToken) {
        throw new Error('API token required for MCP authentication');
    }

    // 1. Try AgentApiToken collection
    const tokenDoc = await AgentApiToken.findOne({ token: cleanToken, isActive: true });
    let orgId = tokenDoc?.organizationId;

    // 2. Fallback: direct Organization ID or demo lookup
    if (!orgId) {
        const directOrg = await Organization.findOne({
            $or: [{ organizationId: cleanToken }, { organizationName: cleanToken }],
            status: 'active',
        }).lean();
        if (directOrg) orgId = directOrg.organizationId;
    }

    if (!orgId) {
        throw new Error('Invalid or inactive API token');
    }

    const org = await Organization.findOne({ organizationId: orgId, status: 'active' }).lean();
    if (!org) {
        throw new Error(`Organization ${orgId} inactive or not found`);
    }

    if (tokenDoc) {
        tokenDoc.lastUsedAt = new Date();
        void tokenDoc.save().catch(() => undefined);
    }

    const user: AuthUser = {
        userId: `mcp:${org.organizationId}`,
        role: 'admin',
        organizationId: org.organizationId,
        permissions: { ...DEFAULT_ADMIN_PERMISSIONS },
        primaryDepartmentId: null,
        orgRoleId: null,
    };

    return {
        organizationId: org.organizationId,
        organization: org,
        user,
        token: cleanToken,
        transport: 'stdio',
    };
}
```

### 3.5 Propagation Mechanics
- **Stdio Mode (`src/mcp/stdio.ts`)**:
  - Read token from `process.env.VISIBILITY_API_TOKEN` or CLI argument (e.g. `--token <token>`).
  - Resolve context via `resolveMcpTenant(token)`.
  - Wrap JSON-RPC message processing or tool executions in `mcpContextStorage.run(context, async () => { ... })`.
  - Redirect all logs/diagnostics to `stderr` (`console.error`, Winston stderr) so `stdout` remains pure JSON-RPC.
- **SSE Mode (`src/mcp/sse.ts`)**:
  - Store active sessions in a `Map<string, { transport: SSEServerTransport, context: McpTenantContext }>`.
  - On `GET /api/mcp/sse`:
    - Extract token from `req.headers['x-api-key']`, `req.headers.authorization` (`Bearer <token>`), or `req.query.token` / `req.query['x-api-key']` / `req.query.authorization`.
    - Resolve `context = await resolveMcpTenant(token)`.
    - Store `sessionMap.set(sessionId, { transport, context })`.
  - On `POST /api/mcp/messages`:
    - Lookup session by `req.query.sessionId`.
    - Wrap handling in `mcpContextStorage.run(session.context, async () => { await transport.handlePostMessage(req, res); })`.

---

## 4. Existing Middleware & Tenant Isolation Utilities

| Utility / Middleware | File Path | Function / Capability | How MCP Uses It |
|---|---|---|---|
| `buildDocumentFilter()` | `src/services/accessScope.ts:333` | Constructs MongoDB filter enforcing `organizationId: user.organizationId` | Used by `search_documents`, `get_document_details`, `get_pending_approvals` to prevent cross-tenant leakage. |
| `canAccessDocument()` | `src/services/accessScope.ts:400+` | Verifies single document ownership by user/org | Used by `get_document_details`, `execute_workflow_decision`, `docs://documents/{id}` resource. |
| `resolveAiOrganizationId()` | `src/services/aiServiceClient.ts:66` | Returns Pinecone namespace and Python AI SQLite partition (`orgId`) | Used by `ask_agent` and `searchWithAi`. |
| `getOrgWorkflowSettings()` | `src/services/orgWorkflowSettingsService.ts` | Retrieves org approval thresholds and SLA settings | Used by `execute_workflow_decision` and `get_workflow_overview`. |
| `getOrgWorkflowSummary()` | `src/services/agentWorkflowExecutionService.ts:496` | Aggregates auto-approved, pending, expiring, and flagged stats | Directly backs `get_workflow_overview` MCP tool. |
| `getAgentFleetSnapshot()` | `src/services/agentFleetService.ts:16` | Calculates readiness scores and counts for all 6 domain agents | Directly backs `get_portfolio_readiness` MCP tool. |
| `recordActivity()` | `src/services/activityLog.ts:38` | Writes audit log to `ActivityLog` collection | Used by `execute_workflow_decision` with `metadata: { source: 'mcp' }`. |
| `chatWithDocuments()` | `src/controllers/chatController.ts:118` | Executes RAG chat with domain agents | Backs `ask_agent` MCP tool. |
| `ANALYTICS_AGENT_IDS` | `src/constants/agentCatalog.ts:2` | 6 agents (`finance_agent`, `hr_agent`, `compliance_agent`, `procurement_agent`, `legal_agent`, `other_agent`) | Used for input validation in `ask_agent`. |

---

## 5. Implementation Roadmap & Architecture Recommendations

1. **Package Setup**:
   - Install `@modelcontextprotocol/sdk` into `package.json`.
   - Node 23.11.0 is installed; `node:async_hooks` is natively available.
2. **CORS Update** (`src/app.ts`):
   - Add `'x-api-key'` to `allowedHeaders` in `cors({...})`.
3. **Mount SSE Router** (`src/app.ts`):
   - Mount `app.use('/api/mcp', mcpSseRouter);` alongside existing routes.
4. **Stdio Executable** (`src/mcp/stdio.ts`):
   - CLI script with `#!/usr/bin/env node`.
   - Must strictly ensure `process.stdout` only receives MCP JSON-RPC frames.
   - All logging directed to `process.stderr`.
5. **Automated Test Suite** (`src/scripts/testMcpServer.ts`):
   - Standalone test script using in-memory transports or client SDK to verify tool listing (`tools/list`), tool calling (`tools/call`), resource reading, prompt retrieval, and error handling for invalid tokens.
   - Script executable via `tsx --tsconfig tsconfig.json src/scripts/testMcpServer.ts`.

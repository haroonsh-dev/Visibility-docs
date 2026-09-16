# MCP Server Core & Transports Architecture Survey Report

**Date**: 2026-09-03  
**Explorer**: explorer_survey_1  
**Scope**: Core MCP Server, Transports (stdio & SSE), Package Dependencies & Express Mounting  
**Target Codebase**: `/Users/haroonshahid/visbility-docs/api-gateway`

---

## 1. Executive Summary

This survey evaluates the `api-gateway` codebase to architect a production-grade Model Context Protocol (MCP) server using `@modelcontextprotocol/sdk`. The server must expose Visibility Docs AI's 6 domain agents, document query tools, approval workflows, portfolio readiness, standard resources, and pre-configured prompts across dual transports:
1. **Stdio Transport** (`src/mcp/stdio.ts`): Standalone CLI entry point for Claude Desktop, Cursor, and Antigravity.
2. **SSE Transport** (`src/mcp/sse.ts`): Express router mounted on the API Gateway under `/api/mcp` for web agents.

Currently, no MCP implementation exists in `api-gateway`. The codebase is structured as a CommonJS TypeScript project (`typescript@6.0.3`, `express@5.2.1`, `mongoose@9.2.1`) building cleanly via `tsc`.

---

## 2. Package Dependencies & TypeScript Configuration

### 2.1 Current State in `package.json`
- **Name**: `visibility-docs-ai-backend` (version 1.0.0)
- **Module System**: `"type": "commonjs"`
- **MCP SDK Status**: `@modelcontextprotocol/sdk` is **not installed**.
- **Zod Status**: `zod` is **not installed** (note: `@modelcontextprotocol/sdk` requires `zod: "^3.25 || ^4.0"` as a peer dependency for tool and input schema validation).
- **TypeScript**: `"typescript": "^6.0.3"`
- **Runtime Execution**: `"tsx": "^4.23.5"` (used for `npm run dev` and test scripts in `src/scripts/`)
- **Key Dependencies Present**:
  - `express`: `^5.2.1`
  - `mongoose`: `^9.2.1`
  - `winston`: `^3.19.0`
  - `dotenv`: `^17.3.1`
  - `cors`: `^2.8.6`
  - `uuid`: `^13.0.0`

### 2.2 TypeScript Configuration (`tsconfig.json`)
```json
{
  "compilerOptions": {
    "target": "ES2020",
    "module": "commonjs",
    "lib": ["ES2020"],
    "rootDir": "./src",
    "outDir": "./dist",
    "moduleResolution": "node",
    "ignoreDeprecations": "6.0",
    "esModuleInterop": true,
    "forceConsistentCasingInFileNames": true,
    "strict": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "sourceMap": true
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist"]
}
```
- Current build baseline: Running `npm run build` (`tsc`) succeeds with **0 errors**.

### 2.3 Installation & Import Requirements
- Required new dependencies:
  ```bash
  npm install @modelcontextprotocol/sdk zod
  ```
- `@modelcontextprotocol/sdk` (v1.30.0) ships dual builds: ESM (`dist/esm/`) and CommonJS (`dist/cjs/`).
- In CommonJS mode with `moduleResolution: "node"`, imports from:
  - `@modelcontextprotocol/sdk/server/mcp.js` (or `@modelcontextprotocol/sdk/server/index.js`)
  - `@modelcontextprotocol/sdk/server/stdio.js`
  - `@modelcontextprotocol/sdk/server/sse.js`
  resolve cleanly to the CJS build.
- Recommended test script in `package.json`:
  ```json
  "test:mcp": "tsx --tsconfig tsconfig.json src/scripts/testMcpServer.ts"
  ```

---

## 3. Server Entry Point & Express SSE Route Mounting

### 3.1 Server Architecture
- **`src/server.ts`**:
  - Boots database connection (`dbConnect()`).
  - Calls `seedPlansOnBoot()` and `ensureIntegrationIndexes()`.
  - Starts Express server (`app.listen(PORT, ...)`).
  - Runs background periodic maintenance intervals (`BACKGROUND_TICK_MS`).
- **`src/app.ts`**:
  - Express application setup with `cors`, `helmet`, `morgan`, `express.json()`, `express.text()`, and `cookieParser()`.
  - Current CORS allowed headers (`src/app.ts:47`):
    `['Content-Type', 'Authorization', 'X-Requested-With', 'X-Integration-Key', 'X-Agent-Key']`
    *Recommendation*: Add `'X-API-Key'` and `'x-api-key'` to `allowedHeaders` so browser/SSE clients are not rejected.
  - Existing API namespaces:
    - `/api/health`
    - `/api/auth`
    - `/api/docs/...`
    - `/api/v1/agents`
    - Middleware: `app.use(notFound)`, `app.use(errorHandler)`

### 3.2 SSE Router Mounting (`/api/mcp`)
Mount in `src/app.ts` before `notFound` and `errorHandler`:
```typescript
import mcpSseRouter from './mcp/sse';
...
app.use('/api/mcp', mcpSseRouter);
```

### 3.3 SSE Transport Design (`src/mcp/sse.ts`)
The SSE transport exposes two endpoints under `/api/mcp`:
1. `GET /api/mcp/sse`:
   - **Authentication**: Extracts API token from `x-api-key` header or query `Authorization: Bearer <token>` / `token` parameter.
   - Validates token against `AgentApiToken` / `Organization` models.
   - Instantiates `SSEServerTransport('/api/mcp/messages', res)`.
   - Stores `transport` keyed by `transport.sessionId` in an active sessions registry (`Map<string, { transport: SSEServerTransport, organizationId: string }>`).
   - Hooks `res.on('close')` to delete the session and clean up.
   - Connects the MCP server instance to the transport.
2. `POST /api/mcp/messages`:
   - Extracts `sessionId` from `req.query.sessionId as string`.
   - Resolves active transport from registry.
   - Executes `await transport.handlePostMessage(req, res)` inside the tenant's `AsyncLocalStorage` context.

---

## 4. Stdio Transport Architecture (`src/mcp/stdio.ts`)

### 4.1 CLI Entry Point
- Designed for local execution by desktop AI clients:
  ```bash
  VISIBILITY_API_TOKEN=<token> npx tsx src/mcp/stdio.ts
  ```
  or with CLI flag:
  ```bash
  npx tsx src/mcp/stdio.ts --token=<token>
  ```
- Reads token from `process.env.VISIBILITY_API_TOKEN` or `process.argv` (`--token=...`).

### 4.2 Strict stdout Isolation (High Priority)
- **Problem**: In MCP stdio transport, `stdout` is strictly reserved for newline-delimited JSON-RPC 2.0 messages. Any unstructured log or diagnostic sent to `stdout` will break JSON parsing in Claude Desktop, Cursor, or Antigravity.
- **Identified Hazards in Codebase**:
  - `src/config/db.ts:21`: `console.log("MongoDB Connected: ...")` writes to `stdout`.
  - `src/utils/logger.ts`: Winston console transport writes `info` and `debug` to `stdout`.
- **Solution in `src/mcp/stdio.ts`**:
  - Before importing `dbConnect` or application models/services, redirect all standard console logging to `stderr`:
    ```typescript
    const originalStdoutWrite = process.stdout.write.bind(process.stdout);
    console.log = (...args: any[]) => console.error(...args);
    console.info = (...args: any[]) => console.error(...args);
    console.warn = (...args: any[]) => console.error(...args);
    console.debug = (...args: any[]) => console.error(...args);
    ```
  - This guarantees that only the `StdioServerTransport` writes JSON-RPC frames to `process.stdout`.
  - All diagnostics, database connection notices, and errors are cleanly emitted to `stderr`.

### 4.3 Stdio Initialization Flow
1. Redirect `stdout` logging to `stderr`.
2. Parse API token from env / args.
3. Call `await dbConnect()`.
4. Validate token against `AgentApiToken` / `Organization` to retrieve active `organizationId`.
5. Initialize MCP server instance and register all tools, resources, and prompts.
6. Connect `StdioServerTransport`:
   ```typescript
   const transport = new StdioServerTransport();
   await server.connect(transport);
   ```
7. Handle `SIGINT` / `SIGTERM` for graceful shutdown (`await server.close(); process.exit(0)`).

---

## 5. Authentication, Multi-Tenancy & Context Isolation

### 5.1 Token Validation
- Existing model `AgentApiToken` (`src/models/AgentApiToken.ts`) stores:
  `tokenId`, `organizationId`, `token`, `isActive`, `lastUsedAt`.
- Lookup logic:
  1. Check `AgentApiToken.findOne({ token, isActive: true })`.
  2. If found, verify `Organization.findOne({ organizationId, status: 'active' })`.
  3. Demo fallback: If `token` directly matches an active `organizationId` in `Organization`, accept for development/demo integrity.
  4. Update `lastUsedAt`.

### 5.2 AsyncLocalStorage Tenant Context (`src/mcp/context.ts`)
Using Node.js standard `async_hooks`:
```typescript
import { AsyncLocalStorage } from 'async_hooks';

export interface McpTenantContext {
  organizationId: string;
  organizationName?: string;
  source: 'mcp';
  tokenId?: string;
}

export const mcpContextStorage = new AsyncLocalStorage<McpTenantContext>();

export function getMcpContext(): McpTenantContext | undefined {
  return mcpContextStorage.getStore();
}

export function requireMcpContext(): McpTenantContext {
  const ctx = mcpContextStorage.getStore();
  if (!ctx) throw new Error('Unauthorized: MCP tenant context missing');
  return ctx;
}
```
All MCP tool executions, resource queries, and prompt template expansions invoke `requireMcpContext()` to guarantee tenant isolation.

---

## 6. MCP Server Core & Modular Structure

Recommended directory layout under `src/mcp/`:
```
src/mcp/
├── server.ts         # Core McpServer factory: registers tools, resources, prompts
├── context.ts        # AsyncLocalStorage tenant context store
├── auth.ts           # Shared token validation for Stdio & SSE
├── stdio.ts          # CLI entry point (StdioServerTransport + stdout guard)
├── sse.ts            # Express router for /api/mcp (SSEServerTransport)
├── tools/
│   ├── index.ts      # Tool registration dispatcher
│   ├── agents.ts     # ask_agent (6 domain agents)
│   ├── documents.ts  # search_documents, get_document_details, get_portfolio_readiness
│   └── workflows.ts  # get_pending_approvals, execute_workflow_decision, get_workflow_overview
├── resources/
│   └── index.ts      # docs://documents/{documentId} and docs://overview
└── prompts/
    └── index.ts      # financial_audit_review, compliance_expiry_audit, hr_talent_shortlist
```

---

## 7. Analysis of Tools, Resources & Existing Services

| Requirement | Proposed MCP Tool / Feature | Underlying Codebase Service / Model | Notes & Optimizations |
|---|---|---|---|
| R3: 6 Domain Agents | `ask_agent` | `src/constants/agentCatalog.ts`, `src/controllers/chatController.ts`, domain intent routers | Validates `agentId` in `ANALYTICS_AGENT_IDS` (`finance_agent`, `hr_agent`, `compliance_agent`, `procurement_agent`, `legal_agent`, `other_agent`). Executes agent query scoped to tenant documents. |
| R3: Document Search | `search_documents` | `src/models/Document.ts`, `src/controllers/searchController.ts` | Filter by `organizationId`, query text regex/keywords, classification, pagination (`limit`, `offset`). |
| R3: Document Details | `get_document_details` | `src/models/Document.ts` | Retrieve metadata, extracted entities, processing status. Truncate raw text to 20KB for payload protection. |
| R3: Portfolio Readiness | `get_portfolio_readiness` | `src/services/systemMonitorService.ts` (`getSystemMonitorSnapshot`) | Aggregates health score (0-100), pipeline totals, ready vs failed counts, readiness by agent. |
| R4: Pending Approvals | `get_pending_approvals` | `src/models/Document.ts` | Query docs with `metadata.workflowExecution.stage: { $in: ['pending_approval', 'flagged'] }` or `status: 'review'`. |
| R4: Workflow Decision | `execute_workflow_decision` | `src/models/Document.ts`, `src/models/ActivityLog.ts` | Decisions: `approve`, `reject`, `reprocess`, `flag`. Updates doc metadata with `decisionSource: 'mcp'`, records audit log in `ActivityLog`. |
| R4: Workflow Overview | `get_workflow_overview` | `src/services/agentWorkflowExecutionService.ts` (`getOrgWorkflowSummary`) | Pre-existing function returns `autoApprovedInvoices`, `pendingApprovals`, `expiringCertificates`, `recentExecutions`. |
| R5: Resources | `docs://documents/{documentId}`, `docs://overview` | `src/models/Document.ts`, `src/models/Organization.ts` | Return structured JSON context to client. |
| R5: Prompts | Pre-configured prompt templates | Prompt registration in `@modelcontextprotocol/sdk` | Templates for `financial_audit_review`, `compliance_expiry_audit`, `hr_talent_shortlist`. |

---

## 8. Verification Strategy & Test Harness

1. **Unit & Integration Suite**:
   - `src/scripts/testMcpServer.ts`:
     - Discovers all tools via `tools/list`.
     - Executes `tools/call` for `ask_agent`, `search_documents`, `get_document_details`, `get_portfolio_readiness`, `get_pending_approvals`, `execute_workflow_decision`, `get_workflow_overview`.
     - Tests resources `resources/list` and `resources/read`.
     - Tests prompts `prompts/list` and `prompts/get`.
     - Verifies authentication failure handling for invalid tokens.
2. **Build Verification**:
   - `npm run build` must compile with 0 TypeScript errors.
3. **Stdio Verification**:
   - Spawns child process for `stdio.ts` and asserts standard output emits only valid JSON-RPC lines.

# Project: Visibility Docs AI — Model Context Protocol (MCP) Server

## Architecture
- Dual transport Model Context Protocol (MCP) server powered by `@modelcontextprotocol/sdk` and `zod`.
- **Stdio Transport**: CLI entrypoint `src/mcp/stdio.ts` running over stdin/stdout. `console.log/info/warn/debug` redirected to `console.error` before database/service boot to ensure stdout is 100% reserved for JSON-RPC framing.
- **SSE Transport**: Express router `src/mcp/sse.ts` mounted under `/api/mcp` (`/sse` and `/messages`) in `src/app.ts`.
- **Authentication & Multi-Tenancy**: `src/mcp/auth.ts` and `src/mcp/context.ts` using Node.js `AsyncLocalStorage`. Resolves tokens (`VISIBILITY_API_TOKEN`, `x-api-key`, `Authorization: Bearer <token>`) against `AgentApiToken` and `Organization`.
- **Domain Tools**: `src/mcp/tools.ts` providing 7 tools: `ask_agent`, `search_documents`, `get_document_details`, `get_portfolio_readiness`, `get_pending_approvals`, `execute_workflow_decision`, `get_workflow_overview`.
- **Resources & Prompts**: `src/mcp/resources.ts` and `src/mcp/prompts.ts` providing `docs://documents/{documentId}`, `docs://overview`, and prompts `financial_audit_review`, `compliance_expiry_audit`, `hr_talent_shortlist`.
- **Server Assembly**: `src/mcp/server.ts` factory creating and registering tools, resources, and prompts on `McpServer`.

## Feature Inventory
| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | Dependencies & Types | Install `@modelcontextprotocol/sdk` and `zod`, maintain 0-error TypeScript build | M1 | Survey / R1 |
| 2 | Multi-Tenant Async Context | `AsyncLocalStorage` tenant context (`src/mcp/context.ts`) ensuring strict tenant isolation | M1 | Survey / R2 |
| 3 | Token Authentication | Unified token resolver (`src/mcp/auth.ts`) validating against `AgentApiToken` and `Organization` | M1 | Survey / R2 |
| 4 | CORS Configuration | Add `'x-api-key'` to allowed CORS headers in `src/app.ts` | M1 | Survey / R2 |
| 5 | Tool: `ask_agent` | Send prompts to 6 domain agents (`finance_agent`, `hr_agent`, etc.) with domain routing | M2 | Survey / R3 |
| 6 | Tool: `search_documents` | Keyword/classification search with pagination, supporting Python RAG and MongoDB regex fallback | M2 | Survey / R3 |
| 7 | Tool: `get_document_details` | Metadata, entities, status with raw text size protection (capped at 4,000 chars, `truncated: true`) | M2 | Survey / R3 |
| 8 | Tool: `get_portfolio_readiness` | Organization portfolio health scores, document counts, and charted readiness metrics via `getAgentFleetSnapshot` | M2 | Survey / R3 |
| 9 | Tool: `get_pending_approvals` | List invoices, certificates, candidates, contracts awaiting manager review/action | M2 | Survey / R4 |
| 10 | Tool: `execute_workflow_decision` | Autonomous decisions (`approve`, `reject`, `reprocess`, `flag`) with `source = "mcp"` audit tracking | M2 | Survey / R4 |
| 11 | Tool: `get_workflow_overview` | Summary of auto-approved invoices, expiring certificates, and recent executions | M2 | Survey / R4 |
| 12 | Resources | Expose `docs://documents/{documentId}` and `docs://overview` | M3 | Survey / R5 |
| 13 | Prompts | Expose `financial_audit_review`, `compliance_expiry_audit`, `hr_talent_shortlist` | M3 | Survey / R5 |
| 14 | MCP Server Factory | `src/mcp/server.ts` assembling MCP server with all tools, resources, prompts | M4 | Survey / R1 |
| 15 | Stdio Transport CLI | `src/mcp/stdio.ts` with stdout reserved strictly for JSON-RPC and diagnostics to stderr | M4 | Survey / R1 |
| 16 | SSE Transport Router | `src/mcp/sse.ts` mounted under `/api/mcp` in `src/app.ts` | M4 | Survey / R1 |
| 17 | E2E Automated Test Suite | `src/scripts/testMcpServer.ts` validating tool discovery, execution, transports, error handling | M5 / Test Track | Acceptance Criteria |
| 18 | TypeScript Build Zero Errors | `npm run build` exits 0 with 0 compilation errors | M5 | Acceptance Criteria |

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| M1 | Core, Tenancy & Auth | Package installation, `src/mcp/context.ts`, `src/mcp/auth.ts`, CORS update in `src/app.ts` | none | DONE |
| M2 | MCP Tools Implementation | 7 tools in `src/mcp/tools.ts` (`ask_agent`, `search_documents`, `get_document_details`, `get_portfolio_readiness`, `get_pending_approvals`, `execute_workflow_decision`, `get_workflow_overview`) | M1 | DONE |
| M3 | MCP Resources & Prompts | `src/mcp/resources.ts` and `src/mcp/prompts.ts` with text size protection and live stats | M1 | DONE |
| M4 | Server Factory & Dual Transports | `src/mcp/server.ts`, `src/mcp/stdio.ts` (isolated stdout), `src/mcp/sse.ts`, mount in `src/app.ts` | M2, M3 | IN_PROGRESS |
| M5 | Final Milestone: E2E Test Suite & Hardening | Execute `testMcpServer.ts`, pass 100% tests, adversarial hardening, verify 0-error build | M4, Test Track | PLANNED |

## Interface Contracts
### `src/mcp/context.ts`
```typescript
export interface McpTenantContext {
    organizationId: string;
    organizationName?: string;
    user: AuthUser;
    source: 'mcp';
}
export const mcpContextStorage: AsyncLocalStorage<McpTenantContext>;
export function getMcpContext(): McpTenantContext;
export function runWithMcpContext<T>(context: McpTenantContext, fn: () => Promise<T> | T): Promise<T>;
```

### `src/mcp/auth.ts`
```typescript
export async function resolveMcpTenant(token: string): Promise<McpTenantContext | null>;
```

### `src/mcp/tools.ts`
```typescript
export function registerMcpTools(server: McpServer): void;
```

### `src/mcp/resources.ts` & `src/mcp/prompts.ts`
```typescript
export function registerMcpResources(server: McpServer): void;
export function registerMcpPrompts(server: McpServer): void;
```

### `src/mcp/server.ts`
```typescript
export function createMcpServer(): McpServer;
```

### `src/mcp/sse.ts`
```typescript
export const mcpSseRouter: express.Router;
```

## Code Layout
- `api-gateway/src/mcp/context.ts` — AsyncLocalStorage tenant context
- `api-gateway/src/mcp/auth.ts` — Token validation against AgentApiToken & Organization
- `api-gateway/src/mcp/tools.ts` — 7 domain agent, document, and workflow tools
- `api-gateway/src/mcp/resources.ts` — Document and overview resources
- `api-gateway/src/mcp/prompts.ts` — 3 prompt templates
- `api-gateway/src/mcp/server.ts` — McpServer initialization and registration
- `api-gateway/src/mcp/stdio.ts` — CLI entrypoint with stdio transport and stdout isolation
- `api-gateway/src/mcp/sse.ts` — Express SSE router (`/sse`, `/messages`)
- `api-gateway/src/app.ts` — Mount `/api/mcp` and allow `x-api-key` in CORS
- `api-gateway/src/scripts/testMcpServer.ts` — Automated E2E verification test suite

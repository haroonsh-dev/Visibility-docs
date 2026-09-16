# Original User Request

## Initial Request — 2026-09-03T19:17:40Z

# Visibility Docs AI — Model Context Protocol (MCP) Server

Build a production-ready Model Context Protocol (MCP) server for Visibility Docs AI using `@modelcontextprotocol/sdk` that exposes the 6 domain agents, document query tools, approval workflows, and portfolio readiness via stdio and SSE transports.

Working directory: /Users/haroonshahid/visbility-docs/api-gateway
Integrity mode: demo

## Requirements

### R1. MCP Server Core & Dual Transports
Implement an MCP server using `@modelcontextprotocol/sdk` supporting two operational modes:
1. **Stdio Transport**: A standalone CLI entry point (`src/mcp/stdio.ts`) callable directly by Claude Desktop, Cursor, and Antigravity.
2. **SSE Transport**: An Express router (`src/mcp/sse.ts`) mounted on the API Gateway under `/api/mcp` handling remote server-sent events for external web agents.

### R2. Authentication & Multi-Tenancy
Authenticate incoming requests via the organization's existing API Token:
- In `stdio` mode: read from `VISIBILITY_API_TOKEN` environment variable or command-line parameter.
- In `SSE` mode: validate `x-api-key` header or `Authorization: Bearer <token>` query parameter against the `Organization` database.
- Enforce strict tenant isolation using `AsyncLocalStorage` tenant context.

### R3. Domain Agent & Document Tools
Implement and expose the following MCP tools with strict input schemas:
- `ask_agent`: Send prompts to any of the 6 domain agents (`finance_agent`, `hr_agent`, `compliance_agent`, `procurement_agent`, `legal_agent`, `other_agent`).
- `search_documents`: Search organization documents by keyword, classification, or entity with pagination.
- `get_document_details`: Retrieve full document metadata, extracted entities, and processing status (with raw text size protection).
- `get_portfolio_readiness`: Retrieve organization portfolio health scores, document counts, and charted readiness metrics.

### R4. Workflow Execution & Approval Action Tools
Implement actionable MCP workflow tools:
- `get_pending_approvals`: List all invoices, certificates, and candidates awaiting manager review or action.
- `execute_workflow_decision`: Trigger autonomous agent decisions (`approve`, `reject`, `reprocess`, `flag`) for a specified document with `source = "mcp"` audit tracking.
- `get_workflow_overview`: Return organization-level summary of auto-approved invoices, expiring certificates, and recent executions.

### R5. Standard Resources & Pre-Configured Prompts
- **Resources**: Expose `docs://documents/{documentId}` to read document payloads directly into client context, and `docs://overview` for live organization statistics.
- **Prompts**: Expose pre-configured prompt templates (`financial_audit_review`, `compliance_expiry_audit`, `hr_talent_shortlist`).

## Acceptance Criteria
- [ ] Server successfully lists all tools with valid JSON schemas on `tools/list`.
- [ ] `tools/call` for `ask_agent`, `search_documents`, `get_pending_approvals`, and `execute_workflow_decision` execute and return structured content.
- [ ] Stdio entry point executes over standard input/output with stdout reserved strictly for JSON-RPC messages and diagnostics directed to stderr.
- [ ] SSE router mounts cleanly to the API gateway and establishes client sessions.
- [ ] Dedicated automated test suite (`testMcpServer.ts`) validates tool discovery, execution, and error handling.
- [ ] `npm run build` in `api-gateway` succeeds with 0 TypeScript compilation errors.

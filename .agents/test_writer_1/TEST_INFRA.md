# Visibility Docs AI — MCP Server E2E Test Infrastructure & Specification

**Document Version**: 1.0.0  
**Author**: `test_writer_1` (E2E Testing Track)  
**Target System**: Model Context Protocol (MCP) Server for Visibility Docs AI  
**Scope**: 4-Tier Test Architecture, Formal Test Methodologies, Dual Transport Validation, and 18-Feature Coverage Matrix.

---

## 1. Executive Summary & Architecture Overview

The Visibility Docs AI MCP server exposes domain intelligence agents, document queries, approval workflows, portfolio readiness metrics, resources, and prompt templates to external LLM clients (Claude Desktop, Cursor, Antigravity, and remote web agents).

The E2E test infrastructure is designed according to a **4-Tier Testing Architecture** that tests the system from basic feature contracts up to multi-step real-world autonomous workflows, while maintaining strict isolation, deterministic repeatability, and zero dependencies on fragile external services.

```
+-----------------------------------------------------------------------------------+
|                            Tier 4: Real-World Workload                            |
|    - Autonomous Document Audit & Review Workflow (Pending -> Review -> Decision) |
|    - Multi-Step In-Context Prompt Parameterization to Tool Dispatch               |
|    - Audit Trail Verification (source = 'mcp' in ActivityLog)                    |
+-----------------------------------------------------------------------------------+
                                          |
+-----------------------------------------------------------------------------------+
|                    Tier 3: Cross-Feature & Tenant Isolation                       |
|    - AsyncLocalStorage Context Propagation across Tool Executions                |
|    - Cross-Tenant Data Leakage Prevention (Org A cannot view Org B data)         |
|    - Transport-agnostic Context Resolution (Stdio Env vs SSE Header/Bearer)      |
+-----------------------------------------------------------------------------------+
                                          |
+-----------------------------------------------------------------------------------+
|                     Tier 2: Boundary & Corner Case Analysis                       |
|    - BVA: 4,000 char OCR Text Truncation Thresholds (0, 4000, 4001, 10000)       |
|    - Invalid API Tokens, Malformed Bearer Strings, Empty Contexts                |
|    - Missing Parameters, Unknown Document IDs, Invalid Decision Enum Values      |
+-----------------------------------------------------------------------------------+
                                          |
+-----------------------------------------------------------------------------------+
|                     Tier 1: Functional Feature Coverage                           |
|    - tools/list: Tool Schema & Catalog Verification (All 7 Tools)                 |
|    - tools/call: Direct Invocation of all 7 Domain Tools                         |
|    - resources/read: docs://documents/{id} and docs://overview                   |
|    - prompts/get: financial_audit_review, compliance_expiry_audit, hr_shortlist   |
|    - Dual Transport Protocol Compliance: Stdio (Pure JSON-RPC) & SSE Handshake    |
+-----------------------------------------------------------------------------------+
```

---

## 2. Formal Testing Methodologies

### 2.1 Category-Partition Method

For each MCP interface endpoint, inputs and execution contexts are partitioned into orthogonal categories, choices, and constraints:

| Component | Category | Choices | Constraints / Handling |
| :--- | :--- | :--- | :--- |
| **Authentication** | Token Source | `VISIBILITY_API_TOKEN` env, `x-api-key` header, `Authorization: Bearer <t>` query, None | Valid token -> TenantContext; Missing/Invalid -> 401/Unauthorized |
| | Token Type | `AgentApiToken` (`vdag_...`), `Organization` ID / Name, Invalid token string | Lookup in `AgentApiToken` then `Organization`; else reject |
| **Tools: `ask_agent`** | Target Agent | `finance_agent`, `hr_agent`, `compliance_agent`, `procurement_agent`, `legal_agent`, `other_agent`, `invalid_agent` | Valid agent -> prompt answered; Invalid agent -> error / validation failure |
| | Context Docs | Empty `document_ids`, single valid ID, multiple valid IDs, non-existent ID | Scoped to active tenant |
| **Tools: `execute_workflow_decision`** | Decision Enum | `'approve'`, `'reject'`, `'reprocess'`, `'flag'`, `'invalid_decision'` | Valid enum -> updates workflow execution stage + logs audit; Invalid -> Zod error |
| | Target Document | Existing doc in tenant, existing doc in other tenant, non-existent doc ID | Tenant isolation enforced; non-existent -> not found error |
| **Resources** | URI Scheme | `docs://documents/{id}`, `docs://overview`, `docs://invalid/uri` | Valid scheme -> text/json payload; Invalid -> error |
| **Transports** | Mode | `stdio` (CLI over stdin/stdout), `sse` (HTTP Express router) | Stdio -> stdout pure JSON-RPC, stderr logs; SSE -> `text/event-stream` + session |

### 2.2 Boundary Value Analysis (BVA)

BVA is specifically applied to text payloads, limits, and identifiers:

1. **Text Truncation Boundary (`get_document_details` and `docs://documents/{documentId}`)**:
   - **Boundary value**: 4,000 characters.
   - **Test vectors**:
     - $V_0$: 0 characters (empty text) -> `truncated: false`, content length 0.
     - $V_1$: 3,999 characters ($N-1$) -> `truncated: false`, exact content preserved.
     - $V_2$: 4,000 characters ($N$) -> `truncated: false`, exact content preserved.
     - $V_3$: 4,001 characters ($N+1$) -> `truncated: true`, text capped at 4,000 chars with `[Truncated: ... characters remaining]` marker.
     - $V_4$: 50,000 characters ($N \gg 4000$, representative scanned OCR dump) -> `truncated: true`, text capped at 4,000 chars, client payload remains lightweight.

2. **Search Pagination Boundaries (`search_documents`)**:
   - `limit = 0` or negative -> clamped to default minimum (1).
   - `limit = 1` -> single item returned.
   - `limit = 100` -> max page size respected.
   - Empty search query `query = ""` -> returns all documents or handles gracefully without regex syntax explosion.

3. **Decision Enumeration Boundary**:
   - Exactly the 4 supported verbs: `['approve', 'reject', 'reprocess', 'flag']`.
   - Rejection of close matches or uppercase (`'APPROVE'`, `'denied'`, `'pending'`).

### 2.3 Pairwise (Combinatorial) Testing

To verify robust interoperability across combinations of transports, authentication mechanisms, and domain tools without exponential test explosion, the pairwise matrix selects representative pairs:

| Transport | Auth Mechanism | Tool / Resource Invoked | Expected Result |
| :--- | :--- | :--- | :--- |
| `stdio` | `VISIBILITY_API_TOKEN` env | `tools/list` | Successful list of 7 tools with schemas |
| `stdio` | CLI parameter token | `ask_agent` (`finance_agent`) | Successful response from finance intent router |
| `stdio` | Invalid token string | `get_portfolio_readiness` | Rejection with authentication error |
| `sse` | `x-api-key` header | `execute_workflow_decision` | Decision recorded with `source = 'mcp'` |
| `sse` | `Authorization: Bearer <t>` | `get_pending_approvals` | Categorized list of invoices/certificates/candidates |
| `sse` | Missing auth header/param | `POST /api/mcp/messages` | HTTP 401 Unauthorized |
| In-Memory | Direct `AsyncLocalStorage` | `docs://documents/{id}` | Formatted document text payload with truncation |
| In-Memory | Direct `AsyncLocalStorage` | `prompts/get` (`financial_audit_review`) | Prompt template with messages array |

### 2.4 Workload & Real-World Operational Profile

A complete real-world scenario exercises the full document lifecycle via MCP:
1. **Discovery**: Client queries `tools/list`, `resources/list`, and `prompts/list`.
2. **Readiness Check**: Client queries `get_portfolio_readiness` to assess system status.
3. **Pending Queue Inspection**: Client queries `get_pending_approvals` to identify documents requiring manager review.
4. **Document Investigation**: Client inspects target document via `get_document_details` and `docs://documents/{documentId}`, verifying OCR text truncation protection.
5. **Domain Agent Consultation**: Client requests financial audit analysis on the invoice via `ask_agent` with `finance_agent`.
6. **Autonomous Decision Execution**: Client triggers `execute_workflow_decision` (`decision: 'approve'`).
7. **Audit Trail Verification**: Test verifies that `ActivityLog` contains the decision entry tagged with `metadata.source = 'mcp'`.
8. **Overview Update**: Client calls `get_workflow_overview` to verify updated KPI counters.

---

## 3. Dual Transport Testing Architecture

### 3.1 Stdio Transport Framing Verification
- **Protocol**: JSON-RPC 2.0 over standard I/O.
- **Rule**: `stdout` is exclusively reserved for valid JSON-RPC frames (`{"jsonrpc":"2.0",...}`).
- **Verification Strategy**:
  - Spawn stdio process or wrap stdout write streams.
  - Assert that all chunks emitted to `stdout` parse as valid JSON.
  - Assert that application logs (Winston, `console.log`, DB connection banners) are routed to `stderr`.

### 3.2 SSE Transport Session Lifecycle Verification
- **Protocol**: HTTP Server-Sent Events (`/api/mcp/sse`) paired with HTTP POST message dispatch (`/api/mcp/messages`).
- **Handshake Verification**:
  - Connect to `GET /api/mcp/sse` with valid `x-api-key` or `Authorization: Bearer <token>`.
  - Assert HTTP headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache`, `Connection: keep-alive`.
  - Parse the initial `endpoint` event containing the assigned session endpoint URI with `sessionId`.
  - Dispatch JSON-RPC request via `POST /api/mcp/messages?sessionId=<id>`.
  - Receive JSON-RPC response via SSE stream or POST response body.

---

## 4. Complete 18-Feature Coverage Matrix

| Feature # | Feature Name | Test Tier | Test Function / Assertion | Expected Result |
| :--- | :--- | :--- | :--- | :--- |
| **F1** | Dependencies & Types | Tier 1 | `testMcpDependencies()` | `@modelcontextprotocol/sdk` and `zod` load cleanly in CommonJS |
| **F2** | Multi-Tenant Async Context | Tier 3 | `testMcpContextIsolation()` | `runWithMcpContext` binds tenant; parallel calls do not cross-contaminate |
| **F3** | Token Authentication | Tier 2 | `testTokenAuthentication()` | Resolves `AgentApiToken` & `Organization` fallbacks; rejects invalid tokens |
| **F4** | CORS Configuration | Tier 1 | `testCorsHeaders()` | Verifies `'x-api-key'` and `'X-Api-Key'` in CORS allowedHeaders |
| **F5** | Tool: `ask_agent` | Tier 1 | `testToolAskAgent()` | Invokes all 6 domain agents with domain routing |
| **F6** | Tool: `search_documents` | Tier 1 | `testToolSearchDocuments()` | Keyword search returns paginated document matches |
| **F7** | Tool: `get_document_details` | Tier 2 | `testToolGetDocumentDetails()` | Validates text size truncation at 4,000 chars with `truncated: true` |
| **F8** | Tool: `get_portfolio_readiness` | Tier 1 | `testToolGetPortfolioReadiness()` | Health scores (0-100) and readiness metrics per domain agent |
| **F9** | Tool: `get_pending_approvals` | Tier 1 | `testToolGetPendingApprovals()` | Lists invoices, certificates, candidates, contracts in review |
| **F10** | Tool: `execute_workflow_decision`| Tier 3 | `testToolExecuteWorkflowDecision()` | Updates workflow state and writes `ActivityLog` with `source: 'mcp'` |
| **F11** | Tool: `get_workflow_overview` | Tier 1 | `testToolGetWorkflowOverview()` | Summary of auto-approved invoices, expiring certificates, recent runs |
| **F12** | Resources | Tier 1 | `testMcpResources()` | Reads `docs://documents/{documentId}` and `docs://overview` |
| **F13** | Prompts | Tier 1 | `testMcpPrompts()` | Gets `financial_audit_review`, `compliance_expiry_audit`, `hr_talent_shortlist` |
| **F14** | MCP Server Factory | Tier 1 | `testCreateMcpServer()` | Assembles server registering all 7 tools, 2 resources, 3 prompts |
| **F15** | Stdio Transport CLI | Tier 1/2 | `testStdioTransportFraming()` | Stdout reserved strictly for JSON-RPC; diagnostics redirected to stderr |
| **F16** | SSE Transport Router | Tier 1/2 | `testSseTransportEndpoints()` | Mounts `/sse` & `/messages`, establishes session, processes JSON-RPC |
| **F17** | E2E Automated Test Suite | Tier 4 | `runAllMcpE2eTests()` | Comprehensive test runner executing Tiers 1-4 with summary report |
| **F18** | TypeScript Build Zero Errors | Build | `npm run build` | `tsc` completes with 0 errors and exits with status 0 |

---

## 5. Test Suite Implementation Plan

1. **`mcpE2eTestHarness.ts`**:
   - Provide standalone protocol simulation fixtures, mock document datasets, and tenant fixtures.
   - Provide resilient dynamic loaders that import real MCP server components when present, with structured fallback adapters for standalone / CI environments.
   - Provide assertions for JSON-RPC 2.0 frames, truncation bounds, and audit records.
2. **`testMcpServer.ts`**:
   - Implement test cases categorized cleanly across Tier 1, Tier 2, Tier 3, and Tier 4.
   - Run cleanly via `npx tsx src/scripts/testMcpServer.ts` or `npm run test:mcp`.
   - Output structured test execution results with green checkmarks, detailed failure traces if any, and execution summary metrics.

# Dispatch: Worker M2 (MCP Tools Implementation)

You are worker_m2.
Role: Implementation worker.
Working directory: /Users/haroonshahid/visbility-docs/.agents/worker_m2/
User Request: /Users/haroonshahid/visbility-docs/.agents/ORIGINAL_REQUEST.md
Project Spec: /Users/haroonshahid/visbility-docs/.agents/orchestrator_1/PROJECT.md
Survey Reports:
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_1/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_2/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_3/handoff.md

Exclusive Write Ownership:
- `api-gateway/src/mcp/tools.ts`
- `api-gateway/src/scripts/testMcpTools.ts` (unit/integration test for tools)
- `api-gateway/package.json` (only to add `"test:mcp-tools"` script)

MANDATORY INTEGRITY WARNING:
DO NOT CHEAT. All implementations must be genuine. DO NOT hardcode test results, create dummy/facade implementations, or circumvent the intended task. A teamwork_preview_auditor will independently verify your work. Integrity violations WILL be detected and your work WILL be rejected.

Tasks:
1. Implement `api-gateway/src/mcp/tools.ts` exporting `registerMcpTools(server: McpServer): void` using `@modelcontextprotocol/sdk/server/mcp.js` (or official SDK import) and `zod`:
   - `ask_agent`: Accepts `agent_id` (`finance_agent`, `hr_agent`, `compliance_agent`, `procurement_agent`, `legal_agent`, `other_agent`), `message`, optional `document_ids`. Enforces multi-tenant context from `getMcpContext()`. Uses domain agents/RAG fallback.
   - `search_documents`: Accepts `query`, `classification`, `limit`, `skip`. Filters by `buildDocumentFilter(user)` with Python search / Mongo regex fallback.
   - `get_document_details`: Accepts `document_id`. Retrieves metadata, status, classification, extracted entities. Enforces text size protection: cap raw OCR text at 4,000 chars, append `[Truncated: ... characters remaining]`, set `truncated: true`.
   - `get_portfolio_readiness`: Uses `getAgentFleetSnapshot(user)` to calculate domain agent health scores, counts, and readiness distributions.
   - `get_pending_approvals`: Lists documents awaiting review/approval (`status: 'review'` or stage in `['pending_approval', 'flagged', 'shortlisted']`) grouped by category.
   - `execute_workflow_decision`: Accepts `document_id`, `decision` (`approve`, `reject`, `reprocess`, `flag`), optional `note`. Updates document stage/status and logs audit activity with `recordActivity` having `metadata.source = "mcp"`.
   - `get_workflow_overview`: Uses `getOrgWorkflowSummary(organizationId)`.
2. Connect cleanly with `mcpE2eTestHarness` fixtures for offline/test mode when MongoDB is not connected.
3. Verify `npm run build` exits 0 (0 compilation errors) and `npx tsx src/scripts/testMcpServer.ts` passes 100%.
4. Report completion and deliver `handoff.md`.

## 2026-09-04T01:52:34Z
**Context**: Milestone 2 MCP Tools implementation
**Content**: Checking in on your status. Please report your progress on implementing src/mcp/tools.ts and tests.
**Action**: Reply with your current progress update.

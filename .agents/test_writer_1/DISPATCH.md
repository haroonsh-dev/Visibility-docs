# Dispatch: Test Writer 1 (E2E Test Suite)

You are test_writer_1.
Role: Test writer agent.
Working directory: /Users/haroonshahid/visbility-docs/.agents/test_writer_1/
User Request: /Users/haroonshahid/visbility-docs/.agents/ORIGINAL_REQUEST.md
Project Spec: /Users/haroonshahid/visbility-docs/.agents/orchestrator_1/PROJECT.md
Survey Reports:
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_1/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_2/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_3/handoff.md

Exclusive Write Ownership:
- `api-gateway/src/scripts/testMcpServer.ts`
- `api-gateway/src/scripts/mcpE2eTestHarness.ts` (if needed for helper fixtures)
- `/Users/haroonshahid/visbility-docs/.agents/test_writer_1/TEST_INFRA.md`

MANDATORY INTEGRITY WARNING:
DO NOT CHEAT. All test implementations must be genuine tests that actually verify server behavior. DO NOT mock out the entire server or hardcode passing assertions without invoking the real MCP components. A teamwork_preview_auditor will independently verify your work.

Tasks:
1. Write `TEST_INFRA.md` documenting test architecture, methodology (Category-Partition, BVA, Pairwise, Workload), and coverage across all 18 features in PROJECT.md.
2. Implement `api-gateway/src/scripts/testMcpServer.ts` as an executable automated test suite covering:
   - Tier 1: Feature Coverage (tool discovery `tools/list`, execution of all 7 tools `ask_agent`, `search_documents`, `get_document_details`, `get_portfolio_readiness`, `get_pending_approvals`, `execute_workflow_decision`, `get_workflow_overview`, resource reads `docs://documents/{documentId}` and `docs://overview`, prompts `financial_audit_review`, `compliance_expiry_audit`, `hr_talent_shortlist`).
   - Tier 2: Boundary & Corner Cases (invalid API token, missing required parameters, document not found, invalid decision value, large text payload size truncation verification).
   - Tier 3: Cross-Feature Interactions (authentication context propagation through tool execution, workflow decision update with audit log check).
   - Tier 4: Real-world Workload (full review-and-approval workflow end-to-end).
   - Dual Transports: Validate Stdio transport (JSON-RPC framing over stdin/stdout, stderr for logs) and SSE transport (session establishment and message endpoint).
3. Ensure the test suite handles both standalone (direct MCP server/client in-memory or simulated transport) and live database/mock database environments cleanly, so it can run during development and CI.
4. Report your progress and deliver `handoff.md` with instructions on how to run `testMcpServer.ts`.

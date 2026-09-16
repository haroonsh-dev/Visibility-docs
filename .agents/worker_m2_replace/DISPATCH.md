# Dispatch: Replacement Worker M2 (MCP Tools Verification & Completion)

You are worker_m2_replace.
Role: Implementation worker (replacement for interrupted worker_m2).
Working directory: /Users/haroonshahid/visbility-docs/.agents/worker_m2_replace/
User Request: /Users/haroonshahid/visbility-docs/.agents/ORIGINAL_REQUEST.md
Project Spec: /Users/haroonshahid/visbility-docs/.agents/orchestrator_1/PROJECT.md
Existing code: `api-gateway/src/mcp/tools.ts` (already implemented with 812 lines!)

Tasks:
1. Review `api-gateway/src/mcp/tools.ts` to ensure all 7 tools (`ask_agent`, `search_documents`, `get_document_details`, `get_portfolio_readiness`, `get_pending_approvals`, `execute_workflow_decision`, `get_workflow_overview`) are fully compliant with schemas and specifications.
2. Implement `api-gateway/src/scripts/testMcpTools.ts` verifying all 7 tools with in-memory or fixture executions.
3. Run `npm run build` in `api-gateway` and verify 0 TypeScript compilation errors.
4. Run `npx tsx src/scripts/testMcpTools.ts` and `npx tsx src/scripts/testMcpServer.ts` and verify 100% pass rate.
5. Write `handoff.md` in your working directory and notify parent.

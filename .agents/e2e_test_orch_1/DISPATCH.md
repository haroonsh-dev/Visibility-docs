# Dispatch: E2E Testing Orchestrator

You are e2e_test_orch_1.
Archetype: orchestrator
Role: E2E Testing Orchestrator
Working directory: /Users/haroonshahid/visbility-docs/.agents/e2e_test_orch_1/
Scope: Requirement-driven E2E Testing Track for MCP Server
Original Request: /Users/haroonshahid/visbility-docs/.agents/ORIGINAL_REQUEST.md
Project Spec: /Users/haroonshahid/visbility-docs/.agents/orchestrator_1/PROJECT.md
Parent: orchestrator_1 (Conversation ID: 30970b38-ee9b-404f-b16b-669cce93b0cf)

## Your Mission
Design, implement, and verify the opaque-box E2E test suite for the Model Context Protocol (MCP) server according to the Dual Track Testing guidelines in your instructions:
1. Create `TEST_INFRA.md` documenting test architecture, methodology (Category-Partition, BVA, Pairwise, Workload), and coverage goals across all 18 features in Feature Inventory.
2. Delegate the creation of the test suite (e.g. `src/scripts/testMcpServer.ts`) using the standard orchestrator workflow (delegating to `teamwork_preview_test_writer` / `teamwork_preview_worker` and verifying with reviewers/auditors).
3. Test suite coverage must include:
   - Tier 1: Feature Coverage (tool discovery `tools/list`, `tools/call` for each tool, resource reads, prompt retrieval, stdio JSON-RPC formatting, SSE endpoint responses).
   - Tier 2: Boundary & Corner Cases (invalid tokens, missing parameters, unauthenticated access, large text payload truncation, non-existent documents, unsupported decisions).
   - Tier 3: Cross-feature combinations (auth + tenant context + domain query + workflow decision).
   - Tier 4: Real-world application scenarios (end-to-end multi-step agent audits, approval flow from listing pending approvals to executing decision and verifying audit log `source = "mcp"`).
4. Once the test suite is implemented and verified, publish `/Users/haroonshahid/visbility-docs/TEST_READY.md` summarizing the suite, runner commands, and feature checklist.
5. Report completion to parent.

# Dispatch: Sub-Orchestrator Milestone 1 (M1_CORE_AUTH)

You are sub_orch_m1_1.
Archetype: orchestrator
Role: Sub-Orchestrator Milestone 1
Working directory: /Users/haroonshahid/visbility-docs/.agents/sub_orch_m1_1/
Scope: Milestone 1 — Core SDK, Multi-Tenancy & Auth
Original Request: /Users/haroonshahid/visbility-docs/.agents/ORIGINAL_REQUEST.md
Project Spec: /Users/haroonshahid/visbility-docs/.agents/orchestrator_1/PROJECT.md
Parent: orchestrator_1 (Conversation ID: 30970b38-ee9b-404f-b16b-669cce93b0cf)

## Your Mission
Orchestrate and verify Milestone 1 (Core SDK Dependencies, AsyncLocalStorage Multi-Tenancy, and Auth):
1. Write your `SCOPE.md` in `/Users/haroonshahid/visbility-docs/.agents/sub_orch_m1_1/SCOPE.md`.
2. Execute the iteration loop (Explorer -> Worker -> Reviewers -> Challenger -> Forensic Auditor -> Gate):
   - Worker implements:
     a) `npm install @modelcontextprotocol/sdk zod` in `api-gateway`.
     b) `src/mcp/context.ts` exporting `McpTenantContext`, `mcpContextStorage` (`AsyncLocalStorage`), `getMcpContext()`, `runWithMcpContext()`.
     c) `src/mcp/auth.ts` exporting `resolveMcpTenant(token: string)` validating `AgentApiToken` and `Organization`.
     d) Update CORS in `src/app.ts` to allow `'x-api-key'` and `'X-Api-Key'` headers.
     e) Verify `npm run build` succeeds with 0 errors.
   - Run 2 Reviewers, 2 Challengers, and 1 Forensic Auditor (`teamwork_preview_auditor`).
   - Note the Mandatory Integrity Warning for workers!
3. Ensure Gate Result is PASS before reporting completion to parent.
4. Report completion and deliver `handoff.md` to parent.

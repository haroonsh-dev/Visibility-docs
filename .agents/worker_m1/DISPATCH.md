# Dispatch: Worker M1 (Core, Tenancy & Auth)

You are worker_m1.
Role: Implementation worker.
Working directory: /Users/haroonshahid/visbility-docs/.agents/worker_m1/
User Request: /Users/haroonshahid/visbility-docs/.agents/ORIGINAL_REQUEST.md
Project Spec: /Users/haroonshahid/visbility-docs/.agents/orchestrator_1/PROJECT.md
Survey Reports:
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_1/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_2/handoff.md

Exclusive Write Ownership:
- `api-gateway/package.json`
- `api-gateway/src/mcp/context.ts`
- `api-gateway/src/mcp/auth.ts`
- `api-gateway/src/app.ts` (only for adding `'x-api-key'` and `'X-Api-Key'` to CORS allowedHeaders)

MANDATORY INTEGRITY WARNING:
DO NOT CHEAT. All implementations must be genuine. DO NOT hardcode test results, create dummy/facade implementations, or circumvent the intended task. A teamwork_preview_auditor will independently verify your work. Integrity violations WILL be detected and your work WILL be rejected.

Tasks:
1. Install `@modelcontextprotocol/sdk` and `zod` in `/Users/haroonshahid/visbility-docs/api-gateway` (`npm install @modelcontextprotocol/sdk zod`).
2. Create `src/mcp/context.ts`:
   - Export `McpTenantContext` interface with `{ organizationId: string; organizationName?: string; user: AuthUser; source: 'mcp' }`.
   - Export `mcpContextStorage = new AsyncLocalStorage<McpTenantContext>()`.
   - Export `getMcpContext(): McpTenantContext`.
   - Export `runWithMcpContext<T>(context: McpTenantContext, fn: () => Promise<T> | T): Promise<T>`.
3. Create `src/mcp/auth.ts`:
   - Export `resolveMcpTenant(token: string): Promise<McpTenantContext | null>`.
   - Validate against `AgentApiToken` (`findOne({ token: providedToken, isActive: true })`) and `Organization` (`findOne({ organizationId, status: 'active' })`).
   - Fallback: Also match `Organization.findOne({ $or: [{ organizationId: token }, { organizationName: token }], status: 'active' })` to support testing/seeded tenant IDs.
   - Construct `AuthUser` object (with `userId: 'mcp-service-user'`, `organizationId`, `role: 'org_admin'`) compatible with `src/services/accessScope.ts`.
4. Update `src/app.ts`:
   - Add `'x-api-key'` and `'X-Api-Key'` to CORS `allowedHeaders` in `src/app.ts:47-53`.
5. Verification:
   - Run `npm run build` in `api-gateway` and verify that `tsc` compiles with 0 errors.
   - Write a unit test or verification script to verify `resolveMcpTenant` and `AsyncLocalStorage` context propagation.
   
## 2026-09-03T19:52:30Z
You are worker_m1.
Working directory: /Users/haroonshahid/visbility-docs/.agents/worker_m1/
You must read ORIGINAL_REQUEST.md at: /Users/haroonshahid/visbility-docs/.agents/ORIGINAL_REQUEST.md
Also read PROJECT.md at: /Users/haroonshahid/visbility-docs/.agents/orchestrator_1/PROJECT.md
Also read your full instructions at: /Users/haroonshahid/visbility-docs/.agents/worker_m1/DISPATCH.md
Read survey handoffs at:
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_1/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_2/handoff.md

Exclusive write ownership:
- api-gateway/package.json
- api-gateway/src/mcp/context.ts
- api-gateway/src/mcp/auth.ts
- api-gateway/src/app.ts (CORS headers only)

MANDATORY INTEGRITY WARNING:
DO NOT CHEAT. All implementations must be genuine. DO NOT hardcode test results, create dummy/facade implementations, or circumvent the intended task. A teamwork_preview_auditor will independently verify your work. Integrity violations WILL be detected and your work WILL be rejected.

Execute Milestone 1 tasks:
1. Run `npm install @modelcontextprotocol/sdk zod` in /Users/haroonshahid/visbility-docs/api-gateway.
2. Implement `src/mcp/context.ts` with `AsyncLocalStorage<McpTenantContext>` and helper functions.
3. Implement `src/mcp/auth.ts` with `resolveMcpTenant(token: string)` checking `AgentApiToken` and `Organization`.
4. Update CORS in `src/app.ts` to include `'x-api-key'` and `'X-Api-Key'`.
5. Run `npm run build` in api-gateway and verify 0 TypeScript compilation errors.
6. Verify your implementation with tests and report results in `handoff.md`. Send a message to parent when done.

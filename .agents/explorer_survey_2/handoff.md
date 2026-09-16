# Handoff Report — Explorer Survey 2

**Task**: Investigation of API Gateway Authentication, Multi-Tenancy, Database Models & Tenant Context  
**Working Directory**: `/Users/haroonshahid/visbility-docs/.agents/explorer_survey_2/`  
**Report File**: `/Users/haroonshahid/visbility-docs/.agents/explorer_survey_2/report.md`  
**Handoff Type**: Hard (Task Complete)

---

## 1. Observation

1. **Authentication Implementations**:
   - `src/middleware/auth.ts:18–22`: Extracts JWT from `req.headers.authorization` (`Bearer <token>`) or `req.query.token`. Resolves against `User.findOne({ userId: decoded.userId, status: 'active' })`.
   - `src/middleware/agentApiAuth.ts:7–17`: Extracts API key from `req.headers['x-agent-key']`, `req.headers.authorization` (`Bearer <token>`), JSON body (`apiKey`, `token`, `agentKey`, `key`), or `req.query.key`.
   - `src/middleware/agentApiAuth.ts:43–55`: Validates key against `AgentApiToken.findOne({ token: provided, isActive: true })` using `crypto.timingSafeEqual` and checks `Organization.findOne({ organizationId: row.organizationId, status: 'active' })`.
   - `src/app.ts:47–53`: CORS allowedHeaders contains `['Content-Type', 'Authorization', 'X-Requested-With', 'X-Integration-Key', 'X-Agent-Key']`. Neither `x-api-key` nor `X-Api-Key` is included.
   - `grep_search` across `api-gateway` for `x-api-key` and `VISIBILITY_API_TOKEN` returned zero occurrences.

2. **Database Models & Token Storage**:
   - `src/models/Organization.ts:3–38`: `IOrganization` defines `organizationId` (string, unique), `organizationName`, `contactEmail`, `status` (`'active' | 'inactive'`), `subscriptionPlan`, `openRemoteRealm`, `groqApiKey`, `financeSettings`, `complianceSettings`, and `workflowSettings`. It does **not** define an `apiToken` or `apiKey` field.
   - `src/models/AgentApiToken.ts:7–17`: `IAgentApiToken` defines `tokenId` (`aat_<16 hex chars>`), `organizationId` (indexed, unique), `token` (`vdag_<48 hex chars>`, indexed, unique), `label`, `isActive`, and `lastUsedAt`.
   - `src/controllers/agentApiController.ts:23–25`: Generates token via `vdag_${crypto.randomBytes(24).toString('hex')}`.
   - `src/models/Document.ts:12–39`: Documents are indexed and partitioned by `organizationId: { type: String, default: null, index: true }`.

3. **Tenant Context & AsyncLocalStorage**:
   - `grep_search` across `api-gateway` for `AsyncLocalStorage` returned zero occurrences.
   - Current controllers pass `req.user` (`AuthUser` interface from `src/services/accessScope.ts:6–13`) manually into service functions.

4. **Tenant Isolation & Workflow Utilities**:
   - `src/services/accessScope.ts:333–380`: `buildDocumentFilter(user, extra, options)` automatically constrains document queries to `{ organizationId: user.organizationId }` for tenant users/admins.
   - `src/services/aiServiceClient.ts:66–71`: `resolveAiOrganizationId(user)` returns `user.organizationId || 'personal_' + user.userId` for Pinecone and Python AI partitions.
   - `src/services/agentWorkflowExecutionService.ts:496–554`: `getOrgWorkflowSummary(organizationId)` aggregates auto-approved invoices, pending approvals, expiring certificates, shortlisted candidates, and flagged risks.
   - `src/services/agentFleetService.ts:16–69`: `getAgentFleetSnapshot(user)` calculates health scores and document counts across the 6 domain agents (`finance_agent`, `hr_agent`, `compliance_agent`, `procurement_agent`, `legal_agent`, `other_agent`).
   - `src/services/activityLog.ts:38–60`: `recordActivity()` writes structured audit entries with `organizationId` and `metadata`.

5. **Build Status**:
   - Running `npm run build` (`tsc`) in `/Users/haroonshahid/visbility-docs/api-gateway` exited with code 0 (0 compilation errors).
   - `@modelcontextprotocol/sdk` is not yet installed in `package.json`.

---

## 2. Logic Chain

1. **Premise 1**: Requirement R2 specifies: (a) In `stdio` mode: read from `VISIBILITY_API_TOKEN` env var or CLI parameter; (b) In `SSE` mode: validate `x-api-key` header or `Authorization: Bearer <token>` query param against `Organization` database; (c) Enforce strict tenant isolation using `AsyncLocalStorage`.
2. **Premise 2**: Observation 1 shows that `x-api-key` is neither parsed nor permitted in CORS headers, and `VISIBILITY_API_TOKEN` does not yet exist. Observation 2 shows that `Organization` itself has no `apiToken` column; instead, organization API tokens are stored in the `AgentApiToken` collection.
3. **Deduction 1 (Auth Strategy)**: To satisfy R2 cleanly while retaining compatibility with existing data:
   - The token resolution utility (`src/mcp/auth.ts`) should first query `AgentApiToken.findOne({ token: providedToken, isActive: true })` to obtain `organizationId`.
   - As a robust fallback (e.g. for development, testing, and seeded environments), it should also allow direct matching on `Organization.findOne({ $or: [{ organizationId: providedToken }, { organizationName: providedToken }], status: 'active' })`.
   - `src/app.ts` CORS allowed headers must be updated to include `'x-api-key'`.
4. **Premise 3**: Observation 3 shows that `AsyncLocalStorage` is currently absent, and MCP JSON-RPC requests do not run through Express request pipelines in `stdio` mode, nor can MCP SDK tool callbacks access Express `req` directly in `SSE` mode without ambient context.
5. **Deduction 2 (AsyncLocalStorage Architecture)**:
   - Create `src/mcp/context.ts` exporting `mcpContextStorage = new AsyncLocalStorage<McpTenantContext>()` and `getMcpContext()`.
   - In `stdio.ts`: Load `VISIBILITY_API_TOKEN`, resolve tenant context, and execute all JSON-RPC / tool dispatching inside `mcpContextStorage.run(context, ...)`.
   - In `sse.ts`: On client session creation, resolve tenant context from `x-api-key` or `Authorization: Bearer <token>` and associate with `sessionId`. On `POST /api/mcp/messages`, run `mcpContextStorage.run(session.context, ...)`.
   - In all MCP tools (`ask_agent`, `search_documents`, etc.): Call `const { organizationId, user } = getMcpContext()` and pass `user` to `buildDocumentFilter(user)` to guarantee zero cross-tenant leakage.

---

## 3. Caveats

1. **Package Installation**: `@modelcontextprotocol/sdk` is not yet installed in `package.json`. The implementer must run `npm install @modelcontextprotocol/sdk`.
2. **CORS Configuration**: If external web agents access `/api/mcp/sse` from differing browser origins, `'x-api-key'` must be added to `cors({ allowedHeaders: [...] })` in `src/app.ts`.
3. **Database Dependency**: Stdio CLI execution requires MongoDB access unless a mock/demo tenant fallback mode is provided when `mongoose.connection.readyState === 0`.

---

## 4. Conclusion

1. **Authentication**: Implement a unified `resolveMcpTenant(token: string)` utility that checks `AgentApiToken` and active `Organization`. Support `VISIBILITY_API_TOKEN` for stdio and `x-api-key` / `Authorization: Bearer <token>` for SSE.
2. **Context Propagation**: Introduce `AsyncLocalStorage<McpTenantContext>` in `src/mcp/context.ts`. Wrap all stdio operations and SSE POST message dispatches in this context.
3. **Tool Isolation**: Feed `getMcpContext().user` into existing utilities (`buildDocumentFilter`, `getOrgWorkflowSummary`, `getAgentFleetSnapshot`, `canAccessDocument`) to enforce tenant scoping across all 6 domain agents and document tools.

---

## 5. Verification Method

To verify these findings independently:

1. **Verify No Existing AsyncLocalStorage**:
   ```bash
   grep -rn "AsyncLocalStorage" /Users/haroonshahid/visbility-docs/api-gateway/src
   ```
   *Expected result*: No output.

2. **Verify AgentApiToken & Organization Schema**:
   Inspect `/Users/haroonshahid/visbility-docs/api-gateway/src/models/Organization.ts` and `/Users/haroonshahid/visbility-docs/api-gateway/src/models/AgentApiToken.ts`.
   *Expected result*: `Organization` has `organizationId` and settings; `AgentApiToken` links `organizationId` to `token` with `vdag_` prefix.

3. **Verify Build Health**:
   ```bash
   cd /Users/haroonshahid/visbility-docs/api-gateway && npm run build
   ```
   *Expected result*: Compiles with 0 TypeScript errors (`tsc` exits with 0).

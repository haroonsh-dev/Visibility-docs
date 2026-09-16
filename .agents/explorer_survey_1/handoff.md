# Handoff Report — explorer_survey_1

**Date**: 2026-09-03  
**Role**: Read-only exploration agent  
**Scope**: Core MCP Server, Transports (stdio & SSE), Package Dependencies & Express Mounting  

---

## 1. Observation

1. **Package dependencies (`api-gateway/package.json:28-65`)**:
   - `"type": "commonjs"` is specified at line 28.
   - Dependencies include `express@^5.2.1`, `mongoose@^9.2.1`, `winston@^3.19.0`, `dotenv@^17.3.1`, `cors@^2.8.6`.
   - Neither `@modelcontextprotocol/sdk` nor its required peer dependency `zod` are present in `dependencies` or `devDependencies`.
   - Tool `find_by_name` for `*modelcontextprotocol*` in `api-gateway` returned 0 results.
   - TypeScript version is `"typescript": "^6.0.3"`.
2. **Current TypeScript & Build Baseline (`api-gateway/tsconfig.json:1-20`)**:
   - `tsconfig.json` specifies `"target": "ES2020"`, `"module": "commonjs"`, `"moduleResolution": "node"`, `"rootDir": "./src"`, `"outDir": "./dist"`.
   - Running `npm run build` (`tsc`) executed with exit code 0 and 0 compilation errors.
3. **Server Entry Point & Route Mounting (`api-gateway/src/server.ts` & `src/app.ts`)**:
   - `src/server.ts:16-31`: Runs `await dbConnect()`, `await seedPlansOnBoot()`, `await ensureIntegrationIndexes()`, and `app.listen(PORT, ...)`.
   - `src/app.ts:42-56`: Configures CORS with `allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'X-Integration-Key', 'X-Agent-Key']`. Notice that `x-api-key` is not yet in `allowedHeaders`.
   - `src/app.ts:95-119`: Route mounting sequence ends with `app.use('/api/v1/agents', agentApiPublicRouter); app.use(notFound); app.use(errorHandler);`.
4. **Logging and Stdio Conflict (`api-gateway/src/config/db.ts:21` & `src/utils/logger.ts:9`)**:
   - `src/config/db.ts:21` directly calls:
     ```typescript
     console.log(`MongoDB Connected: ${conn.connection.host}/${conn.connection.name}`);
     ```
   - `src/utils/logger.ts:9` configures `transports: [new winston.transports.Console()]` which prints `info` logs to `process.stdout`.
   - In MCP stdio mode, non-JSON output on `stdout` will invalidate JSON-RPC messages and crash client sessions (e.g. Claude Desktop, Cursor).
5. **Pre-existing Domain & Workflow Services (`api-gateway/src/`)**:
   - `src/constants/agentCatalog.ts:2-9` defines the exact 6 domain agent identifiers:
     `'finance_agent', 'hr_agent', 'compliance_agent', 'procurement_agent', 'legal_agent', 'other_agent'`.
   - `src/services/agentWorkflowExecutionService.ts:496-554`: Implements `getOrgWorkflowSummary(organizationId: string)`, returning `autoApprovedInvoices`, `pendingApprovals`, `expiringCertificates`, `shortlistedCandidates`, `flaggedRisks`, and `recentExecutions`.
   - `src/services/systemMonitorService.ts:77-191`: Implements pipeline health, success rates, and agent-level document readiness counts.
   - `src/models/AgentApiToken.ts:7-32`: Provides token storage with `organizationId`, `token`, and `isActive`.
   - `src/models/Document.ts:12-39`: Schema includes `documentId`, `organizationId`, `classification`, `metadata`, `status`.

---

## 2. Logic Chain

1. **Dependency Installation**:
   - Observation 1 shows `@modelcontextprotocol/sdk` and `zod` are missing.
   - Therefore, the implementation phase must add `@modelcontextprotocol/sdk` and `zod` via `npm install @modelcontextprotocol/sdk zod`.
2. **Build Compatibility**:
   - Observation 2 shows the project compiles with CommonJS and `moduleResolution: "node"`.
   - `@modelcontextprotocol/sdk` exports `dist/cjs/` for CommonJS environments.
   - To maintain the 0-error build baseline, imports in `src/mcp/` must target CommonJS-compatible export paths (e.g., `@modelcontextprotocol/sdk/server/mcp.js`, `@modelcontextprotocol/sdk/server/stdio.js`, `@modelcontextprotocol/sdk/server/sse.js`).
3. **SSE Router Placement**:
   - Observation 3 shows Express routes terminate at line 118 with `app.use(notFound)`.
   - Therefore, the MCP SSE router (`src/mcp/sse.ts`) must be mounted at `app.use('/api/mcp', mcpSseRouter)` immediately before `app.use(notFound)`.
   - Observation 3 shows `x-api-key` is not in CORS `allowedHeaders`; adding `'X-API-Key'` and `'x-api-key'` to `src/app.ts` is necessary for browser/web-agent clients.
4. **Stdio Isolation**:
   - Observation 4 shows `dbConnect()` and Winston emit to `stdout`.
   - In MCP stdio mode, standard output must be 100% reserved for JSON-RPC framing.
   - Therefore, `src/mcp/stdio.ts` must intercept/redirect `console.log`, `console.info`, `console.warn`, and `console.debug` to `console.error` (writing to `stderr`) before invoking `dbConnect()` or any application service.
5. **Multi-Tenant Context Isolation**:
   - Observations 1 and 5 show `AsyncLocalStorage` is not yet used in `api-gateway`, but Node.js `async_hooks` is available in standard library.
   - In both SSE and Stdio modes, authentication resolves the active tenant's `organizationId` from `AgentApiToken` / `Organization`.
   - Wrapping request handling in `mcpContextStorage.run({ organizationId, source: 'mcp' }, ...)` enforces tenant isolation across all 7 tools, 2 resources, and 3 prompts.

---

## 3. Caveats

- **External AI Backend Availability**: `src/services/aiServiceClient.ts` proxies RAG searches to an external Python service if `AI_SERVICE_ENABLED=true`. To guarantee resilience when the Python service is offline or in demo mode, document search (`search_documents`) must support fallback to MongoDB native querying (`$regex` / `$text` on `Document`).
- **Token Format Flexibility**: While `AgentApiToken` uses `vdag_...` tokens, demo test environments may pass an `organizationId` directly as `VISIBILITY_API_TOKEN` or `x-api-key`. The token resolver should support looking up by `token` in `AgentApiToken` first, with fallback to `Organization.findOne({ organizationId: token, status: 'active' })`.
- **Large Text Payloads**: `get_document_details` and `docs://documents/{documentId}` must truncate large OCR/extracted text fields to avoid exceeding MCP message size limits (e.g. 20KB cap for text previews).

---

## 4. Conclusion

The `api-gateway` codebase is architecturally prepared for MCP integration without structural refactoring.
The implementation should introduce:
1. `npm install @modelcontextprotocol/sdk zod`
2. `src/mcp/context.ts`: `AsyncLocalStorage` tenant context management.
3. `src/mcp/auth.ts`: Shared token validation supporting `AgentApiToken` and `Organization`.
4. `src/mcp/server.ts`: MCP Server instance registering tools, resources, and prompts.
5. `src/mcp/stdio.ts`: CLI entry point with `stdout` redirected to `stderr` for diagnostics and `StdioServerTransport`.
6. `src/mcp/sse.ts`: Express router handling `/api/mcp/sse` and `/api/mcp/messages` using `SSEServerTransport`.
7. `src/app.ts`: Mount `/api/mcp` and add `'x-api-key'` to CORS headers.
8. `src/scripts/testMcpServer.ts`: Dedicated automated test suite.

---

## 5. Verification Method

To verify these observations and conclusions independently:
1. **Dependency check**:
   ```bash
   cd /Users/haroonshahid/visbility-docs/api-gateway && npm list --depth=0
   ```
   Confirm `@modelcontextprotocol/sdk` and `zod` are not yet installed.
2. **Build baseline check**:
   ```bash
   cd /Users/haroonshahid/visbility-docs/api-gateway && npm run build
   ```
   Confirm `tsc` exits with 0 errors.
3. **Inspect Server & Route Mounting**:
   View `src/app.ts:42-56` and `src/app.ts:110-120` to verify CORS headers and `notFound` router termination.
4. **Inspect Console Logging**:
   View `src/config/db.ts:21` to verify unintercepted `console.log` during DB initialization.
5. **Inspect Domain Catalog & Workflow Service**:
   View `src/constants/agentCatalog.ts:1-9` and `src/services/agentWorkflowExecutionService.ts:496-554` to verify domain agent IDs and workflow summary functions.

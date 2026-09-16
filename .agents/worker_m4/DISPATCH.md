# Dispatch: Worker M4 (Server Factory & Dual Transports)

You are worker_m4.
Role: Implementation worker.
Working directory: /Users/haroonshahid/visbility-docs/.agents/worker_m4/
User Request: /Users/haroonshahid/visbility-docs/.agents/ORIGINAL_REQUEST.md
Project Spec: /Users/haroonshahid/visbility-docs/.agents/orchestrator_1/PROJECT.md
Survey Reports & Previous Milestones:
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_1/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/worker_m1/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/worker_m2_replace/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/worker_m3/handoff.md

Exclusive Write Ownership:
- `api-gateway/src/mcp/server.ts`
- `api-gateway/src/mcp/stdio.ts`
- `api-gateway/src/mcp/sse.ts`
- `api-gateway/src/app.ts` (only mounting `/api/mcp`)
- `api-gateway/package.json` (only for adding mcp npm scripts)
- `api-gateway/src/scripts/testMcpTransports.ts` (transport verification script)

MANDATORY INTEGRITY WARNING:
DO NOT CHEAT. All implementations must be genuine. DO NOT hardcode test results, create dummy/facade implementations, or circumvent the intended task. A teamwork_preview_auditor will independently verify your work. Integrity violations WILL be detected and your work WILL be rejected.

Tasks:
1. Implement `api-gateway/src/mcp/server.ts`:
   - Export `createMcpServer(): McpServer`.
   - Creates new `McpServer({ name: 'visibility-docs-ai-mcp', version: '1.0.0' }, { capabilities: { tools: {}, resources: {}, prompts: {} } })`.
   - Registers tools (`registerMcpTools`), resources (`registerMcpResources`), and prompts (`registerMcpPrompts`).
2. Implement `api-gateway/src/mcp/stdio.ts`:
   - CLI entry point for Stdio transport using `StdioServerTransport`.
   - CRITICAL REQUIREMENT: stdout MUST be strictly reserved for JSON-RPC messages; all diagnostics, logs, and errors directed to stderr!
     - Immediately redirect `console.log`, `console.info`, `console.warn`, and `console.debug` to `console.error` before loading any modules, database configs, or Winston logger!
   - Authentication: read token from `process.env.VISIBILITY_API_TOKEN` or command-line argument `--token <token>`.
   - Resolve tenant context via `resolveMcpTenant(token)`.
   - Run server in tenant context with `mcpContextStorage.run(context, ...)`.
3. Implement `api-gateway/src/mcp/sse.ts`:
   - Express router handling SSE transport.
   - `GET /sse`: authenticate via `x-api-key` header, `Authorization: Bearer <token>`, or `req.query.token` / `req.query.apiKey`. Reject with 401 if invalid. Create `SSEServerTransport('/api/mcp/messages', res)`. Store session `{ transport, context, server }`.
   - `POST /messages`: lookup session by `req.query.sessionId`. Run `runWithMcpContext(session.context, async () => { await session.transport.handlePostMessage(req, res); })`.
   - Provide clean session lifecycle management and cleanup on client disconnect.
4. Mount router in `api-gateway/src/app.ts`:
   - `import { mcpSseRouter } from './mcp/sse';`
   - `app.use('/api/mcp', mcpSseRouter);` mounted before `app.use(notFound);`.
5. Add script `"mcp:stdio": "tsx src/mcp/stdio.ts"` to `api-gateway/package.json`.
6. Implement `api-gateway/src/scripts/testMcpTransports.ts` to test:
   - Stdio process execution (verifying stdout is pure JSON-RPC without text contamination, stderr contains diagnostics).
   - SSE router mounting and session handshake.
7. Verification:
   - `npm run build` exits 0 with 0 TypeScript compilation errors.
   - `npx tsx src/scripts/testMcpTransports.ts` passes 100%.
   - `npx tsx src/scripts/testMcpServer.ts` passes 100% (33/33 tests).
8. Report completion and deliver `handoff.md`.

## 2026-09-03T21:23:00Z
You are worker_m4.
Working directory: /Users/haroonshahid/visbility-docs/.agents/worker_m4/
You must read ORIGINAL_REQUEST.md at: /Users/haroonshahid/visbility-docs/.agents/ORIGINAL_REQUEST.md
Also read PROJECT.md at: /Users/haroonshahid/visbility-docs/.agents/orchestrator_1/PROJECT.md
Read your dispatch instructions at: /Users/haroonshahid/visbility-docs/.agents/worker_m4/DISPATCH.md
Read prior milestone handoffs:
- /Users/haroonshahid/visbility-docs/.agents/worker_m1/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/worker_m2_replace/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/worker_m3/handoff.md

Exclusive write ownership:
- api-gateway/src/mcp/server.ts
- api-gateway/src/mcp/stdio.ts
- api-gateway/src/mcp/sse.ts
- api-gateway/src/app.ts (mount /api/mcp)
- api-gateway/package.json (mcp scripts)
- api-gateway/src/scripts/testMcpTransports.ts

MANDATORY INTEGRITY WARNING:
DO NOT CHEAT. All implementations must be genuine. DO NOT hardcode test results, create dummy/facade implementations, or circumvent the intended task. A teamwork_preview_auditor will independently verify your work. Integrity violations WILL be detected and your work WILL be rejected.

Implement Milestone 4:
1. `src/mcp/server.ts`: export `createMcpServer(): McpServer` initializing and registering tools, resources, prompts.
2. `src/mcp/stdio.ts`: CLI entrypoint with StdioServerTransport, stdout strictly JSON-RPC framing, console.log/info/warn/debug redirected to console.error, auth via VISIBILITY_API_TOKEN / --token.
3. `src/mcp/sse.ts`: Express SSE router (`/sse`, `/messages`) with session lifecycle, auth via x-api-key / Bearer token, multi-tenant AsyncLocalStorage context.
4. `src/app.ts`: mount `app.use('/api/mcp', mcpSseRouter)` before `notFound`.
5. `src/scripts/testMcpTransports.ts`: test stdio and SSE transports.
6. Verify `npm run build` exits 0 and `npx tsx src/scripts/testMcpServer.ts` passes 100%.
7. Report completion and deliver `handoff.md`. Send message to parent when done.


## 2026-09-03T21:44:28Z
Sender: 30970b38-ee9b-404f-b16b-669cce93b0cf
**Context**: Milestone 4 Server Factory & Dual Transports implementation
**Content**: Checking in on your status. src/mcp/server.ts, src/mcp/stdio.ts, src/mcp/sse.ts, and app.ts mount are in place. Please report progress on test scripts, build verification, and handoff.
**Action**: Reply with your current progress update.

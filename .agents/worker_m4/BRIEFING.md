# BRIEFING — 2026-09-03T21:24:00Z

## Mission
Implement Milestone 4: MCP Server Factory and Dual Transports (Stdio CLI and SSE Express Router) with strict stdout JSON-RPC isolation, authentication, multi-tenancy, and transport tests.

## 🔒 My Identity
- Archetype: implementer, qa, specialist
- Roles: [implementer, qa, specialist]
- Working directory: /Users/haroonshahid/visbility-docs/.agents/worker_m4/
- Original parent: 30970b38-ee9b-404f-b16b-669cce93b0cf
- Milestone: Milestone 4: Server Factory & Dual Transports

## 🔒 Key Constraints
- Exclusive write ownership:
  - `api-gateway/src/mcp/server.ts`
  - `api-gateway/src/mcp/stdio.ts`
  - `api-gateway/src/mcp/sse.ts`
  - `api-gateway/src/app.ts` (mount /api/mcp)
  - `api-gateway/package.json` (mcp scripts)
  - `api-gateway/src/scripts/testMcpTransports.ts`
- Stdio stdout MUST be strictly reserved for JSON-RPC messages; all diagnostics, logs, and errors directed to stderr.
- Immediate redirection of `console.log`, `console.info`, `console.warn`, and `console.debug` to `console.error` before loading any modules, database configs, or Winston logger.
- In SSE mode, `/sse` handles session creation with `SSEServerTransport('/api/mcp/messages', res)` and authenticates via `x-api-key`, `Authorization: Bearer <token>`, or `token`/`apiKey` query param. `/messages` handles post message routed to session transport inside `runWithMcpContext`.
- No cheats, no dummy implementations.

## Current Parent
- Conversation ID: 30970b38-ee9b-404f-b16b-669cce93b0cf
- Updated: 2026-09-03T21:24:00Z

## Task Summary
- **What to build**:
  1. `src/mcp/server.ts`: export `createMcpServer(): McpServer` initializing and registering tools, resources, prompts.
  2. `src/mcp/stdio.ts`: CLI entrypoint with StdioServerTransport, stdout strictly JSON-RPC framing, console.* redirected to console.error, auth via `VISIBILITY_API_TOKEN` / `--token`.
  3. `src/mcp/sse.ts`: Express SSE router (`/sse`, `/messages`) with session lifecycle, auth via x-api-key / Bearer token, multi-tenant AsyncLocalStorage context.
  4. `src/app.ts`: mount `app.use('/api/mcp', mcpSseRouter)` before `notFound`.
  5. `package.json`: add `"mcp:stdio": "tsx src/mcp/stdio.ts"`.
  6. `src/scripts/testMcpTransports.ts`: test stdio and SSE transports.
  7. Verify `npm run build` exits 0, `testMcpTransports.ts` passes 100%, and `testMcpServer.ts` passes 100%.
- **Success criteria**:
  - `npm run build` exits with code 0.
  - `testMcpTransports.ts` passes 100%.
  - `testMcpServer.ts` passes 100% (33/33 tests).
- **Interface contracts**: `/Users/haroonshahid/visbility-docs/.agents/orchestrator_1/PROJECT.md`
- **Code layout**: `/Users/haroonshahid/visbility-docs/.agents/orchestrator_1/PROJECT.md`

## Key Decisions Made
- [TBD]

## Artifact Index
- `.agents/worker_m4/DISPATCH.md` — assignment and requirements
- `.agents/worker_m4/BRIEFING.md` — memory and identity
- `.agents/worker_m4/progress.md` — liveness heartbeat

## Change Tracker
- **Files modified**: none yet
- **Build status**: pending
- **Pending issues**: none

## Quality Status
- **Build/test result**: pending
- **Lint status**: pending
- **Tests added/modified**: `src/scripts/testMcpTransports.ts` (planned)

## Loaded Skills
- None

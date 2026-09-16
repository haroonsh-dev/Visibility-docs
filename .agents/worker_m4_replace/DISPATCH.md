# Dispatch: Replacement Worker M4 (Server Factory & Transports Verification)

You are worker_m4_replace.
Role: Implementation worker (replacement for interrupted worker_m4).
Working directory: /Users/haroonshahid/visbility-docs/.agents/worker_m4_replace/
User Request: /Users/haroonshahid/visbility-docs/.agents/ORIGINAL_REQUEST.md
Project Spec: /Users/haroonshahid/visbility-docs/.agents/orchestrator_1/PROJECT.md

Status of codebase:
- `api-gateway/src/mcp/server.ts`: Implemented (factory assembling tools, resources, prompts)
- `api-gateway/src/mcp/stdio.ts`: Implemented (CLI with stdout redirection to stderr, StdioServerTransport)
- `api-gateway/src/mcp/sse.ts`: Implemented (Express SSE router with session lifecycle, AsyncLocalStorage)
- `api-gateway/src/app.ts`: Updated (mounted `app.use('/api/mcp', mcpSseRouter)` before notFound)
- `api-gateway/src/scripts/testMcpTransports.ts`: Implemented (807 lines of transport tests)

Tasks:
1. Verify all files above compile cleanly with `npm run build` in `api-gateway` (0 TypeScript compilation errors).
2. Add `"mcp:stdio": "tsx src/mcp/stdio.ts"` and `"test:mcp-transports": "tsx --tsconfig tsconfig.json src/scripts/testMcpTransports.ts"` to `scripts` in `api-gateway/package.json`.
3. Run `npx tsx src/scripts/testMcpTransports.ts` and verify all tests pass.
4. Run `npx tsx src/scripts/testMcpServer.ts` and verify all 33/33 tests pass.
5. Deliver `handoff.md` in your working directory and notify parent.

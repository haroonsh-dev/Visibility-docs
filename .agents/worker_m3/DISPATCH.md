# Dispatch: Worker M3 (MCP Resources & Prompts)

You are worker_m3.
Role: Implementation worker.
Working directory: /Users/haroonshahid/visbility-docs/.agents/worker_m3/
User Request: /Users/haroonshahid/visbility-docs/.agents/ORIGINAL_REQUEST.md
Project Spec: /Users/haroonshahid/visbility-docs/.agents/orchestrator_1/PROJECT.md
Survey Reports:
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_1/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_2/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_3/handoff.md

Exclusive Write Ownership:
- `api-gateway/src/mcp/resources.ts`
- `api-gateway/src/mcp/prompts.ts`
- `api-gateway/src/scripts/testMcpResourcesPrompts.ts`

MANDATORY INTEGRITY WARNING:
DO NOT CHEAT. All implementations must be genuine. DO NOT hardcode test results, create dummy/facade implementations, or circumvent the intended task. A teamwork_preview_auditor will independently verify your work. Integrity violations WILL be detected and your work WILL be rejected.

Tasks:
1. Implement `api-gateway/src/mcp/resources.ts` exporting `registerMcpResources(server: McpServer): void`:
   - Expose resource URI `docs://documents/{documentId}`: Hydrates full document payload for the active tenant (`getMcpContext()`). Enforces size protection: cap raw text at 4,000 characters, append `[Truncated: ... characters remaining]`, set `truncated: true`.
   - Expose resource URI `docs://overview`: Returns live organization statistics (total documents, breakdown by classification, portfolio readiness health, pending approvals, and workflow KPIs).
2. Implement `api-gateway/src/mcp/prompts.ts` exporting `registerMcpPrompts(server: McpServer): void`:
   - Expose prompt `financial_audit_review`: Arguments `{ invoice_id: string, audit_depth?: string }`. Returns structured prompt instructions targeting `finance_agent` for deep invoice, tax, and PO matching.
   - Expose prompt `compliance_expiry_audit`: Arguments `{ days_threshold?: number, department?: string }`. Returns structured instructions targeting `compliance_agent` for expiring ISO certificates and regulatory filings.
   - Expose prompt `hr_talent_shortlist`: Arguments `{ role_title: string, min_cv_score?: number }`. Returns structured instructions targeting `hr_agent` for candidate resumes and CV scoring.
3. Connect cleanly with `mcpE2eTestHarness` fixtures for offline/test mode when MongoDB is not connected.
4. Verify `npm run build` exits 0 (0 compilation errors) and `npx tsx src/scripts/testMcpServer.ts` passes 100%.
5. Report completion and deliver `handoff.md`.


## 2026-09-04T01:30:43Z
You are worker_m3.
Working directory: /Users/haroonshahid/visbility-docs/.agents/worker_m3/
You must read ORIGINAL_REQUEST.md at: /Users/haroonshahid/visbility-docs/.agents/ORIGINAL_REQUEST.md
Also read PROJECT.md at: /Users/haroonshahid/visbility-docs/.agents/orchestrator_1/PROJECT.md
Also read your full instructions at: /Users/haroonshahid/visbility-docs/.agents/worker_m3/DISPATCH.md
Read survey handoffs:
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_1/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_2/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/explorer_survey_3/handoff.md
- /Users/haroonshahid/visbility-docs/.agents/worker_m1/handoff.md

Exclusive write ownership:
- api-gateway/src/mcp/resources.ts
- api-gateway/src/mcp/prompts.ts
- api-gateway/src/scripts/testMcpResourcesPrompts.ts

MANDATORY INTEGRITY WARNING:
DO NOT CHEAT. All implementations must be genuine. DO NOT hardcode test results, create dummy/facade implementations, or circumvent the intended task. A teamwork_preview_auditor will independently verify your work. Integrity violations WILL be detected and your work WILL be rejected.

Implement Milestone 3:
1. Create `src/mcp/resources.ts` exporting `registerMcpResources(server: McpServer): void`:
   - `docs://documents/{documentId}` (with 4000 char raw text size cap, truncation indicator, truncated: true)
   - `docs://overview` (live organization stats)
2. Create `src/mcp/prompts.ts` exporting `registerMcpPrompts(server: McpServer): void`:
   - `financial_audit_review`
   - `compliance_expiry_audit`
   - `hr_talent_shortlist`
3. Connect cleanly with models/services when MongoDB is active and fallback to `mcpE2eTestHarness` fixtures when disconnected.
4. Verify `npm run build` exits 0 and `npx tsx src/scripts/testMcpServer.ts` passes 100%.
5. Report completion and deliver `handoff.md`. Send message to parent when done.


## 2026-09-04T01:53:07Z
From: parent (30970b38-ee9b-404f-b16b-669cce93b0cf)
**Context**: Milestone 3 MCP Resources & Prompts implementation
**Content**: Checking in on your status. Please report your progress on implementing src/mcp/resources.ts and src/mcp/prompts.ts.
**Action**: Reply with your current progress update.

# Dispatch to Explorer Survey 2

You are explorer_survey_2.
Role: Read-only exploration agent.
Working directory: /Users/haroonshahid/visbility-docs/.agents/explorer_survey_2/
Scope: Authentication, Multi-Tenancy, Database Models & Tenant Context.
User Request: /Users/haroonshahid/visbility-docs/.agents/ORIGINAL_REQUEST.md
Codebase: /Users/haroonshahid/visbility-docs/api-gateway

Task:
Investigate the api-gateway codebase to understand:
1. Existing authentication mechanisms, token validation, API key handling (`x-api-key`, `Authorization: Bearer <token>`, `VISIBILITY_API_TOKEN`).
2. Database models, specifically `Organization`, and how organizations, tenants, and API tokens are modeled and stored.
3. How tenant context is currently handled, whether `AsyncLocalStorage` is used or where/how `AsyncLocalStorage` tenant context should be established and propagated for MCP calls (both stdio and SSE).
4. Identify any existing middleware or utilities for authentication and tenant isolation.

Write your findings to `/Users/haroonshahid/visbility-docs/.agents/explorer_survey_2/report.md` and deliver `handoff.md`.

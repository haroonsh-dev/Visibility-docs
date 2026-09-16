# Dispatch to Explorer Survey 3

You are explorer_survey_3.
Role: Read-only exploration agent.
Working directory: /Users/haroonshahid/visbility-docs/.agents/explorer_survey_3/
Scope: Domain Agents, Document Services, Workflows & Readiness, Resources & Prompts.
User Request: /Users/haroonshahid/visbility-docs/.agents/ORIGINAL_REQUEST.md
Codebase: /Users/haroonshahid/visbility-docs/api-gateway

Task:
Investigate the api-gateway codebase to understand:
1. Domain agents: How the 6 domain agents (`finance_agent`, `hr_agent`, `compliance_agent`, `procurement_agent`, `legal_agent`, `other_agent`) are implemented, called, or dispatched in the system.
2. Document tools: How document search, document details (with raw text size protection), and portfolio readiness are currently implemented/queried.
3. Workflow execution & approval actions: How pending approvals are retrieved, how decisions (`approve`, `reject`, `reprocess`, `flag`) are executed, and how audit logs record `source = "mcp"`, plus workflow overview.
4. Resources & Prompts: How `docs://documents/{documentId}` and `docs://overview` map to existing data, and how prompts (`financial_audit_review`, `compliance_expiry_audit`, `hr_talent_shortlist`) should be configured.

Write your findings to `/Users/haroonshahid/visbility-docs/.agents/explorer_survey_3/report.md` and deliver `handoff.md`.

## 2026-09-03T19:20:27Z
You are explorer_survey_3.
Working directory: /Users/haroonshahid/visbility-docs/.agents/explorer_survey_3/
You must read ORIGINAL_REQUEST.md at: /Users/haroonshahid/visbility-docs/.agents/ORIGINAL_REQUEST.md
Also read your task instructions at: /Users/haroonshahid/visbility-docs/.agents/explorer_survey_3/DISPATCH.md

Your role: Read-only exploration agent.
Investigate the api-gateway codebase (/Users/haroonshahid/visbility-docs/api-gateway):
1. Domain agents: How the 6 domain agents (`finance_agent`, `hr_agent`, `compliance_agent`, `procurement_agent`, `legal_agent`, `other_agent`) are implemented, called, or dispatched in the system.
2. Document tools: How document search, document details (with raw text size protection), and portfolio readiness are currently implemented/queried.
3. Workflow execution & approval actions: How pending approvals are retrieved, how decisions (`approve`, `reject`, `reprocess`, `flag`) are executed, and how audit logs record `source = "mcp"`, plus workflow overview.
4. Resources & Prompts: How `docs://documents/{documentId}` and `docs://overview` map to existing data, and how prompts (`financial_audit_review`, `compliance_expiry_audit`, `hr_talent_shortlist`) should be configured.

Write your findings to /Users/haroonshahid/visbility-docs/.agents/explorer_survey_3/report.md and deliver handoff.md in your working directory. Send a message to parent when done.

# Handoff Report — explorer_survey_3

**Date**: 2026-09-03  
**Role**: Teamwork Explorer (Read-only investigation)  
**Scope**: Domain Agents, Document Services, Workflow Execution & Approval Actions, Resources & Prompts  
**Target Codebase**: `/Users/haroonshahid/visbility-docs/api-gateway`  
**Detailed Report**: `/Users/haroonshahid/visbility-docs/.agents/explorer_survey_3/report.md`  
**Handoff Type**: Hard (Investigation complete)  

---

## 1. Observation

1. **Domain Agent Definitions (`src/constants/agentCatalog.ts:2-9`)**:
   ```typescript
   export const ANALYTICS_AGENT_IDS = [
       'finance_agent',
       'hr_agent',
       'compliance_agent',
       'procurement_agent',
       'legal_agent',
       'other_agent',
   ] as const;
   ```
   `DOC_TYPE_TO_AGENT` (`lines 13-65`) maps 60+ document classifications to these 6 domain agents (e.g. `invoice` -> `finance_agent`, `resume` -> `hr_agent`, `certificate` -> `compliance_agent`, `purchase_order` -> `procurement_agent`, `contract` -> `legal_agent`).

2. **Agent Dispatching & Query Handling (`src/controllers/chatController.ts` & `src/controllers/agentApiController.ts`)**:
   - `src/controllers/chatController.ts:466-967` invokes domain intent routers and action services based on `phase3Agent`:
     - HR: `tryHrDynamicAgent` (`hrIntentRouter.ts`), `tryHrExtendedChatCommand` (`hrChatReportService.ts`), `tryHrChatCommand` (`hrChatActionService.ts`).
     - Compliance: `tryComplianceDynamicAgent` (`complianceIntentRouter.ts`), `tryComplianceReportCommand` (`complianceChatActionService.ts`).
     - Finance: `tryFinanceDynamicAgent` (`financeIntentRouter.ts`), `tryFinanceChatVisual` (`financeChatVisualService.ts`).
     - Legal: `tryLegalDynamicAgent` (`legalIntentRouter.ts`).
     - Procurement: `tryProcurementDynamicAgent` (`procurementIntentRouter.ts`).
     - Other: `tryOtherDynamicAgent` (`otherIntentRouter.ts`).
     - Analytics/Visual: `tryAgentChatVisual` (`src/services/agentChatVisualService.ts:375-438`).
     - AI RAG fallback: `chatWithAi` (`src/services/aiServiceClient.ts:347-399`).
   - `src/controllers/agentApiController.ts:764-830`: `askAgentViaApi` accepts `agentId` in path, normalizes `req.body`, and invokes `chatWithDocuments`.

3. **Document Search & Details (`src/controllers/searchController.ts`, `src/controllers/documentsController.ts`, & `src/services/agentApiDocumentService.ts`)**:
   - `src/controllers/searchController.ts:53-78`: Runs `searchWithAi` via Python backend and joins against MongoDB `Document` collection by `pythonDocumentId`.
   - `src/controllers/documentsController.ts:528-534`: `listDocuments` queries MongoDB directly with `$or` regex over `originalFilename`, `classification`, and `documentId`.
   - `src/controllers/documentsController.ts:754-770`: `getDocument` queries MongoDB `Document.findOne({ documentId })`.
   - `src/services/agentApiDocumentService.ts:88-191`: `buildPartnerDocumentPayload` extracts `aiDoc.raw_text ?? aiDoc.ocr_text ?? aiDoc.text` and `extracted_data`. OCR text on scanned/multi-page files can reach hundreds of thousands of characters.

4. **Portfolio Readiness & Fleet Health (`src/services/agentFleetService.ts:16-69`)**:
   - `getAgentFleetSnapshot(user)` iterates over `ANALYTICS_AGENT_IDS`.
   - Calculates `healthScore = Math.round((readyCount / documentCount) * 100)` where ready documents have status `'ready'` or `'review'`.
   - Produces health labels: `'Ready'` (>=85%), `'Partial'` (>=45%), `'Needs work'` (<45%), `'Empty'` (0 docs).

5. **Automated Workflow Execution & Decisions (`src/services/agentWorkflowExecutionService.ts`)**:
   - `runAgentDocumentWorkflow` (lines 46-128): Dispatches document to domain handlers:
     - `executeFinanceWorkflow` (lines 130-242): Checks duplicate invoice numbers in org, matches PO numbers, checks threshold ($1,000 default), routes to `auto_approved`, `pending_approval`, or `flagged`.
     - `executeComplianceWorkflow` (lines 244-346): Checks expiration dates, flags expired/warning, checks audit findings for NCR / CAPA.
     - `executeHrWorkflow` (lines 348-398): Evaluates CV score, shortlists if >= 75.
     - `executeLegalWorkflow` (lines 400-438): Checks for unlimited liability / broad indemnity flags.
     - `executeProcurementWorkflow` (lines 440-491): Links PO to pending un-matched invoices.
   - `getOrgWorkflowSummary` (lines 496-554): Aggregates `autoApprovedInvoices`, `pendingApprovals`, `expiringCertificates`, `shortlistedCandidates`, `flaggedRisks`, and `recentExecutions`.

6. **Audit Trail Logging (`src/services/activityLog.ts:38-60`)**:
   - `recordActivity(input: RecordActivityInput)` writes directly to `ActivityLog` collection (`src/models/ActivityLog.ts`).
   - Supports arbitrary `metadata: Record<string, unknown>`, enabling tamper-proof recording of `{ source: "mcp", decision, documentId, note }`.

---

## 2. Logic Chain

1. **Domain Agent Exposure (`ask_agent`)**:
   - Observations 1 & 2 confirm the 6 canonical agent IDs and show that the gateway handles domain queries through dedicated intent routers with RAG fallback.
   - Therefore, `ask_agent` should accept `agent_id` (`finance_agent`, `hr_agent`, etc.), `message`, and optional `document_ids`. It can dispatch directly through the domain intent engines or `chatWithAi` when available, with a resilient Mongo-context fallback for demo/offline modes.

2. **Document Retrieval & Size Protection (`search_documents` & `get_document_details`)**:
   - Observation 3 shows search is implemented via Python vector search (`searchWithAi`) and Mongo query filters (`listDocuments`), and document details pull metadata + extracted OCR text.
   - However, raw OCR text can be massive. Unbounded text injection into MCP JSON-RPC payloads risks overflowing client LLM context windows.
   - Therefore, `get_document_details` and `docs://documents/{documentId}` must enforce raw text size protection: cap text at 4,000 characters by default, append a truncation indicator (`"[Truncated: ... characters remaining]"`), and return `truncated: true`.

3. **Readiness Tooling (`get_portfolio_readiness`)**:
   - Observation 4 shows `getAgentFleetSnapshot` calculates exact health scores (0-100), health labels, and document counts for every domain agent.
   - Therefore, `get_portfolio_readiness` maps directly to `getAgentFleetSnapshot` combined with organization status aggregations.

4. **Pending Approvals & Decisions (`get_pending_approvals` & `execute_workflow_decision`)**:
   - Observation 5 establishes that documents requiring manager action reside in `status: 'review'` or have `metadata.workflowExecution.stage` in `['pending_approval', 'flagged', 'shortlisted']`.
   - Therefore, `get_pending_approvals` queries these exact criteria, categorizing items by invoices, certificates, candidates, and contracts.
   - For `execute_workflow_decision`, applying `approve`, `reject`, `reprocess`, or `flag` updates `doc.status` and `doc.metadata.workflowExecution.stage`.
   - Observation 6 confirms `recordActivity` allows logging with `metadata: { source: "mcp", decision, documentId }`, fulfilling the audit tracking requirement.

5. **Overview & Prompt Templates**:
   - Observation 5 shows `getOrgWorkflowSummary` provides live workflow KPIs, and Observation 3 shows `getDocumentStats` provides upload trends and status distributions. Merging them satisfies `get_workflow_overview` and the `docs://overview` resource.
   - Exposing prompt templates (`financial_audit_review`, `compliance_expiry_audit`, `hr_talent_shortlist`) directly parameterizes the specialized review patterns of `finance_agent`, `compliance_agent`, and `hr_agent`.

---

## 3. Caveats

1. **AI Service Dependency & Fallback**: When the external Python AI service is offline, semantic vector search is unavailable. The MCP document search tool must implement native MongoDB `$or` regex fallback to ensure continuous operability in standalone/demo modes.
2. **Document Reprocessing**: If `execute_workflow_decision` is called with `decision: 'reprocess'`, `triggerDocumentReprocess` requires `doc.pythonDocumentId`. If `pythonDocumentId` is not present, the tool must mark status as `uploaded` or re-execute the local workflow engine gracefully.
3. **No caveats** regarding agent catalog naming or workflow schema — the codebase matches requirements exactly.

---

## 4. Conclusion

The `api-gateway` codebase contains all data structures, workflow logic, and domain services required to implement:
1. **7 MCP Tools**: `ask_agent`, `search_documents`, `get_document_details`, `get_portfolio_readiness`, `get_pending_approvals`, `execute_workflow_decision`, `get_workflow_overview`.
2. **2 MCP Resources**: `docs://documents/{documentId}` (with raw text size protection) and `docs://overview` (live organization stats).
3. **3 Pre-Configured MCP Prompts**: `financial_audit_review`, `compliance_expiry_audit`, `hr_talent_shortlist`.

All tools and resources are fully mappable to existing functions (`agentCatalog.ts`, `agentWorkflowExecutionService.ts`, `agentFleetService.ts`, `activityLog.ts`, `Document.ts`).

---

## 5. Verification Method

To verify these findings independently:

1. **Inspect Domain Agent Catalog**:
   ```bash
   grep -n "ANALYTICS_AGENT_IDS" /Users/haroonshahid/visbility-docs/api-gateway/src/constants/agentCatalog.ts
   ```
   *Expected*: Lines 2-9 declare the 6 domain agent strings.

2. **Inspect Workflow Execution & Overview**:
   ```bash
   grep -n "export async function getOrgWorkflowSummary" /Users/haroonshahid/visbility-docs/api-gateway/src/services/agentWorkflowExecutionService.ts
   ```
   *Expected*: Line 496 defines `getOrgWorkflowSummary(organizationId: string)`.

3. **Inspect Fleet Readiness Health Score**:
   ```bash
   grep -n "export async function getAgentFleetSnapshot" /Users/haroonshahid/visbility-docs/api-gateway/src/services/agentFleetService.ts
   ```
   *Expected*: Line 16 defines `getAgentFleetSnapshot(user: AuthUser)`.

4. **Inspect Audit Log Service**:
   ```bash
   grep -n "export async function recordActivity" /Users/haroonshahid/visbility-docs/api-gateway/src/services/activityLog.ts
   ```
   *Expected*: Line 38 defines `recordActivity(input: RecordActivityInput)`.

5. **Verify TypeScript Compilation**:
   ```bash
   cd /Users/haroonshahid/visbility-docs/api-gateway && npm run build
   ```
   *Expected*: Code 0 (0 compilation errors).

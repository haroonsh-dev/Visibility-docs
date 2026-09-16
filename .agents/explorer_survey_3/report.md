# Comprehensive Investigation Report: Domain Agents, Document Services, Workflows & MCP Readiness

**Agent**: `explorer_survey_3`  
**Date**: 2026-09-03  
**Target Codebase**: `/Users/haroonshahid/visbility-docs/api-gateway`  
**Scope**: Domain Agents, Document Query & Retrieval Tools, Workflow Execution & Approval Actions, Resources & Prompts  

---

## Executive Summary

The `api-gateway` codebase provides a mature, enterprise-grade foundation for Model Context Protocol (MCP) server integration. It already possesses:
1. **A canonical registry of 6 domain agents** (`finance_agent`, `hr_agent`, `compliance_agent`, `procurement_agent`, `legal_agent`, `other_agent`) with document classification mappings, domain-specific intent routers, action services, and visual analytics engines.
2. **Comprehensive document query and retrieval pipelines** combining MongoDB native indexing with Python RAG vector search, complete with entity extraction and OCR parsing.
3. **An automated domain workflow execution engine** (`agentWorkflowExecutionService.ts`) with configurable thresholds, duplicate invoice detection, PO matching, certificate expiry monitoring, candidate scoring, legal clause risk analysis, and organization-wide summary metrics.
4. **Structured activity audit logging** (`activityLog.ts`) with flexible metadata schemas ready to record `source: "mcp"`.
5. **Organizational multi-tenancy** enforced via `organizationId` partitioning across Mongo collections (`Document`, `AgentApiToken`, `Organization`, `ActivityLog`).

This report provides complete evidence chains, exact file paths, line numbers, schema designs, and implementation guidance for the MCP tools, resources, and prompt templates required by the project specification.

---

## 1. Domain Agents Architecture

### 1.1 Canonical Agent Registry & Document Type Mapping

The 6 domain agents are canonically defined in `src/constants/agentCatalog.ts:2-9`:
```typescript
// src/constants/agentCatalog.ts:2-9
export const ANALYTICS_AGENT_IDS = [
    'finance_agent',
    'hr_agent',
    'compliance_agent',
    'procurement_agent',
    'legal_agent',
    'other_agent',
] as const;

export type AnalyticsAgentId = (typeof ANALYTICS_AGENT_IDS)[number];
```

The mapping between document classifications and domain agents is declared in `src/constants/agentCatalog.ts:13-65` (`DOC_TYPE_TO_AGENT`):
| Domain Agent | Target Document Classifications |
| :--- | :--- |
| **`finance_agent`** | `invoice`, `financial_statement`, `expense_report`, `payment_receipt`, `tax_document`, `bank_statement`, `budget`, `finance_report` |
| **`hr_agent`** | `employee_record`, `hr_document`, `offer_letter`, `experience_letter`, `employment_contract`, `leave_application`, `payroll`, `attendance`, `performance_review`, `training_certificate`, `resume`, `transcript`, `hr_report`, `hr_shortlist` |
| **`compliance_agent`** | `sop`, `audit_report`, `quality_report`, `certificate`, `maintenance_report`, `inspection_report`, `safety_manual`, `iso_document`, `compliance_form`, `regulatory_document`, `compliance_report`, `ncr_letter`, `capa_letter`, `certificate_of_compliance` |
| **`procurement_agent`** | `purchase_order`, `po`, `quotation`, `supplier_agreement`, `vendor_list`, `rfq`, `delivery_note`, `procurement_request` |
| **`legal_agent`** | `contract`, `agreement`, `nda`, `service_agreement`, `lease_agreement`, `vendor_contract` |
| **`other_agent`** | `other` |

Helper functions `agentForDocType(classification)` (`line 67`) and `docTypesForAgent(agentId)` (`line 72`) provide bidirectional lookups.

### 1.2 Agent Call & Dispatch Mechanisms

In the existing application, agents are called through two primary pathways:
1. **Interactive Chat & Analytics Pipeline (`src/controllers/chatController.ts:118-1031`)**:
   - Dispatched via `chatWithDocuments(req, res, next)`.
   - The caller specifies `phase3Agent` (e.g. `'finance_agent'`), `message`, and optional `documentIds`.
   - Subsystem routing sequence:
     - **HR Agent**: Handled sequentially by `tryHrDynamicAgent` (`hrIntentRouter.ts`), `tryHrExtendedChatCommand` (`hrChatReportService.ts`), and `tryHrChatCommand` (`hrChatActionService.ts`).
     - **Compliance Agent**: Handled by `tryComplianceDynamicAgent` (`complianceIntentRouter.ts`) and `tryComplianceReportCommand` (`complianceChatActionService.ts`).
     - **Finance Agent**: Handled by `tryFinanceDynamicAgent` (`financeIntentRouter.ts`) and `tryFinanceChatVisual` (`financeChatVisualService.ts`).
     - **Legal Agent**: Handled by `tryLegalDynamicAgent` (`legalIntentRouter.ts`).
     - **Procurement Agent**: Handled by `tryProcurementDynamicAgent` (`procurementIntentRouter.ts`).
     - **Other Agent**: Handled by `tryOtherDynamicAgent` (`otherIntentRouter.ts`).
     - **Dynamic Visualization Engine**: `tryAgentChatVisual` (`src/services/agentChatVisualService.ts:375-438`) dispatches to `runDynamicAnalytics` (`src/services/dynamicAnalyticsEngine.ts`).
     - **RAG AI Fallback**: If intent routers decline, dispatches to `chatWithAi` (`src/services/aiServiceClient.ts:347-399`), which proxies to the Python AI service (`/api/v1/chat` or `/api/v1/chat/all`).

2. **Partner Agent Ask API (`src/controllers/agentApiController.ts:764-830`)**:
   - `askAgentViaApi` exposes public endpoints `/api/v1/agents/:agentId/ask`.
   - Validates agent entitlement via `requireAllowedAgent(req.user, agentId)`.
   - Normalizes input parameters and forwards directly to `chatWithDocuments`.

### 1.3 Proposed MCP Tool: `ask_agent`

The MCP tool `ask_agent` should expose this multi-agent dispatching capability to external MCP clients:
- **Input Schema (`Zod` / JSON Schema)**:
  ```json
  {
    "type": "object",
    "properties": {
      "agent_id": {
        "type": "string",
        "enum": [
          "finance_agent",
          "hr_agent",
          "compliance_agent",
          "procurement_agent",
          "legal_agent",
          "other_agent"
        ],
        "description": "The specific domain agent to query."
      },
      "message": {
        "type": "string",
        "description": "User question, directive, or prompt for the agent."
      },
      "document_ids": {
        "type": "array",
        "items": { "type": "string" },
        "description": "Optional list of document IDs to scope the agent's context."
      },
      "session_id": {
        "type": "string",
        "description": "Optional session identifier for conversation continuity."
      }
    },
    "required": ["agent_id", "message"]
  }
  ```
- **Execution Flow**:
  1. Retrieve active tenant `user` and `organizationId` from `AsyncLocalStorage`.
  2. If `document_ids` are supplied, verify document existence and organization boundary (`buildDocumentFilter(user, { documentId: { $in: document_ids } })`).
  3. Dispatch query through the existing routing pipeline (`tryFinanceDynamicAgent`, `tryHrDynamicAgent`, etc.) or invoke `chatWithAi` when AI backend is active. If offline or in demo mode, query Mongo document context and format structured domain reply.
  4. Return MCP content: `{ content: [{ type: "text", text: responseText }], citations, agent_id }`.

---

## 2. Document Tools Investigation

### 2.1 Search Documents (`search_documents`)

#### Current Implementation
- **AI RAG Vector Search (`src/controllers/searchController.ts:14-99`)**:
  - Validates `query` string and calls `searchWithAi({ organizationId, query, documentType, phase3Agent, status, limit, offset })` (`src/services/aiServiceClient.ts:402-450`).
  - Matches returned `pythonDocumentId` values against MongoDB `Document` collection (`src/controllers/searchController.ts:64-79`) to enrich hits with Node `documentId`, filenames, and metadata.
- **MongoDB Metadata Filter (`src/controllers/documentsController.ts:489-600`)**:
  - `listDocuments` supports regex matching over `originalFilename`, `classification`, and `documentId`:
    ```typescript
    // src/controllers/documentsController.ts:529-533
    if (q) {
        extra.$or = [
            { originalFilename: { $regex: q, $options: 'i' } },
            { classification: { $regex: q, $options: 'i' } },
            { documentId: { $regex: q, $options: 'i' } },
        ];
    }
    ```

#### Resilient Dual-Strategy for MCP
To ensure reliable operation across live RAG and offline/demo environments:
1. **Primary**: If `isAiServiceEnabled()` is true, attempt `searchWithAi`.
2. **Fallback / Native**: If `isAiServiceEnabled()` is false or if the AI backend errors, execute native Mongo query:
   ```typescript
   const filter = {
       organizationId,
       ...(classification ? { classification } : {}),
       ...(agentId ? { 'metadata.phase3Agent': agentId } : {}),
       ...(query ? {
           $or: [
               { originalFilename: { $regex: query, $options: 'i' } },
               { classification: { $regex: query, $options: 'i' } },
               { documentId: { $regex: query, $options: 'i' } },
               { 'metadata.extracted_data.vendor_name': { $regex: query, $options: 'i' } },
               { 'metadata.extracted_data.candidate_name': { $regex: query, $options: 'i' } },
           ]
       } : {})
   };
   const [results, total] = await Promise.all([
       Document.find(filter).sort({ createdAt: -1 }).skip(offset).limit(limit).lean(),
       Document.countDocuments(filter)
   ]);
   ```
- **Tool Schema**:
  ```json
  {
    "type": "object",
    "properties": {
      "query": { "type": "string", "description": "Search keyword, entity name, or phrase." },
      "classification": { "type": "string", "description": "Optional document type filter (e.g. invoice, resume, certificate)." },
      "agent_id": { "type": "string", "description": "Optional domain agent filter (e.g. finance_agent, hr_agent)." },
      "limit": { "type": "number", "default": 20, "description": "Maximum records to return (1-100)." },
      "offset": { "type": "number", "default": 0, "description": "Pagination offset." }
    },
    "required": ["query"]
  }
  ```

### 2.2 Document Details & Raw Text Protection (`get_document_details`)

#### Current Implementation
- `src/controllers/documentsController.ts:754-770`: `getDocument` fetches document by `documentId` and verifies access via `canAccessDocument(req.user, doc)`.
- `src/services/agentApiDocumentService.ts:88-191`: `buildPartnerDocumentPayload` aggregates Mongo document fields, AI processing status, OCR text (`pickOcrText`), extracted entities (`pickExtracted`), CV score, and workflow details.
- Raw text sources:
  - `doc.metadata.extracted_data._raw_text`
  - Python AI service document payload (`aiDoc.raw_text`, `aiDoc.ocr_text`, `aiDoc.text`).

#### Raw Text Size Protection Design
Full OCR or extracted text from large scanned documents, lengthy contracts, or multi-page manuals can exceed 50KB–500KB. Injecting unbounded text into MCP responses exhausts the context window of client LLMs (e.g., Claude or Cursor).
- **Protection Rules**:
  1. Parameter `include_raw_text` defaults to `false`.
  2. If `include_raw_text = true`, enforce a strict character limit `max_raw_text_length` (default: 4,000 characters; maximum: 16,000 characters).
  3. When truncation occurs, append a standard warning:
     `"\n\n[TRUNCATED: Text exceeded max length. Total original characters: ${originalLength}. Use ask_agent to query specific sections.]"`
  4. Include size metadata in the response: `{ rawTextLength, truncated: boolean }`.
- **Tool Schema**:
  ```json
  {
    "type": "object",
    "properties": {
      "document_id": { "type": "string", "description": "The unique document identifier." },
      "include_raw_text": { "type": "boolean", "default": false, "description": "Whether to include extracted raw OCR text." },
      "max_raw_text_length": { "type": "number", "default": 4000, "description": "Maximum character limit for raw text if included." }
    },
    "required": ["document_id"]
  }
  ```

### 2.3 Portfolio Readiness (`get_portfolio_readiness`)

#### Current Implementation
- `src/services/agentFleetService.ts:16-69`: Implements `getAgentFleetSnapshot(user)`:
  - Iterates over all allowed agent IDs (`ANALYTICS_AGENT_IDS`).
  - Queries `Document.countDocuments` for total documents and ready documents (`status in ['ready', 'review']`).
  - Computes `healthScore = Math.round((readyCount / documentCount) * 100)` (or `0` if empty).
  - Assigns `healthLabel`: `'Ready'` (>= 85%), `'Partial'` (>= 45%), `'Needs work'` (< 45%), `'Empty'` (0 docs).
  - Returns timestamp, allowedAgentIds, and per-agent fleet rows.
- Document status distribution in `src/controllers/documentsController.ts:262-350` (`getDocumentStats`) aggregates documents into `ready`, `processing`, and `failed`.

#### MCP Output Structure
`get_portfolio_readiness` will return a complete readiness overview:
1. **Overall Portfolio Health**: Total documents, total ready, overall percentage, and readiness tier.
2. **Per-Agent Breakdown**: `agentId`, `documentCount`, `readyCount`, `healthScore`, `healthLabel`.
3. **Status Breakdown**: Counts for `ready`, `review`, `processing`, `uploaded`, and `failed`.
4. **Charted Metrics**: Pre-formatted data arrays suitable for client visualization.

---

## 3. Workflow Execution & Approval Actions

### 3.1 Domain Workflow Execution Engine

Automated workflow execution is implemented in `src/services/agentWorkflowExecutionService.ts:46-128` (`runAgentDocumentWorkflow`). It operates per domain agent:

| Domain Agent | Workflow Type | Key Automation & Logic | Stage Outputs |
| :--- | :--- | :--- | :--- |
| **`finance_agent`** (`lines 130-242`) | `invoice_approval` / `invoice_verification` | 1. Duplicate check across org (`invoice_number`).<br>2. Purchase Order match (`po_number`).<br>3. Threshold evaluation (default `$1,000` or org settings). | `auto_approved` (within limit & PO matched)<br>`pending_approval` (amount > limit or no PO)<br>`flagged` (duplicate detected) |
| **`compliance_agent`** (`lines 244-346`) | `expiry_tracking` / `certificate_monitoring` | 1. Expiration check against current date.<br>2. Critical warning (<= 30 days default).<br>3. Advance notice (<= 90 days default).<br>4. Audit deficiency scan for NCR / CAPA flags. | `completed` (valid & active)<br>`flagged` (expired, critical <= 30d, warning <= 90d, or audit failures) |
| **`hr_agent`** (`lines 348-398`) | `candidate_screening` | 1. CV Score parsing (`cvScore` / `overall_score`).<br>2. Auto-shortlisting against threshold (default `>= 75`). | `shortlisted` (score >= 75)<br>`completed` (score < 75 or general document) |
| **`legal_agent`** (`lines 400-438`) | `contract_risk_analysis` | Scans text for high-risk clauses (`unlimited liability`, `broad indemnity`). | `completed` (standard terms)<br>`flagged` (risk clauses found) |
| **`procurement_agent`** (`lines 440-491`) | `po_verification` | Matches PO against pending un-matched invoices. | `completed` (auto-matched or indexed) |

### 3.2 Pending Approvals Retrieval (`get_pending_approvals`)

#### Logic & Criteria
A document is "awaiting manager review or action" if:
1. `metadata.workflowExecution.stage === 'pending_approval'` (high-value invoices, unpaired invoices).
2. `metadata.workflowExecution.stage === 'flagged'` (expired/expiring certificates, audit findings, high-risk contracts, duplicate invoices).
3. `metadata.workflowExecution.stage === 'shortlisted'` (top candidates awaiting interview selection).
4. `status === 'review'` (any document flagged for manual human review).

#### Query Implementation
```typescript
const filter: Record<string, unknown> = {
    organizationId,
    $or: [
        { status: 'review' },
        { 'metadata.workflowExecution.stage': { $in: ['pending_approval', 'flagged', 'shortlisted'] } },
    ]
};

if (typeFilter && typeFilter !== 'all') {
    const typeMapping: Record<string, string[]> = {
        invoice: ['invoice', 'financial_statement', 'expense_report', 'payment_receipt'],
        certificate: ['certificate', 'sop', 'audit_report', 'quality_report', 'iso_document'],
        candidate: ['resume', 'cv', 'offer_letter', 'experience_letter'],
        contract: ['contract', 'agreement', 'nda', 'service_agreement'],
    };
    if (typeMapping[typeFilter]) {
        filter.classification = { $in: typeMapping[typeFilter] };
    }
}
```

- **Tool Schema**:
  ```json
  {
    "type": "object",
    "properties": {
      "type": {
        "type": "string",
        "enum": ["all", "invoice", "certificate", "candidate", "contract"],
        "default": "all",
        "description": "Filter by item category."
      },
      "limit": { "type": "number", "default": 50, "description": "Max items to return." },
      "offset": { "type": "number", "default": 0, "description": "Pagination offset." }
    }
  }
  ```

### 3.3 Executing Workflow Decisions (`execute_workflow_decision`)

#### Action Execution & State Transitions
When an MCP agent invokes `execute_workflow_decision`:
1. Find document: `const doc = await Document.findOne({ documentId, organizationId });`
2. Apply decision logic:
   - **`approve`**:
     - `doc.status = 'ready'`
     - `workflowExecution.stage = 'auto_approved'` (or `'approved'`)
     - `workflowExecution.verdict = 'Approved via MCP: ' + (note || 'Manager approval granted')`
     - Append `'approved_via_mcp'` to `workflowExecution.actionsTaken`.
   - **`reject`**:
     - `doc.status = 'failed'` (or maintain status while recording rejected verdict)
     - `workflowExecution.stage = 'failed'`
     - `workflowExecution.verdict = 'Rejected via MCP: ' + (note || 'Document rejected')`
     - Append `'rejected_via_mcp'` to `workflowExecution.actionsTaken`.
   - **`reprocess`**:
     - `doc.status = 'processing'`
     - Call `triggerDocumentReprocess(doc.pythonDocumentId, orgId)` if available (`src/services/aiServiceClient.ts:544-555`).
     - `workflowExecution.stage = 'pending_approval'`
     - `workflowExecution.verdict = 'Reprocess triggered via MCP'`
     - Append `'reprocess_requested_via_mcp'` to `workflowExecution.actionsTaken`.
   - **`flag`**:
     - `doc.status = 'review'`
     - `workflowExecution.stage = 'flagged'`
     - `workflowExecution.verdict = 'Flagged via MCP: ' + (note || 'Action flagged for audit')`
     - Append `'flagged_via_mcp'` to `workflowExecution.actionsTaken`.
3. Persist document changes:
   ```typescript
   doc.markModified('metadata');
   await doc.save();
   ```

#### Audit Log Tracking with `source = "mcp"`
`src/services/activityLog.ts:38-60` implements `recordActivity(input: RecordActivityInput)` which persists directly to the `ActivityLog` collection (`src/models/ActivityLog.ts`).
For every decision, execute:
```typescript
await recordActivity({
    actorUserId: `mcp:${organizationId}`,
    actorRole: 'mcp_agent',
    actorEmail: null,
    actorName: 'MCP Agent',
    organizationId,
    action: `workflow.${decision}`,
    category: 'document',
    resourceType: 'document',
    resourceId: doc.documentId,
    outcome: 'success',
    message: `MCP executed ${decision} on document ${doc.documentId} (${doc.originalFilename}): ${note || 'No note provided'}`,
    metadata: {
        source: 'mcp',
        decision,
        documentId: doc.documentId,
        filename: doc.originalFilename,
        note: note || null,
        previousStage,
        newStage: doc.metadata?.workflowExecution?.stage,
        executedAt: new Date().toISOString(),
    },
});
```
This guarantees an immutable, tamper-proof record in `ActivityLog` with `metadata.source === 'mcp'`.

- **Tool Schema**:
  ```json
  {
    "type": "object",
    "properties": {
      "document_id": { "type": "string", "description": "Document ID on which to execute the decision." },
      "decision": {
        "type": "string",
        "enum": ["approve", "reject", "reprocess", "flag"],
        "description": "The decision to apply."
      },
      "note": { "type": "string", "description": "Optional justification or comments recorded in the audit log." }
    },
    "required": ["document_id", "decision"]
  }
  ```

### 3.4 Workflow Overview (`get_workflow_overview`)

#### Implementation
Directly invokes `getOrgWorkflowSummary(organizationId)` (`src/services/agentWorkflowExecutionService.ts:496-554`).
Returns:
- `totalExecuted`: total documents processed by workflows.
- `autoApprovedInvoices`: count of invoices auto-approved.
- `pendingApprovals`: count of items awaiting review.
- `expiringCertificates`: count of flagged compliance documents.
- `shortlistedCandidates`: count of auto-shortlisted candidates.
- `flaggedRisks`: count of flagged legal and financial risks.
- `recentExecutions`: array of the 15 most recent workflow execution records (`documentId`, `filename`, `agentId`, `workflowType`, `stage`, `verdict`, `executedAt`).

---

## 4. Resources & Prompts Specification

### 4.1 MCP Resources

#### 1. `docs://documents/{documentId}`
- **Name**: `Document Payload`
- **MIME Type**: `application/json`
- **Description**: Reads the complete document payload into client context, including metadata, classifications, extracted entities, processing status, workflow execution status, and size-protected OCR text.
- **Data Mapping**:
  - Mongo Document: `Document.findOne({ documentId, organizationId })`.
  - Extracted Data: `doc.metadata?.extracted_data` or `aiServiceClient.getAiDocument`.
  - Workflow State: `doc.metadata?.workflowExecution`.
  - OCR Text: Truncated to 4,000 characters if longer, appending standard truncation notice.

#### 2. `docs://overview`
- **Name**: `Organization Live Overview`
- **MIME Type**: `application/json`
- **Description**: Returns a real-time aggregate of organization health, document throughput, agent fleet readiness, and workflow metrics.
- **Data Mapping**:
  - Merges `getDocumentStats` (`Document.aggregate` over org: total, processed, processing, failed), `getOrgWorkflowSummary(organizationId)`, and `getAgentFleetSnapshot(user)`.

### 4.2 Pre-Configured MCP Prompts

The MCP protocol specifies that prompts can be listed and retrieved with input arguments. Three prompts are required:

#### 1. `financial_audit_review`
- **Description**: "Audit an invoice or financial statement against approval thresholds, duplicate risks, and PO matching rules."
- **Arguments**:
  - `document_id` (optional, string): Document ID to audit.
  - `spending_threshold` (optional, string): Custom USD threshold (default $1,000).
- **Template Content**:
  ```text
  You are an expert Financial Audit Agent reviewing financial records for compliance.
  Analyze the document payload for documentId: {{document_id}}.
  Review against the spending threshold of {{spending_threshold}}.
  Check:
  1. Extracted invoice number, vendor name, invoice date, currency, and total amount.
  2. Purchase Order (PO) matching status and validity.
  3. Potential duplicate invoice indicators across the organization.
  4. Line item breakdown and tax accuracy.
  Formulate a clear audit verdict: recommend APPROVE, REJECT, or FLAG with detailed rationale.
  ```

#### 2. `compliance_expiry_audit`
- **Description**: "Audit organization compliance certificates and SOPs for upcoming expirations, NCRs, and renewal timelines."
- **Arguments**:
  - `warning_days` (optional, string): Renewal warning window in days (default: "90").
  - `standard` (optional, string): Filter by compliance standard (e.g., ISO 9001, OSHA, HIPAA).
- **Template Content**:
  ```text
  You are an expert Corporate Compliance & Quality Assurance Auditor.
  Audit the organization's compliance documentation with a warning horizon of {{warning_days}} days (filter: {{standard}}).
  Analyze:
  1. All certificates that are expired or expiring within the warning threshold.
  2. Audit findings with major non-conformances (NCRs) requiring Corrective Action (CAPA).
  3. Missing mandatory certifications or safety manuals.
  Deliver an actionable compliance audit report prioritizing critical renewal deadlines and risk mitigations.
  ```

#### 3. `hr_talent_shortlist`
- **Description**: "Screen and rank talent candidates from resumes and CVs based on match scores and competencies."
- **Arguments**:
  - `min_score` (optional, string): Minimum candidate score out of 100 (default: "75").
  - `job_role` (optional, string): Target role or department (e.g. Senior Software Engineer, Operations Lead).
- **Template Content**:
  ```text
  You are a Senior Technical Recruiter and HR Talent Specialist.
  Review candidate profiles in the talent pool for the position of {{job_role}} with a minimum score threshold of {{min_score}}/100.
  Evaluate:
  1. Top-ranked candidates by CV score and key qualification matches.
  2. Candidate technical competencies, relevant domain experience, and strengths.
  3. Any missing requirements or red flags.
  Provide a ranked shortlist recommendation with concise evaluation summaries for hiring managers.
  ```

---

## 5. Synthesis with Peer Surveys & Implementation Architecture

### 5.1 Consensus across Surveys
| Subject | Explorer Survey 1 (Core & Transport) | Explorer Survey 2 (Auth & Tenancy) | Explorer Survey 3 (Agents & Workflows) |
| :--- | :--- | :--- | :--- |
| **Dependencies** | Requires `@modelcontextprotocol/sdk` and `zod` | Confirms missing packages | Confirms `package.json` lacks SDK |
| **Transports** | Stdio CLI (`src/mcp/stdio.ts`) + SSE router (`src/mcp/sse.ts`) | Emphasizes tenant isolation per transport | Validates tool and prompt compatibility |
| **Authentication** | Shared auth module validating tokens | `AgentApiToken` primary, `Organization` fallback | Scopes all tools to active tenant context |
| **Stdio Safety** | Stdio must redirect `console.log` to `stderr` | Database connection in stdio must be clean | Ensures JSON-RPC channel integrity |
| **Tenant Context** | Context propagation needed | `AsyncLocalStorage` in `src/mcp/context.ts` | Tools query `getMcpContext()` for DB filters |
| **Audit Tracking** | Notes tool audit proxying | Verifies `ActivityLog` schema | Implements `recordActivity` with `source="mcp"` |

### 5.2 Implementation Module Structure
```
api-gateway/src/mcp/
├── context.ts       # AsyncLocalStorage tenant context (organizationId, user, source)
├── auth.ts          # Token validation (AgentApiToken & Organization)
├── tools/
│   ├── index.ts     # Tool registry & dispatcher
│   ├── agents.ts    # ask_agent implementation
│   ├── documents.ts # search_documents, get_document_details, get_portfolio_readiness
│   └── workflows.ts # get_pending_approvals, execute_workflow_decision, get_workflow_overview
├── resources/
│   ├── index.ts     # Resource registry & resolver
│   ├── document.ts  # docs://documents/{documentId}
│   └── overview.ts  # docs://overview
├── prompts/
│   ├── index.ts     # Prompt registry & handlers
│   └── templates.ts # financial_audit_review, compliance_expiry_audit, hr_talent_shortlist
├── server.ts        # McpServer instantiation & registration
├── stdio.ts         # Standalone CLI entry point (stdout reserved for JSON-RPC)
└── sse.ts           # Express router mounted at /api/mcp
```

### 5.3 Automated Test Suite (`src/scripts/testMcpServer.ts`)
Following the pattern of `src/scripts/testAgentWorkflowExecution.ts`, the test suite will run via `npx tsx --tsconfig tsconfig.json src/scripts/testMcpServer.ts` and validate:
1. Discovery: `tools/list`, `resources/list`, and `prompts/list` return valid schemas.
2. Tool Execution: `tools/call` succeeds for all 7 tools (`ask_agent`, `search_documents`, `get_document_details`, `get_portfolio_readiness`, `get_pending_approvals`, `execute_workflow_decision`, `get_workflow_overview`).
3. Resource Resolution: `resources/read` for `docs://overview` and `docs://documents/{id}` returns structured content.
4. Prompt Retrieval: `prompts/get` for all 3 prompt templates returns structured messages.
5. Error Handling & Tenant Isolation: Unauthorized tokens, missing parameters, and cross-tenant queries are rejected with appropriate error codes.

---
*Report prepared and delivered by explorer_survey_3.*

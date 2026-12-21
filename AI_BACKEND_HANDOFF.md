# AI Backend Handoff Spec (Action-Agent Support)

Per `TASK_OWNERSHIP.md`, all work below lives in `ai-backend/` and is owned by the model/AI engineer. Everything in `api-gateway/` and `frontend/` is already built and works gracefully without these endpoints — shipping them unlocks higher precision and deeper trust for autonomous workflows.

---

## 1. Per-Field Extraction Confidence & Bounding Boxes

**Why:** Powers the `minConfidence` threshold inside **Autonomy Rules** (`/admin/governance`) so high-confidence invoices auto-draft while low-confidence or blurry scans escalate to human review with exact page highlights.

**Target output addition** on extracted document payloads (`metadata.extracted_data` / extraction response):

```json
{
  "field_confidence": {
    "vendor_name": 0.98,
    "invoice_number": 0.99,
    "total_amount": 0.94,
    "po_number": 0.61
  },
  "overall_confidence": 0.93,
  "field_boxes": {
    "total_amount": { "page": 1, "x": 0.68, "y": 0.81, "w": 0.22, "h": 0.04 }
  }
}
```

- All confidence scores normalized to `[0.0, 1.0]`.
- All box coordinates normalized to `[0.0, 1.0]` relative to page width/height (`page` 1-indexed).
- If a field is missing or OCR fails on it, omit the key or set confidence `< 0.5`.

---

## 2. Deterministic 3-Way Match Endpoint (`POST /api/v1/validate/match`)

**Why:** Moves invoice vs PO vs goods receipt math out of LLM prompting into deterministic Python verification before `erp.create_draft_bill` or `erp.post_vendor_bill` executes.

**Request:**
```json
{
  "organization_id": "org_...",
  "invoice": {
    "vendor_name": "Acme Corp",
    "invoice_number": "INV-2026-101",
    "currency": "USD",
    "subtotal": 1000.0,
    "tax": 80.0,
    "total": 1080.0,
    "po_number": "PO-0042",
    "line_items": [
      { "description": "Cotton Yarn", "quantity": 10, "unit_price": 100.0, "amount": 1000.0 }
    ]
  },
  "purchase_order": {
    "po_number": "PO-0042",
    "vendor_name": "Acme Corp",
    "currency": "USD",
    "total": 1080.0,
    "line_items": [
      { "description": "Cotton Yarn", "quantity": 10, "unit_price": 100.0, "amount": 1000.0 }
    ]
  },
  "goods_receipt": null,
  "tolerances": {
    "amount_percent": 1.0,
    "amount_abs": 5.0,
    "quantity_percent": 0.0
  }
}
```

**Response:**
```json
{
  "matched": true,
  "status": "matched",
  "discrepancies": [],
  "math_check": {
    "line_sum_matches_subtotal": true,
    "subtotal_plus_tax_matches_total": true
  },
  "summary": "2-way match passed within tolerance (0 discrepancies)."
}
```

- Auth: require `X-Internal-Service-Key` matching `INTERNAL_SERVICE_KEY` (same as other internal routes).
- `status`: `"matched" | "tolerance_warning" | "mismatch" | "missing_po"`.
- Return each discrepancy as `{ "field": string, "invoice_value": any, "reference_value": any, "severity": "info" | "warning" | "critical", "message": string }`.

---

## 3. Native Tool Calling in `groq_service.py` (Optional)

**Why:** `api-gateway` already runs multi-provider native tool calling directly (Gemini, OpenAI, Anthropic, Groq using `openai/gpt-oss-120b` / `qwen/qwen3.8-27b`). Note that Groq retired `llama-3.3-70b-versatile` and `llama-3.1-8b-instant`.

**Checklist for `ai-backend`:**
- Replace any default reference to `llama-3.3-70b-versatile` / `llama-3.1-8b-instant` with `openai/gpt-oss-120b` or `qwen/qwen3.8-27b`.
- Optionally add a `tools` / `tool_choice` passthrough on `groq_service.py` if Python-side endpoints ever need tool-calling directly.

---

## 4. `marketing_agent` Classification Support

**Why:** `api-gateway` and `frontend` now include `marketing_agent` (HubSpot CRM, Notion briefs, approval-gated campaign email dispatch, and starter automations). To auto-route uploaded marketing PDFs/DOCX files during OCR classification:

- Add `marketing_agent` to `AGENT_CATALOG` in `ai-backend/app/services/agent_registry.py`.
- Map these document types to `marketing_agent` in `DOCUMENT_TO_PHASE3_AGENT`:
  `campaign_brief`, `brand_guideline`, `ad_report`, `press_release`, `content_calendar`, `marketing_report`.

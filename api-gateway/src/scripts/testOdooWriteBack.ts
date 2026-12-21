/**
 * Tests for Step 6 — Real Odoo ERP Write-Back Adapter & Action-Agent Integration.
 * Spins up an in-process Odoo JSON-RPC HTTP server implementing:
 *   common.version, common.authenticate, object.execute_kw
 *   for res.partner, purchase.order, purchase.order.line, account.move.
 *
 * Run: npx tsx --tsconfig tsconfig.json src/scripts/testOdooWriteBack.ts
 */
import 'dotenv/config';
import assert from 'assert';
import http from 'http';
import mongoose from 'mongoose';
import IntegrationConnection from '../models/IntegrationConnection';
import ApiKey from '../models/ApiKey';
import AgentRun from '../models/AgentRun';
import PendingApproval from '../models/PendingApproval';
import IdempotencyLedger from '../models/IdempotencyLedger';
import ActivityLog from '../models/ActivityLog';
import {
    createOdooDraftVendorBill,
    createOdooPurchaseOrder,
    getOdooPaymentStatus,
    lookupOdooPurchaseOrder,
    lookupOdooVendor,
    postOdooVendorBill,
    validateOdooBaseUrl,
} from '../services/odooWriteBackService';
import { getToolsForAgent } from '../agentRuntime/toolRegistry';
import { approveAndResumeRun, runAgentLoop } from '../agentRuntime/runtime';

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
    try {
        await fn();
        passed += 1;
        console.log(`✓ ${name}`);
    } catch (e: unknown) {
        const msg = e instanceof Error ? `${e.message}\n${e.stack || ''}` : String(e);
        console.error(`✗ ${name}: ${msg}`);
        process.exitCode = 1;
    }
}

function startFixtureOdooServer(creds: { db: string; user: string; apiKey: string }) {
    const vendors = [
        { id: 10, name: 'Acme Textiles Ltd', vat: 'PK-12345', email: 'ap@acmetextiles.example', ref: 'V-ACME', supplier_rank: 2, active: true },
        { id: 20, name: 'Other Supplier Co', vat: 'PK-99999', email: 'billing@other.example', ref: 'V-OTHER', supplier_rank: 1, active: true },
    ];
    const poLines = [
        { id: 101, name: 'Cotton Yarn 20kg', product_id: [501, 'Cotton Yarn'], product_qty: 10, qty_received: 10, qty_invoiced: 0, price_unit: 100, price_subtotal: 1000 },
    ];
    const pos: Array<Record<string, unknown>> = [
        { id: 50, name: 'P00050', partner_id: [10, 'Acme Textiles Ltd'], state: 'purchase', date_order: '2026-12-01', amount_untaxed: 1000, amount_tax: 0, amount_total: 1000, invoice_status: 'to invoice', order_line: [101] },
    ];
    const bills: Array<Record<string, unknown>> = [];
    let nextBillId = 700;
    let nextPoId = 60;
    let postCalls = 0;

    const server = http.createServer((req, res) => {
        if (req.url !== '/jsonrpc') {
            res.writeHead(404).end();
            return;
        }
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
            const payload = JSON.parse(raw || '{}');
            const { service, method, args = [] } = payload.params || {};
            const reply = (result: unknown) => {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id ?? 1, result }));
            };

            if (service === 'common' && method === 'version') {
                return reply({ server_version: '18.0' });
            }
            if (service === 'common' && method === 'authenticate') {
                const [db, user, key] = args;
                return reply(db === creds.db && user === creds.user && key === creds.apiKey ? 2 : false);
            }
            if (service === 'object' && method === 'execute_kw') {
                const [db, uid, key, model, op, opArgs = []] = args;
                if (db !== creds.db || uid !== 2 || key !== creds.apiKey) {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, error: { message: 'Access Denied' } }));
                    return;
                }

                if (model === 'res.partner' && op === 'search_read') {
                    const domain = opArgs[0] || [];
                    let rows = [...vendors];
                    for (const cond of domain) {
                        if (!Array.isArray(cond)) continue;
                        const [field, cmp, val] = cond;
                        if (field === 'id' && cmp === '=') rows = rows.filter((r) => r.id === val);
                        if (field === 'vat' && cmp === 'ilike') rows = rows.filter((r) => r.vat.toLowerCase().includes(String(val).toLowerCase()));
                        if (field === 'name' && cmp === 'ilike') rows = rows.filter((r) => r.name.toLowerCase().includes(String(val).toLowerCase()));
                    }
                    return reply(rows);
                }

                if (model === 'purchase.order' && op === 'search_read') {
                    const domain = opArgs[0] || [];
                    let rows = [...pos];
                    for (const cond of domain) {
                        if (!Array.isArray(cond)) continue;
                        const [field, cmp, val] = cond;
                        if (field === 'id' && cmp === '=') rows = rows.filter((r) => r.id === val);
                        if (field === 'name' && cmp === '=') rows = rows.filter((r) => r.name === val);
                        if (field === 'name' && cmp === 'ilike') rows = rows.filter((r) => String(r.name).toLowerCase().includes(String(val).toLowerCase()));
                        if (field === 'partner_id' && cmp === '=') rows = rows.filter((r) => (r.partner_id as any)[0] === val);
                    }
                    return reply(rows);
                }

                if (model === 'purchase.order.line' && op === 'search_read') {
                    return reply(poLines);
                }

                if (model === 'purchase.order' && op === 'create') {
                    const vals = opArgs[0] || {};
                    const id = nextPoId++;
                    const vendor = vendors.find((v) => v.id === vals.partner_id);
                    const total = (vals.order_line || []).reduce(
                        (s: number, tuple: any[]) => s + Number(tuple[2]?.product_qty || 0) * Number(tuple[2]?.price_unit || 0),
                        0
                    );
                    pos.push({
                        id,
                        name: `P000${id}`,
                        partner_id: [vals.partner_id, vendor?.name || ''],
                        state: 'draft',
                        amount_total: total,
                        order_line: [],
                    });
                    return reply(id);
                }

                if (model === 'account.move' && op === 'search_read') {
                    const domain = opArgs[0] || [];
                    let rows = [...bills];
                    for (const cond of domain) {
                        if (!Array.isArray(cond)) continue;
                        const [field, cmp, val] = cond;
                        if (field === 'id' && cmp === '=') rows = rows.filter((r) => r.id === val);
                        if (field === 'partner_id' && cmp === '=') rows = rows.filter((r) => (r.partner_id as any)[0] === val);
                        if (field === 'ref' && cmp === '=') rows = rows.filter((r) => r.ref === val);
                        if (field === 'state' && cmp === '!=') rows = rows.filter((r) => r.state !== val);
                    }
                    return reply(rows);
                }

                if (model === 'account.move' && op === 'create') {
                    const vals = opArgs[0] || {};
                    const id = nextBillId++;
                    const vendor = vendors.find((v) => v.id === vals.partner_id);
                    const total = (vals.invoice_line_ids || []).reduce(
                        (s: number, tuple: any[]) => s + Number(tuple[2]?.quantity || 0) * Number(tuple[2]?.price_unit || 0),
                        0
                    );
                    bills.push({
                        id,
                        name: '/',
                        ref: vals.ref,
                        move_type: vals.move_type,
                        partner_id: [vals.partner_id, vendor?.name || ''],
                        state: 'draft',
                        payment_state: 'not_paid',
                        amount_total: total,
                        amount_residual: total,
                        invoice_date_due: vals.invoice_date_due || null,
                    });
                    return reply(id);
                }

                if (model === 'account.move' && op === 'action_post') {
                    postCalls += 1;
                    const id = opArgs[0]?.[0];
                    const bill = bills.find((b) => b.id === id);
                    if (bill) {
                        bill.state = 'posted';
                        bill.name = `BILL/2026/${id}`;
                    }
                    return reply(true);
                }
            }
            reply(false);
        });
    });

    return {
        start: () =>
            new Promise<number>((resolve) =>
                server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port))
            ),
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
        getPostCalls: () => postCalls,
    };
}

async function main() {
    console.log('=== Step 6 Odoo ERP Write-Back Tests ===\n');
    const creds = { db: 'demo_erp', user: 'bot@acme.example', apiKey: 'odoo_secret_key_123' };
    const odoo = startFixtureOdooServer(creds);
    const port = await odoo.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const conn = {
        config: { baseUrl, database: creds.db, username: creds.user },
        secrets: { apiKey: creds.apiKey },
    };

    try {
        await check('validateOdooBaseUrl blocks SSRF metadata/private hosts and non-HTTPS remote URLs', () => {
            assert.doesNotThrow(() => validateOdooBaseUrl('https://erp.company.com'));
            assert.doesNotThrow(() => validateOdooBaseUrl(baseUrl));
            assert.throws(() => validateOdooBaseUrl('http://169.254.169.254/latest/meta-data/'));
            assert.throws(() => validateOdooBaseUrl('http://10.0.0.8:8069'));
            assert.throws(() => validateOdooBaseUrl('http://public-odoo.example.com'));
        });

        await check('ERP tools are scoped to finance_agent and procurement_agent only', () => {
            const finance = new Set(getToolsForAgent('finance_agent').map((t) => t.name));
            const proc = new Set(getToolsForAgent('procurement_agent').map((t) => t.name));
            const hr = new Set(getToolsForAgent('hr_agent').map((t) => t.name));
            for (const name of [
                'erp.lookup_vendor',
                'erp.lookup_po',
                'erp.get_payment_status',
                'erp.create_draft_bill',
                'erp.create_purchase_order',
                'erp.post_vendor_bill',
            ]) {
                assert.ok(finance.has(name), `finance_agent missing ${name}`);
                assert.ok(proc.has(name), `procurement_agent missing ${name}`);
                assert.ok(!hr.has(name), `hr_agent must not expose ${name}`);
            }
        });

        await check('Odoo vendor lookup, PO line lookup, and draft bill pre-write validations', async () => {
            const vendors = await lookupOdooVendor(conn, { query: 'Acme' });
            assert.strictEqual(vendors.length, 1);
            assert.strictEqual(vendors[0].id, 10);

            const pos = await lookupOdooPurchaseOrder(conn, { poNumber: 'P00050' });
            assert.strictEqual(pos.length, 1);
            assert.strictEqual(pos[0].lines.length, 1);
            assert.strictEqual(pos[0].lines[0].qtyOrdered, 10);

            // Unknown vendor blocked
            await assert.rejects(
                () =>
                    createOdooDraftVendorBill(conn, {
                        vendorId: 999,
                        invoiceNumber: 'INV-BAD-V',
                        lines: [{ name: 'Yarn', quantity: 1, priceUnit: 500 }],
                    }),
                /not found/
            );

            // PO vendor mismatch blocked
            await assert.rejects(
                () =>
                    createOdooDraftVendorBill(conn, {
                        vendorId: 20,
                        invoiceNumber: 'INV-MISMATCH',
                        poNumber: 'P00050',
                        lines: [{ name: 'Yarn', quantity: 10, priceUnit: 100 }],
                    }),
                /belongs to vendor ID 10/
            );

            // Valid draft bill with >2% PO variance emits warning
            const draft = await createOdooDraftVendorBill(conn, {
                vendorId: 10,
                invoiceNumber: 'INV-2026-001',
                poNumber: 'P00050',
                lines: [{ name: 'Cotton Yarn', quantity: 10, priceUnit: 110 }],
            });
            assert.strictEqual(draft.state, 'draft');
            assert.strictEqual(draft.amountTotal, 1100);
            assert.strictEqual(draft.warnings.length, 1, 'should emit PO variance warning');

            // Duplicate invoice blocked
            await assert.rejects(
                () =>
                    createOdooDraftVendorBill(conn, {
                        vendorId: 10,
                        invoiceNumber: 'INV-2026-001',
                        lines: [{ name: 'Cotton Yarn', quantity: 10, priceUnit: 110 }],
                    }),
                /Duplicate invoice blocked/
            );

            // Post bill succeeds once and blocks double-post
            const posted = await postOdooVendorBill(conn, { billId: draft.billId });
            assert.strictEqual(posted.state, 'posted');
            assert.strictEqual(posted.name, `BILL/2026/${draft.billId}`);
            await assert.rejects(() => postOdooVendorBill(conn, { billId: draft.billId }), /already posted/);

            // Payment status read + PO create
            const status = await getOdooPaymentStatus(conn, { invoiceNumber: 'INV-2026-001' });
            assert.strictEqual(status[0].state, 'posted');
            assert.strictEqual(status[0].amountResidual, 1100);

            const poCreated = await createOdooPurchaseOrder(conn, {
                vendorId: 10,
                origin: 'RFQ-2026-09',
                lines: [{ productId: 501, name: 'Cotton Yarn', quantity: 5, priceUnit: 100 }],
            });
            assert.strictEqual(poCreated.state, 'draft');
            assert.strictEqual(poCreated.amountTotal, 500);
        });

        await check('Full Agent Runtime + MongoDB E2E: T1 lookup → T2 draft bill → T3 approval gate → post once', async () => {
            const uri = process.env.MONGO_URI || process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/visibility_docs_ai';
            await mongoose.connect(uri);
            const orgId = `org_odoo_e2e_${Date.now()}`;
            let turn = 0;

            const llmHttp = http.createServer((req, res) => {
                req.on('data', () => {});
                req.on('end', () => {
                    turn += 1;
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    if (turn === 1) {
                        res.end(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'erp.lookup_vendor', arguments: JSON.stringify({ query: 'Acme' }) } }] } }] }));
                    } else if (turn === 2) {
                        res.end(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'erp.create_draft_bill', arguments: JSON.stringify({ vendorId: 10, invoiceNumber: 'INV-E2E-88', poNumber: 'P00050', lines: [{ name: 'Yarn', quantity: 10, priceUnit: 100 }] }) } }] } }] }));
                    } else if (turn === 3) {
                        res.end(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [{ id: 'c3', type: 'function', function: { name: 'erp.post_vendor_bill', arguments: JSON.stringify({ billId: 701 }) } }] } }] }));
                    } else {
                        res.end(JSON.stringify({ choices: [{ message: { content: 'Vendor bill INV-E2E-88 drafted and posted in Odoo.' } }] }));
                    }
                });
            });
            const llmPort = await new Promise<number>((resolve) =>
                llmHttp.listen(0, '127.0.0.1', () => resolve((llmHttp.address() as { port: number }).port))
            );

            try {
                await ApiKey.create({
                    keyId: `key_odoo_${Date.now()}`,
                    organizationId: orgId,
                    provider: 'custom',
                    apiKey: 'mock-key',
                    label: 'Odoo Test LLM',
                    aiModel: 'mock-model',
                    baseUrl: `http://127.0.0.1:${llmPort}/v1`,
                    isActive: true,
                    isPrimary: true,
                    createdBy: 'usr_odoo',
                });
                await IntegrationConnection.create({
                    connectionId: `int_odoo_${Date.now()}`,
                    organizationId: orgId,
                    providerId: 'odoo',
                    label: 'Odoo Production',
                    config: conn.config,
                    secrets: conn.secrets,
                    ingestApiKey: `vdint_test_${Date.now()}`,
                    isActive: true,
                    direction: 'both',
                    createdBy: 'usr_odoo',
                });

                const postsBefore = odoo.getPostCalls();
                const user = { userId: 'usr_odoo', role: 'superAdmin', organizationId: orgId, permissions: {} } as any;
                const run1 = await runAgentLoop({
                    user,
                    agentId: 'finance_agent',
                    message: 'Match INV-E2E-88 against P00050, create draft bill, and post to Odoo',
                });
                assert.strictEqual(run1.status, 'awaiting_approval');
                assert.strictEqual(odoo.getPostCalls(), postsBefore, 'action_post MUST NOT fire before approval');
                assert.strictEqual(run1.pendingApprovals[0].toolName, 'erp.post_vendor_bill');

                const resumed = await approveAndResumeRun({
                    user,
                    approvalId: run1.pendingApprovals[0].approvalId,
                    notes: 'Approved by CFO',
                });
                assert.strictEqual(resumed.approval.status, 'executed');
                assert.strictEqual(odoo.getPostCalls(), postsBefore + 1, 'action_post MUST fire exactly once');
                assert.strictEqual(resumed.run?.status, 'completed');

                const ledgerCount = await IdempotencyLedger.countDocuments({ organizationId: orgId });
                assert.strictEqual(ledgerCount, 2, 'T2 draft + T3 post should both record idempotency entries');
            } finally {
                await IntegrationConnection.deleteMany({ organizationId: orgId });
                await ApiKey.deleteMany({ organizationId: orgId });
                await AgentRun.deleteMany({ organizationId: orgId });
                await PendingApproval.deleteMany({ organizationId: orgId });
                await IdempotencyLedger.deleteMany({ organizationId: orgId });
                await ActivityLog.deleteMany({ organizationId: orgId });
                await new Promise<void>((r) => llmHttp.close(() => r()));
                await mongoose.disconnect();
            }
        });
    } finally {
        await odoo.close();
    }

    console.log(`\nPassed ${passed} test(s).`);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});

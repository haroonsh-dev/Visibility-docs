/**
 * Tests for Step 11 — Connector Depth:
 *   1. Multi-ERP write-back (QuickBooks Online, Xero, Dynamics 365, SAP)
 *   2. DocuSign & PandaDoc e-sign dispatch (always Tier-3 gated)
 *   3. Real OOXML DOCX Track Changes redline export (verified valid ZIP + <w:del>/<w:ins>)
 *   4. Inbound email attachment watcher (MIME extraction, filters, dedup, live MongoDB ingest)
 *   5. Reversible Tier-2 Undo / Compensation (workflow.approve, renewal reminders, DOCX cleanup, 409 double-undo)
 *
 * Run: npx tsx --tsconfig tsconfig.json src/scripts/testStep11ConnectorDepth.ts
 */
import 'dotenv/config';
import assert from 'assert';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import mongoose from 'mongoose';
import DocumentModel from '../models/Document';
import AgentTrigger from '../models/AgentTrigger';
import AgentRun from '../models/AgentRun';
import UndoAction from '../models/UndoAction';
import User from '../models/User';
import ApiKey from '../models/ApiKey';
import ActivityLog from '../models/ActivityLog';
import IntegrationConnection from '../models/IntegrationConnection';
import IdempotencyLedger from '../models/IdempotencyLedger';
import PendingApproval from '../models/PendingApproval';
import {
    erpCreateDraftBill,
    erpCreatePurchaseOrder,
    erpGetPaymentStatus,
    erpLookupPurchaseOrder,
    erpLookupVendor,
    erpPostVendorBill,
    erpVoidDraftObject,
} from '../services/erpWriteBackAdapters';
import { sendDocumentForEsignature } from '../services/esignService';
import { saveRedlineDocxFile } from '../services/docxRedlineService';
import {
    extractMimeAttachments,
    ingestInboundAttachmentsForTrigger,
    isAllowedAttachment,
    matchesInboundEmailFilters,
    sanitizeAttachmentFilename,
} from '../services/inboundEmailWatcherService';
import { executeUndoAction, recordUndoSnapshot } from '../services/undoCompensationService';
import { createContractRenewalReminders } from '../services/legalActionService';
import { getTool } from '../agentRuntime/toolRegistry';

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

function startMockServer(handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void) {
    return new Promise<{ server: http.Server; url: string }>((resolve) => {
        const server = http.createServer((req, res) => {
            const chunks: Buffer[] = [];
            req.on('data', (c) => chunks.push(c));
            req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res));
        });
        server.listen(0, '127.0.0.1', () => {
            const { port } = server.address() as { port: number };
            resolve({ server, url: `http://127.0.0.1:${port}` });
        });
    });
}

async function main() {
    console.log('=== Step 11 Connector Depth Tests ===\n');

    await check('Multi-ERP write-back: QuickBooks, Xero, Dynamics 365 & SAP + duplicate guards & void', async () => {
        const seenBills = new Set<string>();
        const mock = await startMockServer((req, rawBody, res) => {
            const url = req.url || '';
            const method = req.method || 'GET';
            res.setHeader('Content-Type', 'application/json');

            // QuickBooks Online
            if (url.includes('/v3/company/REALM1/query')) {
                const decoded = new URL(url, 'http://127.0.0.1').searchParams.get('query') || '';
                if (decoded.includes('FROM Vendor')) {
                    res.end(JSON.stringify({ QueryResponse: { Vendor: [{ Id: 'v1', DisplayName: 'Acme Cotton', PrimaryEmailAddr: { Address: 'ap@acme.test' } }] } }));
                } else if (decoded.includes('FROM PurchaseOrder')) {
                    res.end(JSON.stringify({ QueryResponse: { PurchaseOrder: [{ Id: 'p1', DocNumber: 'PO-1', VendorRef: { value: 'v1', name: 'Acme Cotton' }, POStatus: 'Open', TotalAmt: 500, Line: [] }] } }));
                } else if (decoded.includes('FROM Bill') && decoded.includes('INV-DUP')) {
                    res.end(JSON.stringify({ QueryResponse: { Bill: seenBills.has('qbo:INV-DUP') ? [{ Id: 'b1', DocNumber: 'INV-DUP', TotalAmt: 500, Balance: 500 }] : [] } }));
                } else {
                    res.end(JSON.stringify({ QueryResponse: { Bill: [{ Id: 'b1', DocNumber: 'INV-DUP', TotalAmt: 500, Balance: 0 }] } }));
                }
                return;
            }
            if (url.includes('/v3/company/REALM1/bill') && method === 'POST') {
                if (url.includes('operation=delete')) {
                    res.end(JSON.stringify({ Bill: { Id: 'b1', status: 'Deleted' } }));
                } else {
                    const body = JSON.parse(rawBody || '{}');
                    seenBills.add(`qbo:${body.DocNumber}`);
                    res.end(JSON.stringify({ Bill: { Id: 'b1', DocNumber: body.DocNumber, TotalAmt: 500, Balance: 500 } }));
                }
                return;
            }
            if (url.includes('/v3/company/REALM1/bill/b1') && method === 'GET') {
                res.end(JSON.stringify({ Bill: { Id: 'b1', SyncToken: '2' } }));
                return;
            }
            if (url.includes('/v3/company/REALM1/purchaseorder') && method === 'POST') {
                res.end(JSON.stringify({ PurchaseOrder: { Id: 'po9', DocNumber: 'PO-9', TotalAmt: 200 } }));
                return;
            }

            // Xero
            if (url.startsWith('/Contacts')) {
                res.end(JSON.stringify({ Contacts: [{ ContactID: 'xc1', Name: 'Xero Vendor', EmailAddress: 'v@xero.test' }] }));
                return;
            }
            if (url.startsWith('/PurchaseOrders')) {
                if ((req.headers.cookie || '').includes('B1SESSION=mock')) {
                    res.end(JSON.stringify({ value: [{ DocEntry: 55, DocNum: 5005, CardCode: 'V100', DocTotal: 900, DocumentLines: [] }] }));
                } else if (method === 'POST') {
                    res.end(JSON.stringify({ PurchaseOrders: [{ PurchaseOrderID: 'xpo1', PurchaseOrderNumber: 'XPO-1', Total: 300 }] }));
                } else {
                    res.end(JSON.stringify({ PurchaseOrders: [{ PurchaseOrderID: 'xpo1', PurchaseOrderNumber: 'XPO-1', Contact: { ContactID: 'xc1', Name: 'Xero Vendor' }, Status: 'AUTHORISED', Total: 300, LineItems: [] }] }));
                }
                return;
            }
            if (url.startsWith('/Invoices')) {
                if (method === 'GET') {
                    res.end(JSON.stringify({ Invoices: seenBills.has('xero:XINV-1') ? [{ InvoiceID: 'xi1', InvoiceNumber: 'XINV-1', Status: 'DRAFT', Total: 400, AmountDue: 400 }] : [] }));
                } else if (url.includes('/xi1')) {
                    const body = JSON.parse(rawBody || '{}');
                    res.end(JSON.stringify({ Invoices: [{ InvoiceID: 'xi1', InvoiceNumber: 'XINV-1', Status: body.Status || 'AUTHORISED', Total: 400 }] }));
                } else {
                    const body = JSON.parse(rawBody || '{}');
                    seenBills.add(`xero:${body.InvoiceNumber}`);
                    res.end(JSON.stringify({ Invoices: [{ InvoiceID: 'xi1', InvoiceNumber: body.InvoiceNumber, Status: 'DRAFT', Total: 400 }] }));
                }
                return;
            }

            // Dynamics 365
            if (url.includes('/vendors')) {
                res.end(JSON.stringify({ value: [{ id: 'dv1', displayName: 'D365 Vendor', email: 'd@d365.test' }] }));
                return;
            }
            if (url.includes('/purchaseOrders')) {
                res.end(JSON.stringify({ value: [{ id: 'dpo1', number: 'DPO-1', vendorId: 'dv1', status: 'Open', totalAmountIncludingTax: 700, purchaseOrderLines: [] }] }));
                return;
            }
            if (url.includes('/Microsoft.NAV.post')) {
                res.statusCode = 204;
                res.end();
                return;
            }
            if (url.includes('/purchaseInvoices')) {
                if (method === 'DELETE') {
                    res.statusCode = 204;
                    res.end();
                } else if (method === 'GET') {
                    res.end(JSON.stringify({ value: seenBills.has('d365:DINV-1') ? [{ id: 'di1', number: 'DINV-1', status: 'draft', totalAmountIncludingTax: 700 }] : [] }));
                } else {
                    const body = JSON.parse(rawBody || '{}');
                    seenBills.add(`d365:${body.vendorInvoiceNumber}`);
                    res.end(JSON.stringify({ id: 'di1', number: 'DINV-1', status: 'Draft', totalAmountIncludingTax: 700 }));
                }
                return;
            }

            // SAP
            if (url === '/Login') {
                res.setHeader('Set-Cookie', ['B1SESSION=mock; Path=/']);
                res.end(JSON.stringify({ SessionId: 'mock' }));
                return;
            }
            if (url.startsWith('/BusinessPartners')) {
                res.end(JSON.stringify({ value: [{ CardCode: 'V100', CardName: 'SAP Supplier' }] }));
                return;
            }
            if (url.startsWith('/PurchaseOrders')) {
                res.end(JSON.stringify({ value: [{ DocEntry: 55, DocNum: 5005, CardCode: 'V100', DocTotal: 900, DocumentLines: [] }] }));
                return;
            }
            if (url.startsWith('/PurchaseInvoices')) {
                res.end(JSON.stringify({ value: seenBills.has('sap:SINV-1') ? [{ DocEntry: 88, DocNum: 880, DocTotal: 900 }] : [] }));
                return;
            }
            if (url.startsWith('/Drafts')) {
                if (method === 'DELETE') {
                    res.statusCode = 204;
                    res.end();
                } else {
                    const body = JSON.parse(rawBody || '{}');
                    seenBills.add(`sap:${body.NumAtCard}`);
                    res.end(JSON.stringify({ DocEntry: 88, DocNum: 880, DocTotal: 900 }));
                }
                return;
            }
            res.statusCode = 404;
            res.end(JSON.stringify({ error: `unhandled ${method} ${url}` }));
        });

        try {
            // QBO
            const qboConn = { providerId: 'quickbooks', config: { baseUrl: mock.url, realmId: 'REALM1' }, secrets: { accessToken: 'tok' } } as any;
            assert.strictEqual((await erpLookupVendor(qboConn, { query: 'Acme' })).length, 1);
            assert.strictEqual((await erpLookupPurchaseOrder(qboConn, { poNumber: 'PO-1' })).length, 1);
            const qbBill = await erpCreateDraftBill(qboConn, { vendorId: 'v1', invoiceNumber: 'INV-DUP', lines: [{ name: 'Yarn', quantity: 5, priceUnit: 100 }] });
            assert.strictEqual(qbBill.billId, 'b1');
            await assert.rejects(() => erpCreateDraftBill(qboConn, { vendorId: 'v1', invoiceNumber: 'INV-DUP', lines: [{ name: 'Yarn', quantity: 5, priceUnit: 100 }] }), /Duplicate QuickBooks/);
            assert.strictEqual((await erpCreatePurchaseOrder(qboConn, { vendorId: 'v1', lines: [{ name: 'Item', quantity: 2, priceUnit: 100 }] })).poId, 'po9');
            assert.strictEqual((await erpGetPaymentStatus(qboConn, { invoiceNumber: 'INV-DUP' }))[0].paymentState, 'not_paid');
            assert.ok((await erpVoidDraftObject(qboConn, 'bill', 'b1')).ok);

            // Xero
            const xeroConn = { providerId: 'xero', config: { baseUrl: mock.url, tenantId: 'TEN1' }, secrets: { accessToken: 'tok' } } as any;
            assert.strictEqual((await erpLookupVendor(xeroConn, { query: 'Xero' }))[0].id, 'xc1');
            assert.strictEqual((await erpLookupPurchaseOrder(xeroConn, { poNumber: 'XPO-1' }))[0].poNumber, 'XPO-1');
            const xBill = await erpCreateDraftBill(xeroConn, { vendorId: 'xc1', invoiceNumber: 'XINV-1', lines: [{ name: 'Service', quantity: 1, priceUnit: 400 }] });
            assert.strictEqual(xBill.billId, 'xi1');
            await assert.rejects(() => erpCreateDraftBill(xeroConn, { vendorId: 'xc1', invoiceNumber: 'XINV-1', lines: [{ name: 'Service', quantity: 1, priceUnit: 400 }] }), /Duplicate Xero/);
            assert.strictEqual((await erpPostVendorBill(xeroConn, { billId: 'xi1' })).state, 'posted');
            assert.ok((await erpVoidDraftObject(xeroConn, 'bill', 'xi1')).ok);

            // Dynamics 365
            const d365Conn = { providerId: 'dynamics365', config: { environmentUrl: mock.url, companyId: 'comp1' }, secrets: { accessToken: 'tok' } } as any;
            assert.strictEqual((await erpLookupVendor(d365Conn, { query: 'D365' }))[0].id, 'dv1');
            assert.strictEqual((await erpLookupPurchaseOrder(d365Conn, { poNumber: 'DPO-1' }))[0].poNumber, 'DPO-1');
            const dBill = await erpCreateDraftBill(d365Conn, { vendorId: 'dv1', invoiceNumber: 'DINV-1', lines: [{ name: 'Goods', quantity: 1, priceUnit: 700 }] });
            assert.strictEqual(dBill.billId, 'di1');
            await assert.rejects(() => erpCreateDraftBill(d365Conn, { vendorId: 'dv1', invoiceNumber: 'DINV-1', lines: [{ name: 'Goods', quantity: 1, priceUnit: 700 }] }), /Duplicate Dynamics 365/);
            assert.strictEqual((await erpPostVendorBill(d365Conn, { billId: 'di1' })).state, 'posted');
            assert.ok((await erpVoidDraftObject(d365Conn, 'bill', 'di1')).ok);

            // SAP
            const sapConn = { providerId: 'sap', config: { baseUrl: mock.url, companyDb: 'SBODEMO', username: 'mgr' }, secrets: { password: 'pw' } } as any;
            assert.strictEqual((await erpLookupVendor(sapConn, { query: 'SAP' }))[0].id, 'V100');
            assert.strictEqual((await erpLookupPurchaseOrder(sapConn, { poNumber: '5005' }))[0].poNumber, '5005');
            const sBill = await erpCreateDraftBill(sapConn, { vendorId: 'V100', invoiceNumber: 'SINV-1', lines: [{ name: 'Part', quantity: 1, priceUnit: 900 }] });
            assert.strictEqual(sBill.billId, '88');
            await assert.rejects(() => erpCreateDraftBill(sapConn, { vendorId: 'V100', invoiceNumber: 'SINV-1', lines: [{ name: 'Part', quantity: 1, priceUnit: 900 }] }), /Duplicate SAP/);
            assert.ok((await erpVoidDraftObject(sapConn, 'bill', '88')).ok);
        } finally {
            await new Promise<void>((r) => mock.server.close(() => r()));
        }
    });

    await check('DOCX Track Changes redline export generates valid OOXML ZIP with <w:del> and <w:ins>', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd_redline_'));
        try {
            const saved = saveRedlineDocxFile({
                organizationId: 'org_test',
                contractTitle: 'Vendor Master Services Agreement',
                rawText: 'Confidentiality applies for 3 years. Vendor agrees to unlimited liability. Automatically renew unless cancelled.',
                outputDir: tmpDir,
            });
            assert.ok(fs.existsSync(saved.filePath));
            assert.ok(saved.revisionCount >= 2);
            const buf = fs.readFileSync(saved.filePath);
            assert.strictEqual(buf.slice(0, 4).toString('hex'), '504b0304', 'Must be valid PKZIP header');

            // Verify real unzip & OOXML Track Changes elements using Python zipfile stdlib
            const checkOut = execFileSync(
                'python3',
                [
                    '-c',
                    `import zipfile, sys
with zipfile.ZipFile(sys.argv[1]) as z:
    names = z.namelist()
    assert 'word/document.xml' in names and 'word/settings.xml' in names, names
    settings = z.read('word/settings.xml').decode('utf-8')
    doc = z.read('word/document.xml').decode('utf-8')
    assert '<w:trackRevisions/>' in settings
    assert '<w:del ' in doc and '<w:delText ' in doc and '<w:ins ' in doc
    print('ZIP_OK:' + str(len(names)))`,
                    saved.filePath,
                ],
                { encoding: 'utf8' }
            );
            assert.ok(checkOut.includes('ZIP_OK:5'));
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    await check('Inbound email watcher MIME parser, extension/size guards & filter matching', () => {
        assert.strictEqual(sanitizeAttachmentFilename('../../evil/invoice #1.pdf'), 'invoice_1.pdf');
        assert.strictEqual(isAllowedAttachment('invoice.pdf', 1024), true);
        assert.strictEqual(isAllowedAttachment('payload.exe', 1024), false);
        assert.strictEqual(isAllowedAttachment('huge.pdf', 30 * 1024 * 1024), false);
        assert.strictEqual(
            matchesInboundEmailFilters({ subject: 'March Invoice #42', from: 'billing@acme.com' }, { subjectFilter: 'invoice', senderFilter: 'acme.com' }),
            true
        );
        assert.strictEqual(
            matchesInboundEmailFilters({ subject: 'Weekly newsletter', from: 'news@spam.test' }, { subjectFilter: 'invoice' }),
            false
        );

        const pdfB64 = Buffer.from('%PDF-1.4 fake invoice').toString('base64');
        const mime = [
            'From: billing@acme.com',
            'Subject: Invoice INV-42',
            'Message-ID: <msg-42@acme.com>',
            'Content-Type: multipart/mixed; boundary="BOUND123"',
            '',
            '--BOUND123',
            'Content-Type: text/plain',
            '',
            'Please see attached.',
            '--BOUND123',
            'Content-Type: application/pdf; name="inv_42.pdf"',
            'Content-Disposition: attachment; filename="inv_42.pdf"',
            'Content-Transfer-Encoding: base64',
            '',
            pdfB64,
            '--BOUND123--',
        ].join('\r\n');
        const parsed = extractMimeAttachments(mime, 'fb');
        assert.strictEqual(parsed.attachments.length, 1);
        assert.strictEqual(parsed.attachments[0].filename, 'inv_42.pdf');
        assert.ok(parsed.attachments[0].content.toString('utf8').startsWith('%PDF-1.4'));
    });

    await check('Live MongoDB E2E: DocuSign/PandaDoc e-sign (T3 gated), email ingest dedup & Tier-2 Undo', async () => {
        assert.strictEqual(getTool('esign.send_for_signature')?.riskTier, 'high_risk');
        const uri = process.env.MONGO_URI || process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/visibility_docs_ai';
        await mongoose.connect(uri);
        const ts = Date.now();
        const orgId = `org_step11_${ts}`;
        const userId = `usr_step11_${ts}`;
        const docId = `doc_step11_${ts}`;

        const esignMock = await startMockServer((req, _rawBody, res) => {
            res.setHeader('Content-Type', 'application/json');
            if ((req.url || '').includes('/envelopes')) {
                res.end(JSON.stringify({ envelopeId: 'env_ds_99', status: 'sent', uri: '/envelopes/env_ds_99' }));
                return;
            }
            if (req.url === '/documents') {
                res.end(JSON.stringify({ id: 'pd_doc_77', uuid: 'uuid-77', status: 'document.draft' }));
                return;
            }
            if ((req.url || '').endsWith('/send')) {
                res.end(JSON.stringify({ status: 'document.sent' }));
                return;
            }
            res.statusCode = 404;
            res.end('{}');
        });
        const llmMock = await startMockServer((_req, _b, res) => {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ choices: [{ message: { content: 'Email attachment reviewed in Shadow Mode.' } }] }));
        });
        const redlineTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vd_undo_rl_'));

        try {
            await User.create({
                userId,
                username: `step11_${ts}`,
                fullName: 'Step 11 Admin',
                email: `step11_${ts}@example.com`,
                passwordHash: 'placeholder',
                accountType: 'enterprise',
                role: 'superAdmin',
                status: 'active',
                organizationId: orgId,
            });
            await ApiKey.create({
                keyId: `key_step11_${ts}`,
                organizationId: orgId,
                provider: 'custom',
                apiKey: 'mock-key',
                label: 'Step 11 Mock LLM',
                aiModel: 'mock-model',
                baseUrl: `${llmMock.url}/v1`,
                isActive: true,
                isPrimary: true,
                createdBy: userId,
            });
            await DocumentModel.create({
                documentId: docId,
                organizationId: orgId,
                uploadedBy: userId,
                originalFilename: 'offer_letter.pdf',
                storedFilename: `offer_${ts}.pdf`,
                mimeType: 'application/pdf',
                sizeBytes: 256,
                storagePath: '/tmp/nonexistent_offer.pdf',
                classification: 'offer_letter',
                status: 'ready',
                metadata: {
                    rawText: 'Offer of Employment for Engineer. Unlimited liability test.',
                    workflowExecution: { stage: 'pending_review' },
                },
            });
            await IntegrationConnection.create([
                {
                    connectionId: `conn_ds_${ts}`,
                    organizationId: orgId,
                    providerId: 'docusign',
                    label: 'DocuSign Sandbox',
                    isActive: true,
                    ingestApiKey: `key_ds_${ts}`,
                    config: { baseUrl: esignMock.url, accountId: 'acc_1' },
                    secrets: { accessToken: 'tok_ds' },
                    createdBy: userId,
                },
                {
                    connectionId: `conn_pd_${ts}`,
                    organizationId: orgId,
                    providerId: 'pandadoc',
                    label: 'PandaDoc Test',
                    isActive: true,
                    ingestApiKey: `key_pd_${ts}`,
                    config: { baseUrl: esignMock.url },
                    secrets: { apiKey: 'key_pd' },
                    createdBy: userId,
                },
            ]);

            const user = { userId, role: 'superAdmin', organizationId: orgId, permissions: {} } as any;
            const dsRes = await sendDocumentForEsignature(user, orgId, {
                documentId: docId,
                provider: 'docusign',
                subject: 'Offer Letter',
                recipients: [{ name: 'Ali Khan', email: 'ali@example.com' }],
            });
            assert.strictEqual(dsRes.envelopeId, 'env_ds_99');
            const pdRes = await sendDocumentForEsignature(user, orgId, {
                documentId: docId,
                provider: 'pandadoc',
                subject: 'Offer Letter PD',
                recipients: [{ name: 'Sara', email: 'sara@example.com' }],
            });
            assert.strictEqual(pdRes.envelopeId, 'pd_doc_77');
            assert.strictEqual(pdRes.status, 'document.sent');

            // Inbound email attachment watcher ingest + dedup
            const emailTrig = await AgentTrigger.create({
                triggerId: `trg_em_${ts}`,
                organizationId: orgId,
                name: 'Invoice Email Watcher',
                agentId: 'finance_agent',
                triggerType: 'on_email_attachment_received',
                emailProvider: 'imap',
                emailSubjectFilter: 'invoice',
                goalPrompt: 'Review {{filename}} ({{documentId}})',
                shadowMode: true,
                isActive: true,
                createdBy: userId,
            });
            const sampleAtts = [
                {
                    dedupKey: 'msg1:att1',
                    messageId: 'msg1',
                    subject: 'Vendor Invoice #55',
                    from: 'ap@vendor.test',
                    filename: 'inv55.pdf',
                    mimeType: 'application/pdf',
                    content: Buffer.from('%PDF-1.4 invoice 55'),
                },
            ];
            const firstRun = await ingestInboundAttachmentsForTrigger(emailTrig, sampleAtts);
            assert.strictEqual(firstRun.ingested, 1);
            assert.strictEqual(firstRun.triggered, 1);
            const reloadedTrig = await AgentTrigger.findOne({ triggerId: emailTrig.triggerId });
            const dupRun = await ingestInboundAttachmentsForTrigger(reloadedTrig!, sampleAtts);
            assert.strictEqual(dupRun.ingested, 0, 'Duplicate attachment must be skipped');

            // Tier-2 Undo #1: workflow.approve
            const wfUndo = await recordUndoSnapshot({
                organizationId: orgId,
                runId: `run_u1_${ts}`,
                agentId: 'finance_agent',
                toolName: 'workflow.approve',
                executedByUserId: userId,
                args: { documentId: docId },
                outputData: { documentId: docId, stage: 'approved' },
                outputSummary: 'Approved offer_letter.pdf',
                beforeSnapshot: { status: 'ready', workflowExecution: { stage: 'pending_review' } },
            });
            await DocumentModel.updateOne({ documentId: docId }, { $set: { 'metadata.workflowExecution.stage': 'approved' } });
            await executeUndoAction({ user, undoId: wfUndo!.undoId });
            const revertedDoc = await DocumentModel.findOne({ documentId: docId }).lean();
            assert.strictEqual((revertedDoc?.metadata?.workflowExecution as Record<string, unknown>)?.stage, 'pending_review');
            await assert.rejects(() => executeUndoAction({ user, undoId: wfUndo!.undoId }), (e: unknown) => (e as { statusCode?: number }).statusCode === 409);

            // Tier-2 Undo #2: renewal reminders
            const futureExpiry = new Date(Date.now() + 120 * 86_400_000).toISOString().slice(0, 10);
            const rem = await createContractRenewalReminders(user, orgId, {
                documentId: docId,
                contractTitle: 'Offer Agreement',
                expiryDate: futureExpiry,
                reminderDays: [90, 60, 30],
            });
            const remUndo = await recordUndoSnapshot({
                organizationId: orgId,
                runId: `run_u2_${ts}`,
                agentId: 'legal_agent',
                toolName: 'legal.create_renewal_reminders',
                executedByUserId: userId,
                args: { documentId: docId },
                outputData: rem,
                outputSummary: 'Created 3 reminders',
            });
            await executeUndoAction({ user, undoId: remUndo!.undoId });
            const remaining = await AgentTrigger.countDocuments({ organizationId: orgId, triggerId: { $in: rem.reminders.map((r) => r.triggerId) } });
            assert.strictEqual(remaining, 0);

            // Tier-2 Undo #3: delete exported DOCX file
            const savedDocx = saveRedlineDocxFile({
                organizationId: orgId,
                contractTitle: 'Undo Test Contract',
                rawText: 'Unlimited liability test.',
                outputDir: redlineTmp,
            });
            const docxUndo = await recordUndoSnapshot({
                organizationId: orgId,
                runId: `run_u3_${ts}`,
                agentId: 'legal_agent',
                toolName: 'legal.export_redline_docx',
                executedByUserId: userId,
                args: { documentId: docId },
                outputData: savedDocx,
                outputSummary: `Exported ${savedDocx.filename}`,
            });
            await executeUndoAction({ user, undoId: docxUndo!.undoId });
            assert.strictEqual(fs.existsSync(savedDocx.filePath), false);
        } finally {
            const ingestDir = path.resolve(process.cwd(), 'uploads', 'email_ingest', orgId);
            if (fs.existsSync(ingestDir)) fs.rmSync(ingestDir, { recursive: true, force: true });
            fs.rmSync(redlineTmp, { recursive: true, force: true });
            await UndoAction.deleteMany({ organizationId: orgId });
            await AgentTrigger.deleteMany({ organizationId: orgId });
            await AgentRun.deleteMany({ organizationId: orgId });
            await PendingApproval.deleteMany({ organizationId: orgId });
            await IdempotencyLedger.deleteMany({ organizationId: orgId });
            await ActivityLog.deleteMany({ organizationId: orgId });
            await IntegrationConnection.deleteMany({ organizationId: orgId });
            await DocumentModel.deleteMany({ organizationId: orgId });
            await ApiKey.deleteMany({ organizationId: orgId });
            await User.deleteMany({ organizationId: orgId });
            await new Promise<void>((r) => esignMock.server.close(() => r()));
            await new Promise<void>((r) => llmMock.server.close(() => r()));
            await mongoose.disconnect();
        }
    });

    console.log(`\nPassed ${passed} test(s).`);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});

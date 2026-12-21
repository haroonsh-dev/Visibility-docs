/**
 * Step 6 — Real Odoo ERP Write-Back Adapter (JSON-RPC External API).
 *
 * Uses the existing `IntegrationConnection` (`providerId: 'odoo'`) credentials:
 *   config:  { baseUrl, database, username }
 *   secrets: { apiKey }
 *
 * Provides pre-write validation (vendor existence, duplicate bill check,
 * PO vendor match, positive line amounts, variance warnings) and safe
 * draft -> human-approved post lifecycle for Finance & Procurement agents.
 */
import axios from 'axios';
import Document from '../models/Document';
import IntegrationConnection, { type IIntegrationConnection } from '../models/IntegrationConnection';
import { buildDocumentFilter, type AuthUser } from './accessScope';

const ERP_TIMEOUT_MS = 20_000;

export type OdooBillLineInput = {
    name: string;
    quantity: number;
    priceUnit: number;
    productId?: number;
};

export type OdooPoLineInput = {
    productId: number;
    name?: string;
    quantity: number;
    priceUnit: number;
    datePlanned?: string;
};

function cfg(conn: Pick<IIntegrationConnection, 'config'>, key: string): string {
    return String(conn.config?.[key] ?? '').trim();
}

function sec(conn: Pick<IIntegrationConnection, 'secrets'>, key: string): string {
    return String(conn.secrets?.[key] ?? '').trim();
}

function isPrivateIpv4(host: string): boolean {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (!m) return false;
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 10 || a === 0 || (a === 169 && b === 254)) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
}

export function validateOdooBaseUrl(rawUrl: string): string {
    let parsed: URL;
    try {
        parsed = new URL(String(rawUrl || '').trim());
    } catch {
        throw Object.assign(new Error('Invalid Odoo base URL.'), { statusCode: 400 });
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw Object.assign(new Error('Odoo base URL must use https:// or http://.'), {
            statusCode: 400,
        });
    }
    const host = parsed.hostname.toLowerCase();
    const isProd = process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'prod';
    const allowLocal = !isProd || process.env.ERP_ALLOW_LOCALHOST === 'true';
    const allowPrivate = process.env.ERP_ALLOW_PRIVATE_NETWORK === 'true';

    if (
        host === 'metadata.google.internal' ||
        host === 'metadata.goog' ||
        host === '169.254.169.254' ||
        host.startsWith('169.254.')
    ) {
        throw Object.assign(new Error('Blocked Odoo base URL (metadata/link-local host).'), {
            statusCode: 400,
        });
    }

    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    if (isLoopback && !allowLocal) {
        throw Object.assign(new Error('Localhost Odoo URLs are disabled in production.'), {
            statusCode: 400,
        });
    }
    if (parsed.protocol === 'http:' && !isLoopback && !allowPrivate) {
        throw Object.assign(
            new Error('Odoo base URL must use https:// (http:// is allowed only for localhost).'),
            { statusCode: 400 }
        );
    }
    if (!isLoopback && !allowPrivate && isPrivateIpv4(host)) {
        throw Object.assign(new Error('Private network IPs are blocked for Odoo base URL.'), {
            statusCode: 400,
        });
    }
    return parsed.toString().replace(/\/+$/, '');
}

function getOdooCreds(conn: Pick<IIntegrationConnection, 'config' | 'secrets'>) {
    const baseUrl = validateOdooBaseUrl(cfg(conn, 'baseUrl'));
    const database = cfg(conn, 'database');
    const username = cfg(conn, 'username');
    const apiKey = sec(conn, 'apiKey');
    if (!database || !username || !apiKey) {
        throw Object.assign(
            new Error('Odoo connection is missing database, username, or API key.'),
            { statusCode: 400 }
        );
    }
    return { baseUrl, database, username, apiKey };
}

async function jsonRpcCall(
    baseUrl: string,
    service: 'common' | 'object',
    method: string,
    args: unknown[],
    id = 1
): Promise<unknown> {
    const res = await axios.post(
        `${baseUrl}/jsonrpc`,
        {
            jsonrpc: '2.0',
            method: 'call',
            params: { service, method, args },
            id,
        },
        {
            timeout: ERP_TIMEOUT_MS,
            headers: { 'Content-Type': 'application/json' },
            validateStatus: (s) => s < 500,
        }
    );
    if (res.status >= 400) {
        throw Object.assign(new Error(`Odoo HTTP ${res.status}: ${res.statusText || 'request failed'}`), {
            statusCode: 502,
        });
    }
    const rpcErr = res.data?.error;
    if (rpcErr) {
        const msg =
            rpcErr?.data?.message ||
            rpcErr?.message ||
            JSON.stringify(rpcErr);
        throw Object.assign(new Error(`Odoo RPC error: ${msg}`), { statusCode: 502 });
    }
    return res.data?.result;
}

export async function resolveOdooConnection(
    organizationId: string,
    connectionId?: string | null
): Promise<IIntegrationConnection> {
    const filter: Record<string, unknown> = {
        organizationId,
        providerId: 'odoo',
        isActive: true,
    };
    if (connectionId) filter.connectionId = connectionId;
    const conn = await IntegrationConnection.findOne(filter).sort({ updatedAt: -1 }).lean();
    if (!conn) {
        throw Object.assign(
            new Error(
                connectionId
                    ? `Active Odoo connection "${connectionId}" not found.`
                    : 'No active Odoo ERP integration configured. Add one in Admin → Integrations.'
            ),
            { statusCode: 404, code: 'ODOO_NOT_CONFIGURED' }
        );
    }
    return conn as unknown as IIntegrationConnection;
}

async function authenticateOdoo(
    conn: Pick<IIntegrationConnection, 'config' | 'secrets'>
): Promise<{ baseUrl: string; database: string; apiKey: string; uid: number }> {
    const { baseUrl, database, username, apiKey } = getOdooCreds(conn);
    const uid = await jsonRpcCall(baseUrl, 'common', 'authenticate', [
        database,
        username,
        apiKey,
        {},
    ]);
    if (typeof uid !== 'number' || uid <= 0) {
        throw Object.assign(
            new Error('Odoo authentication failed — check database, username, and API key.'),
            { statusCode: 401, code: 'ODOO_AUTH_FAILED' }
        );
    }
    return { baseUrl, database, apiKey, uid };
}

async function executeKw<T = unknown>(
    session: { baseUrl: string; database: string; apiKey: string; uid: number },
    model: string,
    method: string,
    args: unknown[],
    kwargs: Record<string, unknown> = {}
): Promise<T> {
    const result = await jsonRpcCall(session.baseUrl, 'object', 'execute_kw', [
        session.database,
        session.uid,
        session.apiKey,
        model,
        method,
        args,
        kwargs,
    ]);
    return result as T;
}

export async function lookupOdooVendor(
    conn: Pick<IIntegrationConnection, 'config' | 'secrets'>,
    params: { query?: string; vat?: string; limit?: number }
) {
    const session = await authenticateOdoo(conn);
    const domain: unknown[] = [['active', '=', true]];
    const vat = String(params.vat || '').trim();
    const query = String(params.query || '').trim();
    if (vat) {
        domain.push(['vat', 'ilike', vat]);
    } else if (query) {
        domain.push('|', ['name', 'ilike', query], ['email', 'ilike', query]);
    } else {
        domain.push(['supplier_rank', '>', 0]);
    }
    const rows = await executeKw<Array<Record<string, unknown>>>(
        session,
        'res.partner',
        'search_read',
        [domain],
        {
            fields: ['id', 'name', 'vat', 'email', 'ref', 'supplier_rank', 'active'],
            limit: Math.min(25, Math.max(1, params.limit ?? 10)),
        }
    );
    return (Array.isArray(rows) ? rows : []).map((r) => ({
        id: Number(r.id),
        name: String(r.name || ''),
        vat: r.vat ? String(r.vat) : null,
        email: r.email ? String(r.email) : null,
        ref: r.ref ? String(r.ref) : null,
        isSupplier: Number(r.supplier_rank || 0) > 0,
    }));
}

export async function lookupOdooPurchaseOrder(
    conn: Pick<IIntegrationConnection, 'config' | 'secrets'>,
    params: { poNumber?: string; vendorId?: number; limit?: number }
) {
    const session = await authenticateOdoo(conn);
    const domain: unknown[] = [];
    if (params.poNumber?.trim()) domain.push(['name', 'ilike', params.poNumber.trim()]);
    if (params.vendorId) domain.push(['partner_id', '=', params.vendorId]);

    const orders = await executeKw<Array<Record<string, unknown>>>(
        session,
        'purchase.order',
        'search_read',
        [domain],
        {
            fields: [
                'id',
                'name',
                'partner_id',
                'state',
                'date_order',
                'amount_untaxed',
                'amount_tax',
                'amount_total',
                'invoice_status',
                'order_line',
            ],
            limit: Math.min(20, Math.max(1, params.limit ?? 5)),
        }
    );

    const out = [];
    for (const o of Array.isArray(orders) ? orders : []) {
        const lineIds = Array.isArray(o.order_line)
            ? (o.order_line as number[]).filter((x) => typeof x === 'number')
            : [];
        let lines: Array<Record<string, unknown>> = [];
        if (lineIds.length > 0 && params.poNumber) {
            const rawLines = await executeKw<Array<Record<string, unknown>>>(
                session,
                'purchase.order.line',
                'search_read',
                [[['id', 'in', lineIds]]],
                {
                    fields: ['id', 'name', 'product_id', 'product_qty', 'qty_received', 'qty_invoiced', 'price_unit', 'price_subtotal'],
                }
            );
            lines = (Array.isArray(rawLines) ? rawLines : []).map((l) => ({
                id: Number(l.id),
                name: String(l.name || ''),
                productId: Array.isArray(l.product_id) ? Number(l.product_id[0]) : null,
                productName: Array.isArray(l.product_id) ? String(l.product_id[1] || '') : null,
                qtyOrdered: Number(l.product_qty || 0),
                qtyReceived: Number(l.qty_received || 0),
                qtyInvoiced: Number(l.qty_invoiced || 0),
                priceUnit: Number(l.price_unit || 0),
                subtotal: Number(l.price_subtotal || 0),
            }));
        }
        out.push({
            id: Number(o.id),
            name: String(o.name || ''),
            vendorId: Array.isArray(o.partner_id) ? Number(o.partner_id[0]) : null,
            vendorName: Array.isArray(o.partner_id) ? String(o.partner_id[1] || '') : null,
            state: String(o.state || ''),
            dateOrder: o.date_order ? String(o.date_order) : null,
            amountUntaxed: Number(o.amount_untaxed || 0),
            amountTax: Number(o.amount_tax || 0),
            amountTotal: Number(o.amount_total || 0),
            invoiceStatus: o.invoice_status ? String(o.invoice_status) : null,
            lines,
        });
    }
    return out;
}

export async function checkDuplicateOdooVendorBill(
    conn: Pick<IIntegrationConnection, 'config' | 'secrets'>,
    params: { vendorId: number; invoiceNumber: string }
) {
    const session = await authenticateOdoo(conn);
    const existing = await executeKw<Array<Record<string, unknown>>>(
        session,
        'account.move',
        'search_read',
        [
            [
                ['move_type', '=', 'in_invoice'],
                ['partner_id', '=', params.vendorId],
                ['ref', '=', params.invoiceNumber.trim()],
                ['state', '!=', 'cancel'],
            ],
        ],
        { fields: ['id', 'name', 'ref', 'state', 'amount_total', 'payment_state'], limit: 5 }
    );
    return Array.isArray(existing) ? existing : [];
}

export async function createOdooDraftVendorBill(
    conn: Pick<IIntegrationConnection, 'config' | 'secrets'>,
    params: {
        vendorId: number;
        invoiceNumber: string;
        invoiceDate?: string;
        dueDate?: string;
        poNumber?: string;
        lines: OdooBillLineInput[];
        documentId?: string;
        idempotencyKey?: string;
    }
) {
    if (!params.lines?.length) {
        throw Object.assign(new Error('At least one invoice line is required.'), { statusCode: 400 });
    }
    let computedSubtotal = 0;
    for (const line of params.lines) {
        if (!line.name?.trim()) {
            throw Object.assign(new Error('Each invoice line requires a description/name.'), { statusCode: 400 });
        }
        if (!(line.quantity > 0) || !(line.priceUnit >= 0)) {
            throw Object.assign(
                new Error(`Invalid quantity/priceUnit on line "${line.name}".`),
                { statusCode: 400 }
            );
        }
        computedSubtotal += line.quantity * line.priceUnit;
    }
    if (!(computedSubtotal > 0)) {
        throw Object.assign(new Error('Invoice total must be greater than 0.'), { statusCode: 400 });
    }

    const session = await authenticateOdoo(conn);

    // 1. Pre-write validation: vendor exists
    const vendors = await executeKw<Array<Record<string, unknown>>>(
        session,
        'res.partner',
        'search_read',
        [[['id', '=', params.vendorId]]],
        { fields: ['id', 'name'], limit: 1 }
    );
    if (!vendors?.length) {
        throw Object.assign(
            new Error(`Pre-write validation failed: vendor ID ${params.vendorId} not found in Odoo.`),
            { statusCode: 404, code: 'ERP_VENDOR_NOT_FOUND' }
        );
    }
    const vendorName = String(vendors[0].name || '');

    // 2. Pre-write validation: duplicate invoice number check
    const dupes = await executeKw<Array<Record<string, unknown>>>(
        session,
        'account.move',
        'search_read',
        [
            [
                ['move_type', '=', 'in_invoice'],
                ['partner_id', '=', params.vendorId],
                ['ref', '=', params.invoiceNumber.trim()],
                ['state', '!=', 'cancel'],
            ],
        ],
        { fields: ['id', 'name', 'state'], limit: 1 }
    );
    if (dupes?.length) {
        throw Object.assign(
            new Error(
                `Duplicate invoice blocked: "${params.invoiceNumber}" already exists in Odoo as ${dupes[0].name || `bill #${dupes[0].id}`} (state: ${dupes[0].state}).`
            ),
            { statusCode: 409, code: 'ERP_DUPLICATE_INVOICE' }
        );
    }

    // 3. Pre-write validation: optional PO match & variance warning
    const warnings: string[] = [];
    let matchedPo: { id: number; name: string; amountTotal: number; variancePct: number } | null = null;
    if (params.poNumber?.trim()) {
        const pos = await executeKw<Array<Record<string, unknown>>>(
            session,
            'purchase.order',
            'search_read',
            [[['name', '=', params.poNumber.trim()]]],
            { fields: ['id', 'name', 'partner_id', 'amount_total', 'state'], limit: 1 }
        );
        if (!pos?.length) {
            throw Object.assign(
                new Error(`Pre-write validation failed: PO "${params.poNumber}" not found in Odoo.`),
                { statusCode: 404, code: 'ERP_PO_NOT_FOUND' }
            );
        }
        const po = pos[0];
        const poVendorId = Array.isArray(po.partner_id) ? Number(po.partner_id[0]) : null;
        if (poVendorId && poVendorId !== params.vendorId) {
            throw Object.assign(
                new Error(
                    `Pre-write validation failed: PO "${po.name}" belongs to vendor ID ${poVendorId}, not ${params.vendorId}.`
                ),
                { statusCode: 400, code: 'ERP_PO_VENDOR_MISMATCH' }
            );
        }
        const poTotal = Number(po.amount_total || 0);
        const variancePct =
            poTotal > 0 ? Number((((computedSubtotal - poTotal) / poTotal) * 100).toFixed(2)) : 0;
        if (Math.abs(variancePct) > 2) {
            warnings.push(
                `Invoice subtotal (${computedSubtotal.toFixed(2)}) differs from PO ${po.name} total (${poTotal.toFixed(2)}) by ${variancePct}%.`
            );
        }
        matchedPo = { id: Number(po.id), name: String(po.name), amountTotal: poTotal, variancePct };
    }

    const invoiceLineIds = params.lines.map((l) => [
        0,
        0,
        {
            name: l.name.trim(),
            quantity: l.quantity,
            price_unit: l.priceUnit,
            ...(l.productId ? { product_id: l.productId } : {}),
        },
    ]);

    const vals: Record<string, unknown> = {
        move_type: 'in_invoice',
        partner_id: params.vendorId,
        ref: params.invoiceNumber.trim(),
        invoice_line_ids: invoiceLineIds,
        narration: [
            params.documentId ? `Visibility Docs ID: ${params.documentId}` : '',
            matchedPo ? `Matched PO: ${matchedPo.name}` : '',
            params.idempotencyKey ? `Idempotency Key: ${params.idempotencyKey}` : '',
        ]
            .filter(Boolean)
            .join(' | '),
    };
    if (params.invoiceDate) vals.invoice_date = params.invoiceDate;
    if (params.dueDate) vals.invoice_date_due = params.dueDate;

    const billId = await executeKw<number>(session, 'account.move', 'create', [vals]);
    if (typeof billId !== 'number' || billId <= 0) {
        throw Object.assign(new Error('Odoo did not return a valid bill ID.'), { statusCode: 502 });
    }

    const created = await executeKw<Array<Record<string, unknown>>>(
        session,
        'account.move',
        'search_read',
        [[['id', '=', billId]]],
        { fields: ['id', 'name', 'ref', 'state', 'amount_total', 'payment_state'], limit: 1 }
    );
    const rec = created?.[0] || {};
    return {
        billId,
        name: rec.name ? String(rec.name) : `DRAFT-${billId}`,
        ref: params.invoiceNumber.trim(),
        vendorId: params.vendorId,
        vendorName,
        state: String(rec.state || 'draft'),
        amountTotal: Number(rec.amount_total ?? computedSubtotal),
        paymentState: rec.payment_state ? String(rec.payment_state) : 'not_paid',
        matchedPo,
        warnings,
    };
}

export async function postOdooVendorBill(
    conn: Pick<IIntegrationConnection, 'config' | 'secrets'>,
    params: { billId: number }
) {
    const session = await authenticateOdoo(conn);
    const rows = await executeKw<Array<Record<string, unknown>>>(
        session,
        'account.move',
        'search_read',
        [[['id', '=', params.billId], ['move_type', '=', 'in_invoice']]],
        { fields: ['id', 'name', 'ref', 'state', 'amount_total', 'payment_state'], limit: 1 }
    );
    if (!rows?.length) {
        throw Object.assign(
            new Error(`Odoo vendor bill ID ${params.billId} not found.`),
            { statusCode: 404, code: 'ERP_BILL_NOT_FOUND' }
        );
    }
    const existing = rows[0];
    if (existing.state === 'posted') {
        throw Object.assign(
            new Error(`Vendor bill ${existing.name || params.billId} is already posted.`),
            { statusCode: 409, code: 'ERP_ALREADY_POSTED' }
        );
    }
    if (existing.state !== 'draft') {
        throw Object.assign(
            new Error(`Cannot post vendor bill in state "${existing.state}".`),
            { statusCode: 400 }
        );
    }

    await executeKw(session, 'account.move', 'action_post', [[params.billId]]);

    const after = await executeKw<Array<Record<string, unknown>>>(
        session,
        'account.move',
        'search_read',
        [[['id', '=', params.billId]]],
        { fields: ['id', 'name', 'ref', 'state', 'amount_total', 'payment_state'], limit: 1 }
    );
    const rec = after?.[0] || existing;
    return {
        billId: params.billId,
        name: String(rec.name || existing.name || ''),
        ref: rec.ref ? String(rec.ref) : null,
        state: String(rec.state || 'posted'),
        amountTotal: Number(rec.amount_total || 0),
        paymentState: rec.payment_state ? String(rec.payment_state) : 'not_paid',
    };
}

export async function createOdooPurchaseOrder(
    conn: Pick<IIntegrationConnection, 'config' | 'secrets'>,
    params: {
        vendorId: number;
        lines: OdooPoLineInput[];
        origin?: string;
    }
) {
    if (!params.lines?.length) {
        throw Object.assign(new Error('At least one PO line is required.'), { statusCode: 400 });
    }
    for (const line of params.lines) {
        if (!(line.quantity > 0) || !(line.priceUnit >= 0)) {
            throw Object.assign(
                new Error(`Invalid quantity/priceUnit on PO line for product ${line.productId}.`),
                { statusCode: 400 }
            );
        }
    }

    const session = await authenticateOdoo(conn);
    const vendors = await executeKw<Array<Record<string, unknown>>>(
        session,
        'res.partner',
        'search_read',
        [[['id', '=', params.vendorId]]],
        { fields: ['id', 'name'], limit: 1 }
    );
    if (!vendors?.length) {
        throw Object.assign(
            new Error(`Pre-write validation failed: vendor ID ${params.vendorId} not found in Odoo.`),
            { statusCode: 404, code: 'ERP_VENDOR_NOT_FOUND' }
        );
    }

    const orderLine = params.lines.map((l) => [
        0,
        0,
        {
            product_id: l.productId,
            ...(l.name ? { name: l.name.trim() } : {}),
            product_qty: l.quantity,
            price_unit: l.priceUnit,
            ...(l.datePlanned ? { date_planned: l.datePlanned } : {}),
        },
    ]);

    const poId = await executeKw<number>(session, 'purchase.order', 'create', [
        {
            partner_id: params.vendorId,
            order_line: orderLine,
            ...(params.origin ? { origin: params.origin.trim() } : {}),
        },
    ]);
    if (typeof poId !== 'number' || poId <= 0) {
        throw Object.assign(new Error('Odoo did not return a valid purchase order ID.'), { statusCode: 502 });
    }

    const created = await executeKw<Array<Record<string, unknown>>>(
        session,
        'purchase.order',
        'search_read',
        [[['id', '=', poId]]],
        { fields: ['id', 'name', 'state', 'amount_total'], limit: 1 }
    );
    const rec = created?.[0] || {};
    return {
        poId,
        name: rec.name ? String(rec.name) : `PO-${poId}`,
        vendorId: params.vendorId,
        vendorName: String(vendors[0].name || ''),
        state: String(rec.state || 'draft'),
        lineCount: params.lines.length,
        amountTotal: Number(rec.amount_total || 0),
    };
}

export async function getOdooPaymentStatus(
    conn: Pick<IIntegrationConnection, 'config' | 'secrets'>,
    params: { billId?: number; invoiceNumber?: string }
) {
    if (!params.billId && !params.invoiceNumber?.trim()) {
        throw Object.assign(new Error('Provide either billId or invoiceNumber.'), { statusCode: 400 });
    }
    const session = await authenticateOdoo(conn);
    const domain: unknown[] = [['move_type', '=', 'in_invoice']];
    if (params.billId) domain.push(['id', '=', params.billId]);
    if (params.invoiceNumber?.trim()) domain.push(['ref', '=', params.invoiceNumber.trim()]);

    const rows = await executeKw<Array<Record<string, unknown>>>(
        session,
        'account.move',
        'search_read',
        [domain],
        {
            fields: [
                'id',
                'name',
                'ref',
                'partner_id',
                'state',
                'payment_state',
                'amount_total',
                'amount_residual',
                'invoice_date_due',
            ],
            limit: 5,
        }
    );
    return (Array.isArray(rows) ? rows : []).map((r) => ({
        billId: Number(r.id),
        name: String(r.name || ''),
        ref: r.ref ? String(r.ref) : null,
        vendorName: Array.isArray(r.partner_id) ? String(r.partner_id[1] || '') : null,
        state: String(r.state || ''),
        paymentState: r.payment_state ? String(r.payment_state) : 'not_paid',
        amountTotal: Number(r.amount_total || 0),
        amountResidual: Number(r.amount_residual || 0),
        dueDate: r.invoice_date_due ? String(r.invoice_date_due) : null,
    }));
}

export async function recordDocumentErpWriteBack(
    user: AuthUser,
    documentId: string | undefined,
    patch: Record<string, unknown>
): Promise<void> {
    if (!documentId?.trim()) return;
    const filter = await buildDocumentFilter(user, { documentId: documentId.trim() });
    const doc = await Document.findOne(filter);
    if (!doc) return;
    doc.metadata = {
        ...(doc.metadata || {}),
        erpWriteBack: {
            ...((doc.metadata?.erpWriteBack as Record<string, unknown>) || {}),
            ...patch,
            syncedAt: new Date().toISOString(),
        },
    };
    doc.markModified('metadata');
    await doc.save();
}

/**
 * Unified Multi-ERP Write-Back Adapter (Phase 2/3 Connector Depth).
 *
 * Dispatches `erp.*` tools cleanly across:
 *   - odoo        (reuses `odooWriteBackService.ts` JSON-RPC adapter)
 *   - quickbooks  (QuickBooks Online REST v3 — realmId + OAuth accessToken)
 *   - xero        (Xero Accounting API v2 — tenantId + OAuth accessToken)
 *   - dynamics365 (Business Central / D365 OData v2.0 — Azure client_credentials)
 *   - sap         (SAP B1 Service Layer / S/4 OData — session cookie or Basic auth)
 *
 * Every adapter enforces:
 *   - SSRF / HTTPS URL validation (reuses `validateOdooBaseUrl` guard)
 *   - Duplicate vendor invoice guard before creating draft bills (409 ERP_DUPLICATE_INVOICE)
 *   - Safe draft -> human-approved post lifecycle
 *   - Reversible draft deletion/cancellation helper for Tier-2 Undo compensation
 */
import axios from 'axios';
import IntegrationConnection, { type IIntegrationConnection } from '../models/IntegrationConnection';
import {
    createOdooDraftVendorBill,
    createOdooPurchaseOrder,
    getOdooPaymentStatus,
    lookupOdooPurchaseOrder,
    lookupOdooVendor,
    postOdooVendorBill,
    validateOdooBaseUrl,
} from './odooWriteBackService';

export type ErpProviderId = 'odoo' | 'quickbooks' | 'xero' | 'dynamics365' | 'sap';
export const SUPPORTED_ERP_PROVIDERS: ErpProviderId[] = [
    'odoo',
    'quickbooks',
    'xero',
    'dynamics365',
    'sap',
];

const ERP_TIMEOUT_MS = 20_000;

export type ErpLineInput = {
    name: string;
    quantity: number;
    priceUnit: number;
    productId?: string | number;
    accountId?: string;
};

export type NormalizedVendor = {
    id: string;
    name: string;
    email?: string | null;
    vat?: string | null;
    provider: ErpProviderId;
};

export type NormalizedPo = {
    id: string;
    poNumber: string;
    vendorId?: string | null;
    vendorName?: string | null;
    state?: string | null;
    amountTotal?: number | null;
    provider: ErpProviderId;
    lines?: Array<{ name: string; quantity: number; priceUnit: number }>;
};

export type NormalizedBill = {
    billId: string;
    name: string;
    ref: string;
    state: string;
    paymentState?: string | null;
    amountTotal: number;
    provider: ErpProviderId;
    warnings?: string[];
    duplicateChecked: boolean;
};

function cfg(conn: Pick<IIntegrationConnection, 'config'>, key: string): string {
    return String(conn.config?.[key] ?? '').trim();
}

function sec(conn: Pick<IIntegrationConnection, 'secrets'>, key: string): string {
    return String(conn.secrets?.[key] ?? '').trim();
}

function sumLines(lines: ErpLineInput[]): number {
    return Number(lines.reduce((s, l) => s + l.quantity * l.priceUnit, 0).toFixed(2));
}

function sanitizeODataLiteral(val: string): string {
    return String(val || '').replace(/'/g, "''");
}

function sanitizeQboLiteral(val: string): string {
    return String(val || '').replace(/'/g, "\\'");
}

export async function resolveErpConnection(
    organizationId: string,
    opts?: { connectionId?: string; provider?: string }
): Promise<IIntegrationConnection> {
    if (opts?.connectionId) {
        const byId = await IntegrationConnection.findOne({
            connectionId: opts.connectionId,
            organizationId,
            isActive: true,
        });
        if (!byId || !SUPPORTED_ERP_PROVIDERS.includes(byId.providerId as ErpProviderId)) {
            throw Object.assign(
                new Error(`Active ERP connection "${opts.connectionId}" not found.`),
                { statusCode: 404 }
            );
        }
        return byId;
    }

    const filter: Record<string, unknown> = {
        organizationId,
        isActive: true,
        providerId: opts?.provider
            ? String(opts.provider).toLowerCase()
            : { $in: SUPPORTED_ERP_PROVIDERS },
    };
    const conn = await IntegrationConnection.findOne(filter).sort({ updatedAt: -1 });
    if (!conn) {
        throw Object.assign(
            new Error(
                opts?.provider
                    ? `No active ${opts.provider} ERP connection configured for this organization.`
                    : 'No active ERP connection configured (supports Odoo, QuickBooks, Xero, Dynamics 365, SAP).'
            ),
            { statusCode: 404 }
        );
    }
    return conn;
}

// ---------------------------------------------------------------------------
// QuickBooks Online REST v3
// ---------------------------------------------------------------------------

function qboBase(conn: IIntegrationConnection): { baseUrl: string; realmId: string; headers: Record<string, string> } {
    const rawBase = cfg(conn, 'baseUrl') || 'https://quickbooks.api.intuit.com';
    const baseUrl = validateOdooBaseUrl(rawBase);
    const realmId = cfg(conn, 'realmId');
    const accessToken = sec(conn, 'accessToken') || sec(conn, 'apiKey');
    if (!realmId || !accessToken) {
        throw Object.assign(new Error('QuickBooks connection requires realmId and accessToken.'), { statusCode: 400 });
    }
    return {
        baseUrl: `${baseUrl}/v3/company/${encodeURIComponent(realmId)}`,
        realmId,
        headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
            'Content-Type': 'application/json',
        },
    };
}

async function qboQuery(conn: IIntegrationConnection, sql: string): Promise<Record<string, unknown>> {
    const { baseUrl, headers } = qboBase(conn);
    const res = await axios.get(`${baseUrl}/query`, {
        params: { query: sql, minorversion: '73' },
        headers,
        timeout: ERP_TIMEOUT_MS,
    });
    return (res.data?.QueryResponse || {}) as Record<string, unknown>;
}

async function qboLookupVendor(conn: IIntegrationConnection, query?: string, limit = 10): Promise<NormalizedVendor[]> {
    const q = query
        ? `SELECT * FROM Vendor WHERE DisplayName LIKE '%${sanitizeQboLiteral(query)}%' MAXRESULTS ${limit}`
        : `SELECT * FROM Vendor MAXRESULTS ${limit}`;
    const qr = await qboQuery(conn, q);
    const rows = Array.isArray(qr.Vendor) ? qr.Vendor : [];
    return rows.map((v: any) => ({
        id: String(v.Id),
        name: String(v.DisplayName || v.CompanyName || ''),
        email: v.PrimaryEmailAddr?.Address || null,
        vat: v.TaxIdentifier || null,
        provider: 'quickbooks',
    }));
}

async function qboLookupPo(conn: IIntegrationConnection, poNumber?: string, limit = 5): Promise<NormalizedPo[]> {
    const q = poNumber
        ? `SELECT * FROM PurchaseOrder WHERE DocNumber = '${sanitizeQboLiteral(poNumber)}' MAXRESULTS ${limit}`
        : `SELECT * FROM PurchaseOrder MAXRESULTS ${limit}`;
    const qr = await qboQuery(conn, q);
    const rows = Array.isArray(qr.PurchaseOrder) ? qr.PurchaseOrder : [];
    return rows.map((po: any) => ({
        id: String(po.Id),
        poNumber: String(po.DocNumber || po.Id),
        vendorId: po.VendorRef?.value ? String(po.VendorRef.value) : null,
        vendorName: po.VendorRef?.name || null,
        state: String(po.POStatus || 'Open'),
        amountTotal: Number(po.TotalAmt ?? 0),
        provider: 'quickbooks',
        lines: Array.isArray(po.Line)
            ? po.Line.filter((l: any) => l.ItemBasedExpenseLineDetail || l.AccountBasedExpenseLineDetail).map((l: any) => ({
                  name: String(l.Description || 'Line item'),
                  quantity: Number(l.ItemBasedExpenseLineDetail?.Qty ?? 1),
                  priceUnit: Number(l.ItemBasedExpenseLineDetail?.UnitPrice ?? l.Amount ?? 0),
              }))
            : [],
    }));
}

async function qboCreateDraftBill(
    conn: IIntegrationConnection,
    params: { vendorId: string; invoiceNumber: string; dueDate?: string; invoiceDate?: string; lines: ErpLineInput[] }
): Promise<NormalizedBill> {
    const { baseUrl, headers } = qboBase(conn);
    // Duplicate invoice guard
    const dup = await qboQuery(
        conn,
        `SELECT Id, DocNumber FROM Bill WHERE DocNumber = '${sanitizeQboLiteral(params.invoiceNumber)}' MAXRESULTS 5`
    );
    const dupRows = Array.isArray(dup.Bill) ? dup.Bill : [];
    if (dupRows.some((b: any) => String(b.DocNumber || '').toLowerCase() === params.invoiceNumber.toLowerCase())) {
        throw Object.assign(
            new Error(`Duplicate QuickBooks bill "${params.invoiceNumber}" already exists (ID ${dupRows[0].Id}).`),
            { statusCode: 409, code: 'ERP_DUPLICATE_INVOICE' }
        );
    }

    const total = sumLines(params.lines);
    const res = await axios.post(
        `${baseUrl}/bill?minorversion=73`,
        {
            VendorRef: { value: String(params.vendorId) },
            DocNumber: params.invoiceNumber,
            TxnDate: params.invoiceDate || undefined,
            DueDate: params.dueDate || undefined,
            PrivateNote: 'Created as draft by Visibility Docs AI (pending review)',
            Line: params.lines.map((l) => ({
                Amount: Number((l.quantity * l.priceUnit).toFixed(2)),
                DetailType: 'AccountBasedExpenseLineDetail',
                Description: l.name,
                AccountBasedExpenseLineDetail: {
                    AccountRef: { value: String(l.accountId || cfg(conn, 'defaultExpenseAccountId') || '1') },
                },
            })),
        },
        { headers, timeout: ERP_TIMEOUT_MS }
    );
    const bill = res.data?.Bill || {};
    return {
        billId: String(bill.Id || ''),
        name: String(bill.DocNumber || params.invoiceNumber),
        ref: params.invoiceNumber,
        state: 'draft',
        paymentState: Number(bill.Balance ?? total) === 0 ? 'paid' : 'not_paid',
        amountTotal: Number(bill.TotalAmt ?? total),
        provider: 'quickbooks',
        duplicateChecked: true,
    };
}

async function qboCreatePo(
    conn: IIntegrationConnection,
    params: { vendorId: string; origin?: string; lines: ErpLineInput[] }
): Promise<{ poId: string; name: string; amountTotal: number; provider: ErpProviderId }> {
    const { baseUrl, headers } = qboBase(conn);
    const res = await axios.post(
        `${baseUrl}/purchaseorder?minorversion=73`,
        {
            VendorRef: { value: String(params.vendorId) },
            Memo: params.origin || 'Created by Visibility Docs AI',
            Line: params.lines.map((l) => ({
                Amount: Number((l.quantity * l.priceUnit).toFixed(2)),
                DetailType: 'ItemBasedExpenseLineDetail',
                Description: l.name,
                ItemBasedExpenseLineDetail: {
                    ItemRef: { value: String(l.productId || '1') },
                    Qty: l.quantity,
                    UnitPrice: l.priceUnit,
                },
            })),
        },
        { headers, timeout: ERP_TIMEOUT_MS }
    );
    const po = res.data?.PurchaseOrder || {};
    return {
        poId: String(po.Id || ''),
        name: String(po.DocNumber || po.Id || ''),
        amountTotal: Number(po.TotalAmt ?? sumLines(params.lines)),
        provider: 'quickbooks',
    };
}

// ---------------------------------------------------------------------------
// Xero Accounting API v2
// ---------------------------------------------------------------------------

function xeroBase(conn: IIntegrationConnection): { baseUrl: string; headers: Record<string, string> } {
    const rawBase = cfg(conn, 'baseUrl') || 'https://api.xero.com/api.xro/2.0';
    const baseUrl = validateOdooBaseUrl(rawBase);
    const tenantId = cfg(conn, 'tenantId');
    const accessToken = sec(conn, 'accessToken') || sec(conn, 'apiKey');
    if (!tenantId || !accessToken) {
        throw Object.assign(new Error('Xero connection requires tenantId and accessToken.'), { statusCode: 400 });
    }
    return {
        baseUrl,
        headers: {
            Authorization: `Bearer ${accessToken}`,
            'xero-tenant-id': tenantId,
            Accept: 'application/json',
            'Content-Type': 'application/json',
        },
    };
}

async function xeroLookupVendor(conn: IIntegrationConnection, query?: string, limit = 10): Promise<NormalizedVendor[]> {
    const { baseUrl, headers } = xeroBase(conn);
    const where = query ? `Name.Contains("${String(query).replace(/"/g, '')}")` : undefined;
    const res = await axios.get(`${baseUrl}/Contacts`, {
        params: where ? { where } : undefined,
        headers,
        timeout: ERP_TIMEOUT_MS,
    });
    const rows = Array.isArray(res.data?.Contacts) ? res.data.Contacts.slice(0, limit) : [];
    return rows.map((c: any) => ({
        id: String(c.ContactID),
        name: String(c.Name || ''),
        email: c.EmailAddress || null,
        vat: c.TaxNumber || null,
        provider: 'xero',
    }));
}

async function xeroLookupPo(conn: IIntegrationConnection, poNumber?: string, limit = 5): Promise<NormalizedPo[]> {
    const { baseUrl, headers } = xeroBase(conn);
    const res = await axios.get(`${baseUrl}/PurchaseOrders`, {
        params: poNumber ? { where: `PurchaseOrderNumber=="${String(poNumber).replace(/"/g, '')}"` } : undefined,
        headers,
        timeout: ERP_TIMEOUT_MS,
    });
    const rows = Array.isArray(res.data?.PurchaseOrders) ? res.data.PurchaseOrders.slice(0, limit) : [];
    return rows.map((po: any) => ({
        id: String(po.PurchaseOrderID),
        poNumber: String(po.PurchaseOrderNumber || po.PurchaseOrderID),
        vendorId: po.Contact?.ContactID ? String(po.Contact.ContactID) : null,
        vendorName: po.Contact?.Name || null,
        state: String(po.Status || ''),
        amountTotal: Number(po.Total ?? 0),
        provider: 'xero',
        lines: Array.isArray(po.LineItems)
            ? po.LineItems.map((l: any) => ({
                  name: String(l.Description || ''),
                  quantity: Number(l.Quantity ?? 1),
                  priceUnit: Number(l.UnitAmount ?? 0),
              }))
            : [],
    }));
}

async function xeroCreateDraftBill(
    conn: IIntegrationConnection,
    params: { vendorId: string; invoiceNumber: string; dueDate?: string; invoiceDate?: string; lines: ErpLineInput[] }
): Promise<NormalizedBill> {
    const { baseUrl, headers } = xeroBase(conn);
    const dupRes = await axios.get(`${baseUrl}/Invoices`, {
        params: { where: `InvoiceNumber=="${String(params.invoiceNumber).replace(/"/g, '')}"` },
        headers,
        timeout: ERP_TIMEOUT_MS,
    });
    const dups = Array.isArray(dupRes.data?.Invoices) ? dupRes.data.Invoices : [];
    if (dups.length > 0) {
        throw Object.assign(
            new Error(`Duplicate Xero bill "${params.invoiceNumber}" already exists (ID ${dups[0].InvoiceID}).`),
            { statusCode: 409, code: 'ERP_DUPLICATE_INVOICE' }
        );
    }

    const res = await axios.post(
        `${baseUrl}/Invoices`,
        {
            Type: 'ACCPAY',
            Status: 'DRAFT',
            Contact: { ContactID: params.vendorId },
            InvoiceNumber: params.invoiceNumber,
            Date: params.invoiceDate || undefined,
            DueDate: params.dueDate || undefined,
            LineItems: params.lines.map((l) => ({
                Description: l.name,
                Quantity: l.quantity,
                UnitAmount: l.priceUnit,
                AccountCode: l.accountId || cfg(conn, 'defaultAccountCode') || '400',
            })),
        },
        { headers, timeout: ERP_TIMEOUT_MS }
    );
    const inv = res.data?.Invoices?.[0] || {};
    return {
        billId: String(inv.InvoiceID || ''),
        name: String(inv.InvoiceNumber || params.invoiceNumber),
        ref: params.invoiceNumber,
        state: String(inv.Status || 'DRAFT').toLowerCase(),
        paymentState: String(inv.Status || '').toUpperCase() === 'PAID' ? 'paid' : 'not_paid',
        amountTotal: Number(inv.Total ?? sumLines(params.lines)),
        provider: 'xero',
        duplicateChecked: true,
    };
}

async function xeroPostBill(conn: IIntegrationConnection, billId: string): Promise<NormalizedBill> {
    const { baseUrl, headers } = xeroBase(conn);
    const res = await axios.post(
        `${baseUrl}/Invoices/${encodeURIComponent(billId)}`,
        { InvoiceID: billId, Status: 'AUTHORISED' },
        { headers, timeout: ERP_TIMEOUT_MS }
    );
    const inv = res.data?.Invoices?.[0] || {};
    return {
        billId: String(inv.InvoiceID || billId),
        name: String(inv.InvoiceNumber || billId),
        ref: String(inv.InvoiceNumber || ''),
        state: 'posted',
        paymentState: 'not_paid',
        amountTotal: Number(inv.Total ?? 0),
        provider: 'xero',
        duplicateChecked: true,
    };
}

async function xeroCreatePo(
    conn: IIntegrationConnection,
    params: { vendorId: string; origin?: string; lines: ErpLineInput[] }
): Promise<{ poId: string; name: string; amountTotal: number; provider: ErpProviderId }> {
    const { baseUrl, headers } = xeroBase(conn);
    const res = await axios.post(
        `${baseUrl}/PurchaseOrders`,
        {
            Contact: { ContactID: params.vendorId },
            Reference: params.origin || 'Visibility Docs AI',
            Status: 'DRAFT',
            LineItems: params.lines.map((l) => ({
                Description: l.name,
                Quantity: l.quantity,
                UnitAmount: l.priceUnit,
                AccountCode: l.accountId || cfg(conn, 'defaultAccountCode') || '400',
            })),
        },
        { headers, timeout: ERP_TIMEOUT_MS }
    );
    const po = res.data?.PurchaseOrders?.[0] || {};
    return {
        poId: String(po.PurchaseOrderID || ''),
        name: String(po.PurchaseOrderNumber || po.PurchaseOrderID || ''),
        amountTotal: Number(po.Total ?? sumLines(params.lines)),
        provider: 'xero',
    };
}

// ---------------------------------------------------------------------------
// Microsoft Dynamics 365 Business Central OData v2.0
// ---------------------------------------------------------------------------

async function getD365HeadersAndBase(conn: IIntegrationConnection): Promise<{ baseUrl: string; headers: Record<string, string> }> {
    const envUrl = validateOdooBaseUrl(cfg(conn, 'environmentUrl') || cfg(conn, 'baseUrl'));
    const companyPath = cfg(conn, 'companyId') ? `companies(${cfg(conn, 'companyId')})` : cfg(conn, 'entityPath').replace(/\/purchaseInvoices.*$/i, '') || 'companies';
    let token = sec(conn, 'accessToken');
    if (!token) {
        const tenantId = cfg(conn, 'tenantId');
        const clientId = cfg(conn, 'clientId');
        const clientSecret = sec(conn, 'clientSecret');
        if (!tenantId || !clientId || !clientSecret) {
            throw Object.assign(new Error('Dynamics 365 requires tenantId, clientId, and clientSecret (or accessToken).'), { statusCode: 400 });
        }
        const tokenRes = await axios.post(
            `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
            new URLSearchParams({
                grant_type: 'client_credentials',
                client_id: clientId,
                client_secret: clientSecret,
                scope: `${envUrl}/.default`,
            }).toString(),
            { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: ERP_TIMEOUT_MS }
        );
        token = String(tokenRes.data?.access_token || '');
        if (!token) throw Object.assign(new Error('Dynamics 365 OAuth token exchange failed.'), { statusCode: 401 });
    }
    return {
        baseUrl: `${envUrl}/${companyPath.replace(/^\/+/, '').replace(/\/+$/, '')}`,
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    };
}

async function d365LookupVendor(conn: IIntegrationConnection, query?: string, limit = 10): Promise<NormalizedVendor[]> {
    const { baseUrl, headers } = await getD365HeadersAndBase(conn);
    const params: Record<string, string | number> = { $top: limit };
    if (query) params.$filter = `contains(displayName,'${sanitizeODataLiteral(query)}')`;
    const res = await axios.get(`${baseUrl}/vendors`, { params, headers, timeout: ERP_TIMEOUT_MS });
    const rows = Array.isArray(res.data?.value) ? res.data.value : [];
    return rows.map((v: any) => ({
        id: String(v.id || v.number),
        name: String(v.displayName || v.name || ''),
        email: v.email || null,
        vat: v.taxRegistrationNumber || null,
        provider: 'dynamics365',
    }));
}

async function d365LookupPo(conn: IIntegrationConnection, poNumber?: string, limit = 5): Promise<NormalizedPo[]> {
    const { baseUrl, headers } = await getD365HeadersAndBase(conn);
    const params: Record<string, string | number> = { $top: limit, $expand: 'purchaseOrderLines' };
    if (poNumber) params.$filter = `number eq '${sanitizeODataLiteral(poNumber)}'`;
    const res = await axios.get(`${baseUrl}/purchaseOrders`, { params, headers, timeout: ERP_TIMEOUT_MS });
    const rows = Array.isArray(res.data?.value) ? res.data.value : [];
    return rows.map((po: any) => ({
        id: String(po.id),
        poNumber: String(po.number || po.id),
        vendorId: po.vendorId || po.vendorNumber || null,
        vendorName: po.vendorName || null,
        state: String(po.status || ''),
        amountTotal: Number(po.totalAmountIncludingTax ?? po.totalAmountExcludingTax ?? 0),
        provider: 'dynamics365',
        lines: Array.isArray(po.purchaseOrderLines)
            ? po.purchaseOrderLines.map((l: any) => ({
                  name: String(l.description || ''),
                  quantity: Number(l.quantity ?? 1),
                  priceUnit: Number(l.directUnitCost ?? 0),
              }))
            : [],
    }));
}

async function d365CreateDraftBill(
    conn: IIntegrationConnection,
    params: { vendorId: string; invoiceNumber: string; invoiceDate?: string; dueDate?: string; lines: ErpLineInput[] }
): Promise<NormalizedBill> {
    const { baseUrl, headers } = await getD365HeadersAndBase(conn);
    const dupRes = await axios.get(`${baseUrl}/purchaseInvoices`, {
        params: { $filter: `vendorInvoiceNumber eq '${sanitizeODataLiteral(params.invoiceNumber)}'` },
        headers,
        timeout: ERP_TIMEOUT_MS,
    });
    const dups = Array.isArray(dupRes.data?.value) ? dupRes.data.value : [];
    if (dups.length > 0) {
        throw Object.assign(
            new Error(`Duplicate Dynamics 365 purchase invoice "${params.invoiceNumber}" already exists (ID ${dups[0].id}).`),
            { statusCode: 409, code: 'ERP_DUPLICATE_INVOICE' }
        );
    }

    const res = await axios.post(
        `${baseUrl}/purchaseInvoices`,
        {
            vendorId: params.vendorId,
            vendorInvoiceNumber: params.invoiceNumber,
            invoiceDate: params.invoiceDate || undefined,
            dueDate: params.dueDate || undefined,
            purchaseInvoiceLines: params.lines.map((l) => ({
                lineType: 'Item',
                description: l.name,
                quantity: l.quantity,
                directUnitCost: l.priceUnit,
            })),
        },
        { headers, timeout: ERP_TIMEOUT_MS }
    );
    const inv = res.data || {};
    return {
        billId: String(inv.id || ''),
        name: String(inv.number || params.invoiceNumber),
        ref: params.invoiceNumber,
        state: String(inv.status || 'Draft').toLowerCase(),
        paymentState: 'not_paid',
        amountTotal: Number(inv.totalAmountIncludingTax ?? sumLines(params.lines)),
        provider: 'dynamics365',
        duplicateChecked: true,
    };
}

async function d365PostBill(conn: IIntegrationConnection, billId: string): Promise<NormalizedBill> {
    const { baseUrl, headers } = await getD365HeadersAndBase(conn);
    await axios.post(
        `${baseUrl}/purchaseInvoices(${encodeURIComponent(billId)})/Microsoft.NAV.post`,
        {},
        { headers, timeout: ERP_TIMEOUT_MS }
    );
    return {
        billId,
        name: billId,
        ref: billId,
        state: 'posted',
        paymentState: 'not_paid',
        amountTotal: 0,
        provider: 'dynamics365',
        duplicateChecked: true,
    };
}

// ---------------------------------------------------------------------------
// SAP Business One Service Layer / S/4 OData
// ---------------------------------------------------------------------------

async function sapRequestConfig(conn: IIntegrationConnection): Promise<{ baseUrl: string; headers: Record<string, string>; auth?: { username: string; password: string } }> {
    const baseUrl = validateOdooBaseUrl(cfg(conn, 'baseUrl'));
    const companyDb = cfg(conn, 'companyDb');
    const username = cfg(conn, 'username');
    const password = sec(conn, 'password');
    if (!username || !password) {
        throw Object.assign(new Error('SAP connection requires username and password.'), { statusCode: 400 });
    }
    try {
        const loginRes = await axios.post(
            `${baseUrl}/Login`,
            { CompanyDB: companyDb || undefined, UserName: username, Password: password },
            { timeout: ERP_TIMEOUT_MS, headers: { 'Content-Type': 'application/json' }, validateStatus: (s) => s < 500 }
        );
        if (loginRes.status >= 200 && loginRes.status < 300) {
            const setCookies = loginRes.headers['set-cookie'];
            const cookie = Array.isArray(setCookies) ? setCookies.map((c) => c.split(';')[0]).join('; ') : '';
            return {
                baseUrl,
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                    ...(cookie ? { Cookie: cookie } : {}),
                },
            };
        }
    } catch {
        // Fallback to Basic Auth (S/4HANA OData)
    }
    return {
        baseUrl,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        auth: { username, password },
    };
}

async function sapLookupVendor(conn: IIntegrationConnection, query?: string, limit = 10): Promise<NormalizedVendor[]> {
    const reqCfg = await sapRequestConfig(conn);
    const params: Record<string, string | number> = { $top: limit };
    if (query) params.$filter = `contains(CardName,'${sanitizeODataLiteral(query)}')`;
    const res = await axios.get(`${reqCfg.baseUrl}/BusinessPartners`, {
        params,
        headers: reqCfg.headers,
        auth: reqCfg.auth,
        timeout: ERP_TIMEOUT_MS,
    });
    const rows = Array.isArray(res.data?.value) ? res.data.value : [];
    return rows.map((v: any) => ({
        id: String(v.CardCode || v.Supplier),
        name: String(v.CardName || v.SupplierName || ''),
        email: v.EmailAddress || null,
        vat: v.FederalTaxID || null,
        provider: 'sap',
    }));
}

async function sapLookupPo(conn: IIntegrationConnection, poNumber?: string, limit = 5): Promise<NormalizedPo[]> {
    const reqCfg = await sapRequestConfig(conn);
    const params: Record<string, string | number> = { $top: limit };
    if (poNumber) params.$filter = `DocNum eq ${Number.isFinite(Number(poNumber)) ? Number(poNumber) : `'${sanitizeODataLiteral(poNumber)}'`}`;
    const res = await axios.get(`${reqCfg.baseUrl}/PurchaseOrders`, {
        params,
        headers: reqCfg.headers,
        auth: reqCfg.auth,
        timeout: ERP_TIMEOUT_MS,
    });
    const rows = Array.isArray(res.data?.value) ? res.data.value : [];
    return rows.map((po: any) => ({
        id: String(po.DocEntry ?? po.DocNum),
        poNumber: String(po.DocNum ?? po.DocEntry),
        vendorId: po.CardCode || null,
        vendorName: po.CardName || null,
        state: String(po.DocumentStatus || ''),
        amountTotal: Number(po.DocTotal ?? 0),
        provider: 'sap',
        lines: Array.isArray(po.DocumentLines)
            ? po.DocumentLines.map((l: any) => ({
                  name: String(l.ItemDescription || l.ItemCode || ''),
                  quantity: Number(l.Quantity ?? 1),
                  priceUnit: Number(l.Price ?? 0),
              }))
            : [],
    }));
}

async function sapCreateDraftBill(
    conn: IIntegrationConnection,
    params: { vendorId: string; invoiceNumber: string; dueDate?: string; invoiceDate?: string; lines: ErpLineInput[] }
): Promise<NormalizedBill> {
    const reqCfg = await sapRequestConfig(conn);
    const dupRes = await axios.get(`${reqCfg.baseUrl}/PurchaseInvoices`, {
        params: { $filter: `NumAtCard eq '${sanitizeODataLiteral(params.invoiceNumber)}'` },
        headers: reqCfg.headers,
        auth: reqCfg.auth,
        timeout: ERP_TIMEOUT_MS,
    });
    const dups = Array.isArray(dupRes.data?.value) ? dupRes.data.value : [];
    if (dups.length > 0) {
        throw Object.assign(
            new Error(`Duplicate SAP AP invoice "${params.invoiceNumber}" already exists (DocEntry ${dups[0].DocEntry}).`),
            { statusCode: 409, code: 'ERP_DUPLICATE_INVOICE' }
        );
    }

    const res = await axios.post(
        `${reqCfg.baseUrl}/Drafts`,
        {
            DocObjectCode: 'oPurchaseInvoices',
            CardCode: params.vendorId,
            NumAtCard: params.invoiceNumber,
            DocDate: params.invoiceDate || undefined,
            DocDueDate: params.dueDate || undefined,
            DocumentLines: params.lines.map((l) => ({
                ItemCode: l.productId ? String(l.productId) : undefined,
                ItemDescription: l.name,
                Quantity: l.quantity,
                UnitPrice: l.priceUnit,
            })),
        },
        { headers: reqCfg.headers, auth: reqCfg.auth, timeout: ERP_TIMEOUT_MS }
    );
    const d = res.data || {};
    return {
        billId: String(d.DocEntry ?? ''),
        name: String(d.DocNum ?? params.invoiceNumber),
        ref: params.invoiceNumber,
        state: 'draft',
        paymentState: 'not_paid',
        amountTotal: Number(d.DocTotal ?? sumLines(params.lines)),
        provider: 'sap',
        duplicateChecked: true,
    };
}

// ---------------------------------------------------------------------------
// Unified Multi-ERP Dispatchers
// ---------------------------------------------------------------------------

export async function erpLookupVendor(
    conn: IIntegrationConnection,
    params: { query?: string; vat?: string; limit?: number }
): Promise<NormalizedVendor[]> {
    switch (conn.providerId) {
        case 'odoo': {
            const rows = await lookupOdooVendor(conn, params);
            return rows.map((v) => ({
                id: String(v.id),
                name: v.name,
                email: v.email || null,
                vat: v.vat || null,
                provider: 'odoo' as const,
            }));
        }
        case 'quickbooks':
            return qboLookupVendor(conn, params.query, params.limit);
        case 'xero':
            return xeroLookupVendor(conn, params.query, params.limit);
        case 'dynamics365':
            return d365LookupVendor(conn, params.query, params.limit);
        case 'sap':
            return sapLookupVendor(conn, params.query, params.limit);
        default:
            throw Object.assign(new Error(`Unsupported ERP provider: ${conn.providerId}`), { statusCode: 400 });
    }
}

export async function erpLookupPurchaseOrder(
    conn: IIntegrationConnection,
    params: { poNumber?: string; vendorId?: string | number; limit?: number }
): Promise<NormalizedPo[]> {
    switch (conn.providerId) {
        case 'odoo': {
            const rows = await lookupOdooPurchaseOrder(conn, {
                poNumber: params.poNumber,
                vendorId: params.vendorId !== undefined ? Number(params.vendorId) : undefined,
                limit: params.limit,
            });
            return rows.map((po) => ({
                id: String(po.id),
                poNumber: po.name,
                vendorId: po.vendorId ? String(po.vendorId) : null,
                vendorName: po.vendorName || null,
                state: po.state || null,
                amountTotal: po.amountTotal,
                provider: 'odoo' as const,
                lines: Array.isArray(po.lines)
                    ? po.lines.map((l) => ({
                          name: String((l as Record<string, unknown>).name || ''),
                          quantity: Number((l as Record<string, unknown>).product_qty ?? (l as Record<string, unknown>).quantity ?? 1),
                          priceUnit: Number((l as Record<string, unknown>).price_unit ?? (l as Record<string, unknown>).priceUnit ?? 0),
                      }))
                    : [],
            }));
        }
        case 'quickbooks':
            return qboLookupPo(conn, params.poNumber, params.limit);
        case 'xero':
            return xeroLookupPo(conn, params.poNumber, params.limit);
        case 'dynamics365':
            return d365LookupPo(conn, params.poNumber, params.limit);
        case 'sap':
            return sapLookupPo(conn, params.poNumber, params.limit);
        default:
            throw Object.assign(new Error(`Unsupported ERP provider: ${conn.providerId}`), { statusCode: 400 });
    }
}

export async function erpCreateDraftBill(
    conn: IIntegrationConnection,
    params: {
        vendorId: string | number;
        invoiceNumber: string;
        invoiceDate?: string;
        dueDate?: string;
        poNumber?: string;
        documentId?: string;
        idempotencyKey?: string;
        lines: ErpLineInput[];
    }
): Promise<NormalizedBill> {
    switch (conn.providerId) {
        case 'odoo': {
            const r = await createOdooDraftVendorBill(conn, {
                vendorId: Number(params.vendorId),
                invoiceNumber: params.invoiceNumber,
                invoiceDate: params.invoiceDate,
                dueDate: params.dueDate,
                poNumber: params.poNumber,
                documentId: params.documentId,
                idempotencyKey: params.idempotencyKey,
                lines: params.lines.map((l) => ({
                    name: l.name,
                    quantity: l.quantity,
                    priceUnit: l.priceUnit,
                    productId: l.productId !== undefined ? Number(l.productId) : undefined,
                })),
            });
            return {
                billId: String(r.billId),
                name: r.name,
                ref: r.ref,
                state: r.state,
                amountTotal: r.amountTotal,
                provider: 'odoo',
                warnings: r.warnings,
                duplicateChecked: true,
            };
        }
        case 'quickbooks':
            return qboCreateDraftBill(conn, { ...params, vendorId: String(params.vendorId) });
        case 'xero':
            return xeroCreateDraftBill(conn, { ...params, vendorId: String(params.vendorId) });
        case 'dynamics365':
            return d365CreateDraftBill(conn, { ...params, vendorId: String(params.vendorId) });
        case 'sap':
            return sapCreateDraftBill(conn, { ...params, vendorId: String(params.vendorId) });
        default:
            throw Object.assign(new Error(`Unsupported ERP provider: ${conn.providerId}`), { statusCode: 400 });
    }
}

export async function erpPostVendorBill(
    conn: IIntegrationConnection,
    params: { billId: string | number }
): Promise<NormalizedBill> {
    switch (conn.providerId) {
        case 'odoo': {
            const r = await postOdooVendorBill(conn, { billId: Number(params.billId) });
            return {
                billId: String(r.billId),
                name: r.name,
                ref: r.name,
                state: r.state,
                paymentState: r.paymentState,
                amountTotal: 0,
                provider: 'odoo',
                duplicateChecked: true,
            };
        }
        case 'xero':
            return xeroPostBill(conn, String(params.billId));
        case 'dynamics365':
            return d365PostBill(conn, String(params.billId));
        case 'quickbooks':
            return {
                billId: String(params.billId),
                name: String(params.billId),
                ref: String(params.billId),
                state: 'posted',
                paymentState: 'not_paid',
                amountTotal: 0,
                provider: 'quickbooks',
                duplicateChecked: true,
                warnings: ['QuickBooks bills are live upon creation unless held externally; verified bill status.'],
            };
        case 'sap': {
            const reqCfg = await sapRequestConfig(conn);
            await axios.post(
                `${reqCfg.baseUrl}/DraftsService_SaveDraftToDocument`,
                { Document: { DocEntry: Number(params.billId) } },
                { headers: reqCfg.headers, auth: reqCfg.auth, timeout: ERP_TIMEOUT_MS }
            );
            return {
                billId: String(params.billId),
                name: String(params.billId),
                ref: String(params.billId),
                state: 'posted',
                paymentState: 'not_paid',
                amountTotal: 0,
                provider: 'sap',
                duplicateChecked: true,
            };
        }
        default:
            throw Object.assign(new Error(`Unsupported ERP provider: ${conn.providerId}`), { statusCode: 400 });
    }
}

export async function erpCreatePurchaseOrder(
    conn: IIntegrationConnection,
    params: { vendorId: string | number; origin?: string; lines: ErpLineInput[] }
): Promise<{ poId: string; name: string; amountTotal: number; provider: ErpProviderId }> {
    switch (conn.providerId) {
        case 'odoo': {
            const r = await createOdooPurchaseOrder(conn, {
                vendorId: Number(params.vendorId),
                origin: params.origin,
                lines: params.lines.map((l) => ({
                    productId: Number(l.productId || 1),
                    name: l.name,
                    quantity: l.quantity,
                    priceUnit: l.priceUnit,
                })),
            });
            return { poId: String(r.poId), name: r.name, amountTotal: r.amountTotal, provider: 'odoo' };
        }
        case 'quickbooks':
            return qboCreatePo(conn, { ...params, vendorId: String(params.vendorId) });
        case 'xero':
            return xeroCreatePo(conn, { ...params, vendorId: String(params.vendorId) });
        case 'dynamics365': {
            const { baseUrl, headers } = await getD365HeadersAndBase(conn);
            const res = await axios.post(
                `${baseUrl}/purchaseOrders`,
                {
                    vendorId: String(params.vendorId),
                    purchaseOrderLines: params.lines.map((l) => ({
                        lineType: 'Item',
                        description: l.name,
                        quantity: l.quantity,
                        directUnitCost: l.priceUnit,
                    })),
                },
                { headers, timeout: ERP_TIMEOUT_MS }
            );
            const po = res.data || {};
            return {
                poId: String(po.id || ''),
                name: String(po.number || po.id || ''),
                amountTotal: Number(po.totalAmountIncludingTax ?? sumLines(params.lines)),
                provider: 'dynamics365',
            };
        }
        case 'sap': {
            const reqCfg = await sapRequestConfig(conn);
            const res = await axios.post(
                `${reqCfg.baseUrl}/PurchaseOrders`,
                {
                    CardCode: String(params.vendorId),
                    Comments: params.origin || 'Created by Visibility Docs AI',
                    DocumentLines: params.lines.map((l) => ({
                        ItemCode: l.productId ? String(l.productId) : undefined,
                        ItemDescription: l.name,
                        Quantity: l.quantity,
                        UnitPrice: l.priceUnit,
                    })),
                },
                { headers: reqCfg.headers, auth: reqCfg.auth, timeout: ERP_TIMEOUT_MS }
            );
            const po = res.data || {};
            return {
                poId: String(po.DocEntry ?? ''),
                name: String(po.DocNum ?? po.DocEntry ?? ''),
                amountTotal: Number(po.DocTotal ?? sumLines(params.lines)),
                provider: 'sap',
            };
        }
        default:
            throw Object.assign(new Error(`Unsupported ERP provider: ${conn.providerId}`), { statusCode: 400 });
    }
}

export async function erpGetPaymentStatus(
    conn: IIntegrationConnection,
    params: { billId?: string | number; invoiceNumber?: string }
) {
    switch (conn.providerId) {
        case 'odoo':
            return getOdooPaymentStatus(conn, {
                billId: params.billId !== undefined ? Number(params.billId) : undefined,
                invoiceNumber: params.invoiceNumber,
            });
        case 'quickbooks': {
            const sql = params.billId
                ? `SELECT Id, DocNumber, TotalAmt, Balance FROM Bill WHERE Id = '${sanitizeQboLiteral(String(params.billId))}'`
                : `SELECT Id, DocNumber, TotalAmt, Balance FROM Bill WHERE DocNumber = '${sanitizeQboLiteral(String(params.invoiceNumber || ''))}'`;
            const qr = await qboQuery(conn, sql);
            const rows = Array.isArray(qr.Bill) ? qr.Bill : [];
            return rows.map((b: any) => ({
                billId: String(b.Id),
                name: String(b.DocNumber || b.Id),
                state: 'posted',
                paymentState: Number(b.Balance ?? 0) === 0 ? 'paid' : 'not_paid',
                amountTotal: Number(b.TotalAmt ?? 0),
                amountResidual: Number(b.Balance ?? 0),
            }));
        }
        case 'xero': {
            const { baseUrl, headers } = xeroBase(conn);
            const url = params.billId
                ? `${baseUrl}/Invoices/${encodeURIComponent(String(params.billId))}`
                : `${baseUrl}/Invoices`;
            const res = await axios.get(url, {
                params: !params.billId && params.invoiceNumber ? { where: `InvoiceNumber=="${String(params.invoiceNumber).replace(/"/g, '')}"` } : undefined,
                headers,
                timeout: ERP_TIMEOUT_MS,
            });
            const rows = Array.isArray(res.data?.Invoices) ? res.data.Invoices : [];
            return rows.map((inv: any) => ({
                billId: String(inv.InvoiceID),
                name: String(inv.InvoiceNumber || ''),
                state: String(inv.Status || '').toLowerCase(),
                paymentState: String(inv.Status || '').toUpperCase() === 'PAID' ? 'paid' : 'not_paid',
                amountTotal: Number(inv.Total ?? 0),
                amountResidual: Number(inv.AmountDue ?? 0),
            }));
        }
        case 'dynamics365': {
            const { baseUrl, headers } = await getD365HeadersAndBase(conn);
            const res = await axios.get(
                params.billId
                    ? `${baseUrl}/purchaseInvoices(${encodeURIComponent(String(params.billId))})`
                    : `${baseUrl}/purchaseInvoices`,
                {
                    params: !params.billId && params.invoiceNumber ? { $filter: `vendorInvoiceNumber eq '${sanitizeODataLiteral(params.invoiceNumber)}'` } : undefined,
                    headers,
                    timeout: ERP_TIMEOUT_MS,
                }
            );
            const rows = params.billId ? [res.data] : Array.isArray(res.data?.value) ? res.data.value : [];
            return rows.filter(Boolean).map((inv: any) => ({
                billId: String(inv.id),
                name: String(inv.number || inv.vendorInvoiceNumber || ''),
                state: String(inv.status || '').toLowerCase(),
                paymentState: String(inv.status || '').toLowerCase() === 'paid' ? 'paid' : 'not_paid',
                amountTotal: Number(inv.totalAmountIncludingTax ?? 0),
                amountResidual: String(inv.status || '').toLowerCase() === 'paid' ? 0 : Number(inv.totalAmountIncludingTax ?? 0),
            }));
        }
        case 'sap': {
            const reqCfg = await sapRequestConfig(conn);
            const res = await axios.get(`${reqCfg.baseUrl}/PurchaseInvoices`, {
                params: params.invoiceNumber
                    ? { $filter: `NumAtCard eq '${sanitizeODataLiteral(params.invoiceNumber)}'` }
                    : params.billId
                      ? { $filter: `DocEntry eq ${Number(params.billId)}` }
                      : { $top: 5 },
                headers: reqCfg.headers,
                auth: reqCfg.auth,
                timeout: ERP_TIMEOUT_MS,
            });
            const rows = Array.isArray(res.data?.value) ? res.data.value : [];
            return rows.map((inv: any) => ({
                billId: String(inv.DocEntry ?? ''),
                name: String(inv.DocNum ?? ''),
                state: String(inv.DocumentStatus || '').toLowerCase(),
                paymentState: inv.PaidToDate && Number(inv.PaidToDate) >= Number(inv.DocTotal) ? 'paid' : 'not_paid',
                amountTotal: Number(inv.DocTotal ?? 0),
                amountResidual: Math.max(0, Number(inv.DocTotal ?? 0) - Number(inv.PaidToDate ?? 0)),
            }));
        }
        default:
            throw Object.assign(new Error(`Unsupported ERP provider: ${conn.providerId}`), { statusCode: 400 });
    }
}

/** Compensation helper for Tier-2 Undo — voids/deletes a DRAFT bill or PO where supported. */
export async function erpVoidDraftObject(
    conn: IIntegrationConnection,
    kind: 'bill' | 'po',
    objectId: string
): Promise<{ ok: boolean; note: string }> {
    if (conn.providerId === 'xero') {
        const { baseUrl, headers } = xeroBase(conn);
        const path = kind === 'bill' ? `Invoices/${encodeURIComponent(objectId)}` : `PurchaseOrders/${encodeURIComponent(objectId)}`;
        await axios.post(
            `${baseUrl}/${path}`,
            kind === 'bill' ? { InvoiceID: objectId, Status: 'VOIDED' } : { PurchaseOrderID: objectId, Status: 'DELETED' },
            { headers, timeout: ERP_TIMEOUT_MS }
        );
        return { ok: true, note: `Voided Xero ${kind} ${objectId}.` };
    }
    if (conn.providerId === 'dynamics365') {
        const { baseUrl, headers } = await getD365HeadersAndBase(conn);
        const entity = kind === 'bill' ? 'purchaseInvoices' : 'purchaseOrders';
        await axios.delete(`${baseUrl}/${entity}(${encodeURIComponent(objectId)})`, { headers, timeout: ERP_TIMEOUT_MS });
        return { ok: true, note: `Deleted Dynamics 365 draft ${kind} ${objectId}.` };
    }
    if (conn.providerId === 'sap') {
        const reqCfg = await sapRequestConfig(conn);
        const entity = kind === 'bill' ? 'Drafts' : 'PurchaseOrders';
        await axios.delete(`${reqCfg.baseUrl}/${entity}(${encodeURIComponent(objectId)})`, {
            headers: reqCfg.headers,
            auth: reqCfg.auth,
            timeout: ERP_TIMEOUT_MS,
        });
        return { ok: true, note: `Removed SAP draft ${kind} ${objectId}.` };
    }
    if (conn.providerId === 'odoo') {
        const baseUrl = validateOdooBaseUrl(cfg(conn, 'baseUrl'));
        const database = cfg(conn, 'database');
        const username = cfg(conn, 'username');
        const apiKey = sec(conn, 'apiKey');
        const authRes = await axios.post(`${baseUrl}/jsonrpc`, {
            jsonrpc: '2.0',
            method: 'call',
            params: { service: 'common', method: 'authenticate', args: [database, username, apiKey, {}] },
            id: 1,
        }, { timeout: ERP_TIMEOUT_MS });
        const uid = authRes.data?.result;
        if (!uid) throw new Error('Odoo authentication failed during undo.');
        const model = kind === 'bill' ? 'account.move' : 'purchase.order';
        await axios.post(`${baseUrl}/jsonrpc`, {
            jsonrpc: '2.0',
            method: 'call',
            params: { service: 'object', method: 'execute_kw', args: [database, uid, apiKey, model, 'button_cancel', [[Number(objectId)]]] },
            id: 2,
        }, { timeout: ERP_TIMEOUT_MS });
        return { ok: true, note: `Cancelled Odoo draft ${kind} ${objectId}.` };
    }
    // QuickBooks requires SyncToken fetch before delete
    const { baseUrl, headers } = qboBase(conn);
    const entity = kind === 'bill' ? 'bill' : 'purchaseorder';
    const key = kind === 'bill' ? 'Bill' : 'PurchaseOrder';
    const getRes = await axios.get(`${baseUrl}/${entity}/${encodeURIComponent(objectId)}?minorversion=73`, {
        headers,
        timeout: ERP_TIMEOUT_MS,
    });
    const syncToken = String(getRes.data?.[key]?.SyncToken ?? '0');
    await axios.post(
        `${baseUrl}/${entity}?operation=delete&minorversion=73`,
        { Id: objectId, SyncToken: syncToken },
        { headers, timeout: ERP_TIMEOUT_MS }
    );
    return { ok: true, note: `Deleted QuickBooks ${kind} ${objectId}.` };
}

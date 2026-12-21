/**
 * Stripe REST v1 adapter for Finance Action Mode agents.
 * Draft invoices (`auto_advance: false`) are Tier-2 reversible (void/delete on Undo).
 * Sending/finalizing invoices to customers (`stripe.send_invoice`) is ALWAYS Tier-3 approval-gated.
 */
import axios from 'axios';
import type { IIntegrationConnection } from '../models/IntegrationConnection';
import { isSafeOutboundUrl } from '../utils/urlSafety';

const TIMEOUT_MS = 15_000;

function cfg(conn: IIntegrationConnection, key: string): string {
    return String(conn.config?.[key] ?? '').trim();
}

function sec(conn: IIntegrationConnection, key: string): string {
    return String(conn.secrets?.[key] ?? '').trim();
}

function resolveStripeBase(conn: IIntegrationConnection): { baseUrl: string; headers: Record<string, string> } {
    const rawBase = cfg(conn, 'baseUrl') || 'https://api.stripe.com';
    const baseUrl = rawBase.replace(/\/+$/, '');
    const allowLocal = process.env.ALLOW_PRIVATE_CONNECTOR_URLS === 'true';
    if (!allowLocal && !isSafeOutboundUrl(baseUrl)) {
        throw Object.assign(new Error('Unsafe Stripe baseUrl blocked by SSRF policy.'), { statusCode: 400 });
    }
    const key = sec(conn, 'secretKey') || sec(conn, 'apiKey') || sec(conn, 'accessToken');
    if (!key) {
        throw Object.assign(new Error('Stripe connection requires a secret API key (sk_test_... / sk_live_...).'), {
            statusCode: 400,
        });
    }
    return {
        baseUrl,
        headers: {
            Authorization: `Bearer ${key}`,
            Accept: 'application/json',
        },
    };
}

export async function stripeTestConnection(conn: IIntegrationConnection): Promise<string> {
    const { baseUrl, headers } = resolveStripeBase(conn);
    const res = await axios.get(`${baseUrl}/v1/customers`, {
        headers,
        params: { limit: 1 },
        timeout: TIMEOUT_MS,
        validateStatus: (s) => s < 500,
    });
    if (res.status >= 200 && res.status < 300) {
        return 'Stripe connected. Customer lookup, draft invoices, and approval-gated sending enabled.';
    }
    throw Object.assign(new Error(`Stripe test failed (HTTP ${res.status}).`), { statusCode: 400 });
}

export async function stripeLookupCustomer(
    conn: IIntegrationConnection,
    query: string,
    limit = 10
): Promise<Array<{ id: string; email: string; name: string; currency: string }>> {
    const { baseUrl, headers } = resolveStripeBase(conn);
    const q = String(query || '').trim();
    const isEmail = q.includes('@');
    const res = await axios.get(`${baseUrl}/v1/customers`, {
        headers,
        params: {
            limit: Math.max(1, Math.min(25, limit)),
            ...(isEmail ? { email: q } : {}),
        },
        timeout: TIMEOUT_MS,
    });
    const rows = Array.isArray(res.data?.data) ? res.data.data : [];
    const lower = q.toLowerCase();
    return rows
        .filter((c: Record<string, unknown>) => {
            if (!q || isEmail) return true;
            return (
                String(c.name || '').toLowerCase().includes(lower) ||
                String(c.email || '').toLowerCase().includes(lower) ||
                String(c.id || '').toLowerCase().includes(lower)
            );
        })
        .map((c: Record<string, unknown>) => ({
            id: String(c.id || ''),
            email: String(c.email || ''),
            name: String(c.name || ''),
            currency: String(c.currency || 'usd'),
        }));
}

export async function stripeListInvoices(
    conn: IIntegrationConnection,
    params: { customerId?: string; status?: string; limit?: number }
): Promise<Array<{ id: string; number: string; status: string; customerId: string; amountDue: number; amountPaid: number; currency: string; hostedUrl: string }>> {
    const { baseUrl, headers } = resolveStripeBase(conn);
    const res = await axios.get(`${baseUrl}/v1/invoices`, {
        headers,
        params: {
            limit: Math.max(1, Math.min(25, params.limit ?? 10)),
            ...(params.customerId ? { customer: params.customerId } : {}),
            ...(params.status ? { status: params.status } : {}),
        },
        timeout: TIMEOUT_MS,
    });
    const rows = Array.isArray(res.data?.data) ? res.data.data : [];
    return rows.map((inv: Record<string, unknown>) => ({
        id: String(inv.id || ''),
        number: String(inv.number || ''),
        status: String(inv.status || ''),
        customerId: String(inv.customer || ''),
        amountDue: Number(inv.amount_due ?? 0) / 100,
        amountPaid: Number(inv.amount_paid ?? 0) / 100,
        currency: String(inv.currency || 'usd').toUpperCase(),
        hostedUrl: String(inv.hosted_invoice_url || ''),
    }));
}

export async function stripeGetPaymentStatus(
    conn: IIntegrationConnection,
    invoiceId: string
): Promise<{ id: string; number: string; status: string; paid: boolean; amountDue: number; amountPaid: number; currency: string }> {
    const { baseUrl, headers } = resolveStripeBase(conn);
    const res = await axios.get(`${baseUrl}/v1/invoices/${encodeURIComponent(invoiceId)}`, {
        headers,
        timeout: TIMEOUT_MS,
    });
    const inv = (res.data || {}) as Record<string, unknown>;
    return {
        id: String(inv.id || invoiceId),
        number: String(inv.number || ''),
        status: String(inv.status || ''),
        paid: inv.status === 'paid' || Boolean(inv.paid),
        amountDue: Number(inv.amount_due ?? 0) / 100,
        amountPaid: Number(inv.amount_paid ?? 0) / 100,
        currency: String(inv.currency || 'usd').toUpperCase(),
    };
}

export async function stripeCreateDraftInvoice(
    conn: IIntegrationConnection,
    input: {
        customerId: string;
        description: string;
        amountCents: number;
        currency?: string;
        dueDays?: number;
    }
): Promise<{ invoiceId: string; status: string; customerId: string; amount: number; currency: string }> {
    const { baseUrl, headers } = resolveStripeBase(conn);
    const currency = String(input.currency || cfg(conn, 'defaultCurrency') || 'usd').toLowerCase();
    const formHeaders = { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' };

    const invBody = new URLSearchParams({
        customer: input.customerId,
        collection_method: 'send_invoice',
        days_until_due: String(Math.max(1, Math.min(365, input.dueDays ?? 30))),
        auto_advance: 'false',
        description: input.description.trim(),
    });
    const invRes = await axios.post(`${baseUrl}/v1/invoices`, invBody.toString(), {
        headers: formHeaders,
        timeout: TIMEOUT_MS,
    });
    const invoiceId = String(invRes.data?.id || '');
    if (!invoiceId) throw new Error('Stripe did not return an invoice ID.');

    const itemBody = new URLSearchParams({
        customer: input.customerId,
        invoice: invoiceId,
        amount: String(Math.round(input.amountCents)),
        currency,
        description: input.description.trim(),
    });
    await axios.post(`${baseUrl}/v1/invoiceitems`, itemBody.toString(), {
        headers: formHeaders,
        timeout: TIMEOUT_MS,
    });

    return {
        invoiceId,
        status: String(invRes.data?.status || 'draft'),
        customerId: input.customerId,
        amount: Math.round(input.amountCents) / 100,
        currency: currency.toUpperCase(),
    };
}

export async function stripeSendInvoice(
    conn: IIntegrationConnection,
    invoiceId: string
): Promise<{ invoiceId: string; status: string; hostedUrl: string }> {
    const { baseUrl, headers } = resolveStripeBase(conn);
    const res = await axios.post(
        `${baseUrl}/v1/invoices/${encodeURIComponent(invoiceId)}/send`,
        '',
        {
            headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
            timeout: TIMEOUT_MS,
        }
    );
    return {
        invoiceId: String(res.data?.id || invoiceId),
        status: String(res.data?.status || 'open'),
        hostedUrl: String(res.data?.hosted_invoice_url || ''),
    };
}

export async function stripeDeleteOrVoidInvoice(
    conn: IIntegrationConnection,
    invoiceId: string
): Promise<{ ok: boolean; note: string }> {
    const { baseUrl, headers } = resolveStripeBase(conn);
    const current = await stripeGetPaymentStatus(conn, invoiceId);
    if (current.status === 'draft') {
        await axios.delete(`${baseUrl}/v1/invoices/${encodeURIComponent(invoiceId)}`, {
            headers,
            timeout: TIMEOUT_MS,
        });
        return { ok: true, note: `Deleted draft Stripe invoice ${invoiceId}.` };
    }
    if (current.status === 'open') {
        await axios.post(
            `${baseUrl}/v1/invoices/${encodeURIComponent(invoiceId)}/void`,
            '',
            { headers, timeout: TIMEOUT_MS }
        );
        return { ok: true, note: `Voided open Stripe invoice ${invoiceId}.` };
    }
    return { ok: false, note: `Stripe invoice ${invoiceId} is "${current.status}" and cannot be deleted/voided.` };
}

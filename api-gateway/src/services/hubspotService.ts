/**
 * HubSpot CRM REST v3 adapter for Finance, Legal, and Marketing Action Mode agents.
 * Supports Private App tokens and OAuth 2.0 access tokens stored in `IntegrationConnection.secrets`.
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

function resolveHubSpotBase(conn: IIntegrationConnection): { baseUrl: string; headers: Record<string, string> } {
    const rawBase = cfg(conn, 'baseUrl') || 'https://api.hubapi.com';
    const baseUrl = rawBase.replace(/\/+$/, '');
    const allowLocal = process.env.ALLOW_PRIVATE_CONNECTOR_URLS === 'true';
    if (!allowLocal && !isSafeOutboundUrl(baseUrl)) {
        throw Object.assign(new Error('Unsafe HubSpot baseUrl blocked by SSRF policy.'), { statusCode: 400 });
    }
    const token = sec(conn, 'accessToken') || sec(conn, 'apiKey') || sec(conn, 'apiToken');
    if (!token) {
        throw Object.assign(new Error('HubSpot connection requires an accessToken or Private App apiKey.'), {
            statusCode: 400,
        });
    }
    return {
        baseUrl,
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
        },
    };
}

export async function hubspotTestConnection(conn: IIntegrationConnection): Promise<string> {
    const { baseUrl, headers } = resolveHubSpotBase(conn);
    const res = await axios.get(`${baseUrl}/crm/v3/objects/contacts`, {
        headers,
        params: { limit: 1 },
        timeout: TIMEOUT_MS,
        validateStatus: (s) => s < 500,
    });
    if (res.status >= 200 && res.status < 300) {
        return 'HubSpot CRM connected. Contact, deal, and note actions enabled.';
    }
    throw Object.assign(new Error(`HubSpot test failed (HTTP ${res.status}).`), { statusCode: 400 });
}

export async function hubspotLookupContact(
    conn: IIntegrationConnection,
    query: string,
    limit = 10
): Promise<Array<{ id: string; email: string; firstName: string; lastName: string; company: string; lifecycleStage: string }>> {
    const { baseUrl, headers } = resolveHubSpotBase(conn);
    const res = await axios.post(
        `${baseUrl}/crm/v3/objects/contacts/search`,
        {
            query: String(query || '').trim(),
            limit: Math.max(1, Math.min(25, limit)),
            properties: ['email', 'firstname', 'lastname', 'company', 'lifecyclestage'],
        },
        { headers, timeout: TIMEOUT_MS }
    );
    const results = Array.isArray(res.data?.results) ? res.data.results : [];
    return results.map((r: Record<string, unknown>) => {
        const p = (r.properties as Record<string, unknown>) || {};
        return {
            id: String(r.id || ''),
            email: String(p.email || ''),
            firstName: String(p.firstname || ''),
            lastName: String(p.lastname || ''),
            company: String(p.company || ''),
            lifecycleStage: String(p.lifecyclestage || ''),
        };
    });
}

export async function hubspotLookupDeal(
    conn: IIntegrationConnection,
    query: string,
    limit = 10
): Promise<Array<{ id: string; dealName: string; amount: number | null; stage: string; pipeline: string; closeDate: string }>> {
    const { baseUrl, headers } = resolveHubSpotBase(conn);
    const res = await axios.post(
        `${baseUrl}/crm/v3/objects/deals/search`,
        {
            query: String(query || '').trim(),
            limit: Math.max(1, Math.min(25, limit)),
            properties: ['dealname', 'amount', 'dealstage', 'pipeline', 'closedate'],
        },
        { headers, timeout: TIMEOUT_MS }
    );
    const results = Array.isArray(res.data?.results) ? res.data.results : [];
    return results.map((r: Record<string, unknown>) => {
        const p = (r.properties as Record<string, unknown>) || {};
        return {
            id: String(r.id || ''),
            dealName: String(p.dealname || ''),
            amount: p.amount !== undefined && p.amount !== null && p.amount !== '' ? Number(p.amount) : null,
            stage: String(p.dealstage || ''),
            pipeline: String(p.pipeline || ''),
            closeDate: String(p.closedate || ''),
        };
    });
}

export async function hubspotUpsertContact(
    conn: IIntegrationConnection,
    input: {
        email: string;
        firstName?: string;
        lastName?: string;
        company?: string;
        lifecycleStage?: string;
    }
): Promise<{ id: string; email: string; created: boolean }> {
    const { baseUrl, headers } = resolveHubSpotBase(conn);
    const properties: Record<string, string> = { email: input.email.trim().toLowerCase() };
    if (input.firstName) properties.firstname = input.firstName.trim();
    if (input.lastName) properties.lastname = input.lastName.trim();
    if (input.company) properties.company = input.company.trim();
    if (input.lifecycleStage) properties.lifecyclestage = input.lifecycleStage.trim();

    const existing = await hubspotLookupContact(conn, properties.email, 5);
    const match = existing.find((c) => c.email.toLowerCase() === properties.email);
    if (match?.id) {
        const res = await axios.patch(
            `${baseUrl}/crm/v3/objects/contacts/${encodeURIComponent(match.id)}`,
            { properties },
            { headers, timeout: TIMEOUT_MS }
        );
        return { id: String(res.data?.id || match.id), email: properties.email, created: false };
    }

    const res = await axios.post(
        `${baseUrl}/crm/v3/objects/contacts`,
        { properties },
        { headers, timeout: TIMEOUT_MS }
    );
    return { id: String(res.data?.id || ''), email: properties.email, created: true };
}

export async function hubspotCreateDeal(
    conn: IIntegrationConnection,
    input: {
        dealName: string;
        amount?: number;
        stage?: string;
        pipeline?: string;
        closeDate?: string;
    }
): Promise<{ id: string; dealName: string; stage: string; amount: number | null }> {
    const { baseUrl, headers } = resolveHubSpotBase(conn);
    const properties: Record<string, string> = {
        dealname: input.dealName.trim(),
        dealstage: (input.stage || cfg(conn, 'defaultDealStage') || 'appointmentscheduled').trim(),
        pipeline: (input.pipeline || cfg(conn, 'defaultPipeline') || 'default').trim(),
    };
    if (typeof input.amount === 'number' && Number.isFinite(input.amount)) {
        properties.amount = String(input.amount);
    }
    if (input.closeDate) {
        properties.closedate = input.closeDate.trim();
    }

    const res = await axios.post(
        `${baseUrl}/crm/v3/objects/deals`,
        { properties },
        { headers, timeout: TIMEOUT_MS }
    );
    return {
        id: String(res.data?.id || ''),
        dealName: properties.dealname,
        stage: properties.dealstage,
        amount: typeof input.amount === 'number' ? input.amount : null,
    };
}

export async function hubspotLogNote(
    conn: IIntegrationConnection,
    input: { body: string; contactId?: string; dealId?: string }
): Promise<{ noteId: string; associatedContactId: string | null; associatedDealId: string | null }> {
    const { baseUrl, headers } = resolveHubSpotBase(conn);
    const associations: Array<Record<string, unknown>> = [];
    if (input.contactId) {
        associations.push({
            to: { id: String(input.contactId) },
            types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 202 }],
        });
    }
    if (input.dealId) {
        associations.push({
            to: { id: String(input.dealId) },
            types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 214 }],
        });
    }

    const res = await axios.post(
        `${baseUrl}/crm/v3/objects/notes`,
        {
            properties: {
                hs_timestamp: new Date().toISOString(),
                hs_note_body: input.body.trim(),
            },
            ...(associations.length ? { associations } : {}),
        },
        { headers, timeout: TIMEOUT_MS }
    );
    return {
        noteId: String(res.data?.id || ''),
        associatedContactId: input.contactId || null,
        associatedDealId: input.dealId || null,
    };
}

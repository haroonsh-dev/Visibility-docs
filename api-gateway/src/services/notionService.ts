/**
 * Notion REST v1 adapter for Marketing, HR, Legal, and Compliance Action Mode agents.
 * Supports Internal Integration tokens and OAuth 2.0 access tokens.
 */
import axios from 'axios';
import type { IIntegrationConnection } from '../models/IntegrationConnection';
import { isSafeOutboundUrl } from '../utils/urlSafety';

const TIMEOUT_MS = 15_000;
const NOTION_VERSION = '2022-06-28';

function cfg(conn: IIntegrationConnection, key: string): string {
    return String(conn.config?.[key] ?? '').trim();
}

function sec(conn: IIntegrationConnection, key: string): string {
    return String(conn.secrets?.[key] ?? '').trim();
}

function resolveNotionBase(conn: IIntegrationConnection): { baseUrl: string; headers: Record<string, string> } {
    const rawBase = cfg(conn, 'baseUrl') || 'https://api.notion.com';
    const baseUrl = rawBase.replace(/\/+$/, '');
    const allowLocal = process.env.ALLOW_PRIVATE_CONNECTOR_URLS === 'true';
    if (!allowLocal && !isSafeOutboundUrl(baseUrl)) {
        throw Object.assign(new Error('Unsafe Notion baseUrl blocked by SSRF policy.'), { statusCode: 400 });
    }
    const token = sec(conn, 'accessToken') || sec(conn, 'apiKey') || sec(conn, 'apiToken');
    if (!token) {
        throw Object.assign(new Error('Notion connection requires an accessToken or Internal Integration Token.'), {
            statusCode: 400,
        });
    }
    return {
        baseUrl,
        headers: {
            Authorization: `Bearer ${token}`,
            'Notion-Version': NOTION_VERSION,
            'Content-Type': 'application/json',
            Accept: 'application/json',
        },
    };
}

function extractNotionTitle(obj: Record<string, unknown>): string {
    const props = (obj.properties as Record<string, Record<string, unknown>> | undefined) || {};
    for (const val of Object.values(props)) {
        if (val?.type === 'title' && Array.isArray(val.title)) {
            const txt = val.title.map((t: Record<string, unknown>) => String(t.plain_text || '')).join('').trim();
            if (txt) return txt;
        }
    }
    if (Array.isArray(obj.title)) {
        const txt = (obj.title as Array<Record<string, unknown>>)
            .map((t) => String(t.plain_text || ''))
            .join('')
            .trim();
        if (txt) return txt;
    }
    return 'Untitled';
}

export async function notionTestConnection(conn: IIntegrationConnection): Promise<string> {
    const { baseUrl, headers } = resolveNotionBase(conn);
    const res = await axios.post(
        `${baseUrl}/v1/search`,
        { page_size: 1 },
        { headers, timeout: TIMEOUT_MS, validateStatus: (s) => s < 500 }
    );
    if (res.status >= 200 && res.status < 300) {
        return 'Notion connected. Page search and draft creation enabled.';
    }
    throw Object.assign(new Error(`Notion test failed (HTTP ${res.status}).`), { statusCode: 400 });
}

export async function notionSearchPages(
    conn: IIntegrationConnection,
    query: string,
    pageSize = 10
): Promise<Array<{ id: string; object: string; title: string; url: string }>> {
    const { baseUrl, headers } = resolveNotionBase(conn);
    const res = await axios.post(
        `${baseUrl}/v1/search`,
        {
            query: String(query || '').trim(),
            page_size: Math.max(1, Math.min(25, pageSize)),
        },
        { headers, timeout: TIMEOUT_MS }
    );
    const results = Array.isArray(res.data?.results) ? res.data.results : [];
    return results.map((r: Record<string, unknown>) => ({
        id: String(r.id || ''),
        object: String(r.object || 'page'),
        title: extractNotionTitle(r),
        url: String(r.url || ''),
    }));
}

export async function notionCreatePage(
    conn: IIntegrationConnection,
    input: {
        parentPageId?: string;
        parentDatabaseId?: string;
        title: string;
        content?: string;
    }
): Promise<{ pageId: string; title: string; url: string }> {
    const { baseUrl, headers } = resolveNotionBase(conn);
    const parentDbId = input.parentDatabaseId || cfg(conn, 'defaultDatabaseId');
    const parentPageId = input.parentPageId || cfg(conn, 'defaultPageId');

    if (!parentDbId && !parentPageId) {
        throw Object.assign(
            new Error('Notion page creation requires parentPageId, parentDatabaseId, or a default configured on the connection.'),
            { statusCode: 400 }
        );
    }

    const parent = parentDbId ? { database_id: parentDbId } : { page_id: parentPageId };
    const titlePropKey = parentDbId ? 'Name' : 'title';
    const children = input.content
        ? input.content
              .split(/\n{2,}/)
              .map((chunk) => chunk.trim())
              .filter(Boolean)
              .slice(0, 20)
              .map((chunk) => ({
                  object: 'block',
                  type: 'paragraph',
                  paragraph: {
                      rich_text: [{ type: 'text', text: { content: chunk.slice(0, 1900) } }],
                  },
              }))
        : [];

    const res = await axios.post(
        `${baseUrl}/v1/pages`,
        {
            parent,
            properties: {
                [titlePropKey]: {
                    title: [{ type: 'text', text: { content: input.title.trim().slice(0, 200) } }],
                },
            },
            ...(children.length ? { children } : {}),
        },
        { headers, timeout: TIMEOUT_MS }
    );

    return {
        pageId: String(res.data?.id || ''),
        title: input.title.trim(),
        url: String(res.data?.url || ''),
    };
}

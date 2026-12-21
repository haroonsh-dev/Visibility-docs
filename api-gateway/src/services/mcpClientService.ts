/**
 * Visibility Docs MCP Client Manager (Step 5).
 *
 * Connects to org-configured remote MCP servers (Streamable HTTP or SSE)
 * using @modelcontextprotocol/sdk, discovers tool schemas, enforces per-tool
 * "Tools & Stakes" policies (`auto` / `auto_audit` / `require_approval` / `disabled`)
 * and agent scoping, and adapts remote tools into `ToolDefinition` items for
 * the durable action-agent runtime.
 */
import crypto from 'crypto';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import McpServerConnection, {
    type IMcpDiscoveredTool,
    type IMcpServerConnection,
    type McpAuthType,
    type McpToolPolicy,
} from '../models/McpServerConnection';
import { decryptSecretJson, encryptSecretJson, maskSecretValue } from '../utils/secretBox';
import { recordActivity } from './activityLog';
import logger from '../utils/logger';
import type { AgentToolRiskTier } from '../models/AgentRun';
import type { ToolDefinition, ToolExecutionOutput } from '../agentRuntime/types';

const DEFAULT_MCP_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_CHARS = 12_000;

export const ALLOWED_MCP_AGENT_IDS = [
    '*',
    'finance_agent',
    'hr_agent',
    'compliance_agent',
    'procurement_agent',
    'legal_agent',
    'other_agent',
] as const;

export function slugifyServerName(name: string): string {
    const cleaned = String(name || '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 24);
    return cleaned || 'server';
}

export function buildQualifiedToolName(slug: string, rawName: string): string {
    const safeSlug = slugifyServerName(slug).slice(0, 20);
    const safeRaw = String(rawName || '')
        .trim()
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '');
    const candidate = `mcp__${safeSlug}__${safeRaw || 'tool'}`;
    if (candidate.length <= 64 && safeRaw === String(rawName || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_')) {
        return candidate;
    }
    const hash = crypto.createHash('sha1').update(`${slug}:${rawName}`).digest('hex').slice(0, 6);
    const maxRawLen = Math.max(4, 64 - `mcp__${safeSlug}__`.length - 7);
    return `mcp__${safeSlug}__${(safeRaw || 'tool').slice(0, maxRawLen)}_${hash}`;
}

export function defaultPolicyForAnnotations(
    readOnlyHint: boolean,
    destructiveHint: boolean
): McpToolPolicy {
    if (readOnlyHint && !destructiveHint) return 'auto';
    return 'require_approval';
}

export function policyToRiskTier(policy: McpToolPolicy): AgentToolRiskTier {
    if (policy === 'auto') return 'read';
    if (policy === 'auto_audit') return 'low_risk_mutate';
    return 'high_risk';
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

export function validateMcpServerUrl(rawUrl: string): URL {
    let parsed: URL;
    try {
        parsed = new URL(String(rawUrl || '').trim());
    } catch {
        throw Object.assign(new Error('Invalid MCP server URL.'), { statusCode: 400 });
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw Object.assign(new Error('MCP server URL must use https:// or http://.'), {
            statusCode: 400,
        });
    }

    const host = parsed.hostname.toLowerCase();
    const isProd = process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'prod';
    const allowLocal = !isProd || process.env.MCP_ALLOW_LOCALHOST === 'true';
    const allowPrivate = process.env.MCP_ALLOW_PRIVATE_NETWORK === 'true';

    // Always block cloud metadata endpoints
    if (
        host === 'metadata.google.internal' ||
        host === 'metadata.goog' ||
        host === '169.254.169.254' ||
        host.startsWith('169.254.')
    ) {
        throw Object.assign(new Error('Blocked MCP server URL (metadata/link-local host).'), {
            statusCode: 400,
        });
    }

    const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    if (isLoopback && !allowLocal) {
        throw Object.assign(
            new Error('Localhost MCP endpoints are disabled in production.'),
            { statusCode: 400 }
        );
    }

    if (parsed.protocol === 'http:' && !isLoopback && !allowPrivate) {
        throw Object.assign(
            new Error('Remote MCP servers must use https:// (http:// is allowed only for localhost).'),
            { statusCode: 400 }
        );
    }

    if (!isLoopback && !allowPrivate && isPrivateIpv4(host)) {
        throw Object.assign(
            new Error('Private network IP addresses are blocked for MCP server URLs.'),
            { statusCode: 400 }
        );
    }

    return parsed;
}

export function encryptMcpCredentials(params: {
    authType: McpAuthType;
    bearerToken?: string | null;
    headers?: Record<string, string> | null;
}): { encryptedSecret: string | null; secretHint: string | null } {
    if (params.authType === 'none') {
        return { encryptedSecret: null, secretHint: null };
    }

    if (params.authType === 'bearer' || params.authType === 'oauth_bearer') {
        const token = String(params.bearerToken || '').trim();
        if (!token) {
            return { encryptedSecret: null, secretHint: null };
        }
        if (/[\r\n]/.test(token)) {
            throw Object.assign(new Error('Bearer token cannot contain newline characters.'), {
                statusCode: 400,
            });
        }
        return {
            encryptedSecret: encryptSecretJson({ bearerToken: token }),
            secretHint: maskSecretValue(token),
        };
    }

    // Custom headers
    const cleanHeaders: Record<string, string> = {};
    for (const [rawKey, rawVal] of Object.entries(params.headers || {})) {
        const k = String(rawKey || '').trim();
        const v = String(rawVal || '').trim();
        if (!k || !v) continue;
        if (!/^[a-zA-Z0-9-]+$/.test(k) || /[\r\n]/.test(v)) {
            throw Object.assign(new Error(`Invalid HTTP header name or value: "${k}".`), {
                statusCode: 400,
            });
        }
        cleanHeaders[k] = v;
    }
    const keys = Object.keys(cleanHeaders);
    if (!keys.length) {
        return { encryptedSecret: null, secretHint: null };
    }
    return {
        encryptedSecret: encryptSecretJson({ headers: cleanHeaders }),
        secretHint: `${keys.length} header${keys.length === 1 ? '' : 's'} (${keys.join(', ')})`.slice(0, 80),
    };
}

function buildAuthHeaders(conn: Pick<IMcpServerConnection, 'authType' | 'encryptedSecret'>): Record<string, string> {
    if (conn.authType === 'none' || !conn.encryptedSecret) return {};
    const secret = decryptSecretJson(conn.encryptedSecret);
    if (conn.authType === 'bearer' || conn.authType === 'oauth_bearer') {
        const token = String(secret.bearerToken || '').trim();
        return token ? { Authorization: `Bearer ${token}` } : {};
    }
    const rawHeaders = secret.headers;
    if (rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
            if (typeof v === 'string' && /^[a-zA-Z0-9-]+$/.test(k) && !/[\r\n]/.test(v)) {
                out[k] = v;
            }
        }
        return out;
    }
    return {};
}

function createAuthFetch(headers: Record<string, string>, timeoutMs: number) {
    return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const merged = new Headers(init?.headers);
        for (const [k, v] of Object.entries(headers)) {
            if (!merged.has(k)) merged.set(k, v);
        }
        const signal = init?.signal
            ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)])
            : AbortSignal.timeout(timeoutMs);
        return fetch(input, { ...init, headers: merged, signal });
    };
}

async function withMcpClient<T>(
    conn: Pick<IMcpServerConnection, 'url' | 'transport' | 'authType' | 'encryptedSecret'>,
    fn: (client: Client) => Promise<T>,
    timeoutMs = DEFAULT_MCP_TIMEOUT_MS
): Promise<T> {
    const url = validateMcpServerUrl(conn.url);
    const authHeaders = buildAuthHeaders(conn);
    const authFetch = createAuthFetch(authHeaders, timeoutMs);

    const transport =
        conn.transport === 'sse'
            ? new SSEClientTransport(url, {
                  fetch: authFetch,
                  requestInit: { headers: authHeaders },
              })
            : new StreamableHTTPClientTransport(url, {
                  fetch: authFetch,
                  requestInit: { headers: authHeaders },
              });

    const client = new Client({
        name: 'visibility-docs-ai',
        version: '1.0.0',
    });

    try {
        await client.connect(transport);
        return await fn(client);
    } finally {
        try {
            await client.close();
        } catch {
            /* ignore close errors */
        }
    }
}

export function sanitizeJsonSchemaForLlm(raw: unknown): Record<string, unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { type: 'object', properties: {} };
    }
    const { $schema: _ignored, ...rest } = raw as Record<string, unknown>;
    if (!rest.type) rest.type = 'object';
    if (rest.type === 'object' && !rest.properties) rest.properties = {};
    return rest;
}

export function validateRequiredSchemaKeys(
    schema: Record<string, unknown> | undefined,
    args: Record<string, unknown>
): string[] {
    const required = Array.isArray(schema?.required) ? (schema!.required as unknown[]) : [];
    const missing: string[] = [];
    for (const key of required) {
        if (typeof key !== 'string') continue;
        const val = args[key];
        if (val === undefined || val === null) {
            missing.push(key);
        }
    }
    return missing;
}

export async function discoverToolsFromServer(
    conn: Pick<IMcpServerConnection, 'url' | 'transport' | 'authType' | 'encryptedSecret' | 'slug'>,
    timeoutMs = DEFAULT_MCP_TIMEOUT_MS
): Promise<{
    serverInfo: { name?: string; version?: string } | null;
    tools: Array<Omit<IMcpDiscoveredTool, 'policy' | 'allowedAgents' | 'requiredPermission'>>;
    latencyMs: number;
}> {
    const started = Date.now();
    return withMcpClient(
        conn,
        async (client) => {
            const listed = await client.listTools();
            const rawTools = Array.isArray(listed?.tools) ? listed.tools : [];
            const now = new Date();
            const seenQualified = new Set<string>();
            const tools = rawTools.map((t) => {
                let qualifiedName = buildQualifiedToolName(conn.slug, t.name);
                if (seenQualified.has(qualifiedName)) {
                    const suffix = crypto.createHash('sha1').update(t.name).digest('hex').slice(0, 6);
                    qualifiedName = `${qualifiedName.slice(0, 57)}_${suffix}`;
                }
                seenQualified.add(qualifiedName);

                const ann = (t.annotations || {}) as {
                    readOnlyHint?: boolean;
                    destructiveHint?: boolean;
                };
                return {
                    rawName: t.name,
                    qualifiedName,
                    description: String(t.description || `Remote MCP tool "${t.name}"`).slice(0, 1000),
                    inputSchema: sanitizeJsonSchemaForLlm(t.inputSchema),
                    readOnlyHint: ann.readOnlyHint === true,
                    destructiveHint: ann.destructiveHint === true,
                    lastSeenAt: now,
                };
            });

            const version = client.getServerVersion?.();
            return {
                serverInfo: version
                    ? { name: version.name, version: version.version }
                    : null,
                tools,
                latencyMs: Date.now() - started,
            };
        },
        timeoutMs
    );
}

export function mergeDiscoveredToolsWithPolicies(
    existing: IMcpDiscoveredTool[],
    fresh: Array<Omit<IMcpDiscoveredTool, 'policy' | 'allowedAgents' | 'requiredPermission'>>
): IMcpDiscoveredTool[] {
    const byRaw = new Map<string, IMcpDiscoveredTool>(
        (existing || []).map((t) => [t.rawName, t])
    );
    return fresh.map((t) => {
        const prev = byRaw.get(t.rawName);
        if (prev) {
            return {
                ...t,
                policy: prev.policy,
                allowedAgents: prev.allowedAgents?.length ? prev.allowedAgents : ['*'],
                requiredPermission: prev.requiredPermission ?? null,
            };
        }
        return {
            ...t,
            policy: defaultPolicyForAnnotations(t.readOnlyHint, t.destructiveHint),
            allowedAgents: ['*'],
            requiredPermission: null,
        };
    });
}

export async function syncMcpServerConnection(
    connectionId: string,
    organizationId: string
): Promise<IMcpServerConnection> {
    const conn = await McpServerConnection.findOne({ connectionId, organizationId });
    if (!conn) {
        throw Object.assign(new Error('MCP server connection not found.'), { statusCode: 404 });
    }

    try {
        const discovery = await discoverToolsFromServer(conn);
        conn.discoveredTools = mergeDiscoveredToolsWithPolicies(
            conn.discoveredTools || [],
            discovery.tools
        );
        conn.serverInfo = discovery.serverInfo;
        conn.lastSyncedAt = new Date();
        conn.lastStatus = 'ok';
        conn.lastError = null;
        await conn.save();
        return conn;
    } catch (err: any) {
        const msg = String(err?.message || err || 'Failed to connect to MCP server').slice(0, 500);
        conn.lastSyncedAt = new Date();
        conn.lastStatus = 'error';
        conn.lastError = msg;
        await conn.save();
        throw Object.assign(new Error(msg), { statusCode: 502, code: 'MCP_SYNC_FAILED' });
    }
}

export async function callRemoteMcpTool(
    conn: Pick<IMcpServerConnection, 'url' | 'transport' | 'authType' | 'encryptedSecret' | 'name'>,
    rawToolName: string,
    args: Record<string, unknown>,
    timeoutMs = DEFAULT_MCP_TIMEOUT_MS
): Promise<{ text: string; structuredContent?: unknown; rawContent: unknown[] }> {
    return withMcpClient(
        conn,
        async (client) => {
            const res: any = await client.callTool({
                name: rawToolName,
                arguments: args || {},
            });
            const contentBlocks: any[] = Array.isArray(res?.content) ? res.content : [];
            const textParts: string[] = [];
            for (const block of contentBlocks) {
                if (block?.type === 'text' && typeof block.text === 'string') {
                    textParts.push(block.text);
                } else if (block?.type === 'resource' && block?.resource?.text) {
                    textParts.push(String(block.resource.text));
                } else {
                    textParts.push(JSON.stringify(block));
                }
            }
            const joined = textParts.join('\n').trim();
            if (res?.isError) {
                throw new Error(joined || `Remote MCP tool "${rawToolName}" returned an error.`);
            }
            const text =
                joined ||
                (res?.structuredContent ? JSON.stringify(res.structuredContent) : 'OK');
            return {
                text:
                    text.length > MAX_OUTPUT_CHARS
                        ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n[Truncated ${text.length - MAX_OUTPUT_CHARS} chars]`
                        : text,
                structuredContent: res?.structuredContent,
                rawContent: contentBlocks.slice(0, 20),
            };
        },
        timeoutMs
    );
}

function buildToolDefinitionFromMcp(
    conn: Pick<IMcpServerConnection, 'connectionId' | 'name' | 'slug' | 'url'>,
    tool: IMcpDiscoveredTool
): ToolDefinition {
    let host = conn.url;
    try {
        host = new URL(conn.url).host;
    } catch {
        /* keep raw url */
    }
    const riskTier = policyToRiskTier(tool.policy);
    const jsonSchema = sanitizeJsonSchemaForLlm(tool.inputSchema);

    return {
        name: tool.qualifiedName,
        description: `[MCP · ${conn.name}] ${tool.description || tool.rawName}`,
        agentIds: tool.allowedAgents?.length ? tool.allowedAgents : ['*'],
        riskTier,
        requiredPermission: tool.requiredPermission || undefined,
        jsonSchema,
        source: 'mcp',
        mcpMeta: {
            connectionId: conn.connectionId,
            serverName: conn.name,
            rawName: tool.rawName,
            policy: tool.policy,
        },
        schema: z.record(z.string(), z.unknown()),
        preview: (args) => ({
            title: `${conn.name}: ${tool.rawName}`,
            summary: {
                server: conn.name,
                host,
                tool: tool.rawName,
                arguments: args,
            },
        }),
        execute: async (args, ctx): Promise<ToolExecutionOutput> => {
            const safeArgs = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
            const missing = validateRequiredSchemaKeys(jsonSchema, safeArgs);
            if (missing.length) {
                throw new Error(
                    `Missing required argument(s) for MCP tool "${tool.rawName}": ${missing.join(', ')}`
                );
            }

            // Re-read live connection & tool policy right before remote execution (fail-closed)
            const liveConn = await McpServerConnection.findOne({
                connectionId: conn.connectionId,
                organizationId: ctx.organizationId,
                isActive: true,
            }).lean();
            if (!liveConn) {
                throw new Error(`MCP server "${conn.name}" is disabled or no longer exists.`);
            }
            const liveTool = (liveConn.discoveredTools || []).find((t) => t.rawName === tool.rawName);
            if (!liveTool || liveTool.policy === 'disabled') {
                throw new Error(`MCP tool "${tool.rawName}" on "${conn.name}" is disabled.`);
            }

            const result = await callRemoteMcpTool(liveConn, liveTool.rawName, safeArgs);
            await recordActivity({
                actorUserId: ctx.user.userId,
                actorRole: ctx.user.role,
                organizationId: ctx.organizationId,
                action: `mcp_tool.${liveConn.slug}.${liveTool.rawName}`,
                category: 'chat',
                outcome: 'success',
                resourceType: 'mcp_server',
                resourceId: liveConn.connectionId,
                metadata: {
                    serverName: liveConn.name,
                    rawName: liveTool.rawName,
                    policy: liveTool.policy,
                    runId: ctx.runId,
                },
            });

            return {
                summary: `${liveConn.name}.${liveTool.rawName} completed.`,
                data: {
                    server: liveConn.name,
                    tool: liveTool.rawName,
                    text: result.text,
                    ...(result.structuredContent !== undefined
                        ? { structuredContent: result.structuredContent }
                        : {}),
                },
            };
        },
    };
}

export async function loadDynamicMcpToolsForOrg(
    organizationId: string,
    agentId: string
): Promise<ToolDefinition[]> {
    if (!organizationId) return [];
    try {
        const connections = await McpServerConnection.find({
            organizationId,
            isActive: true,
        })
            .select('-encryptedSecret')
            .lean();
        const normalizedAgent = String(agentId || '').trim().toLowerCase();
        const tools: ToolDefinition[] = [];
        for (const conn of connections) {
            for (const t of conn.discoveredTools || []) {
                if (t.policy === 'disabled') continue;
                const agents = t.allowedAgents?.length ? t.allowedAgents : ['*'];
                if (
                    normalizedAgent &&
                    normalizedAgent !== '*' &&
                    !agents.includes('*') &&
                    !agents.includes(normalizedAgent)
                ) {
                    continue;
                }
                tools.push(buildToolDefinitionFromMcp(conn, t));
            }
        }
        return tools;
    } catch (err: any) {
        logger.warn(`[mcpClient] Failed to load dynamic MCP tools: ${err?.message || err}`);
        return [];
    }
}

export async function resolveDynamicMcpToolForOrg(
    organizationId: string,
    qualifiedName: string
): Promise<ToolDefinition | undefined> {
    if (!organizationId || !qualifiedName.startsWith('mcp__')) return undefined;
    const conn = await McpServerConnection.findOne({
        organizationId,
        isActive: true,
        'discoveredTools.qualifiedName': qualifiedName,
    })
        .select('-encryptedSecret')
        .lean();
    if (!conn) return undefined;
    const tool = (conn.discoveredTools || []).find((t) => t.qualifiedName === qualifiedName);
    if (!tool || tool.policy === 'disabled') return undefined;
    return buildToolDefinitionFromMcp(conn, tool);
}

export function toPublicMcpServer(conn: Partial<IMcpServerConnection>) {
    const tools = (conn.discoveredTools || []).map((t) => ({
        rawName: t.rawName,
        qualifiedName: t.qualifiedName,
        description: t.description,
        inputSchema: t.inputSchema,
        readOnlyHint: Boolean(t.readOnlyHint),
        destructiveHint: Boolean(t.destructiveHint),
        policy: t.policy,
        allowedAgents: t.allowedAgents?.length ? t.allowedAgents : ['*'],
        requiredPermission: t.requiredPermission || null,
        lastSeenAt: t.lastSeenAt,
    }));
    return {
        connectionId: conn.connectionId,
        organizationId: conn.organizationId,
        name: conn.name,
        slug: conn.slug,
        transport: conn.transport,
        url: conn.url,
        authType: conn.authType,
        hasSecret: Boolean(conn.encryptedSecret),
        secretHint: conn.secretHint || null,
        isActive: conn.isActive !== false,
        lastSyncedAt: conn.lastSyncedAt || null,
        lastStatus: conn.lastStatus || 'never',
        lastError: conn.lastError || null,
        serverInfo: conn.serverInfo || null,
        toolCount: tools.length,
        requireApprovalCount: tools.filter((t) => t.policy === 'require_approval').length,
        disabledToolCount: tools.filter((t) => t.policy === 'disabled').length,
        discoveredTools: tools,
        createdAt: conn.createdAt,
        updatedAt: conn.updatedAt,
    };
}

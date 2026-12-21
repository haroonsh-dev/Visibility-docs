import { Request, Response, NextFunction } from 'express';
import { v4 as uuidv4 } from 'uuid';
import McpServerConnection, {
    type IMcpServerConnection,
    type McpAuthType,
    type McpToolPolicy,
    type McpTransportType,
} from '../models/McpServerConnection';
import { recordActivityFromReq } from '../services/activityLog';
import {
    ALLOWED_MCP_AGENT_IDS,
    discoverToolsFromServer,
    encryptMcpCredentials,
    slugifyServerName,
    syncMcpServerConnection,
    toPublicMcpServer,
    validateMcpServerUrl,
} from '../services/mcpClientService';

function getOrgId(req: Request): string {
    return String(req.user?.organizationId || `personal_${req.user?.userId || 'anon'}`);
}

function parseTransport(raw: unknown): McpTransportType {
    return String(raw || '').toLowerCase() === 'sse' ? 'sse' : 'streamable_http';
}

function parseAuthType(raw: unknown): McpAuthType {
    const v = String(raw || 'none').toLowerCase();
    if (v === 'bearer' || v === 'headers' || v === 'oauth_bearer') return v;
    return 'none';
}

function parsePolicy(raw: unknown): McpToolPolicy | null {
    const v = String(raw || '').toLowerCase();
    if (v === 'auto' || v === 'auto_audit' || v === 'require_approval' || v === 'disabled') {
        return v;
    }
    return null;
}

function parseHeadersInput(raw: unknown): Record<string, string> | null {
    if (!raw) return null;
    if (typeof raw === 'object' && !Array.isArray(raw)) {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
            if (typeof v === 'string' && k.trim() && v.trim()) out[k.trim()] = v.trim();
        }
        return Object.keys(out).length ? out : null;
    }
    if (typeof raw === 'string' && raw.trim()) {
        try {
            const parsed = JSON.parse(raw);
            return parseHeadersInput(parsed);
        } catch {
            // Support "Key: Value" line format
            const out: Record<string, string> = {};
            for (const line of raw.split('\n')) {
                const idx = line.indexOf(':');
                if (idx <= 0) continue;
                const k = line.slice(0, idx).trim();
                const v = line.slice(idx + 1).trim();
                if (k && v) out[k] = v;
            }
            return Object.keys(out).length ? out : null;
        }
    }
    return null;
}

export const listMcpServers = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const rows = await McpServerConnection.find({ organizationId })
            .sort({ createdAt: -1 })
            .lean();
        res.json({
            success: true,
            data: {
                servers: rows.map((r) => toPublicMcpServer(r)),
            },
        });
    } catch (err) {
        next(err);
    }
};

export const createMcpServer = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const name = String(req.body?.name || '').trim();
        const url = String(req.body?.url || '').trim();
        if (!name || !url) {
            return res.status(400).json({
                success: false,
                message: 'Server name and URL are required.',
            });
        }
        validateMcpServerUrl(url);

        const transport = parseTransport(req.body?.transport);
        const authType = parseAuthType(req.body?.authType);
        const bearerToken = req.body?.bearerToken ? String(req.body.bearerToken) : null;
        const headers = parseHeadersInput(req.body?.headers);

        const { encryptedSecret, secretHint } = encryptMcpCredentials({
            authType,
            bearerToken,
            headers,
        });

        let slug = slugifyServerName(String(req.body?.slug || name));
        const existingSlug = await McpServerConnection.findOne({ organizationId, slug })
            .select('connectionId')
            .lean();
        if (existingSlug) {
            slug = `${slug.slice(0, 18)}_${uuidv4().slice(0, 4)}`;
        }

        const connectionId = `mcp_${uuidv4().replace(/-/g, '').slice(0, 16)}`;
        const created = await McpServerConnection.create({
            connectionId,
            organizationId,
            name,
            slug,
            transport,
            url,
            authType,
            encryptedSecret,
            secretHint,
            isActive: req.body?.isActive !== false,
            lastStatus: 'never',
            discoveredTools: [],
            createdBy: req.user.userId,
        });

        await recordActivityFromReq(req, {
            action: 'mcp_server.create',
            category: 'admin',
            outcome: 'success',
            resourceType: 'mcp_server',
            resourceId: connectionId,
            metadata: { name, slug, transport, authType },
        });

        let syncError: string | null = null;
        let finalDoc: IMcpServerConnection = created;
        if (req.body?.syncOnCreate !== false) {
            try {
                finalDoc = await syncMcpServerConnection(connectionId, organizationId);
            } catch (err: any) {
                syncError = String(err?.message || 'Initial sync failed');
                const reloaded = await McpServerConnection.findOne({ connectionId, organizationId });
                if (reloaded) finalDoc = reloaded;
            }
        }

        res.status(201).json({
            success: true,
            data: {
                server: toPublicMcpServer(finalDoc.toObject()),
                syncError,
            },
        });
    } catch (err: any) {
        if (err?.statusCode) {
            return res.status(err.statusCode).json({ success: false, message: err.message });
        }
        next(err);
    }
};

export const updateMcpServer = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const connectionId = String(req.params.connectionId || '');
        const conn = await McpServerConnection.findOne({ connectionId, organizationId });
        if (!conn) {
            return res.status(404).json({ success: false, message: 'MCP server not found.' });
        }

        if (req.body?.name !== undefined) {
            const name = String(req.body.name || '').trim();
            if (!name) {
                return res.status(400).json({ success: false, message: 'Name cannot be empty.' });
            }
            conn.name = name;
        }
        if (req.body?.url !== undefined) {
            const url = String(req.body.url || '').trim();
            validateMcpServerUrl(url);
            conn.url = url;
        }
        if (req.body?.transport !== undefined) {
            conn.transport = parseTransport(req.body.transport);
        }
        if (req.body?.isActive !== undefined) {
            conn.isActive = Boolean(req.body.isActive);
        }
        if (req.body?.authType !== undefined) {
            const nextAuth = parseAuthType(req.body.authType);
            conn.authType = nextAuth;
            if (nextAuth === 'none') {
                conn.encryptedSecret = null;
                conn.secretHint = null;
            }
        }

        const hasNewBearer =
            typeof req.body?.bearerToken === 'string' && req.body.bearerToken.trim().length > 0;
        const parsedHeaders = parseHeadersInput(req.body?.headers);
        if (conn.authType !== 'none' && (hasNewBearer || parsedHeaders)) {
            const { encryptedSecret, secretHint } = encryptMcpCredentials({
                authType: conn.authType,
                bearerToken: hasNewBearer ? req.body.bearerToken : null,
                headers: parsedHeaders,
            });
            conn.encryptedSecret = encryptedSecret;
            conn.secretHint = secretHint;
        }

        await conn.save();
        await recordActivityFromReq(req, {
            action: 'mcp_server.update',
            category: 'admin',
            outcome: 'success',
            resourceType: 'mcp_server',
            resourceId: connectionId,
            metadata: { name: conn.name, isActive: conn.isActive, transport: conn.transport },
        });

        res.json({
            success: true,
            data: { server: toPublicMcpServer(conn.toObject()) },
        });
    } catch (err: any) {
        if (err?.statusCode) {
            return res.status(err.statusCode).json({ success: false, message: err.message });
        }
        next(err);
    }
};

export const deleteMcpServer = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const connectionId = String(req.params.connectionId || '');
        const deleted = await McpServerConnection.findOneAndDelete({
            connectionId,
            organizationId,
        }).lean();
        if (!deleted) {
            return res.status(404).json({ success: false, message: 'MCP server not found.' });
        }
        await recordActivityFromReq(req, {
            action: 'mcp_server.delete',
            category: 'admin',
            outcome: 'success',
            resourceType: 'mcp_server',
            resourceId: connectionId,
            metadata: { name: deleted.name, slug: deleted.slug },
        });
        res.json({ success: true, data: { deleted: true, connectionId } });
    } catch (err) {
        next(err);
    }
};

export const syncMcpServer = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const connectionId = String(req.params.connectionId || '');
        const updated = await syncMcpServerConnection(connectionId, organizationId);
        await recordActivityFromReq(req, {
            action: 'mcp_server.sync',
            category: 'admin',
            outcome: 'success',
            resourceType: 'mcp_server',
            resourceId: connectionId,
            metadata: { toolCount: updated.discoveredTools.length },
        });
        res.json({
            success: true,
            data: { server: toPublicMcpServer(updated.toObject()) },
        });
    } catch (err: any) {
        if (err?.statusCode) {
            return res.status(err.statusCode).json({
                success: false,
                code: err.code,
                message: err.message,
            });
        }
        next(err);
    }
};

export const testMcpServer = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const connectionId = String(req.params.connectionId || '');
        const conn = await McpServerConnection.findOne({ connectionId, organizationId }).lean();
        if (!conn) {
            return res.status(404).json({ success: false, message: 'MCP server not found.' });
        }
        try {
            const discovery = await discoverToolsFromServer(conn, 10_000);
            res.json({
                success: true,
                data: {
                    ok: true,
                    toolCount: discovery.tools.length,
                    serverInfo: discovery.serverInfo,
                    latencyMs: discovery.latencyMs,
                },
            });
        } catch (err: any) {
            res.json({
                success: true,
                data: {
                    ok: false,
                    error: String(err?.message || err || 'Connection failed'),
                },
            });
        }
    } catch (err) {
        next(err);
    }
};

export const updateMcpToolPolicy = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const organizationId = getOrgId(req);
        const connectionId = String(req.params.connectionId || '');
        const rawName = String(req.body?.rawName || '').trim();
        if (!rawName) {
            return res.status(400).json({ success: false, message: 'rawName is required.' });
        }

        const conn = await McpServerConnection.findOne({ connectionId, organizationId });
        if (!conn) {
            return res.status(404).json({ success: false, message: 'MCP server not found.' });
        }

        const idx = conn.discoveredTools.findIndex((t) => t.rawName === rawName);
        if (idx === -1) {
            return res.status(404).json({
                success: false,
                message: `Tool "${rawName}" not found on this MCP server. Sync the server first.`,
            });
        }

        if (req.body?.policy !== undefined) {
            const policy = parsePolicy(req.body.policy);
            if (!policy) {
                return res.status(400).json({
                    success: false,
                    message: 'policy must be auto, auto_audit, require_approval, or disabled.',
                });
            }
            conn.discoveredTools[idx].policy = policy;
        }

        if (req.body?.allowedAgents !== undefined) {
            const rawAgents: unknown[] = Array.isArray(req.body.allowedAgents)
                ? req.body.allowedAgents
                : ['*'];
            const allowedSet = new Set<string>(ALLOWED_MCP_AGENT_IDS);
            const cleaned: string[] = rawAgents
                .map((a: unknown) => String(a || '').trim().toLowerCase())
                .filter((a: string) => allowedSet.has(a));
            conn.discoveredTools[idx].allowedAgents =
                !cleaned.length || cleaned.includes('*') ? ['*'] : [...new Set(cleaned)];
        }

        if (req.body?.requiredPermission !== undefined) {
            conn.discoveredTools[idx].requiredPermission = req.body.requiredPermission
                ? String(req.body.requiredPermission).trim()
                : null;
        }

        conn.markModified('discoveredTools');
        await conn.save();

        await recordActivityFromReq(req, {
            action: 'mcp_tool.policy_update',
            category: 'admin',
            outcome: 'success',
            resourceType: 'mcp_server',
            resourceId: connectionId,
            metadata: {
                rawName,
                policy: conn.discoveredTools[idx].policy,
                allowedAgents: conn.discoveredTools[idx].allowedAgents,
            },
        });

        res.json({
            success: true,
            data: { server: toPublicMcpServer(conn.toObject()) },
        });
    } catch (err) {
        next(err);
    }
};

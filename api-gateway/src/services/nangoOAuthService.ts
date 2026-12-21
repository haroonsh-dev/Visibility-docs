/**
 * Optional zero-lock-in Nango OAuth adapter (uses pure REST via axios — zero extra dependencies).
 *
 * Activates ONLY when `NANGO_SECRET_KEY` is configured in `api-gateway/.env`.
 * Priority order is always:
 *   1. Own direct OAuth 2.0 keys (free forever, zero middleman)
 *   2. Nango Connect session + raw token sync (optional fallback)
 *   3. Manual API key / token form
 *
 * Because Nango supports full raw token retrieval (`GET /connection/:id?refresh_token=true`),
 * tokens are synced right into `IntegrationConnection.secrets` — zero vendor lock-in.
 */
import crypto from 'crypto';
import axios from 'axios';
import { v4 as uuidv4 } from 'uuid';
import IntegrationConnection from '../models/IntegrationConnection';
import { recordActivity } from './activityLog';

export const NANGO_PROVIDER_KEY_MAP: Record<string, string> = {
    slack: 'slack',
    quickbooks: 'quickbooks',
    xero: 'xero',
    docusign: 'docusign',
    pandadoc: 'pandadoc',
    hubspot: 'hubspot',
    google_ads: 'google-ads',
    notion: 'notion',
    google_drive: 'google-drive',
    email_inbox: 'google-mail',
    onedrive: 'microsoft',
    sharepoint: 'microsoft',
};

function getNangoConfig(): {
    configured: boolean;
    secretKey: string;
    apiBaseUrl: string;
    connectBaseUrl: string;
} {
    const secretKey = String(process.env.NANGO_SECRET_KEY || '').trim();
    const apiBaseUrl = String(process.env.NANGO_API_URL || 'https://api.nango.dev').trim().replace(/\/$/, '');
    const connectBaseUrl = String(process.env.NANGO_CONNECT_URL || 'https://connect.nango.dev').trim().replace(/\/$/, '');
    return {
        configured: Boolean(secretKey),
        secretKey,
        apiBaseUrl,
        connectBaseUrl,
    };
}

export function isNangoConfigured(): boolean {
    return getNangoConfig().configured;
}

export function getNangoProviderConfigKey(providerId: string, oauthFamily?: string | null): string | null {
    if (providerId === 'email_inbox' && oauthFamily === 'microsoft') return 'microsoft';
    if (providerId === 'email_inbox' && oauthFamily === 'google') return 'google-mail';
    return NANGO_PROVIDER_KEY_MAP[providerId] || null;
}

export async function createNangoConnectSession(params: {
    providerId: string;
    organizationId: string;
    userId: string;
    userEmail?: string;
    oauthFamily?: string | null;
    connectionId?: string | null;
}): Promise<{
    mode: 'nango';
    sessionToken: string;
    connectUrl: string;
    providerConfigKey: string;
    connectionId: string;
}> {
    const cfg = getNangoConfig();
    if (!cfg.configured) {
        throw Object.assign(new Error('NANGO_SECRET_KEY is not configured on this server.'), {
            statusCode: 400,
            code: 'NANGO_NOT_CONFIGURED',
        });
    }
    const providerConfigKey = getNangoProviderConfigKey(params.providerId, params.oauthFamily);
    if (!providerConfigKey) {
        throw Object.assign(new Error(`Provider "${params.providerId}" is not mapped for Nango OAuth.`), {
            statusCode: 400,
            code: 'NANGO_PROVIDER_UNSUPPORTED',
        });
    }

    const nangoConnectionId = params.connectionId || `vd_${params.organizationId}_${params.providerId}_${uuidv4().slice(0, 8)}`;

    const res = await axios.post(
        `${cfg.apiBaseUrl}/connect/sessions`,
        {
            end_user: {
                id: `${params.organizationId}:${params.userId}`,
                ...(params.userEmail ? { email: params.userEmail } : {}),
            },
            organization: {
                id: params.organizationId,
            },
            allowed_integrations: [providerConfigKey],
        },
        {
            headers: {
                Authorization: `Bearer ${cfg.secretKey}`,
                'Content-Type': 'application/json',
            },
            timeout: 15_000,
        }
    );

    const sessionToken = String(res.data?.data?.token || res.data?.token || '').trim();
    if (!sessionToken) {
        throw new Error('Nango did not return a connect session token.');
    }

    const connectUrl = `${cfg.connectBaseUrl}/?session_token=${encodeURIComponent(sessionToken)}&connection_id=${encodeURIComponent(nangoConnectionId)}&provider_config_key=${encodeURIComponent(providerConfigKey)}`;

    return {
        mode: 'nango',
        sessionToken,
        connectUrl,
        providerConfigKey,
        connectionId: nangoConnectionId,
    };
}

function generateIngestKey(): string {
    return `vdint_${crypto.randomBytes(24).toString('hex')}`;
}

/**
 * Pulls raw OAuth credentials from Nango server-side and syncs them into
 * `IntegrationConnection.secrets` so Visibility Docs keeps full ownership
 * and all existing ERP / e-sign / Slack / email services work unchanged.
 */
export async function syncNangoConnectionCredentials(params: {
    providerId: string;
    providerConfigKey: string;
    nangoConnectionId: string;
    organizationId: string;
    userId: string;
    existingConnectionId?: string | null;
    oauthFamily?: string | null;
}): Promise<{ connectionId: string; label: string; providerId: string }> {
    const cfg = getNangoConfig();
    if (!cfg.configured) {
        throw Object.assign(new Error('NANGO_SECRET_KEY is not configured on this server.'), {
            statusCode: 400,
        });
    }

    const res = await axios.get(
        `${cfg.apiBaseUrl}/connection/${encodeURIComponent(params.nangoConnectionId)}`,
        {
            params: {
                provider_config_key: params.providerConfigKey,
                refresh_token: 'true',
            },
            headers: {
                Authorization: `Bearer ${cfg.secretKey}`,
            },
            timeout: 15_000,
        }
    );

    const creds = (res.data?.credentials || {}) as Record<string, unknown>;
    const raw = (creds.raw || {}) as Record<string, unknown>;
    const accessToken = String(creds.access_token || '').trim();
    if (!accessToken) {
        throw new Error('Nango connection did not include an access_token.');
    }
    const refreshToken = String(creds.refresh_token || '').trim();

    const secretUpdates: Record<string, string> =
        params.providerId === 'slack'
            ? { botToken: accessToken }
            : {
                  accessToken,
                  ...(refreshToken ? { refreshToken } : {}),
              };

    const configUpdates: Record<string, string | number | boolean | null> = {
        oauthFamily: params.oauthFamily || params.providerConfigKey,
        oauthSource: 'nango',
        nangoConnectionId: params.nangoConnectionId,
        nangoProviderConfigKey: params.providerConfigKey,
        oauthConnectedAt: new Date().toISOString(),
    };

    const connMeta = (res.data?.connection_config || {}) as Record<string, unknown>;
    if (connMeta.realmId) configUpdates.realmId = String(connMeta.realmId);
    if (raw.realmId) configUpdates.realmId = String(raw.realmId);
    if (connMeta.tenantId) configUpdates.tenantId = String(connMeta.tenantId);
    if (raw.team && typeof raw.team === 'object') {
        const team = raw.team as Record<string, unknown>;
        if (team.id) configUpdates.teamId = String(team.id);
        if (team.name) configUpdates.teamName = String(team.name);
    }

    let existing = params.existingConnectionId
        ? await IntegrationConnection.findOne({
              connectionId: params.existingConnectionId,
              organizationId: params.organizationId,
          })
        : await IntegrationConnection.findOne({
              organizationId: params.organizationId,
              providerId: params.providerId,
              isActive: true,
          }).sort({ updatedAt: -1 });

    const label = `${params.providerId} (Nango OAuth)`;

    if (existing) {
        existing.config = { ...(existing.config || {}), ...configUpdates };
        existing.secrets = { ...(existing.secrets || {}), ...secretUpdates };
        existing.isActive = true;
        existing.lastStatus = 'connected';
        existing.lastSyncSummary = 'Connected via 1-click Nango OAuth (tokens synced locally).';
        existing.markModified('config');
        existing.markModified('secrets');
        await existing.save();
    } else {
        existing = await IntegrationConnection.create({
            connectionId: `conn_${uuidv4()}`,
            organizationId: params.organizationId,
            providerId: params.providerId,
            label,
            config: configUpdates,
            secrets: secretUpdates,
            ingestApiKey: generateIngestKey(),
            isActive: true,
            direction: 'both',
            lastStatus: 'connected',
            lastSyncSummary: 'Connected via 1-click Nango OAuth (tokens synced locally).',
            createdBy: params.userId,
        });
    }

    await recordActivity({
        actorUserId: params.userId,
        actorRole: 'admin',
        organizationId: params.organizationId,
        action: 'integration.nango_oauth_connected',
        category: 'admin',
        outcome: 'success',
        resourceType: 'integration_connection',
        resourceId: existing.connectionId,
        metadata: {
            providerId: params.providerId,
            providerConfigKey: params.providerConfigKey,
        },
    }).catch(() => {});

    return {
        connectionId: existing.connectionId,
        label: existing.label,
        providerId: params.providerId,
    };
}

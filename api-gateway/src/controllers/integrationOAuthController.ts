import { Request, Response, NextFunction } from 'express';
import { hasPermission } from '../services/accessScope';
import { PERMISSIONS } from '../types/permissions';
import {
    createOAuthAuthorizeUrl,
    handleOAuthCallback,
    listOAuthProviderStatuses,
    refreshOAuthTokenForConnection,
} from '../services/integrationOAuthService';
import {
    createNangoConnectSession,
    getNangoProviderConfigKey,
    isNangoConfigured,
    syncNangoConnectionCredentials,
} from '../services/nangoOAuthService';

function requireIntegrationsAccess(req: Request, res: Response): boolean {
    if (!req.user || !hasPermission(req.user, PERMISSIONS.PAGE_INTEGRATIONS)) {
        res.status(403).json({ success: false, message: 'Forbidden: requires integrations access.' });
        return false;
    }
    return true;
}

function requestApiBase(req: Request): string {
    const envBase = process.env.API_PUBLIC_URL || process.env.PUBLIC_API_URL;
    if (envBase && envBase.trim()) return envBase.trim().replace(/\/$/, '');
    const proto = (req.headers['x-forwarded-proto'] as string)?.split(',')[0]?.trim() || req.protocol || 'http';
    const host = (req.headers['x-forwarded-host'] as string)?.split(',')[0]?.trim() || req.get('host') || `localhost:${process.env.PORT || 5100}`;
    return `${proto}://${host}`;
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export async function getOAuthStatusHandler(req: Request, res: Response, next: NextFunction) {
    try {
        if (!requireIntegrationsAccess(req, res)) return;
        const data = listOAuthProviderStatuses(requestApiBase(req));
        const nangoReady = isNangoConfigured();
        for (const [pid, item] of Object.entries(data.providers)) {
            const nangoKey = getNangoProviderConfigKey(pid);
            (item as Record<string, unknown>).nangoConfigured = nangoReady && Boolean(nangoKey);
            (item as Record<string, unknown>).authMode = item.configured
                ? 'direct_oauth'
                : nangoReady && nangoKey
                  ? 'nango'
                  : 'manual';
        }
        res.json({ success: true, data: { ...data, nangoConfigured: nangoReady } });
    } catch (err) {
        next(err);
    }
}

export async function startOAuthHandler(req: Request, res: Response, next: NextFunction) {
    try {
        if (!requireIntegrationsAccess(req, res)) return;
        const providerId = String(req.params.providerId || '').trim();
        const orgId = String(req.user!.organizationId || `personal_${req.user!.userId}`);
        const oauthFamily = typeof req.body?.oauthFamily === 'string' ? req.body.oauthFamily : null;
        const connectionId = typeof req.body?.connectionId === 'string' ? req.body.connectionId : null;

        // Priority 1: Direct own OAuth 2.0 keys (free forever, zero middleman)
        const status = listOAuthProviderStatuses(requestApiBase(req)).providers[providerId];
        if (status?.configured) {
            const result = await createOAuthAuthorizeUrl({
                providerId,
                organizationId: orgId,
                userId: req.user!.userId,
                oauthFamily,
                connectionId,
                label: typeof req.body?.label === 'string' ? req.body.label : null,
                redirectOrigin: typeof req.body?.redirectOrigin === 'string' ? req.body.redirectOrigin : null,
                apiBaseUrl: requestApiBase(req),
            });
            res.json({ success: true, data: { mode: 'direct_oauth', ...result } });
            return;
        }

        // Priority 2: Optional Nango Connect UI fallback (full token sync — zero lock-in)
        if (isNangoConfigured() && getNangoProviderConfigKey(providerId, oauthFamily)) {
            const session = await createNangoConnectSession({
                providerId,
                organizationId: orgId,
                userId: req.user!.userId,
                userEmail: req.user!.email,
                oauthFamily,
                connectionId,
            });
            res.json({
                success: true,
                data: {
                    mode: 'nango',
                    authorizeUrl: session.connectUrl,
                    sessionToken: session.sessionToken,
                    providerConfigKey: session.providerConfigKey,
                    nangoConnectionId: session.connectionId,
                    providerId,
                },
            });
            return;
        }

        // Otherwise surface the clear configuration message from direct OAuth
        const result = await createOAuthAuthorizeUrl({
            providerId,
            organizationId: orgId,
            userId: req.user!.userId,
            oauthFamily,
            connectionId,
            label: typeof req.body?.label === 'string' ? req.body.label : null,
            redirectOrigin: typeof req.body?.redirectOrigin === 'string' ? req.body.redirectOrigin : null,
            apiBaseUrl: requestApiBase(req),
        });
        res.json({ success: true, data: { mode: 'direct_oauth', ...result } });
    } catch (err) {
        next(err);
    }
}

export async function completeNangoOAuthHandler(req: Request, res: Response, next: NextFunction) {
    try {
        if (!requireIntegrationsAccess(req, res)) return;
        const orgId = String(req.user!.organizationId || `personal_${req.user!.userId}`);
        const providerId = String(req.body?.providerId || '').trim();
        const providerConfigKey = String(req.body?.providerConfigKey || '').trim();
        const nangoConnectionId = String(req.body?.nangoConnectionId || '').trim();
        if (!providerId || !providerConfigKey || !nangoConnectionId) {
            res.status(400).json({
                success: false,
                message: 'providerId, providerConfigKey, and nangoConnectionId are required.',
            });
            return;
        }
        const result = await syncNangoConnectionCredentials({
            providerId,
            providerConfigKey,
            nangoConnectionId,
            organizationId: orgId,
            userId: req.user!.userId,
            existingConnectionId: typeof req.body?.connectionId === 'string' ? req.body.connectionId : null,
            oauthFamily: typeof req.body?.oauthFamily === 'string' ? req.body.oauthFamily : null,
        });
        res.json({ success: true, data: result });
    } catch (err) {
        next(err);
    }
}

export async function oauthCallbackHandler(req: Request, res: Response) {
    const providerId = String(req.params.providerId || '').trim();
    const query: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(req.query || {})) {
        if (typeof v === 'string') query[k] = v;
        else if (Array.isArray(v) && typeof v[0] === 'string') query[k] = v[0];
    }

    const result = await handleOAuthCallback({
        providerId,
        code: query.code,
        state: query.state,
        error: query.error,
        errorDescription: query.error_description,
        query,
        apiBaseUrl: requestApiBase(req),
    });

    const fallbackRedirect = `${result.redirectOrigin}/admin/integrations?oauth=${result.ok ? 'success' : 'error'}&provider=${encodeURIComponent(result.providerId)}&msg=${encodeURIComponent(result.message.slice(0, 180))}`;
    const payloadJson = JSON.stringify({
        type: 'vd_oauth_result',
        ok: result.ok,
        providerId: result.providerId,
        connectionId: result.connectionId || null,
        message: result.message,
    }).replace(/</g, '\\u003c');
    const targetOriginJson = JSON.stringify(result.redirectOrigin);

    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Visibility Docs — OAuth ${result.ok ? 'Connected' : 'Error'}</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; display:flex; align-items:center; justify-content:center; min-height:100vh; margin:0; background:#f8fafc; color:#0f172a; }
  .card { max-width:420px; background:#fff; border:1px solid #e2e8f0; border-radius:16px; padding:24px; text-align:center; box-shadow:0 4px 16px rgba(15,23,42,.06); }
  h1 { font-size:18px; margin:0 0 8px; }
  p { font-size:13px; color:#475569; margin:0 0 16px; line-height:1.5; }
  a { display:inline-block; background:#0369a1; color:#fff; text-decoration:none; padding:9px 16px; border-radius:10px; font-size:13px; font-weight:600; }
</style>
</head>
<body>
  <div class="card">
    <h1>${result.ok ? 'Connected successfully' : 'Connection failed'}</h1>
    <p>${escapeHtml(result.message)}</p>
    <a href="${escapeHtml(fallbackRedirect)}">Return to Integrations</a>
  </div>
  <script>
    (function () {
      var payload = ${payloadJson};
      var origin = ${targetOriginJson};
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(payload, origin);
          setTimeout(function () { window.close(); }, 600);
          return;
        }
      } catch (e) {}
      setTimeout(function () { window.location.replace(${JSON.stringify(fallbackRedirect)}); }, 1200);
    })();
  </script>
</body>
</html>`;

    res.status(result.ok ? 200 : 400).setHeader('Content-Type', 'text/html; charset=utf-8').send(html);
}

export async function refreshOAuthTokenHandler(req: Request, res: Response, next: NextFunction) {
    try {
        if (!requireIntegrationsAccess(req, res)) return;
        const orgId = String(req.user!.organizationId || `personal_${req.user!.userId}`);
        const result = await refreshOAuthTokenForConnection({
            connectionId: String(req.params.id || '').trim(),
            organizationId: orgId,
        });
        res.json({ success: true, data: result });
    } catch (err) {
        next(err);
    }
}

/**
 * Cryptographic helpers for Step 7 — Two-Way Interactive Approvals.
 *   1. HMAC-SHA256 signed one-click email approval tokens (bound to approvalId, org, action, exp)
 *   2. Official Slack request signature verification (v0:<timestamp>:<rawBody> + 5-min replay window)
 */
import crypto from 'crypto';

export type ApprovalTokenAction = 'approve' | 'reject';

export type ApprovalTokenPayload = {
    approvalId: string;
    organizationId: string;
    action: ApprovalTokenAction;
    exp: number; // unix seconds
};

function getTokenSecret(): string {
    const secret = String(process.env.APPROVAL_TOKEN_SECRET || process.env.JWT_SECRET || '').trim();
    if (!secret) {
        throw new Error('APPROVAL_TOKEN_SECRET or JWT_SECRET must be set for signed approval links.');
    }
    return secret;
}

function b64urlEncode(input: string | Buffer): string {
    return Buffer.from(input).toString('base64url');
}

function b64urlDecode(input: string): string {
    return Buffer.from(input, 'base64url').toString('utf8');
}

export function signApprovalActionToken(params: {
    approvalId: string;
    organizationId: string;
    action: ApprovalTokenAction;
    ttlSeconds?: number;
}): string {
    const secret = getTokenSecret();
    const ttl = Math.max(60, Math.min(7 * 24 * 3600, params.ttlSeconds ?? 24 * 3600));
    const payload: ApprovalTokenPayload = {
        approvalId: params.approvalId,
        organizationId: params.organizationId,
        action: params.action,
        exp: Math.floor(Date.now() / 1000) + ttl,
    };
    const encoded = b64urlEncode(JSON.stringify(payload));
    const sig = crypto
        .createHmac('sha256', secret)
        .update(`vd_approval:${encoded}`)
        .digest('base64url');
    return `${encoded}.${sig}`;
}

export function verifyApprovalActionToken(token: string): ApprovalTokenPayload {
    const raw = String(token || '').trim();
    const dot = raw.indexOf('.');
    if (dot <= 0 || dot === raw.length - 1) {
        throw Object.assign(new Error('Invalid approval token format.'), { statusCode: 400 });
    }
    const encoded = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);
    const secret = getTokenSecret();
    const expected = crypto
        .createHmac('sha256', secret)
        .update(`vd_approval:${encoded}`)
        .digest('base64url');

    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        throw Object.assign(new Error('Invalid approval token signature.'), { statusCode: 401 });
    }

    let parsed: ApprovalTokenPayload;
    try {
        parsed = JSON.parse(b64urlDecode(encoded)) as ApprovalTokenPayload;
    } catch {
        throw Object.assign(new Error('Malformed approval token payload.'), { statusCode: 400 });
    }

    if (
        !parsed?.approvalId ||
        !parsed?.organizationId ||
        (parsed.action !== 'approve' && parsed.action !== 'reject') ||
        typeof parsed.exp !== 'number'
    ) {
        throw Object.assign(new Error('Invalid approval token claims.'), { statusCode: 400 });
    }

    if (parsed.exp <= Math.floor(Date.now() / 1000)) {
        throw Object.assign(new Error('Approval link has expired.'), { statusCode: 410 });
    }

    return parsed;
}

export function verifySlackSignature(params: {
    signingSecret: string;
    timestamp: string | undefined;
    rawBody: string | undefined;
    signature: string | undefined;
    nowSeconds?: number;
}): boolean {
    const secret = String(params.signingSecret || '').trim();
    const ts = String(params.timestamp || '').trim();
    const sig = String(params.signature || '').trim();
    if (!secret || !ts || !sig || typeof params.rawBody !== 'string') {
        return false;
    }
    const tsNum = Number(ts);
    if (!Number.isFinite(tsNum)) return false;
    const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
    // Official Slack replay protection window: 5 minutes
    if (Math.abs(now - tsNum) > 300) {
        return false;
    }
    const base = `v0:${ts}:${params.rawBody}`;
    const expected = `v0=${crypto.createHmac('sha256', secret).update(base).digest('hex')}`;
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

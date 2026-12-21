/**
 * Inbound Email Attachment Watcher (Phase 3 Connector Depth).
 *
 * Watches mailboxes for `on_email_attachment_received` `AgentTrigger` rows via:
 *   - `gmail` (Gmail REST API via installed `googleapis`)
 *   - `graph` (Microsoft Graph Mail REST API via `axios`)
 *   - `imap`  (Native Node TLS RFC-3501 IMAP client + MIME attachment parser)
 *
 * Enforces:
 *   - Safe filename sanitization & allowed document extension allowlist
 *   - 25 MB max attachment size cap
 *   - Idempotent deduplication via capped `seenMessageIds` (`${msgId}:${attId}`)
 *   - Runs matched agent trigger under a real active org user (default Shadow Mode)
 */
import fs from 'fs';
import path from 'path';
import tls from 'tls';
import axios from 'axios';
import mongoose from 'mongoose';
import { google } from 'googleapis';
import { v4 as uuidv4 } from 'uuid';
import AgentTrigger, { type IAgentTrigger } from '../models/AgentTrigger';
import Document from '../models/Document';
import IntegrationConnection, { type IIntegrationConnection } from '../models/IntegrationConnection';
import User from '../models/User';
import { executeAgentTrigger } from './agentTriggerService';
import logger from '../utils/logger';

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const ALLOWED_ATTACHMENT_EXTS = new Set([
    '.pdf',
    '.doc',
    '.docx',
    '.xls',
    '.xlsx',
    '.csv',
    '.txt',
    '.png',
    '.jpg',
    '.jpeg',
]);

export type InboundEmailAttachment = {
    dedupKey: string;
    messageId: string;
    subject: string;
    from: string;
    filename: string;
    mimeType: string;
    content: Buffer;
};

function cfg(conn: Pick<IIntegrationConnection, 'config'>, key: string): string {
    return String(conn.config?.[key] ?? '').trim();
}

function sec(conn: Pick<IIntegrationConnection, 'secrets'>, key: string): string {
    return String(conn.secrets?.[key] ?? '').trim();
}

export function sanitizeAttachmentFilename(raw: string): string {
    const base = path.basename(String(raw || 'attachment.pdf').replace(/\\/g, '/'));
    const cleaned = base.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 120);
    return cleaned || 'attachment.pdf';
}

export function isAllowedAttachment(filename: string, sizeBytes: number): boolean {
    if (sizeBytes <= 0 || sizeBytes > MAX_ATTACHMENT_BYTES) return false;
    const ext = path.extname(filename).toLowerCase();
    return ALLOWED_ATTACHMENT_EXTS.has(ext);
}

export function matchesInboundEmailFilters(
    email: { subject: string; from: string },
    filters: { subjectFilter?: string | null; senderFilter?: string | null }
): boolean {
    const subNeedle = String(filters.subjectFilter || '').trim().toLowerCase();
    const fromNeedle = String(filters.senderFilter || '').trim().toLowerCase();
    if (subNeedle && !String(email.subject || '').toLowerCase().includes(subNeedle)) {
        return false;
    }
    if (fromNeedle && !String(email.from || '').toLowerCase().includes(fromNeedle)) {
        return false;
    }
    return true;
}

/** Lightweight RFC-5322 multipart MIME attachment extractor (handles base64 attachments). */
export function extractMimeAttachments(rawMessage: string, fallbackMessageId: string): {
    subject: string;
    from: string;
    messageId: string;
    attachments: Array<{ filename: string; mimeType: string; content: Buffer }>;
} {
    const headerSplit = rawMessage.indexOf('\r\n\r\n') >= 0 ? '\r\n\r\n' : '\n\n';
    const splitIdx = rawMessage.indexOf(headerSplit);
    const headerBlock = splitIdx >= 0 ? rawMessage.slice(0, splitIdx) : rawMessage;
    const body = splitIdx >= 0 ? rawMessage.slice(splitIdx + headerSplit.length) : '';

    const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, ' ');
    const pickHeader = (name: string): string => {
        const m = new RegExp(`^${name}:\\s*(.*)$`, 'im').exec(unfolded);
        return m ? m[1].trim() : '';
    };

    const subject = pickHeader('Subject');
    const from = pickHeader('From');
    const messageId = pickHeader('Message-ID').replace(/[<>]/g, '') || fallbackMessageId;
    const contentType = pickHeader('Content-Type');
    const boundaryMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
    const attachments: Array<{ filename: string; mimeType: string; content: Buffer }> = [];

    if (!boundaryMatch) {
        return { subject, from, messageId, attachments };
    }
    const boundary = boundaryMatch[1] || boundaryMatch[2];
    const parts = body.split(`--${boundary}`);
    for (const part of parts) {
        if (!part || part.startsWith('--')) continue;
        const pSplitIdx = part.indexOf(headerSplit);
        if (pSplitIdx < 0) continue;
        const pHeaders = part.slice(0, pSplitIdx).replace(/\r?\n[ \t]+/g, ' ');
        const pBody = part.slice(pSplitIdx + headerSplit.length).trim();

        const fnMatch =
            /filename=(?:"([^"]+)"|([^;\r\n]+))/i.exec(pHeaders) ||
            /name=(?:"([^"]+)"|([^;\r\n]+))/i.exec(pHeaders);
        if (!fnMatch) continue;

        const filename = sanitizeAttachmentFilename(fnMatch[1] || fnMatch[2] || '');
        const ctMatch = /^Content-Type:\s*([^;\r\n]+)/im.exec(pHeaders);
        const mimeType = ctMatch ? ctMatch[1].trim().toLowerCase() : 'application/octet-stream';
        const encMatch = /^Content-Transfer-Encoding:\s*([^\r\n]+)/im.exec(pHeaders);
        const encoding = encMatch ? encMatch[1].trim().toLowerCase() : 'base64';

        let content: Buffer;
        if (encoding === 'base64') {
            content = Buffer.from(pBody.replace(/\s+/g, ''), 'base64');
        } else {
            content = Buffer.from(pBody, 'utf8');
        }
        if (isAllowedAttachment(filename, content.length)) {
            attachments.push({ filename, mimeType, content });
        }
    }

    return { subject, from, messageId, attachments };
}

// ---------------------------------------------------------------------------
// Provider Adapters
// ---------------------------------------------------------------------------

async function fetchGmailAttachments(conn: IIntegrationConnection, maxMessages = 10): Promise<InboundEmailAttachment[]> {
    const email = cfg(conn, 'serviceAccountEmail') || cfg(conn, 'username');
    const rawKey = sec(conn, 'privateKey');
    const oauthToken = sec(conn, 'accessToken');

    let gmail;
    if (oauthToken) {
        const auth = new google.auth.OAuth2();
        auth.setCredentials({ access_token: oauthToken });
        gmail = google.gmail({ version: 'v1', auth });
    } else if (email && rawKey) {
        const normalizedKey = rawKey.includes('\\n') ? rawKey.replace(/\\n/g, '\n') : rawKey;
        const auth = new google.auth.JWT({
            email,
            key: normalizedKey,
            scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
            subject: cfg(conn, 'mailboxEmail') || email,
        });
        gmail = google.gmail({ version: 'v1', auth });
    } else {
        throw new Error('Gmail watcher requires accessToken or serviceAccountEmail + privateKey.');
    }

    const listRes = await gmail.users.messages.list({
        userId: 'me',
        q: 'has:attachment newer_than:7d',
        maxResults: maxMessages,
    });
    const messages = listRes.data.messages || [];
    const results: InboundEmailAttachment[] = [];

    for (const msg of messages) {
        if (!msg.id) continue;
        const full = await gmail.users.messages.get({ userId: 'me', id: msg.id, format: 'full' });
        const headers = full.data.payload?.headers || [];
        const subject = headers.find((h) => h.name?.toLowerCase() === 'subject')?.value || '';
        const from = headers.find((h) => h.name?.toLowerCase() === 'from')?.value || '';

        const walkParts = async (parts: any[]) => {
            for (const p of parts) {
                if (p.parts?.length) await walkParts(p.parts);
                if (p.filename && p.body?.attachmentId) {
                    const safeName = sanitizeAttachmentFilename(p.filename);
                    const att = await gmail.users.messages.attachments.get({
                        userId: 'me',
                        messageId: msg.id!,
                        id: p.body.attachmentId,
                    });
                    const b64 = String(att.data.data || '').replace(/-/g, '+').replace(/_/g, '/');
                    const content = Buffer.from(b64, 'base64');
                    if (isAllowedAttachment(safeName, content.length)) {
                        results.push({
                            dedupKey: `${msg.id}:${p.body.attachmentId}`,
                            messageId: msg.id!,
                            subject,
                            from,
                            filename: safeName,
                            mimeType: p.mimeType || 'application/octet-stream',
                            content,
                        });
                    }
                }
            }
        };
        await walkParts(full.data.payload?.parts || []);
    }
    return results;
}

async function fetchGraphMailAttachments(conn: IIntegrationConnection, maxMessages = 10): Promise<InboundEmailAttachment[]> {
    let token = sec(conn, 'accessToken');
    if (!token) {
        const tenantId = cfg(conn, 'tenantId');
        const clientId = cfg(conn, 'clientId');
        const clientSecret = sec(conn, 'clientSecret');
        if (!tenantId || !clientId || !clientSecret) {
            throw new Error('Microsoft Graph watcher requires accessToken or tenantId + clientId + clientSecret.');
        }
        const tokenRes = await axios.post(
            `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`,
            new URLSearchParams({
                grant_type: 'client_credentials',
                client_id: clientId,
                client_secret: clientSecret,
                scope: 'https://graph.microsoft.com/.default',
            }).toString(),
            { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 15_000 }
        );
        token = String(tokenRes.data?.access_token || '');
    }
    const mailbox = cfg(conn, 'mailboxEmail') || cfg(conn, 'username') || 'me';
    const base = mailbox === 'me' ? 'https://graph.microsoft.com/v1.0/me' : `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(mailbox)}`;
    const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
    const listRes = await axios.get(`${base}/messages`, {
        params: {
            $filter: 'hasAttachments eq true',
            $top: maxMessages,
            $select: 'id,subject,from,receivedDateTime',
        },
        headers,
        timeout: 20_000,
    });
    const messages = Array.isArray(listRes.data?.value) ? listRes.data.value : [];
    const results: InboundEmailAttachment[] = [];

    for (const msg of messages) {
        const attRes = await axios.get(`${base}/messages/${encodeURIComponent(msg.id)}/attachments`, {
            headers,
            timeout: 20_000,
        });
        const atts = Array.isArray(attRes.data?.value) ? attRes.data.value : [];
        for (const a of atts) {
            if (!a.contentBytes || !a.name) continue;
            const safeName = sanitizeAttachmentFilename(a.name);
            const content = Buffer.from(String(a.contentBytes), 'base64');
            if (!isAllowedAttachment(safeName, content.length)) continue;
            results.push({
                dedupKey: `${msg.id}:${a.id || safeName}`,
                messageId: String(msg.id),
                subject: String(msg.subject || ''),
                from: String(msg.from?.emailAddress?.address || ''),
                filename: safeName,
                mimeType: String(a.contentType || 'application/octet-stream'),
                content,
            });
        }
    }
    return results;
}

function escapeImapAtom(val: string): string {
    return `"${String(val || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

async function fetchImapAttachments(conn: IIntegrationConnection, maxMessages = 10): Promise<InboundEmailAttachment[]> {
    const host = cfg(conn, 'imapHost');
    const port = Number(cfg(conn, 'imapPort') || 993);
    const user = cfg(conn, 'username');
    const pass = sec(conn, 'password');
    const folder = cfg(conn, 'folder') || 'INBOX';
    if (!host || !user || !pass) {
        throw new Error('IMAP watcher requires imapHost, username, and password.');
    }

    const sendCmd = (socket: tls.TLSSocket, tag: string, cmd: string): Promise<string> =>
        new Promise((resolve, reject) => {
            let buf = '';
            const timer = setTimeout(() => {
                socket.removeListener('data', onData);
                reject(new Error(`IMAP command timed out: ${tag}`));
            }, 15_000);
            const onData = (chunk: Buffer) => {
                buf += chunk.toString('utf8');
                if (new RegExp(`^${tag}\\s+(OK|NO|BAD)`, 'm').test(buf)) {
                    clearTimeout(timer);
                    socket.removeListener('data', onData);
                    if (new RegExp(`^${tag}\\s+(NO|BAD)`, 'm').test(buf)) {
                        reject(new Error(`IMAP error for ${tag}: ${buf.slice(-200)}`));
                    } else {
                        resolve(buf);
                    }
                }
            };
            socket.on('data', onData);
            socket.write(`${tag} ${cmd}\r\n`);
        });

    const socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
        const s = tls.connect({ host, port, servername: host }, () => {
            s.once('data', () => resolve(s));
        });
        s.setTimeout(15_000);
        s.once('error', reject);
    });

    try {
        await sendCmd(socket, 'A1', `LOGIN ${escapeImapAtom(user)} ${escapeImapAtom(pass)}`);
        await sendCmd(socket, 'A2', `SELECT ${escapeImapAtom(folder)}`);
        const searchOut = await sendCmd(socket, 'A3', 'SEARCH UNSEEN');
        const m = /^\*\s+SEARCH\s*(.*)$/m.exec(searchOut);
        const ids = m
            ? m[1]
                  .trim()
                  .split(/\s+/)
                  .filter((x) => /^\d+$/.test(x))
                  .slice(-maxMessages)
            : [];

        const results: InboundEmailAttachment[] = [];
        let seq = 4;
        for (const id of ids) {
            const rawResp = await sendCmd(socket, `A${seq++}`, `FETCH ${id} BODY.PEEK[]`);
            const parsed = extractMimeAttachments(rawResp, `imap_${id}`);
            for (const att of parsed.attachments) {
                results.push({
                    dedupKey: `${parsed.messageId}:${att.filename}`,
                    messageId: parsed.messageId,
                    subject: parsed.subject,
                    from: parsed.from,
                    filename: att.filename,
                    mimeType: att.mimeType,
                    content: att.content,
                });
            }
        }
        socket.write(`A${seq} LOGOUT\r\n`);
        return results;
    } finally {
        socket.destroy();
    }
}

export async function resolveEmailConnectionForTrigger(trigger: IAgentTrigger): Promise<IIntegrationConnection | null> {
    if (trigger.emailConnectionId) {
        return IntegrationConnection.findOne({
            connectionId: trigger.emailConnectionId,
            organizationId: trigger.organizationId,
            isActive: true,
        });
    }
    const providerCandidates =
        trigger.emailProvider === 'gmail'
            ? ['google_drive', 'email_inbox']
            : trigger.emailProvider === 'graph'
              ? ['onedrive', 'sharepoint', 'email_inbox']
              : ['email_inbox'];
    return IntegrationConnection.findOne({
        organizationId: trigger.organizationId,
        isActive: true,
        providerId: { $in: providerCandidates },
    }).sort({ updatedAt: -1 });
}

export async function ingestInboundAttachmentsForTrigger(
    trigger: IAgentTrigger,
    attachments: InboundEmailAttachment[]
): Promise<{ ingested: number; triggered: number }> {
    const seen = new Set(trigger.seenMessageIds || []);
    let ingested = 0;
    let triggered = 0;

    const owner =
        (await User.findOne({ userId: trigger.createdBy, organizationId: trigger.organizationId, status: 'active' }).lean()) ||
        (await User.findOne({ organizationId: trigger.organizationId, status: 'active', role: { $in: ['admin', 'superAdmin'] } }).lean());
    if (!owner) return { ingested: 0, triggered: 0 };

    const dir = path.resolve(process.cwd(), 'uploads', 'email_ingest', trigger.organizationId.replace(/[^a-zA-Z0-9_-]/g, '_'));
    fs.mkdirSync(dir, { recursive: true });

    for (const att of attachments) {
        if (seen.has(att.dedupKey)) continue;
        if (
            !matchesInboundEmailFilters(
                { subject: att.subject, from: att.from },
                { subjectFilter: trigger.emailSubjectFilter, senderFilter: trigger.emailSenderFilter }
            )
        ) {
            continue;
        }
        seen.add(att.dedupKey);
        const docId = `doc_em_${uuidv4().replace(/-/g, '').slice(0, 14)}`;
        const storedFilename = `${docId}_${att.filename}`;
        const storagePath = path.join(dir, storedFilename);
        fs.writeFileSync(storagePath, att.content);

        await Document.create({
            documentId: docId,
            organizationId: trigger.organizationId,
            uploadedBy: owner.userId,
            originalFilename: att.filename,
            storedFilename,
            mimeType: att.mimeType,
            sizeBytes: att.content.length,
            storagePath,
            status: 'ready',
            metadata: {
                source: 'email_watcher',
                emailSubject: att.subject,
                emailFrom: att.from,
                emailMessageId: att.messageId,
                triggerId: trigger.triggerId,
            },
        });
        ingested += 1;

        try {
            await executeAgentTrigger(trigger, {
                eventCtx: {
                    documentId: docId,
                    filename: att.filename,
                    classification: undefined,
                },
            });
            triggered += 1;
        } catch (err: any) {
            logger.warn(`[emailWatcher] Trigger ${trigger.triggerId} failed for ${docId}: ${err?.message || err}`);
        }
    }

    if (seen.size !== (trigger.seenMessageIds || []).length) {
        const capped = [...seen].slice(-200);
        await AgentTrigger.updateOne({ triggerId: trigger.triggerId }, { $set: { seenMessageIds: capped } });
    }
    return { ingested, triggered };
}

export async function pollInboundEmailTriggers(): Promise<{ polled: number; ingested: number; triggered: number }> {
    const stats = { polled: 0, ingested: 0, triggered: 0 };
    if (mongoose.connection.readyState !== 1) return stats;

    const triggers = await AgentTrigger.find({
        isActive: true,
        triggerType: 'on_email_attachment_received',
    });
    for (const trig of triggers) {
        stats.polled += 1;
        try {
            const conn = await resolveEmailConnectionForTrigger(trig);
            if (!conn) continue;
            const provider = trig.emailProvider || 'imap';
            const attachments =
                provider === 'gmail'
                    ? await fetchGmailAttachments(conn)
                    : provider === 'graph'
                      ? await fetchGraphMailAttachments(conn)
                      : await fetchImapAttachments(conn);
            const r = await ingestInboundAttachmentsForTrigger(trig, attachments);
            stats.ingested += r.ingested;
            stats.triggered += r.triggered;
        } catch (err: any) {
            logger.warn(`[emailWatcher] Polling ${trig.triggerId} failed: ${err?.message || err}`);
        }
    }
    return stats;
}

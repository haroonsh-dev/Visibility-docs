/**
 * DocuSign & PandaDoc E-Signature Dispatch Service (Phase 3 Connector Depth).
 *
 * Supports:
 *   - DocuSign eSignature REST v2.1 (`POST /v2.1/accounts/{accountId}/envelopes`)
 *   - PandaDoc Public API v1 (`POST /public/v1/documents` + optional `/send`)
 *
 * All outbound sends are ALWAYS Tier-3 approval-gated via `esign.send_for_signature`.
 */
import fs from 'fs';
import axios from 'axios';
import Document from '../models/Document';
import IntegrationConnection, { type IIntegrationConnection } from '../models/IntegrationConnection';
import { buildDocumentFilter, type AuthUser } from './accessScope';
import { validateOdooBaseUrl } from './odooWriteBackService';

const ESIGN_TIMEOUT_MS = 25_000;
export type EsignProviderId = 'docusign' | 'pandadoc';

export type EsignRecipient = {
    name: string;
    email: string;
    role?: string;
};

export type EsignDispatchResult = {
    provider: EsignProviderId;
    envelopeId: string;
    status: string;
    recipients: EsignRecipient[];
    documentId: string;
    filename: string;
    viewUrl?: string | null;
};

function cfg(conn: Pick<IIntegrationConnection, 'config'>, key: string): string {
    return String(conn.config?.[key] ?? '').trim();
}

function sec(conn: Pick<IIntegrationConnection, 'secrets'>, key: string): string {
    return String(conn.secrets?.[key] ?? '').trim();
}

export async function resolveEsignConnection(
    organizationId: string,
    opts?: { connectionId?: string; provider?: EsignProviderId }
): Promise<IIntegrationConnection> {
    if (opts?.connectionId) {
        const c = await IntegrationConnection.findOne({
            connectionId: opts.connectionId,
            organizationId,
            isActive: true,
        });
        if (!c || (c.providerId !== 'docusign' && c.providerId !== 'pandadoc')) {
            throw Object.assign(new Error(`Active e-signature connection "${opts.connectionId}" not found.`), {
                statusCode: 404,
            });
        }
        return c;
    }
    const c = await IntegrationConnection.findOne({
        organizationId,
        isActive: true,
        providerId: opts?.provider ? opts.provider : { $in: ['docusign', 'pandadoc'] },
    }).sort({ updatedAt: -1 });
    if (!c) {
        throw Object.assign(
            new Error('No active DocuSign or PandaDoc e-signature connection found for this organization.'),
            { statusCode: 404 }
        );
    }
    return c;
}

function loadDocumentBytes(doc: { storagePath?: string; originalFilename?: string; metadata?: Record<string, unknown> }): {
    base64: string;
    extension: string;
    filename: string;
} {
    const filename = String(doc.originalFilename || 'agreement.pdf');
    const extMatch = /\.([a-z0-9]+)$/i.exec(filename);
    const extension = extMatch ? extMatch[1].toLowerCase() : 'pdf';
    if (doc.storagePath && fs.existsSync(doc.storagePath)) {
        const buf = fs.readFileSync(doc.storagePath);
        return { base64: buf.toString('base64'), extension, filename };
    }
    const rawText = String(doc.metadata?.rawText || doc.metadata?.ocrText || '');
    if (rawText) {
        return {
            base64: Buffer.from(rawText, 'utf8').toString('base64'),
            extension: 'txt',
            filename: filename.replace(/\.[^.]+$/, '') + '.txt',
        };
    }
    throw Object.assign(new Error(`Document file is unavailable on disk for "${filename}".`), { statusCode: 400 });
}

export async function dispatchDocuSignEnvelope(
    conn: IIntegrationConnection,
    params: {
        documentId: string;
        filename: string;
        base64: string;
        extension: string;
        subject: string;
        message?: string;
        recipients: EsignRecipient[];
        sendNow?: boolean;
    }
): Promise<EsignDispatchResult> {
    const baseUrl = validateOdooBaseUrl(cfg(conn, 'baseUrl') || 'https://demo.docusign.net/restapi');
    const accountId = cfg(conn, 'accountId');
    const accessToken = sec(conn, 'accessToken') || sec(conn, 'apiKey');
    if (!accountId || !accessToken) {
        throw Object.assign(new Error('DocuSign requires accountId and accessToken.'), { statusCode: 400 });
    }
    const res = await axios.post(
        `${baseUrl}/v2.1/accounts/${encodeURIComponent(accountId)}/envelopes`,
        {
            emailSubject: params.subject,
            emailBlurb: params.message || 'Please review and sign this document.',
            status: params.sendNow === false ? 'created' : 'sent',
            documents: [
                {
                    documentBase64: params.base64,
                    name: params.filename,
                    fileExtension: params.extension,
                    documentId: '1',
                },
            ],
            recipients: {
                signers: params.recipients.map((r, i) => ({
                    email: r.email,
                    name: r.name,
                    recipientId: String(i + 1),
                    routingOrder: String(i + 1),
                    tabs: {
                        signHereTabs: [{ anchorString: '/sn1/', anchorIgnoreIfNotPresent: 'true', documentId: '1', pageNumber: '1', xPosition: '100', yPosition: '650' }],
                    },
                })),
            },
        },
        {
            headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
                Accept: 'application/json',
            },
            timeout: ESIGN_TIMEOUT_MS,
        }
    );
    const data = res.data || {};
    return {
        provider: 'docusign',
        envelopeId: String(data.envelopeId || ''),
        status: String(data.status || 'sent'),
        recipients: params.recipients,
        documentId: params.documentId,
        filename: params.filename,
        viewUrl: data.uri ? `${baseUrl}${data.uri}` : null,
    };
}

export async function dispatchPandaDocDocument(
    conn: IIntegrationConnection,
    params: {
        documentId: string;
        filename: string;
        base64: string;
        subject: string;
        message?: string;
        recipients: EsignRecipient[];
        sendNow?: boolean;
    }
): Promise<EsignDispatchResult> {
    const baseUrl = validateOdooBaseUrl(cfg(conn, 'baseUrl') || 'https://api.pandadoc.com/public/v1');
    const apiKey = sec(conn, 'apiKey');
    if (!apiKey) {
        throw Object.assign(new Error('PandaDoc requires an API key.'), { statusCode: 400 });
    }
    const createRes = await axios.post(
        `${baseUrl}/documents`,
        {
            name: params.subject || params.filename,
            parse_form_fields: false,
            recipients: params.recipients.map((r) => ({
                email: r.email,
                first_name: r.name.split(/\s+/)[0] || r.name,
                last_name: r.name.split(/\s+/).slice(1).join(' ') || '',
                role: r.role || 'Signer',
            })),
            file_base64: params.base64,
        },
        {
            headers: { Authorization: `API-Key ${apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' },
            timeout: ESIGN_TIMEOUT_MS,
        }
    );
    const docId = String(createRes.data?.id || '');
    let status = String(createRes.data?.status || 'document.draft');
    if (params.sendNow !== false && docId) {
        const sendRes = await axios.post(
            `${baseUrl}/documents/${encodeURIComponent(docId)}/send`,
            { message: params.message || 'Please review and sign this document.', silent: false },
            {
                headers: { Authorization: `API-Key ${apiKey}`, 'Content-Type': 'application/json' },
                timeout: ESIGN_TIMEOUT_MS,
            }
        );
        status = String(sendRes.data?.status || 'document.sent');
    }
    return {
        provider: 'pandadoc',
        envelopeId: docId,
        status,
        recipients: params.recipients,
        documentId: params.documentId,
        filename: params.filename,
        viewUrl: createRes.data?.uuid ? `https://app.pandadoc.com/a/#/documents/${createRes.data.uuid}` : null,
    };
}

export async function sendDocumentForEsignature(
    user: AuthUser,
    organizationId: string,
    params: {
        documentId: string;
        recipients: EsignRecipient[];
        subject: string;
        message?: string;
        provider?: EsignProviderId;
        connectionId?: string;
        sendNow?: boolean;
    }
): Promise<EsignDispatchResult> {
    const filter = await buildDocumentFilter(user, { documentId: params.documentId });
    const doc = await Document.findOne(filter);
    if (!doc) {
        throw Object.assign(new Error(`Document "${params.documentId}" not found or access denied.`), { statusCode: 404 });
    }
    const conn = await resolveEsignConnection(organizationId, {
        connectionId: params.connectionId,
        provider: params.provider,
    });
    const file = loadDocumentBytes(doc as any);
    const result =
        conn.providerId === 'docusign'
            ? await dispatchDocuSignEnvelope(conn, {
                  documentId: doc.documentId,
                  filename: file.filename,
                  base64: file.base64,
                  extension: file.extension,
                  subject: params.subject,
                  message: params.message,
                  recipients: params.recipients,
                  sendNow: params.sendNow,
              })
            : await dispatchPandaDocDocument(conn, {
                  documentId: doc.documentId,
                  filename: file.filename,
                  base64: file.base64,
                  subject: params.subject,
                  message: params.message,
                  recipients: params.recipients,
                  sendNow: params.sendNow,
              });

    doc.metadata = {
        ...(doc.metadata || {}),
        esignature: {
            provider: result.provider,
            envelopeId: result.envelopeId,
            status: result.status,
            recipients: result.recipients,
            sentAt: new Date().toISOString(),
            sentBy: user.userId,
        },
    };
    doc.markModified('metadata');
    await doc.save();
    return result;
}

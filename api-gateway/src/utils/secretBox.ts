/**
 * AES-256-GCM encryption helper for storing sensitive MCP client credentials at rest.
 * Derives a 32-byte key from MCP_ENCRYPTION_KEY (preferred) or JWT_SECRET.
 */
import crypto from 'crypto';

const VERSION_PREFIX = 'v1';

function getEncryptionKey(): Buffer {
    const raw = process.env.MCP_ENCRYPTION_KEY || process.env.JWT_SECRET || '';
    if (!raw.trim()) {
        throw new Error(
            'MCP_ENCRYPTION_KEY or JWT_SECRET must be set to encrypt/decrypt MCP server credentials.'
        );
    }
    return crypto.createHash('sha256').update(`visibility_docs_mcp:${raw}`).digest();
}

export function encryptSecretJson(payload: Record<string, unknown>): string {
    const key = getEncryptionKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${VERSION_PREFIX}:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

export function decryptSecretJson(blob: string | null | undefined): Record<string, unknown> {
    if (!blob || typeof blob !== 'string') return {};
    const parts = blob.split(':');
    if (parts.length !== 4 || parts[0] !== VERSION_PREFIX) {
        throw new Error('Invalid encrypted secret format.');
    }
    const key = getEncryptionKey();
    const iv = Buffer.from(parts[1], 'base64');
    const tag = Buffer.from(parts[2], 'base64');
    const ciphertext = Buffer.from(parts[3], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const parsed = JSON.parse(decrypted.toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
}

export function maskSecretValue(value: string | null | undefined): string {
    const s = String(value || '').trim();
    if (!s) return '';
    if (s.length < 8) return '****';
    return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

/**
 * Lightweight SSRF guard for outbound SaaS connector base URLs.
 * Blocks non-HTTP(S) schemes, loopback, link-local metadata endpoints, and RFC-1918 private ranges.
 */
export function isSafeOutboundUrl(raw: string): boolean {
    try {
        const u = new URL(raw);
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
        const host = u.hostname.toLowerCase();
        if (!host) return false;
        if (
            host === 'localhost' ||
            host === '127.0.0.1' ||
            host === '0.0.0.0' ||
            host === '::1' ||
            host.endsWith('.local') ||
            host.endsWith('.internal') ||
            host === '169.254.169.254' ||
            host === 'metadata.google.internal'
        ) {
            return false;
        }
        if (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)) {
            return false;
        }
        return true;
    } catch {
        return false;
    }
}

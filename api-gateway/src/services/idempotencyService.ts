import crypto from 'crypto';
import mongoose from 'mongoose';
import IdempotencyLedger from '../models/IdempotencyLedger';

const DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export type IdempotencyInput = {
    organizationId: string;
    toolName: string;
    targetKey: string;
    runId?: string | null;
    ttlMs?: number;
};

export function buildIdempotencyKey(parts: {
    organizationId: string;
    toolName: string;
    targetKey: string;
    runId?: string | null;
}): string {
    const raw = [
        parts.organizationId,
        parts.toolName,
        parts.runId || 'global',
        parts.targetKey,
    ].join('|');
    const digest = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
    return `idem_${parts.toolName.replace(/[^a-zA-Z0-9._-]/g, '_')}_${digest}`;
}

export class IdempotencyInProgressError extends Error {
    public readonly key: string;
    constructor(key: string) {
        super(`Operation is already in progress for idempotency key ${key}`);
        this.name = 'IdempotencyInProgressError';
        this.key = key;
    }
}

/**
 * Guarantees an external side effect runs at most once per (org, tool, run, targetKey)
 * when MongoDB is connected. Replays return the cached completed result without
 * re-executing `fn`. Failed attempts release the lock so explicit retries can proceed.
 */
export async function withIdempotency<T extends Record<string, unknown>>(
    input: IdempotencyInput,
    fn: () => Promise<T>
): Promise<{ replayed: boolean; key: string; result: T }> {
    const key = buildIdempotencyKey(input);
    const expiresAt = new Date(Date.now() + (input.ttlMs ?? DEFAULT_TTL_MS));

    // Unit-test / disconnected mode: run directly with deterministic key.
    if (mongoose.connection.readyState !== 1) {
        const result = await fn();
        return { replayed: false, key, result };
    }

    try {
        await IdempotencyLedger.create({
            key,
            organizationId: input.organizationId,
            runId: input.runId ?? null,
            toolName: input.toolName,
            status: 'in_progress',
            expiresAt,
        });
    } catch (err: any) {
        if (err?.code !== 11000) {
            throw err;
        }
        const existing = await IdempotencyLedger.findOne({ key }).lean();
        if (existing?.status === 'completed') {
            return {
                replayed: true,
                key,
                result: (existing.response || {}) as T,
            };
        }
        if (existing?.status === 'in_progress') {
            throw new IdempotencyInProgressError(key);
        }
        // Previous attempt failed — atomically re-claim for retry.
        const reclaimed = await IdempotencyLedger.findOneAndUpdate(
            { key, status: 'failed' },
            { $set: { status: 'in_progress', error: null, expiresAt } },
            { new: true }
        );
        if (!reclaimed) {
            throw new IdempotencyInProgressError(key);
        }
    }

    try {
        const result = await fn();
        await IdempotencyLedger.updateOne(
            { key },
            {
                $set: {
                    status: 'completed',
                    response: result,
                    error: null,
                    expiresAt,
                },
            }
        );
        return { replayed: false, key, result };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        await IdempotencyLedger.updateOne(
            { key },
            {
                $set: {
                    status: 'failed',
                    error: msg,
                    expiresAt,
                },
            }
        );
        throw err;
    }
}

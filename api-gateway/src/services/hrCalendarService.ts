/**
 * Step 9 — Real Google Calendar Availability & Interview Scheduling Service.
 * Uses the already-installed `googleapis` SDK and reuses credentials stored on
 * the org's active Google Drive / Workspace `IntegrationConnection`.
 */
import IntegrationConnection from '../models/IntegrationConnection';
import { parseCredentials } from './googleDriveService';

export type CalendarSlot = {
    start: string;
    end: string;
};

export type CalendarClientLike = {
    freebusy: {
        query: (params: {
            requestBody: {
                timeMin: string;
                timeMax: string;
                items: Array<{ id: string }>;
            };
        }) => Promise<{ data?: { calendars?: Record<string, { busy?: CalendarSlot[] }> } }>;
    };
    events: {
        insert: (params: {
            calendarId: string;
            sendUpdates?: 'all' | 'externalOnly' | 'none';
            conferenceDataVersion?: number;
            requestBody: Record<string, unknown>;
        }) => Promise<{
            data?: {
                id?: string | null;
                htmlLink?: string | null;
                hangoutLink?: string | null;
                conferenceData?: { entryPoints?: Array<{ uri?: string; entryPointType?: string }> };
            };
        }>;
    };
};

export async function resolveGoogleCalendarClient(
    organizationId: string,
    connectionId?: string | null
): Promise<{ calendar: CalendarClientLike; calendarId: string; label: string }> {
    const filter: Record<string, unknown> = {
        organizationId,
        providerId: 'google_drive',
        isActive: true,
    };
    if (connectionId) filter.connectionId = connectionId;
    const conn = await IntegrationConnection.findOne(filter).sort({ updatedAt: -1 }).lean();
    if (!conn) {
        throw Object.assign(
            new Error(
                'No active Google Workspace / Drive service-account connection found. Connect Google in Admin → Integrations (with Calendar scope enabled on the service account).'
            ),
            { statusCode: 404, code: 'GOOGLE_CALENDAR_NOT_CONFIGURED' }
        );
    }
    const email = String(conn.config?.serviceAccountEmail || '');
    const key = String(conn.secrets?.privateKey || conn.secrets?.serviceAccountJson || '');
    const creds = parseCredentials(email, key);
    const { google } = await import('googleapis');
    const auth = new google.auth.JWT({
        email: creds.clientEmail,
        key: creds.privateKey,
        scopes: ['https://www.googleapis.com/auth/calendar'],
    });
    const calendar = google.calendar({ version: 'v3', auth }) as unknown as CalendarClientLike;
    const calendarId = String(conn.config?.calendarId || 'primary').trim() || 'primary';
    return { calendar, calendarId, label: conn.label || 'Google Workspace' };
}

export function computeFreeSlots(params: {
    timeMin: string;
    timeMax: string;
    busy: CalendarSlot[];
    slotMinutes: number;
    maxSuggestions?: number;
}): CalendarSlot[] {
    const startMs = new Date(params.timeMin).getTime();
    const endMs = new Date(params.timeMax).getTime();
    const stepMs = Math.max(15, Math.min(180, params.slotMinutes)) * 60_000;
    const max = params.maxSuggestions ?? 6;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return [];

    // Merge overlapping busy windows
    const sorted = params.busy
        .map((b) => ({ s: new Date(b.start).getTime(), e: new Date(b.end).getTime() }))
        .filter((b) => Number.isFinite(b.s) && Number.isFinite(b.e) && b.e > b.s)
        .sort((a, b) => a.s - b.s);
    const merged: Array<{ s: number; e: number }> = [];
    for (const b of sorted) {
        const last = merged[merged.length - 1];
        if (last && b.s <= last.e) last.e = Math.max(last.e, b.e);
        else merged.push({ ...b });
    }

    const suggestions: CalendarSlot[] = [];
    let cursor = startMs;
    for (const block of merged) {
        while (cursor + stepMs <= block.s && suggestions.length < max) {
            suggestions.push({
                start: new Date(cursor).toISOString(),
                end: new Date(cursor + stepMs).toISOString(),
            });
            cursor += stepMs;
        }
        cursor = Math.max(cursor, block.e);
        if (suggestions.length >= max) return suggestions;
    }
    while (cursor + stepMs <= endMs && suggestions.length < max) {
        suggestions.push({
            start: new Date(cursor).toISOString(),
            end: new Date(cursor + stepMs).toISOString(),
        });
        cursor += stepMs;
    }
    return suggestions;
}

export async function checkCalendarAvailability(params: {
    calendar: CalendarClientLike;
    calendarEmails: string[];
    timeMin: string;
    timeMax: string;
    slotMinutes?: number;
}) {
    const emails = params.calendarEmails.map((e) => e.trim()).filter(Boolean);
    if (!emails.length) {
        throw Object.assign(new Error('At least one interviewer email is required.'), { statusCode: 400 });
    }
    const res = await params.calendar.freebusy.query({
        requestBody: {
            timeMin: params.timeMin,
            timeMax: params.timeMax,
            items: emails.map((id) => ({ id })),
        },
    });
    const calendars = res.data?.calendars || {};
    const allBusy: CalendarSlot[] = [];
    for (const id of emails) {
        const busy = calendars[id]?.busy || [];
        for (const b of busy) {
            if (b.start && b.end) allBusy.push({ start: b.start, end: b.end });
        }
    }
    const slotMinutes = params.slotMinutes ?? 45;
    const suggestedSlots = computeFreeSlots({
        timeMin: params.timeMin,
        timeMax: params.timeMax,
        busy: allBusy,
        slotMinutes,
    });
    return { busy: allBusy, suggestedSlots, slotMinutes, calendarsChecked: emails };
}

export async function scheduleCalendarInterview(params: {
    calendar: CalendarClientLike;
    calendarId: string;
    title: string;
    startIso: string;
    endIso: string;
    attendeeEmails: string[];
    description?: string;
    addMeetLink?: boolean;
}) {
    const startMs = new Date(params.startIso).getTime();
    const endMs = new Date(params.endIso).getTime();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
        throw Object.assign(new Error('Invalid interview start/end timestamps.'), { statusCode: 400 });
    }
    const attendees = [...new Set(params.attendeeEmails.map((e) => e.trim()).filter(Boolean))].map(
        (email) => ({ email })
    );
    const requestBody: Record<string, unknown> = {
        summary: params.title.trim(),
        description: params.description || '',
        start: { dateTime: new Date(startMs).toISOString() },
        end: { dateTime: new Date(endMs).toISOString() },
        attendees,
    };
    if (params.addMeetLink !== false) {
        requestBody.conferenceData = {
            createRequest: {
                requestId: `vd-int-${Date.now()}`,
                conferenceSolutionKey: { type: 'hangoutsMeet' },
            },
        };
    }
    const res = await params.calendar.events.insert({
        calendarId: params.calendarId || 'primary',
        sendUpdates: 'all',
        conferenceDataVersion: params.addMeetLink !== false ? 1 : undefined,
        requestBody,
    });
    const meetEntry = res.data?.conferenceData?.entryPoints?.find(
        (ep) => ep.entryPointType === 'video' && ep.uri
    );
    return {
        eventId: res.data?.id || null,
        htmlLink: res.data?.htmlLink || null,
        meetLink: res.data?.hangoutLink || meetEntry?.uri || null,
        start: new Date(startMs).toISOString(),
        end: new Date(endMs).toISOString(),
        attendees: attendees.map((a) => a.email),
    };
}

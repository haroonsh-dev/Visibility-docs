import type { IntegrationProviderId } from './integrations';

/** Keep in sync with frontend/src/lib/integrationCapabilities.ts */
export type IntegrationProviderCapabilities = {
    /** Visibility can poll/list remote files on a schedule */
    pullSchedule: boolean;
    /** Manual "Sync now" in admin or agent workspace */
    pullManual: boolean;
    /** Accept inbound HTTP push (multipart / fileUrl) */
    pushIngest: boolean;
    /** Accept JSON structured records (recordType + data) without OCR */
    recordIngest: boolean;
    /** Run test validates remote credentials (not just "form filled") */
    remoteTest: boolean;
    /** ERP / middleware — documents arrive via customer push job */
    middlewarePush: boolean;
    /** Supports live agent ERP write-back (vendor/PO lookup, draft & post bills) */
    erpWriteBack: boolean;
};

const DEFAULT: IntegrationProviderCapabilities = {
    pullSchedule: false,
    pullManual: false,
    pushIngest: true,
    recordIngest: true,
    remoteTest: false,
    middlewarePush: true,
    erpWriteBack: false,
};

export const PROVIDER_CAPABILITIES: Record<IntegrationProviderId, IntegrationProviderCapabilities> = {
    google_drive: {
        pullSchedule: true,
        pullManual: true,
        pushIngest: true,
        recordIngest: true,
        remoteTest: true,
        middlewarePush: false,
        erpWriteBack: false,
    },
    sharepoint: { ...DEFAULT, remoteTest: false },
    onedrive: { ...DEFAULT, remoteTest: false },
    shared_folder_sftp: { ...DEFAULT, remoteTest: false },
    email_inbox: { ...DEFAULT, remoteTest: false },
    dynamics365: { ...DEFAULT, remoteTest: true, middlewarePush: true, erpWriteBack: true },
    sap: { ...DEFAULT, remoteTest: true, middlewarePush: true, erpWriteBack: true },
    odoo: { ...DEFAULT, remoteTest: true, middlewarePush: true, erpWriteBack: true },
    quickbooks: { ...DEFAULT, remoteTest: true, middlewarePush: true, erpWriteBack: true },
    xero: { ...DEFAULT, remoteTest: true, middlewarePush: true, erpWriteBack: true },
    docusign: { ...DEFAULT, remoteTest: true, middlewarePush: false, erpWriteBack: false },
    pandadoc: { ...DEFAULT, remoteTest: true, middlewarePush: false, erpWriteBack: false },
    hubspot: { ...DEFAULT, remoteTest: true, middlewarePush: false, erpWriteBack: false },
    google_ads: { ...DEFAULT, remoteTest: true, middlewarePush: false, erpWriteBack: false },
    stripe: { ...DEFAULT, remoteTest: true, middlewarePush: false, erpWriteBack: false },
    notion: { ...DEFAULT, remoteTest: true, middlewarePush: false, erpWriteBack: false },
    ignition: { ...DEFAULT, remoteTest: false },
    mastercontrol: { ...DEFAULT, remoteTest: false },
    fiix_upkeep: { ...DEFAULT, remoteTest: false },
    clickup: {
        pullSchedule: true,
        pullManual: true,
        pushIngest: true,
        recordIngest: true,
        remoteTest: true,
        middlewarePush: false,
        erpWriteBack: false,
    },
    slack: {
        pullSchedule: true,
        pullManual: true,
        pushIngest: true,
        recordIngest: true,
        remoteTest: true,
        middlewarePush: false,
        erpWriteBack: false,
    },
    custom_webhook: {
        pullSchedule: false,
        pullManual: false,
        pushIngest: true,
        recordIngest: true,
        remoteTest: false,
        middlewarePush: false,
        erpWriteBack: false,
    },
    searxng: {
        pullSchedule: false,
        pullManual: false,
        pushIngest: false,
        recordIngest: false,
        remoteTest: true,
        middlewarePush: false,
        erpWriteBack: false,
    },
    sql_csv_drop: { ...DEFAULT, remoteTest: false },
};

export function getProviderCapabilities(providerId: string): IntegrationProviderCapabilities {
    const id = providerId as IntegrationProviderId;
    return PROVIDER_CAPABILITIES[id] || DEFAULT;
}

export const SCHEDULE_FIELD_KEYS = new Set([
    'intervalMinutes',
    'syncMode',
    'dailyAt',
    'autoSyncEnabled',
    'intervalAutoUpload',
]);

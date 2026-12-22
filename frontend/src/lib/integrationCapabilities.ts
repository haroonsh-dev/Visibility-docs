/** Keep in sync with api-gateway/src/constants/integrationCapabilities.ts */

export type IntegrationProviderCapabilities = {
    pullSchedule: boolean;
    pullManual: boolean;
    pushIngest: boolean;
    recordIngest: boolean;
    remoteTest: boolean;
    middlewarePush: boolean;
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

export const PROVIDER_CAPABILITIES: Record<string, IntegrationProviderCapabilities> = {
    google_drive: {
        pullSchedule: true,
        pullManual: true,
        pushIngest: true,
        recordIngest: true,
        remoteTest: true,
        middlewarePush: false,
        erpWriteBack: false,
    },
    sharepoint: { ...DEFAULT },
    onedrive: { ...DEFAULT },
    shared_folder_sftp: { ...DEFAULT },
    email_inbox: { ...DEFAULT },
    dynamics365: { ...DEFAULT, remoteTest: true, erpWriteBack: true },
    sap: { ...DEFAULT, remoteTest: true, erpWriteBack: true },
    odoo: { ...DEFAULT, remoteTest: true, erpWriteBack: true },
    quickbooks: { ...DEFAULT, remoteTest: true, erpWriteBack: true },
    xero: { ...DEFAULT, remoteTest: true, erpWriteBack: true },
    docusign: { ...DEFAULT, remoteTest: true, middlewarePush: false },
    pandadoc: { ...DEFAULT, remoteTest: true, middlewarePush: false },
    hubspot: { ...DEFAULT, remoteTest: true, middlewarePush: false },
    google_ads: { ...DEFAULT, remoteTest: true, middlewarePush: false },
    stripe: { ...DEFAULT, remoteTest: true, middlewarePush: false },
    notion: { ...DEFAULT, remoteTest: true, middlewarePush: false },
    ignition: { ...DEFAULT },
    mastercontrol: { ...DEFAULT },
    fiix_upkeep: { ...DEFAULT },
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
    sql_csv_drop: { ...DEFAULT },
};

export function getProviderCapabilities(providerId: string): IntegrationProviderCapabilities {
    return PROVIDER_CAPABILITIES[providerId] || DEFAULT;
}

export const SCHEDULE_FIELD_KEYS = new Set([
    "intervalMinutes",
    "syncMode",
    "dailyAt",
    "autoSyncEnabled",
    "intervalAutoUpload",
]);

export function isErpProvider(providerId: string): boolean {
    return (
        providerId === "sap" ||
        providerId === "dynamics365" ||
        providerId === "odoo" ||
        providerId === "quickbooks" ||
        providerId === "xero"
    );
}

import { apiRequest } from "@/lib/apiClient";

export type OAuthFamily =
    | "slack"
    | "google"
    | "google_ads"
    | "microsoft"
    | "quickbooks"
    | "xero"
    | "docusign"
    | "pandadoc"
    | "hubspot"
    | "notion";

export type OAuthProviderStatus = {
    providerId: string;
    oauthFamily: OAuthFamily;
    displayName: string;
    configured: boolean;
    nangoConfigured?: boolean;
    authMode?: "direct_oauth" | "nango" | "manual";
    missingEnvVars: string[];
    callbackUrl: string;
    setupPortalUrl: string;
    appUrl: string;
    supportsDualOAuth?: boolean;
};

export type OAuthStatusResponse = {
    apiBaseUrl: string;
    slackInteractivityUrl: string;
    nangoConfigured?: boolean;
    providers: Record<string, OAuthProviderStatus>;
};

export type IntegrationLinkMeta = {
    setupUrl: string;
    setupLabel: string;
    appUrl: string;
    appLabel: string;
    docsHint: string;
    errorHelpUrl?: string;
    errorHelpLabel?: string;
    oauthSupported?: boolean;
    extraLinks?: Array<{ label: string; url: string }>;
};

export const INTEGRATION_LINKS: Record<string, IntegrationLinkMeta> = {
    google_drive: {
        setupUrl: "https://console.cloud.google.com/apis/credentials",
        setupLabel: "Open Google Cloud Credentials",
        appUrl: "https://drive.google.com",
        appLabel: "Open Google Drive",
        docsHint: "Enable Drive API, or use 1-click Google OAuth once GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are configured.",
        errorHelpUrl: "https://console.cloud.google.com/apis/library/drive.googleapis.com",
        errorHelpLabel: "Check Google Drive API settings",
        oauthSupported: true,
    },
    sharepoint: {
        setupUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
        setupLabel: "Open Microsoft Entra Apps",
        appUrl: "https://www.office.com/launch/sharepoint",
        appLabel: "Open SharePoint",
        docsHint: "Add the OAuth Callback URL below under Authentication → Web Redirect URIs.",
        errorHelpUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
        errorHelpLabel: "Verify Entra App permissions",
        oauthSupported: true,
    },
    onedrive: {
        setupUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
        setupLabel: "Open Microsoft Entra Apps",
        appUrl: "https://onedrive.live.com",
        appLabel: "Open OneDrive",
        docsHint: "Add the OAuth Callback URL below under Authentication → Web Redirect URIs.",
        errorHelpUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
        errorHelpLabel: "Verify Entra App permissions",
        oauthSupported: true,
    },
    shared_folder_sftp: {
        setupUrl: "https://winscp.net/eng/docs/guide_connect",
        setupLabel: "SFTP Connection Guide",
        appUrl: "https://winscp.net/eng/docs/guide_connect",
        appLabel: "SFTP Help",
        docsHint: "Use host, port 22, and an SFTP user scoped to your drop folder.",
    },
    email_inbox: {
        setupUrl: "https://myaccount.google.com/apppasswords",
        setupLabel: "Open Google App Passwords",
        appUrl: "https://mail.google.com",
        appLabel: "Open Gmail",
        docsHint: "Use Gmail/Outlook 1-click OAuth, or generate an App Password for IMAP/SMTP.",
        errorHelpUrl: "https://myaccount.google.com/apppasswords",
        errorHelpLabel: "Generate a new App Password",
        oauthSupported: true,
        extraLinks: [
            { label: "Outlook App Passwords", url: "https://account.live.com/proofs/manage/additional" },
            { label: "Google Cloud OAuth", url: "https://console.cloud.google.com/apis/credentials" },
        ],
    },
    dynamics365: {
        setupUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade",
        setupLabel: "Open Microsoft Entra Apps",
        appUrl: "https://businesscentral.dynamics.com",
        appLabel: "Open Business Central",
        docsHint: "Create an App Registration with Business Central API permissions and copy Tenant / Client IDs.",
        errorHelpUrl: "https://learn.microsoft.com/en-us/dynamics365/business-central/dev-itpro/api-reference/v2.0/",
        errorHelpLabel: "Check Dynamics 365 API docs",
    },
    sap: {
        setupUrl: "https://api.sap.com",
        setupLabel: "Open SAP Business Accelerator",
        appUrl: "https://api.sap.com",
        appLabel: "Open SAP Portal",
        docsHint: "Use your SAP Business One Service Layer HTTPS URL or S/4HANA OData endpoint.",
        errorHelpUrl: "https://help.sap.com",
        errorHelpLabel: "Check SAP Service Layer docs",
    },
    quickbooks: {
        setupUrl: "https://developer.intuit.com/app/developer/myapps",
        setupLabel: "Open Intuit Developer Apps",
        appUrl: "https://qbo.intuit.com/app/homepage",
        appLabel: "Open QuickBooks Online",
        docsHint: "Add the OAuth Callback URL below to Keys & Credentials → Redirect URIs in your Intuit app.",
        errorHelpUrl: "https://developer.intuit.com/app/developer/playground",
        errorHelpLabel: "Open Intuit OAuth Playground",
        oauthSupported: true,
    },
    xero: {
        setupUrl: "https://developer.xero.com/app/manage",
        setupLabel: "Open Xero Developer Apps",
        appUrl: "https://go.xero.com",
        appLabel: "Open Xero",
        docsHint: "Paste the OAuth Callback URL below into your Xero app's Redirect URIs.",
        errorHelpUrl: "https://developer.xero.com/app/manage",
        errorHelpLabel: "Check Xero OAuth credentials",
        oauthSupported: true,
    },
    docusign: {
        setupUrl: "https://apps-d.docusign.com/admin/apps-and-keys",
        setupLabel: "Open DocuSign Apps & Keys",
        appUrl: "https://apps-d.docusign.com",
        appLabel: "Open DocuSign",
        docsHint: "Create an Integration Key, generate a Secret Key, and register the OAuth Callback URL below.",
        errorHelpUrl: "https://apps-d.docusign.com/admin/apps-and-keys",
        errorHelpLabel: "Open DocuSign Apps & Keys",
        oauthSupported: true,
    },
    pandadoc: {
        setupUrl: "https://app.pandadoc.com/a/#/settings/integrations/developer",
        setupLabel: "Open PandaDoc API & Apps",
        appUrl: "https://app.pandadoc.com",
        appLabel: "Open PandaDoc",
        docsHint: "Use a Sandbox API Key for instant setup or register an OAuth app using the Callback URL below.",
        errorHelpUrl: "https://developers.pandadoc.com/reference/about",
        errorHelpLabel: "Check PandaDoc API docs",
        oauthSupported: true,
    },
    hubspot: {
        setupUrl: "https://app.hubspot.com/developer-projects",
        setupLabel: "Open HubSpot Developer",
        appUrl: "https://app.hubspot.com",
        appLabel: "Open HubSpot",
        docsHint: "Create a Private App token (CRM scopes) for instant setup, or connect via HubSpot OAuth / Nango.",
        errorHelpUrl: "https://developers.hubspot.com/docs/api/crm/contacts",
        errorHelpLabel: "Check HubSpot CRM API docs",
        oauthSupported: true,
    },
    google_ads: {
        setupUrl: "https://ads.google.com/aw/apicenter",
        setupLabel: "Open Google Ads API Center",
        appUrl: "https://ads.google.com",
        appLabel: "Open Google Ads",
        docsHint: "Enable Google Ads API in Cloud Console and add the OAuth Callback URL below. Publish consent screen to Production so refresh tokens don't expire in 7 days.",
        errorHelpUrl: "https://developers.google.com/google-ads/api/docs/start",
        errorHelpLabel: "Check Google Ads API docs",
        oauthSupported: true,
        extraLinks: [
            { label: "Google Cloud OAuth", url: "https://console.cloud.google.com/apis/credentials" },
            { label: "Enable Google Ads API", url: "https://console.cloud.google.com/apis/library/googleads.googleapis.com" },
        ],
    },
    stripe: {
        setupUrl: "https://dashboard.stripe.com/test/apikeys",
        setupLabel: "Open Stripe API Keys",
        appUrl: "https://dashboard.stripe.com/invoices",
        appLabel: "Open Stripe Dashboard",
        docsHint: "Use a restricted or test Secret Key (sk_test_...) with Customer & Invoice permissions.",
        errorHelpUrl: "https://dashboard.stripe.com/test/apikeys",
        errorHelpLabel: "Verify Stripe Secret Key",
    },
    notion: {
        setupUrl: "https://www.notion.so/profile/integrations",
        setupLabel: "Open Notion Integrations",
        appUrl: "https://www.notion.so",
        appLabel: "Open Notion",
        docsHint: "Create an internal integration token (ntn_...) and share your target page/database, or use Notion OAuth.",
        errorHelpUrl: "https://developers.notion.com/docs/create-a-notion-integration",
        errorHelpLabel: "Check Notion setup guide",
        oauthSupported: true,
    },
    odoo: {
        setupUrl: "https://www.odoo.com/documentation/17.0/developer/reference/external_api.html",
        setupLabel: "Odoo External API Guide",
        appUrl: "https://www.odoo.com/my/databases",
        appLabel: "Open Odoo Databases",
        docsHint: "In Odoo: My Profile → Account Security → New API Key (never use your login password).",
        errorHelpUrl: "https://www.odoo.com/documentation/17.0/developer/reference/external_api.html",
        errorHelpLabel: "Check Odoo API Key setup",
    },
    ignition: {
        setupUrl: "https://docs.inductiveautomation.com",
        setupLabel: "Open Ignition Docs",
        appUrl: "https://inductiveautomation.com",
        appLabel: "Ignition Portal",
        docsHint: "Use your Ignition Gateway WebDev / REST endpoint URL and API token.",
    },
    mastercontrol: {
        setupUrl: "https://www.mastercontrol.com",
        setupLabel: "Open MasterControl",
        appUrl: "https://www.mastercontrol.com",
        appLabel: "Open MasterControl",
        docsHint: "Paste your tenant REST base URL and service account API credentials.",
    },
    fiix_upkeep: {
        setupUrl: "https://fiixsoftware.github.io/api-documentation/",
        setupLabel: "Open Fiix / UpKeep API Docs",
        appUrl: "https://app.onupkeep.com",
        appLabel: "Open CMMS",
        docsHint: "Generate an API Application Key & Access Token inside your CMMS admin settings.",
    },
    clickup: {
        setupUrl: "https://app.clickup.com/settings/apps",
        setupLabel: "Open ClickUp API Tokens",
        appUrl: "https://app.clickup.com",
        appLabel: "Open ClickUp",
        docsHint: "Click Settings → Apps → Generate API Token (starts with pk_).",
        errorHelpUrl: "https://app.clickup.com/settings/apps",
        errorHelpLabel: "Regenerate ClickUp API token",
    },
    slack: {
        setupUrl: "https://api.slack.com/apps",
        setupLabel: "Open Slack Apps",
        appUrl: "https://app.slack.com/client",
        appLabel: "Open Slack",
        docsHint: "Add the OAuth Callback URL under OAuth & Permissions, and the Interactivity URL under Interactivity & Shortcuts.",
        errorHelpUrl: "https://api.slack.com/apps",
        errorHelpLabel: "Check Slack Bot Scopes & URLs",
        oauthSupported: true,
    },
    custom_webhook: {
        setupUrl: "https://webhook.site",
        setupLabel: "Test with Webhook.site",
        appUrl: "https://webhook.site",
        appLabel: "Open Webhook Tester",
        docsHint: "Test outbound payloads instantly with a temporary URL before pointing at production.",
    },
    searxng: {
        setupUrl: "https://docs.searxng.org/admin/settings/settings_search.html",
        setupLabel: "Open SearXNG JSON API Docs",
        appUrl: "https://github.com/searxng/searxng",
        appLabel: "Open SearXNG GitHub",
        docsHint: "Run `docker compose up -d searxng` (with `formats: [html, json]`) and enter http://localhost:8088. Zero API key required.",
        errorHelpUrl: "https://docs.searxng.org/admin/settings/settings_search.html",
        errorHelpLabel: "Check formats: [html, json] config",
    },
    sql_csv_drop: {
        setupUrl: "https://docs.python.org/3/library/csv.html",
        setupLabel: "CSV Format Guide",
        appUrl: "https://www.postgresql.org/docs/",
        appLabel: "SQL Docs",
        docsHint: "Use the unique push endpoint on the Status tab from your ETL / cron job.",
    },
};

export async function fetchOAuthStatuses(): Promise<OAuthStatusResponse> {
    const res = await apiRequest<{ success: boolean; data: OAuthStatusResponse }>(
        "/docs/integrations/oauth/status"
    );
    return res.data;
}

export async function startProviderOAuth(params: {
    providerId: string;
    oauthFamily?: OAuthFamily;
    connectionId?: string | null;
    label?: string | null;
}): Promise<{
    mode?: "direct_oauth" | "nango";
    authorizeUrl: string;
    callbackUrl?: string;
    oauthFamily?: OAuthFamily;
    providerConfigKey?: string;
    nangoConnectionId?: string;
    providerId: string;
}> {
    const res = await apiRequest<{
        success: boolean;
        data: {
            mode?: "direct_oauth" | "nango";
            authorizeUrl: string;
            callbackUrl?: string;
            oauthFamily?: OAuthFamily;
            providerConfigKey?: string;
            nangoConnectionId?: string;
            providerId: string;
        };
    }>(`/docs/integrations/oauth/${encodeURIComponent(params.providerId)}/start`, {
        method: "POST",
        body: JSON.stringify({
            oauthFamily: params.oauthFamily || undefined,
            connectionId: params.connectionId || undefined,
            label: params.label || undefined,
            redirectOrigin: typeof window !== "undefined" ? window.location.origin : undefined,
        }),
    });
    return res.data;
}

export async function completeNangoOAuth(params: {
    providerId: string;
    providerConfigKey: string;
    nangoConnectionId: string;
    connectionId?: string | null;
    oauthFamily?: string | null;
}): Promise<{ connectionId: string; label: string; providerId: string }> {
    const res = await apiRequest<{
        success: boolean;
        data: { connectionId: string; label: string; providerId: string };
    }>("/docs/integrations/oauth/nango/complete", {
        method: "POST",
        body: JSON.stringify(params),
    });
    return res.data;
}

export async function refreshProviderOAuthToken(connectionId: string): Promise<{
    ok: boolean;
    expiresAt: string | null;
    message: string;
}> {
    const res = await apiRequest<{
        success: boolean;
        data: { ok: boolean; expiresAt: string | null; message: string };
    }>(`/docs/integrations/oauth/${encodeURIComponent(connectionId)}/refresh`, {
        method: "POST",
    });
    return res.data;
}

import mongoose, { Document, Schema } from 'mongoose';

export type OAuthFamily =
    | 'slack'
    | 'google'
    | 'google_ads'
    | 'microsoft'
    | 'quickbooks'
    | 'xero'
    | 'docusign'
    | 'pandadoc'
    | 'hubspot'
    | 'notion';

export interface IOAuthState extends Document {
    state: string;
    organizationId: string;
    userId: string;
    providerId: string;
    oauthFamily: OAuthFamily;
    connectionId?: string | null;
    label?: string | null;
    codeVerifier?: string | null;
    redirectOrigin: string;
    createdAt: Date;
}

const OAuthStateSchema = new Schema<IOAuthState>({
    state: { type: String, required: true, unique: true, index: true },
    organizationId: { type: String, required: true, index: true },
    userId: { type: String, required: true },
    providerId: { type: String, required: true },
    oauthFamily: {
        type: String,
        enum: ['slack', 'google', 'google_ads', 'microsoft', 'quickbooks', 'xero', 'docusign', 'pandadoc', 'hubspot', 'notion'],
        required: true,
    },
    connectionId: { type: String, default: null },
    label: { type: String, default: null },
    codeVerifier: { type: String, default: null },
    redirectOrigin: { type: String, required: true },
    createdAt: { type: Date, default: Date.now, expires: 600 },
});

export default mongoose.model<IOAuthState>('OAuthState', OAuthStateSchema);

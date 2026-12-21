import mongoose, { Document, Schema } from 'mongoose';

export type McpTransportType = 'streamable_http' | 'sse';
export type McpAuthType = 'none' | 'bearer' | 'headers' | 'oauth_bearer';
export type McpToolPolicy = 'auto' | 'auto_audit' | 'require_approval' | 'disabled';
export type McpServerStatus = 'ok' | 'error' | 'never';

export interface IMcpDiscoveredTool {
    rawName: string;
    qualifiedName: string;
    description: string;
    inputSchema: Record<string, unknown>;
    readOnlyHint: boolean;
    destructiveHint: boolean;
    policy: McpToolPolicy;
    allowedAgents: string[];
    requiredPermission?: string | null;
    lastSeenAt: Date;
}

export interface IMcpServerConnection extends Document {
    connectionId: string;
    organizationId: string;
    name: string;
    slug: string;
    transport: McpTransportType;
    url: string;
    authType: McpAuthType;
    encryptedSecret?: string | null;
    secretHint?: string | null;
    isActive: boolean;
    lastSyncedAt?: Date | null;
    lastStatus: McpServerStatus;
    lastError?: string | null;
    serverInfo?: { name?: string; version?: string } | null;
    discoveredTools: IMcpDiscoveredTool[];
    createdBy: string;
    createdAt: Date;
    updatedAt: Date;
}

const McpDiscoveredToolSchema = new Schema<IMcpDiscoveredTool>(
    {
        rawName: { type: String, required: true },
        qualifiedName: { type: String, required: true },
        description: { type: String, default: '' },
        inputSchema: { type: Schema.Types.Mixed, default: { type: 'object', properties: {} } },
        readOnlyHint: { type: Boolean, default: false },
        destructiveHint: { type: Boolean, default: false },
        policy: {
            type: String,
            enum: ['auto', 'auto_audit', 'require_approval', 'disabled'],
            default: 'require_approval',
        },
        allowedAgents: { type: [String], default: ['*'] },
        requiredPermission: { type: String, default: null },
        lastSeenAt: { type: Date, default: Date.now },
    },
    { _id: false }
);

const McpServerConnectionSchema = new Schema<IMcpServerConnection>(
    {
        connectionId: { type: String, required: true, unique: true, index: true },
        organizationId: { type: String, required: true, index: true },
        name: { type: String, required: true, trim: true },
        slug: { type: String, required: true, trim: true, lowercase: true },
        transport: {
            type: String,
            enum: ['streamable_http', 'sse'],
            default: 'streamable_http',
        },
        url: { type: String, required: true, trim: true },
        authType: {
            type: String,
            enum: ['none', 'bearer', 'headers', 'oauth_bearer'],
            default: 'none',
        },
        encryptedSecret: { type: String, default: null },
        secretHint: { type: String, default: null },
        isActive: { type: Boolean, default: true },
        lastSyncedAt: { type: Date, default: null },
        lastStatus: {
            type: String,
            enum: ['ok', 'error', 'never'],
            default: 'never',
        },
        lastError: { type: String, default: null },
        serverInfo: { type: Schema.Types.Mixed, default: null },
        discoveredTools: { type: [McpDiscoveredToolSchema], default: [] },
        createdBy: { type: String, required: true },
    },
    { timestamps: true }
);

McpServerConnectionSchema.index({ organizationId: 1, slug: 1 }, { unique: true });
McpServerConnectionSchema.index({ organizationId: 1, isActive: 1 });

export default mongoose.model<IMcpServerConnection>(
    'McpServerConnection',
    McpServerConnectionSchema
);

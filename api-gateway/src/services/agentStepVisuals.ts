/**
 * Converts structured tool-call step outputs into frontend `ChatVisualSpec[]`
 * so the Agent Workspace Live Artifact Pane can auto-open interactive charts
 * and tables without changing the `AgentRun` MongoDB schema.
 */
import type { StepTraceItem } from '../agentRuntime/types';

export type VisualSpec = {
    id: string;
    agentId: string;
    kind: 'bar' | 'line' | 'area' | 'pie' | 'table';
    title: string;
    subtitle?: string;
    currency?: string;
    categoryKey: string;
    series: Array<{ key: string; label: string; color?: string }>;
    data: Array<Record<string, string | number>>;
    footer?: string;
};

function shortLabel(raw: unknown, max = 28): string {
    const s = String(raw ?? '').trim() || '—';
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function asArray(val: unknown): Array<Record<string, any>> {
    return Array.isArray(val) ? (val as Array<Record<string, any>>) : [];
}

function num(val: unknown): number {
    const n = Number(val ?? 0);
    return Number.isFinite(n) ? n : 0;
}

export function extractVisualsFromSteps(agentId: string, steps: StepTraceItem[] | undefined): VisualSpec[] {
    if (!Array.isArray(steps) || steps.length === 0) return [];

    // Detect account currency from any google_ads.get_account_summary step in the run.
    let currency: string | undefined;
    for (const step of steps) {
        if (step.toolName === 'google_ads.get_account_summary' && step.status === 'completed') {
            const code = String((step.output?.data as Record<string, any> | undefined)?.currencyCode || '').trim();
            if (code) {
                currency = code.toUpperCase();
                break;
            }
        }
    }

    const visuals: VisualSpec[] = [];
    const seenKinds = new Set<string>();

    // Walk newest-first so if an agent retried a tool with better date args, latest wins cleanly.
    for (let idx = steps.length - 1; idx >= 0; idx--) {
        const step = steps[idx];
        if (step.kind !== 'tool_call' || step.status !== 'completed') continue;
        const toolName = String(step.toolName || '');
        const data = (step.output?.data as Record<string, any> | undefined) || {};
        if (seenKinds.has(toolName)) continue;

        if (toolName === 'google_ads.get_daily_trend') {
            const series = asArray(data.series);
            if (!series.length) continue;
            seenKinds.add(toolName);
            const dateRange = String(data.dateRange || '').trim();
            const customerId = String(data.customerId || '').trim();
            const subtitle = [customerId ? `Account ${customerId}` : '', dateRange, 'Google Ads v26 (read-only)']
                .filter(Boolean)
                .join(' · ');

            visuals.push({
                id: `gads-daily-spend-${step.stepIndex}`,
                agentId,
                kind: 'area',
                title: 'Daily Google Ads Spend vs. Conversion Value',
                subtitle,
                currency,
                categoryKey: 'date',
                series: [
                    { key: 'spend', label: 'Spend', color: '#db2777' },
                    { key: 'conversionValue', label: 'Conv. Value', color: '#059669' },
                ],
                data: series.map((r) => ({
                    date: String(r.date || ''),
                    spend: num(r.spend),
                    conversionValue: num(r.conversionValue),
                })),
                footer: 'Read-only live data from Google Ads API v26.',
            });

            visuals.push({
                id: `gads-daily-clicks-${step.stepIndex}`,
                agentId,
                kind: 'line',
                title: 'Daily Clicks & Conversions',
                subtitle,
                categoryKey: 'date',
                series: [
                    { key: 'clicks', label: 'Clicks', color: '#2563eb' },
                    { key: 'conversions', label: 'Conversions', color: '#7c3aed' },
                ],
                data: series.map((r) => ({
                    date: String(r.date || ''),
                    clicks: num(r.clicks),
                    conversions: num(r.conversions),
                })),
            });
        } else if (toolName === 'google_ads.get_campaign_performance') {
            const campaigns = asArray(data.campaigns);
            if (!campaigns.length) continue;
            seenKinds.add(toolName);
            const dateRange = String(data.dateRange || '').trim();
            const customerId = String(data.customerId || '').trim();
            const subtitle = [customerId ? `Account ${customerId}` : '', dateRange, 'Top campaigns by spend']
                .filter(Boolean)
                .join(' · ');

            visuals.push({
                id: `gads-campaign-bar-${step.stepIndex}`,
                agentId,
                kind: 'bar',
                title: 'Google Ads Spend by Campaign',
                subtitle,
                currency,
                categoryKey: 'campaign',
                series: [
                    { key: 'spend', label: 'Spend', color: '#db2777' },
                    { key: 'conversionValue', label: 'Conv. Value', color: '#059669' },
                ],
                data: campaigns.slice(0, 15).map((c) => ({
                    campaign: shortLabel(c.name),
                    spend: num(c.spend),
                    conversionValue: num(c.conversionValue),
                })),
            });

            visuals.push({
                id: `gads-campaign-table-${step.stepIndex}`,
                agentId,
                kind: 'table',
                title: 'Campaign Performance Breakdown',
                subtitle,
                categoryKey: 'campaign',
                series: [
                    { key: 'campaign', label: 'Campaign' },
                    { key: 'status', label: 'Status' },
                    { key: 'spend', label: 'Spend' },
                    { key: 'clicks', label: 'Clicks' },
                    { key: 'ctrPct', label: 'CTR %' },
                    { key: 'conversions', label: 'Conv.' },
                    { key: 'cpa', label: 'CPA' },
                    { key: 'roas', label: 'ROAS' },
                ],
                data: campaigns.slice(0, 25).map((c) => ({
                    campaign: shortLabel(c.name, 40),
                    status: String(c.status || '—'),
                    spend: currency ? `${currency} ${num(c.spend).toFixed(2)}` : num(c.spend).toFixed(2),
                    clicks: num(c.clicks),
                    ctrPct: `${num(c.ctrPct).toFixed(2)}%`,
                    conversions: num(c.conversions),
                    cpa: c.cpa !== null && c.cpa !== undefined ? num(c.cpa).toFixed(2) : '—',
                    roas: c.roas !== null && c.roas !== undefined ? `${num(c.roas).toFixed(2)}x` : '—',
                })),
            });
        } else if (toolName === 'google_ads.get_wasted_spend') {
            const terms = asArray(data.searchTerms);
            if (!terms.length) continue;
            seenKinds.add(toolName);
            const dateRange = String(data.dateRange || '').trim();
            const customerId = String(data.customerId || '').trim();
            const totalWasted = num(data.totalWastedSpend);
            const subtitle = [
                customerId ? `Account ${customerId}` : '',
                dateRange,
                `Total 0-conv. spend: ${currency ? `${currency} ` : ''}${totalWasted.toFixed(2)}`,
            ]
                .filter(Boolean)
                .join(' · ');

            visuals.push({
                id: `gads-wasted-bar-${step.stepIndex}`,
                agentId,
                kind: 'bar',
                title: 'Wasted Spend: Top 0-Conversion Search Terms',
                subtitle,
                currency,
                categoryKey: 'searchTerm',
                series: [{ key: 'spend', label: 'Wasted Spend', color: '#dc2626' }],
                data: terms.slice(0, 15).map((t) => ({
                    searchTerm: shortLabel(t.searchTerm, 30),
                    spend: num(t.spend),
                })),
                footer: 'Candidates for negative keywords (read-only analysis — no changes applied).',
            });

            visuals.push({
                id: `gads-wasted-table-${step.stepIndex}`,
                agentId,
                kind: 'table',
                title: 'Zero-Conversion Search Terms Detail',
                subtitle,
                categoryKey: 'searchTerm',
                series: [
                    { key: 'searchTerm', label: 'Search Term' },
                    { key: 'campaign', label: 'Campaign' },
                    { key: 'spend', label: 'Spend' },
                    { key: 'clicks', label: 'Clicks' },
                    { key: 'avgCpc', label: 'Avg CPC' },
                ],
                data: terms.slice(0, 25).map((t) => ({
                    searchTerm: shortLabel(t.searchTerm, 42),
                    campaign: shortLabel(t.campaignName, 26),
                    spend: currency ? `${currency} ${num(t.spend).toFixed(2)}` : num(t.spend).toFixed(2),
                    clicks: num(t.clicks),
                    avgCpc: num(t.avgCpc).toFixed(2),
                })),
            });
        }
    }

    // Order cleanly: daily trend first, then campaigns, then wasted spend.
    const orderRank = (id: string) => {
        if (id.startsWith('gads-daily-spend')) return 0;
        if (id.startsWith('gads-daily-clicks')) return 1;
        if (id.startsWith('gads-campaign-bar')) return 2;
        if (id.startsWith('gads-campaign-table')) return 3;
        if (id.startsWith('gads-wasted-bar')) return 4;
        if (id.startsWith('gads-wasted-table')) return 5;
        return 10;
    };
    return visuals.sort((a, b) => orderRank(a.id) - orderRank(b.id));
}

/**
 * Real OOXML DOCX Track Changes Redline Exporter (Zero Native Dependencies).
 *
 * Produces a valid PKZIP `.docx` package containing genuine Word Track Changes
 * markup (`<w:del><w:r><w:delText>` and `<w:ins><w:r><w:t>`) with author,
 * date, and revision IDs — directly openable in Microsoft Word, Google Docs,
 * and LibreOffice Writer with Review -> Accept/Reject Changes enabled!
 */
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { v4 as uuidv4 } from 'uuid';
import { runLegalClauseChecklist } from './legalActionService';

const CRC32_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        tbl[i] = c >>> 0;
    }
    return tbl;
})();

function crc32(buf: Buffer): number {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

/** Pure-Node standards-compliant PKZIP builder using deflateRawSync. */
export function buildZipBuffer(entries: Array<{ name: string; data: Buffer }>): Buffer {
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;

    for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name, 'utf8');
        const raw = entry.data;
        const compressed = zlib.deflateRawSync(raw);
        const crc = crc32(raw);

        const local = Buffer.alloc(30 + nameBuf.length);
        local.writeUInt32LE(0x04034b50, 0); // local file header sig
        local.writeUInt16LE(20, 4); // version needed
        local.writeUInt16LE(0, 6); // flags
        local.writeUInt16LE(8, 8); // method: deflate
        local.writeUInt16LE(0, 10); // mod time
        local.writeUInt16LE(0, 12); // mod date
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(raw.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);
        nameBuf.copy(local, 30);

        localParts.push(local, compressed);

        const central = Buffer.alloc(46 + nameBuf.length);
        central.writeUInt32LE(0x02014b50, 0); // central dir header sig
        central.writeUInt16LE(20, 4); // version made by
        central.writeUInt16LE(20, 6); // version needed
        central.writeUInt16LE(0, 8); // flags
        central.writeUInt16LE(8, 10); // method: deflate
        central.writeUInt16LE(0, 12);
        central.writeUInt16LE(0, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(raw.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt16LE(0, 30);
        central.writeUInt16LE(0, 32);
        central.writeUInt16LE(0, 34);
        central.writeUInt16LE(0, 36);
        central.writeUInt32LE(0, 38);
        central.writeUInt32LE(offset, 42);
        nameBuf.copy(central, 46);
        centralParts.push(central);

        offset += local.length + compressed.length;
    }

    const centralBuf = Buffer.concat(centralParts);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralBuf.length, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, centralBuf, eocd]);
}

function escapeXml(text: string): string {
    return String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function wParagraph(text: string, opts?: { bold?: boolean; color?: string; sizeHalfPt?: number }): string {
    const rPrParts: string[] = [];
    if (opts?.bold) rPrParts.push('<w:b/>');
    if (opts?.color) rPrParts.push(`<w:color w:val="${opts.color}"/>`);
    if (opts?.sizeHalfPt) rPrParts.push(`<w:sz w:val="${opts.sizeHalfPt}"/>`);
    const rPr = rPrParts.length ? `<w:rPr>${rPrParts.join('')}</w:rPr>` : '';
    return `<w:p><w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

function wTrackChangeParagraph(params: {
    revId: number;
    author: string;
    dateIso: string;
    deletedText?: string;
    insertedText?: string;
    prefix?: string;
}): string {
    const parts: string[] = [];
    if (params.prefix) {
        parts.push(`<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${escapeXml(params.prefix)}</w:t></w:r>`);
    }
    if (params.deletedText) {
        parts.push(
            `<w:del w:id="${params.revId}" w:author="${escapeXml(params.author)}" w:date="${params.dateIso}">` +
                `<w:r><w:rPr><w:color w:val="B91C1C"/></w:rPr><w:delText xml:space="preserve">${escapeXml(params.deletedText)}</w:delText></w:r>` +
            `</w:del>`
        );
    }
    if (params.insertedText) {
        parts.push(
            `<w:ins w:id="${params.revId + 1}" w:author="${escapeXml(params.author)}" w:date="${params.dateIso}">` +
                `<w:r><w:rPr><w:color w:val="047857"/></w:rPr><w:t xml:space="preserve">${escapeXml(params.insertedText)}</w:t></w:r>` +
            `</w:ins>`
        );
    }
    return `<w:p>${parts.join('')}</w:p>`;
}

const RISK_FALLBACK_CLAUSES: Record<string, { strike: string; replace: string }> = {
    unlimited_liability: {
        strike: 'unlimited liability',
        replace: 'aggregate liability capped at the total fees paid in the preceding twelve (12) months',
    },
    uncapped_indemnity: {
        strike: 'uncapped indemnification',
        replace: 'mutual indemnification subject to a super-cap of two (2) times annual fees paid',
    },
    sole_discretion_termination: {
        strike: 'terminate at any time without notice',
        replace: 'terminate for convenience upon thirty (30) days prior written notice',
    },
    evergreen_auto_renew: {
        strike: 'automatically renew perpetually unless cancelled',
        replace: 'renew only upon mutual written confirmation, or with sixty (60) days prior non-renewal notice',
    },
};

export function generateRedlineDocxBuffer(params: {
    contractTitle: string;
    rawText: string;
    author?: string;
}): {
    buffer: Buffer;
    revisionCount: number;
    missingCount: number;
    riskCount: number;
    coveragePct: number;
} {
    const author = params.author || 'Visibility Docs Legal AI';
    const dateIso = new Date().toISOString();
    const audit = runLegalClauseChecklist(params.rawText);

    const bodyParts: string[] = [
        wParagraph(`Redline Review: ${params.contractTitle}`, { bold: true, color: '0F172A', sizeHalfPt: 34 }),
        wParagraph(
            `Generated ${dateIso.slice(0, 10)} · Author: ${author} · Playbook Coverage: ${audit.presentCount}/${audit.totalClauses} (${audit.coveragePct}%) · Track Changes Enabled`,
            { color: '475569', sizeHalfPt: 20 }
        ),
        wParagraph(''),
    ];

    let revId = 1;
    let revisionCount = 0;

    if (audit.risks.length > 0) {
        bodyParts.push(wParagraph('1. High-Risk Clause Redlines', { bold: true, color: '991B1B', sizeHalfPt: 26 }));
        for (const r of audit.risks) {
            const fb = RISK_FALLBACK_CLAUSES[r.id];
            bodyParts.push(wParagraph(`Flag: ${r.warning}`, { bold: true, color: '7F1D1D', sizeHalfPt: 20 }));
            bodyParts.push(
                wTrackChangeParagraph({
                    revId,
                    author,
                    dateIso,
                    prefix: 'Suggested Edit: ',
                    deletedText: fb?.strike || r.id,
                    insertedText: ` ${fb?.replace || 'Insert approved Legal Counsel fallback language.'}`,
                })
            );
            revId += 2;
            revisionCount += 1;
        }
        bodyParts.push(wParagraph(''));
    }

    if (audit.missing.length > 0) {
        bodyParts.push(wParagraph('2. Missing Standard Clauses (Proposed Insertions)', { bold: true, color: '0369A1', sizeHalfPt: 26 }));
        for (const m of audit.missing) {
            bodyParts.push(
                wTrackChangeParagraph({
                    revId,
                    author,
                    dateIso,
                    prefix: `${m.label}: `,
                    insertedText: m.recommendation,
                })
            );
            revId += 2;
            revisionCount += 1;
        }
        bodyParts.push(wParagraph(''));
    }

    bodyParts.push(wParagraph('3. Present Playbook Clauses', { bold: true, color: '065F46', sizeHalfPt: 26 }));
    if (audit.present.length > 0) {
        for (const p of audit.present) {
            bodyParts.push(wParagraph(`✓ ${p}`, { color: '065F46', sizeHalfPt: 20 }));
        }
    } else {
        bodyParts.push(wParagraph('No standard playbook clauses matched automatically.', { color: '64748B', sizeHalfPt: 20 }));
    }

    if (params.rawText.trim()) {
        bodyParts.push(wParagraph(''));
        bodyParts.push(wParagraph('4. Source Contract Excerpt', { bold: true, color: '334155', sizeHalfPt: 24 }));
        for (const line of params.rawText.slice(0, 8000).split(/\r?\n/).slice(0, 120)) {
            bodyParts.push(wParagraph(line, { sizeHalfPt: 18, color: '1E293B' }));
        }
    }

    const documentXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
        `<w:body>${bodyParts.join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body>` +
        `</w:document>`;

    const settingsXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
        `<w:trackRevisions/>` +
        `</w:settings>`;

    const contentTypesXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
        `<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>` +
        `</Types>`;

    const rootRelsXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
        `</Relationships>`;

    const docRelsXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>` +
        `</Relationships>`;

    const buffer = buildZipBuffer([
        { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml, 'utf8') },
        { name: '_rels/.rels', data: Buffer.from(rootRelsXml, 'utf8') },
        { name: 'word/_rels/document.xml.rels', data: Buffer.from(docRelsXml, 'utf8') },
        { name: 'word/settings.xml', data: Buffer.from(settingsXml, 'utf8') },
        { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
    ]);

    return {
        buffer,
        revisionCount,
        missingCount: audit.missing.length,
        riskCount: audit.risks.length,
        coveragePct: audit.coveragePct,
    };
}

export function saveRedlineDocxFile(params: {
    organizationId: string;
    contractTitle: string;
    rawText: string;
    author?: string;
    outputDir?: string;
}) {
    const safeTitle = params.contractTitle
        .replace(/[^a-zA-Z0-9._-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 60) || 'contract';
    const fileId = uuidv4().replace(/-/g, '').slice(0, 10);
    const filename = `${safeTitle}_redline_${fileId}.docx`;
    const dir = params.outputDir || path.resolve(process.cwd(), 'uploads', 'redlines', params.organizationId.replace(/[^a-zA-Z0-9_-]/g, '_'));
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, filename);

    const res = generateRedlineDocxBuffer({
        contractTitle: params.contractTitle,
        rawText: params.rawText,
        author: params.author,
    });
    fs.writeFileSync(filePath, res.buffer);

    return {
        filename,
        filePath,
        sizeBytes: res.buffer.length,
        revisionCount: res.revisionCount,
        missingCount: res.missingCount,
        riskCount: res.riskCount,
        coveragePct: res.coveragePct,
    };
}

/**
 * Pure, decoupled logic for:
 * 1. Tablet & Interactive Whiteboard Touch/Stylus Palm Rejection + Two-Finger Pinch/Pan math
 * 2. Zero-dependency 100% Offline Multi-Page PDF 1.4 Generator (JPEG DCTDecode embedding)
 * 3. Full Teaching Session Project File (.danesh.json) Serialization & Validation
 */

export interface PalmPointerInfo {
  pointerType: string;
  width?: number;
  height?: number;
  pressure?: number;
}

export const PALM_REJECTION_STYLUS_WINDOW_MS = 2500;
export const PALM_CONTACT_SIZE_THRESHOLD_PX = 28;
export const MIN_BOARD_ZOOM = 0.6;
export const MAX_BOARD_ZOOM = 2.4;

/**
 * Decides whether an incoming pointer event should be rejected as an accidental palm rest.
 * - Stylus (`pen`) and `mouse` are never rejected.
 * - Touch events within 2.5s of stylus activity OR with broad contact area (>28px) are rejected when enabled.
 */
export function shouldRejectPalmPointer(
  info: PalmPointerInfo,
  lastStylusTimestampMs: number,
  nowTimestampMs: number,
  palmRejectionEnabled: boolean
): boolean {
  if (!palmRejectionEnabled) return false;
  if (info.pointerType !== 'touch') return false;

  if (
    lastStylusTimestampMs > 0 &&
    nowTimestampMs - lastStylusTimestampMs >= 0 &&
    nowTimestampMs - lastStylusTimestampMs < PALM_REJECTION_STYLUS_WINDOW_MS
  ) {
    return true;
  }

  const contactW = typeof info.width === 'number' && Number.isFinite(info.width) ? info.width : 0;
  const contactH = typeof info.height === 'number' && Number.isFinite(info.height) ? info.height : 0;
  if (contactW > PALM_CONTACT_SIZE_THRESHOLD_PX || contactH > PALM_CONTACT_SIZE_THRESHOLD_PX) {
    return true;
  }

  return false;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface PinchPanResult {
  nextZoom: number;
  panDeltaX: number;
  panDeltaY: number;
  scaleFactor: number;
}

/**
 * Computes clamped pinch zoom and two-finger pan delta from consecutive dual-touch positions.
 */
export function computeTwoFingerPinchPan(
  prevP1: ScreenPoint,
  prevP2: ScreenPoint,
  currP1: ScreenPoint,
  currP2: ScreenPoint,
  currentZoom: number,
  minZoom: number = MIN_BOARD_ZOOM,
  maxZoom: number = MAX_BOARD_ZOOM
): PinchPanResult {
  const prevDist = Math.hypot(prevP2.x - prevP1.x, prevP2.y - prevP1.y);
  const currDist = Math.hypot(currP2.x - currP1.x, currP2.y - currP1.y);

  const prevMidX = (prevP1.x + prevP2.x) / 2;
  const prevMidY = (prevP1.y + prevP2.y) / 2;
  const currMidX = (currP1.x + currP2.x) / 2;
  const currMidY = (currP1.y + currP2.y) / 2;

  const rawRatio = prevDist >= 12 && currDist >= 12 ? currDist / prevDist : 1;
  // Clamp single-frame ratio spikes for buttery-smooth gesture feel
  const safeRatio = Math.max(0.85, Math.min(1.18, rawRatio));
  const nextZoom = Number(
    Math.max(minZoom, Math.min(maxZoom, currentZoom * safeRatio)).toFixed(3)
  );

  return {
    nextZoom,
    panDeltaX: Number((currMidX - prevMidX).toFixed(2)),
    panDeltaY: Number((currMidY - prevMidY).toFixed(2)),
    scaleFactor: Number(safeRatio.toFixed(4)),
  };
}

/**
 * Decodes a `data:image/jpeg;base64,...` data URL into raw JPEG bytes for PDF embedding.
 */
export function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;

  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    const buf = Buffer.from(base64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export interface PdfJpegPageSpec {
  jpegBytes: Uint8Array;
  widthPx: number;
  heightPx: number;
  /** Target PDF page width in points (default A4 landscape = 841.89pt) */
  pageWidthPt?: number;
  /** Target PDF page height in points (default A4 landscape = 595.28pt) */
  pageHeightPt?: number;
}

function encodeAscii(str: string): Uint8Array {
  const arr = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    arr[i] = str.charCodeAt(i) & 0xff;
  }
  return arr;
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Builds a standards-compliant PDF 1.4 binary containing N pages, each embedding
 * a JPEG canvas snapshot via `/Filter /DCTDecode`.
 * Works 100% offline in browser and Node with zero external dependencies.
 */
export function buildMultiPagePdfBytes(pages: PdfJpegPageSpec[]): Uint8Array {
  if (!pages || pages.length === 0) {
    throw new Error('At least one page is required to build a PDF document.');
  }

  // Object allocation:
  // 1: Catalog
  // 2: Pages
  // For page i (0-based):
  //   pageObjId    = 3 + i * 3
  //   imageObjId   = 4 + i * 3
  //   contentObjId = 5 + i * 3
  const pageObjIds: number[] = [];
  const objects: Array<{ id: number; bytes: Uint8Array }> = [];

  for (let i = 0; i < pages.length; i++) {
    pageObjIds.push(3 + i * 3);
  }

  // 1: Catalog
  objects.push({
    id: 1,
    bytes: encodeAscii('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'),
  });

  // 2: Pages tree
  const kidsList = pageObjIds.map((id) => `${id} 0 R`).join(' ');
  objects.push({
    id: 2,
    bytes: encodeAscii(
      `2 0 obj\n<< /Type /Pages /Kids [ ${kidsList} ] /Count ${pages.length} >>\nendobj\n`
    ),
  });

  for (let i = 0; i < pages.length; i++) {
    const spec = pages[i];
    const pageId = 3 + i * 3;
    const imgId = 4 + i * 3;
    const contentId = 5 + i * 3;

    const pageW = spec.pageWidthPt ?? 841.89;
    const pageH = spec.pageHeightPt ?? 595.28;
    const margin = 16;
    const availW = pageW - margin * 2;
    const availH = pageH - margin * 2;

    const imgW = Math.max(1, Math.round(spec.widthPx));
    const imgH = Math.max(1, Math.round(spec.heightPx));
    const aspect = imgW / imgH;

    let drawW = availW;
    let drawH = drawW / aspect;
    if (drawH > availH) {
      drawH = availH;
      drawW = drawH * aspect;
    }
    const offsetX = Number(((pageW - drawW) / 2).toFixed(2));
    const offsetY = Number(((pageH - drawH) / 2).toFixed(2));

    const imgName = `Im${i + 1}`;
    const contentStream = `q\n${drawW.toFixed(2)} 0 0 ${drawH.toFixed(
      2
    )} ${offsetX} ${offsetY} cm\n/${imgName} Do\nQ\n`;
    const contentBytes = encodeAscii(contentStream);

    // Page object
    objects.push({
      id: pageId,
      bytes: encodeAscii(
        `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW.toFixed(
          2
        )} ${pageH.toFixed(2)}] /Resources << /XObject << /${imgName} ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`
      ),
    });

    // Image XObject (raw JPEG stream)
    const imgHeader = encodeAscii(
      `${imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${spec.jpegBytes.length} >>\nstream\n`
    );
    const imgFooter = encodeAscii('\nendstream\nendobj\n');
    objects.push({
      id: imgId,
      bytes: concatUint8Arrays([imgHeader, spec.jpegBytes, imgFooter]),
    });

    // Content stream object
    objects.push({
      id: contentId,
      bytes: concatUint8Arrays([
        encodeAscii(
          `${contentId} 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`
        ),
        contentBytes,
        encodeAscii('endstream\nendobj\n'),
      ]),
    });
  }

  // Assemble PDF binary with exact byte offsets for xref
  const header = new Uint8Array([
    0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, // %PDF-1.4\n
    0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a, // binary hint comment
  ]);

  const parts: Uint8Array[] = [header];
  const offsets: number[] = new Array(objects.length + 1).fill(0);
  let cursor = header.length;

  for (const obj of objects) {
    offsets[obj.id] = cursor;
    parts.push(obj.bytes);
    cursor += obj.bytes.length;
  }

  const xrefOffset = cursor;
  const xrefLines: string[] = [
    'xref',
    `0 ${objects.length + 1}`,
    '0000000000 65535 f ',
  ];
  for (let id = 1; id <= objects.length; id++) {
    xrefLines.push(`${String(offsets[id]).padStart(10, '0')} 00000 n `);
  }
  xrefLines.push(
    'trailer',
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    'startxref',
    String(xrefOffset),
    '%%EOF\n'
  );

  parts.push(encodeAscii(xrefLines.join('\n')));
  return concatUint8Arrays(parts);
}

export interface SerializedBoardSessionPayload {
  schema: 'daneshboard-session-v1';
  savedAt: string;
  teacherName: string;
  sessionTopic: string;
  totalPages: number;
  currentPage: number;
  strokes: unknown[];
  stampedWidgets: unknown[];
  stickyNodes: unknown[];
}

export function serializeFullBoardSession(input: {
  teacherName: string;
  sessionTopic: string;
  totalPages: number;
  currentPage: number;
  strokes: unknown[];
  stampedWidgets: unknown[];
  stickyNodes: unknown[];
}): string {
  const payload: SerializedBoardSessionPayload = {
    schema: 'daneshboard-session-v1',
    savedAt: new Date().toISOString(),
    teacherName: input.teacherName || 'استاد دانش‌بورد',
    sessionTopic: input.sessionTopic || 'جلسه تدریس',
    totalPages: Math.max(1, Math.round(input.totalPages || 1)),
    currentPage: Math.max(1, Math.min(Math.max(1, Math.round(input.totalPages || 1)), Math.round(input.currentPage || 1))),
    strokes: Array.isArray(input.strokes) ? input.strokes : [],
    stampedWidgets: Array.isArray(input.stampedWidgets) ? input.stampedWidgets : [],
    stickyNodes: Array.isArray(input.stickyNodes) ? input.stickyNodes : [],
  };
  return JSON.stringify(payload, null, 2);
}

export function parseFullBoardSession(rawJson: string): SerializedBoardSessionPayload | null {
  try {
    const parsed = JSON.parse(rawJson) as Partial<SerializedBoardSessionPayload>;
    if (!parsed || parsed.schema !== 'daneshboard-session-v1') return null;
    if (!Array.isArray(parsed.strokes) || !Array.isArray(parsed.stampedWidgets)) return null;
    const totalPages = Math.max(1, Math.min(99, Math.round(Number(parsed.totalPages) || 1)));
    const currentPage = Math.max(1, Math.min(totalPages, Math.round(Number(parsed.currentPage) || 1)));
    return {
      schema: 'daneshboard-session-v1',
      savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : new Date().toISOString(),
      teacherName: typeof parsed.teacherName === 'string' ? parsed.teacherName : 'استاد دانش‌بورد',
      sessionTopic: typeof parsed.sessionTopic === 'string' ? parsed.sessionTopic : 'جلسه تدریس',
      totalPages,
      currentPage,
      strokes: parsed.strokes,
      stampedWidgets: parsed.stampedWidgets,
      stickyNodes: Array.isArray(parsed.stickyNodes) ? parsed.stickyNodes : [],
    };
  } catch {
    return null;
  }
}

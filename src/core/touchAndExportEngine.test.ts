import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldRejectPalmPointer,
  computeTwoFingerPinchPan,
  buildMultiPagePdfBytes,
  dataUrlToUint8Array,
  serializeFullBoardSession,
  parseFullBoardSession,
} from './touchAndExportEngine';

test('shouldRejectPalmPointer blocks accidental palm touch near stylus usage or with broad contact', () => {
  const now = 10_000;

  // Stylus itself is never rejected even with wide dimensions
  assert.equal(
    shouldRejectPalmPointer({ pointerType: 'pen', width: 40, height: 40 }, now - 100, now, true),
    false
  );
  // Mouse is never rejected
  assert.equal(
    shouldRejectPalmPointer({ pointerType: 'mouse', width: 50, height: 50 }, now - 100, now, true),
    false
  );
  // Touch within 2.5s of stylus use IS rejected (palm resting while writing with pen)
  assert.equal(
    shouldRejectPalmPointer({ pointerType: 'touch', width: 12, height: 12 }, now - 800, now, true),
    true
  );
  // Broad palm contact (>28px) IS rejected even without prior stylus
  assert.equal(
    shouldRejectPalmPointer({ pointerType: 'touch', width: 38, height: 16 }, 0, now, true),
    true
  );
  // Normal fingertip touch outside stylus window is allowed
  assert.equal(
    shouldRejectPalmPointer({ pointerType: 'touch', width: 14, height: 14 }, now - 5000, now, true),
    false
  );
  // When palm rejection toggle is OFF, even broad touch is allowed
  assert.equal(
    shouldRejectPalmPointer({ pointerType: 'touch', width: 48, height: 48 }, now - 100, now, false),
    false
  );
});

test('computeTwoFingerPinchPan computes smooth clamped zoom and pan deltas', () => {
  // Pinch outward (zoom in) + slight rightward/downward pan
  const zoomedIn = computeTwoFingerPinchPan(
    { x: 100, y: 100 },
    { x: 200, y: 100 }, // dist 100, mid (150,100)
    { x: 95, y: 110 },
    { x: 215, y: 110 }, // dist 120, mid (155,110)
    1.0
  );
  assert.ok(zoomedIn.nextZoom > 1.1 && zoomedIn.nextZoom <= 1.2);
  assert.equal(zoomedIn.panDeltaX, 5);
  assert.equal(zoomedIn.panDeltaY, 10);

  // Respects maxZoom clamp
  const clampedMax = computeTwoFingerPinchPan(
    { x: 100, y: 100 },
    { x: 200, y: 100 },
    { x: 40, y: 100 },
    { x: 260, y: 100 },
    2.35
  );
  assert.equal(clampedMax.nextZoom, 2.4);

  // Respects minZoom clamp
  const clampedMin = computeTwoFingerPinchPan(
    { x: 100, y: 100 },
    { x: 300, y: 100 },
    { x: 140, y: 100 },
    { x: 260, y: 100 },
    0.62
  );
  assert.equal(clampedMin.nextZoom, 0.6);
});

test('buildMultiPagePdfBytes generates a valid multi-page PDF 1.4 document with exact xref offsets', () => {
  // Minimal valid JPEG SOI + EOI marker bytes for unit verification
  const fakeJpegPage1 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  const fakeJpegPage2 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);

  const pdfBytes = buildMultiPagePdfBytes([
    { jpegBytes: fakeJpegPage1, widthPx: 1200, heightPx: 800 },
    { jpegBytes: fakeJpegPage2, widthPx: 1200, heightPx: 800 },
  ]);

  const pdfText = Buffer.from(pdfBytes).toString('latin1');
  assert.ok(pdfText.startsWith('%PDF-1.4\n'), 'PDF should start with %PDF-1.4 header');
  assert.ok(pdfText.includes('/Type /Catalog /Pages 2 0 R'), 'PDF should contain Catalog');
  assert.ok(pdfText.includes('/Count 2'), 'PDF should declare 2 pages');
  assert.ok(pdfText.includes('/Filter /DCTDecode'), 'PDF should embed JPEG via DCTDecode');
  assert.ok(pdfText.includes('/Im1 Do'), 'Page 1 content stream should draw Im1');
  assert.ok(pdfText.includes('/Im2 Do'), 'Page 2 content stream should draw Im2');
  assert.ok(pdfText.includes('xref\n0 9\n'), 'xref should index all 8 objects + free entry 0');
  assert.ok(pdfText.trimEnd().endsWith('%%EOF'), 'PDF should end with %%EOF');

  // Verify startxref actually points to the exact byte offset of 'xref'
  const match = pdfText.match(/startxref\n(\d+)\n%%EOF/);
  assert.ok(match, 'startxref offset must be present');
  const xrefPos = Number(match[1]);
  assert.equal(pdfText.slice(xrefPos, xrefPos + 4), 'xref');
});

test('dataUrlToUint8Array decodes base64 JPEG data URLs accurately', () => {
  const bytes = dataUrlToUint8Array('data:image/jpeg;base64,/9j/2Q==');
  assert.deepEqual(Array.from(bytes), [0xff, 0xd8, 0xff, 0xd9]);
});

test('serializeFullBoardSession and parseFullBoardSession roundtrip multi-page session data safely', () => {
  const json = serializeFullBoardSession({
    teacherName: 'استاد کریمی',
    sessionTopic: 'کسرها و ارزش مکانی',
    totalPages: 3,
    currentPage: 2,
    strokes: [{ id: 's1', pageIndex: 1, points: [{ x: 10, y: 20 }] }],
    stampedWidgets: [{ id: 'w1', pageIndex: 2, title: 'مکعب‌های ارزش مکانی' }],
    stickyNodes: [{ id: 'n1', pageIndex: 3, title: 'نکته', text: 'تمرین صفحه ۱۲' }],
  });

  const restored = parseFullBoardSession(json);
  assert.ok(restored);
  assert.equal(restored.teacherName, 'استاد کریمی');
  assert.equal(restored.totalPages, 3);
  assert.equal(restored.currentPage, 2);
  assert.equal(restored.strokes.length, 1);
  assert.equal(restored.stampedWidgets.length, 1);
  assert.equal(restored.stickyNodes.length, 1);

  assert.equal(parseFullBoardSession('{"schema":"wrong"}'), null);
  assert.equal(parseFullBoardSession('not-json'), null);
});

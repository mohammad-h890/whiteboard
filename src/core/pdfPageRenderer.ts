import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

let workerConfigured = false;

function ensurePdfWorker(): void {
  if (workerConfigured) return;
  try {
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
    workerConfigured = true;
  } catch {
    // Fallback if worker cannot be assigned
  }
}

export interface RenderedPdfPage {
  pageNumber: number;
  dataUrl: string;
  width: number;
  height: number;
}

export interface RenderedPdfDocumentResult {
  totalPages: number;
  renderedPages: RenderedPdfPage[];
}

/**
 * Renders pages of an uploaded PDF File into crisp PNG/JPEG data URLs so they can be placed
 * directly inside the whiteboard coordinate system. Because pages live inside the same scroll
 * container as the ink canvas, every drawn shape and stroke stays 100% locked/anchored to its
 * exact spot on the PDF when scrolling up or down!
 */
export async function renderPdfFileToPages(
  file: File,
  options?: {
    targetWidthPx?: number;
    startPage?: number;
    maxPages?: number;
  }
): Promise<RenderedPdfDocumentResult> {
  ensurePdfWorker();
  const targetWidthPx = options?.targetWidthPx ?? 1080;
  const startPage = Math.max(1, options?.startPage ?? 1);
  const maxPages = Math.max(1, options?.maxPages ?? 6);

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
  const pdfDoc = await loadingTask.promise;
  const totalPages = pdfDoc.numPages;

  const endPage = Math.min(totalPages, startPage + maxPages - 1);
  const renderedPages: RenderedPdfPage[] = [];

  for (let p = startPage; p <= endPage; p++) {
    const page = await pdfDoc.getPage(p);
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = Math.max(1, Math.min(2.2, targetWidthPx / Math.max(1, baseViewport.width)));
    const viewport = page.getViewport({ scale });

    const offscreen = document.createElement('canvas');
    offscreen.width = Math.round(viewport.width);
    offscreen.height = Math.round(viewport.height);
    const ctx = offscreen.getContext('2d');
    if (!ctx) continue;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, offscreen.width, offscreen.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      canvas: offscreen,
    }).promise;

    renderedPages.push({
      pageNumber: p,
      dataUrl: offscreen.toDataURL('image/jpeg', 0.92),
      width: offscreen.width,
      height: offscreen.height,
    });
    page.cleanup();
  }

  await loadingTask.destroy();
  return { totalPages, renderedPages };
}

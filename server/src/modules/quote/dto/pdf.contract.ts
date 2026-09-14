/**
 * The PDF renderer port (ADR-10).
 *
 * "Quote and proposal PDFs render from HTML templates in the worker, via
 * headless Chromium." The port is what keeps Chromium out of every test that is
 * not about rendering, and what lets the renderer be swapped — for a hosted
 * service, say — without the quote module noticing.
 *
 * It takes HTML and returns bytes. It knows nothing about quotes.
 */
export interface PdfRenderer {
  render(html: string): Promise<Uint8Array>;
  /** A PNG of the first page — for previews, and for proving a render works. */
  screenshotFirstPage(html: string): Promise<Uint8Array>;
  close(): Promise<void>;
}

export const PDF_RENDERER = Symbol.for('medro.quote.pdfRenderer');

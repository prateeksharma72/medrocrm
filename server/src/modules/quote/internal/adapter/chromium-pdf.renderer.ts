import { chromium, type Browser } from 'playwright-core';
import type { PdfRenderer } from '../../dto/pdf.contract.js';

/**
 * Headless Chromium via Playwright (ADR-10).
 *
 * One browser for the life of the worker, one page per render. Launching
 * Chromium costs hundreds of milliseconds; a page costs a few. The browser is
 * started lazily, so a worker that never renders a quote never pays for it.
 *
 * **The page is offline.** Every request it tries to make is aborted. The
 * template is rendered from data the server controls — but a quote's notes and
 * terms are user text, and a renderer that fetched `<img src>` from wherever a
 * note pointed would be a server-side request forgery primitive running inside
 * the VPC. Logos arrive as data URIs for exactly this reason.
 */
export class ChromiumPdfRenderer implements PdfRenderer {
  private browser: Promise<Browser> | null = null;

  async render(html: string): Promise<Uint8Array> {
    return this.withPage(html, async (page) =>
      page.pdf({
        format: 'A4',
        printBackground: true,
        margin: { top: '16mm', bottom: '18mm', left: '14mm', right: '14mm' },
      }),
    );
  }

  async screenshotFirstPage(html: string): Promise<Uint8Array> {
    return this.withPage(html, async (page) => {
      // A4 at 96 dpi. The screenshot is of the first page's worth of layout,
      // which is what a preview thumbnail needs.
      await page.setViewportSize({ width: 794, height: 1123 });
      return page.screenshot({ type: 'png', fullPage: false });
    });
  }

  async close(): Promise<void> {
    if (!this.browser) return;
    const browser = await this.browser;
    this.browser = null;
    await browser.close();
  }

  private async withPage(
    html: string,
    fn: (page: Awaited<ReturnType<Browser['newPage']>>) => Promise<Uint8Array>,
  ): Promise<Uint8Array> {
    this.browser ??= chromium.launch({ headless: true });
    const browser = await this.browser;
    const page = await browser.newPage();

    try {
      // Offline: abort anything the document tries to fetch.
      await page.route('**/*', (route) => route.abort());
      await page.setContent(html, { waitUntil: 'load' });
      return await fn(page);
    } finally {
      await page.close();
    }
  }
}

import { pageLines } from '../shared/pdfText';
import { loadDocument } from './pdf';

/** Text extracted from a PDF so far, one string per page with `\n` between lines. */
export interface PdfText {
	pages: string[];
	/** Pages in the document. */
	total: number;
	done: boolean;
}

/** Stop extracting past this much text: search stays fast and memory bounded on huge manuals. */
export const MAX_PDF_CHARS = 16_000_000;
/** Report progress after this many pages, so search results fill in while a long PDF is read. */
const PROGRESS_PAGES = 20;

/**
 * Extract the text layer of the PDF at `uri`, page by page. `onProgress` gets
 * the text so far every few pages and once at the end. Scanned PDFs without a
 * text layer yield empty pages.
 */
export async function extractPdfText(uri: string, onProgress: (text: PdfText) => void, isCancelled: () => boolean = () => false): Promise<void> {
	const doc = await loadDocument(uri);
	const text: PdfText = { pages: [], total: doc.numPages, done: false };
	onProgress({ ...text, pages: [] }); // the page count, before the first page is read
	let chars = 0;
	for (let n = 1; n <= doc.numPages && chars < MAX_PDF_CHARS; n++) {
		if (isCancelled()) {
			return;
		}
		const page = await doc.getPage(n);
		const content = await page.getTextContent();
		const pageText = pageLines(content.items).join('\n');
		text.pages.push(pageText);
		chars += pageText.length;
		if (n % PROGRESS_PAGES === 0) {
			onProgress({ ...text, pages: [...text.pages] });
		}
	}
	onProgress({ ...text, done: true });
}

/** Text of an SVG image: its `<text>` elements (with their `<tspan>`s), `<title>` and `<desc>`, one per line. */
export function svgText(source: string): string {
	const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
	if (doc.querySelector('parsererror')) {
		return '';
	}
	return [...doc.querySelectorAll('text, title, desc')]
		.filter((el) => !el.parentElement?.closest('text')) // a nested <text> is part of its parent's line
		.map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim())
		.filter(Boolean)
		.join('\n');
}

/** Fetch and extract the text of the SVG at `uri`; empty if it can't be read. */
export async function extractSvgText(uri: string): Promise<string> {
	try {
		const r = await fetch(uri);
		return r.ok ? svgText(await r.text()) : '';
	} catch {
		return '';
	}
}

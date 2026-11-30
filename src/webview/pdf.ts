import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { matchBoxes } from '../shared/pdfText';
import { ensurePdfWorker } from './pdfWorker';

declare global {
	interface Window {
		CANVAS_PDF_WORKER?: string;
	}
}

const docs = new Map<string, Promise<PDFDocumentProxy>>();

export function loadDocument(uri: string): Promise<PDFDocumentProxy> {
	let p = docs.get(uri);
	if (!p) {
		p = ensurePdfWorker(window.CANVAS_PDF_WORKER).then(async () => {
			const data = new Uint8Array(await (await fetch(uri)).arrayBuffer());
			return pdfjs.getDocument({ data }).promise;
		});
		docs.set(uri, p);
		p.catch(() => docs.delete(uri));
	}
	return p;
}

export function forgetPdf(uri: string): void {
	docs.delete(uri);
}

/**
 * A PDF viewer element with page navigation. Renders one page at a time at a
 * resolution matched to the node width.
 */
export class PdfView {
	readonly el: HTMLElement;
	private readonly canvas: HTMLCanvasElement;
	private readonly marks: HTMLElement;
	private readonly scroller: HTMLElement;
	private readonly label: HTMLElement;
	/** A search match to show once the document has loaded. */
	private target: { page: number; needle: string } | undefined;
	private page = 1;
	private pages = 0;
	private doc: PDFDocumentProxy | undefined;
	private renderToken = 0;
	private lastWidth = 0;

	constructor(private uri: string) {
		this.el = document.createElement('div');
		this.el.className = 'pdf-view';
		this.canvas = document.createElement('canvas');
		const nav = document.createElement('div');
		nav.className = 'pdf-nav';
		const prev = button('‹', 'Previous page', () => this.go(this.page - 1));
		const next = button('›', 'Next page', () => this.go(this.page + 1));
		this.label = document.createElement('span');
		this.label.textContent = 'Loading…';
		nav.append(prev, this.label, next);
		this.scroller = document.createElement('div');
		this.scroller.className = 'pdf-page';
		// The page and, on top of it, boxes marking a search match.
		const sheet = document.createElement('div');
		sheet.className = 'pdf-sheet';
		this.marks = document.createElement('div');
		this.marks.className = 'pdf-marks';
		sheet.append(this.canvas, this.marks);
		this.scroller.append(sheet);
		this.el.append(this.scroller, nav);
		void this.load();
	}

	private async load(): Promise<void> {
		try {
			this.doc = await loadDocument(this.uri);
			this.pages = this.doc.numPages;
			if (this.target) {
				await this.reveal(this.target.page, this.target.needle);
			} else {
				await this.render();
			}
		} catch (err) {
			this.label.textContent = 'Could not load PDF';
			console.error(err);
		}
	}

	private go(page: number): void {
		if (!this.doc || page < 1 || page > this.pages) {
			return;
		}
		this.page = page;
		this.marks.replaceChildren();
		void this.render();
	}

	/** Show `page` with the text `needle` on it marked and scrolled into view (a search match). */
	async reveal(page: number, needle: string): Promise<void> {
		this.target = { page, needle };
		const doc = this.doc;
		if (!doc) {
			return; // load() reveals it
		}
		this.page = Math.max(1, Math.min(this.pages, page));
		this.marks.replaceChildren();
		await this.render();
		const p = await doc.getPage(this.page);
		const viewport = p.getViewport({ scale: 1 });
		const boxes = matchBoxes((await p.getTextContent()).items, needle, viewport);
		if (this.target?.page !== page || this.target.needle !== needle) {
			return; // another match was revealed meanwhile
		}
		this.marks.replaceChildren(
			...boxes.map((b) => {
				const mark = document.createElement('div');
				mark.className = 'pdf-mark';
				Object.assign(mark.style, { left: `${b.left * 100}%`, top: `${b.top * 100}%`, width: `${b.width * 100}%`, height: `${b.height * 100}%` });
				return mark;
			}),
		);
		const first = boxes[0];
		if (first) {
			const sheetHeight = this.canvas.offsetHeight;
			this.scroller.scrollTop = first.top * sheetHeight - this.scroller.clientHeight / 3;
		}
	}

	/** Remove search marks. */
	clearMarks(): void {
		this.target = undefined;
		this.marks.replaceChildren();
	}

	/** Re-render if the node got noticeably wider (keeps text crisp after resizing). */
	resized(width: number): void {
		if (this.doc && Math.abs(width - this.lastWidth) > 40) {
			void this.render();
		}
	}

	private async render(): Promise<void> {
		if (!this.doc) {
			return;
		}
		const token = ++this.renderToken;
		const page = await this.doc.getPage(this.page);
		const width = Math.max(200, this.el.clientWidth || 400);
		this.lastWidth = width;
		const base = page.getViewport({ scale: 1 });
		const scale = (width / base.width) * Math.min(3, (window.devicePixelRatio || 1) * 1.5);
		const viewport = page.getViewport({ scale });
		if (token !== this.renderToken) {
			return;
		}
		this.canvas.width = Math.floor(viewport.width);
		this.canvas.height = Math.floor(viewport.height);
		await page.render({ canvas: this.canvas, viewport }).promise;
		this.label.textContent = `${this.page} / ${this.pages}`;
	}
}

function button(text: string, title: string, onClick: () => void): HTMLButtonElement {
	const b = document.createElement('button');
	b.textContent = text;
	b.title = title;
	b.addEventListener('pointerdown', (e) => e.stopPropagation());
	b.addEventListener('dblclick', (e) => e.stopPropagation());
	b.addEventListener('click', (e) => {
		e.stopPropagation();
		onClick();
	});
	return b;
}

import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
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
	private readonly label: HTMLElement;
	private page = 1;
	private pages = 0;
	private doc: PDFDocumentProxy | undefined;
	private renderToken = 0;
	private task: RenderTask | undefined;
	private readonly loaded: Promise<void>;
	/** Invisible text over the page, for marking a search match. */
	private readonly text: HTMLElement;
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
		const scroller = document.createElement('div');
		scroller.className = 'pdf-page';
		this.text = document.createElement('div');
		scroller.append(this.canvas, this.text);
		this.el.append(scroller, nav);
		this.loaded = this.load();
	}

	private async load(): Promise<void> {
		try {
			this.doc = await loadDocument(this.uri);
			this.pages = this.doc.numPages;
			await this.render();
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
		void this.render();
	}

	/** Go to `page` and lay its text over it. */
	async showPage(page: number): Promise<void> {
		await this.loaded;
		if (!this.doc) {
			return;
		}
		this.page = page;
		await this.render();
		const p = await this.doc.getPage(page);
		const viewport = p.getViewport({ scale: this.canvas.clientWidth / p.getViewport({ scale: 1 }).width });
		const container = document.createElement('div');
		container.className = 'pdf-text';
		container.style.setProperty('--total-scale-factor', String(viewport.scale));
		await new pdfjs.TextLayer({ textContentSource: await p.getTextContent(), container, viewport }).render();
		if (this.page === page) {
			this.text.replaceChildren(container);
		}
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
		this.text.replaceChildren();
		const page = await this.doc.getPage(this.page);
		const width = Math.max(200, this.el.clientWidth || 400);
		this.lastWidth = width;
		const base = page.getViewport({ scale: 1 });
		const scale = (width / base.width) * Math.min(3, (window.devicePixelRatio || 1) * 1.5);
		const viewport = page.getViewport({ scale });
		if (token !== this.renderToken) {
			return;
		}
		this.task?.cancel(); // pdf.js refuses to draw on a canvas still being drawn on
		this.canvas.width = Math.floor(viewport.width);
		this.canvas.height = Math.floor(viewport.height);
		this.task = page.render({ canvas: this.canvas, viewport });
		try {
			await this.task.promise;
		} catch (err) {
			if (err instanceof pdfjs.RenderingCancelledException) {
				return;
			}
			throw err;
		}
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

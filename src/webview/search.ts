import { basename, fileKind } from '../shared/fileKinds';
import { noteTitle } from '../shared/notes';
import { search } from '../shared/search';
import { icons } from './icons';
import { escapeHtml } from './markdown';
import type { NodeDoc, NodeHit } from './searchText';

export interface SearchHost {
	docs(): NodeDoc[];
	/** Show a hit on the canvas. */
	show(hit: NodeHit): void;
	/** The panel closed; `cancelled` if the canvas should go back to how it was. */
	closed(cancelled: boolean): void;
}

const MAX_SHOWN = 100;
/** The canvas moves to the top result once typing pauses this long. */
const PREVIEW_DELAY = 120;

/** The search bar: a fuzzy finder over the canvas, fading in at the top centre. */
export class SearchPanel {
	readonly el = document.createElement('div');
	private readonly input: HTMLInputElement;
	private readonly list: HTMLElement;
	private readonly status: HTMLElement;
	private hits: NodeHit[] = [];
	private active = 0;
	private previewTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly host: SearchHost) {
		this.el.className = 'search';
		this.el.innerHTML = /* html */ `
			<div class="search-box">
				${icons.search}
				<input class="search-input" spellcheck="false" placeholder="Search notes and linked files…" aria-label="Search notes">
				<span class="search-status" role="status"></span>
			</div>
			<ul class="search-results"></ul>
			<div class="search-help"><span>↑↓ navigate</span><span>↵ go to</span><span>esc close</span><code>'exact ^start end$ !not</code></div>`;
		this.input = this.el.querySelector('input')!;
		this.list = this.el.querySelector('ul')!;
		this.status = this.el.querySelector('.search-status')!;
		this.input.addEventListener('input', () => {
			this.run();
			clearTimeout(this.previewTimer);
			// Shows whatever is the active result by then, so never one that typing has ruled out.
			this.previewTimer = setTimeout(() => this.show(), PREVIEW_DELAY);
		});
		this.input.addEventListener('keydown', (e) => this.onKeyDown(e));
		this.el.addEventListener('pointerdown', (e) => {
			e.stopPropagation();
			if (e.target !== this.input) {
				e.preventDefault(); // keep focus in the input
			}
		});
		this.list.addEventListener('click', (e) => {
			const i = [...this.list.children].findIndex((li) => li.contains(e.target as Node));
			if (i >= 0) {
				this.setActive(i);
				this.accept();
			}
		});
		this.input.addEventListener('blur', () => {
			// Leaving for another app keeps the panel; leaving for the canvas closes it.
			setTimeout(() => {
				if (document.hasFocus() && document.activeElement !== this.input) {
					this.close(false);
				}
			});
		});
	}

	get isOpen(): boolean {
		return this.el.classList.contains('open');
	}

	/** Show the panel with the previous query selected, so typing replaces it. */
	open(): void {
		this.el.classList.add('open');
		this.input.focus();
		this.input.select();
		this.run();
	}

	/** The searched content changed: search again, keeping the active result. */
	refresh(): void {
		if (!this.isOpen) {
			return;
		}
		const before = this.hits[this.active];
		this.run();
		const i = this.hits.findIndex((h) => h.doc.node.id === before?.doc.node.id && h.lines[0].line === before.lines[0].line);
		this.setActive(Math.max(0, i));
		if (!before) {
			this.show();
		}
	}

	private close(cancelled: boolean): void {
		if (this.isOpen) {
			clearTimeout(this.previewTimer);
			this.el.classList.remove('open');
			this.host.closed(cancelled);
		}
	}

	private run(): void {
		const docs = this.host.docs();
		const query = this.input.value.trim();
		const found = search(docs, query);
		this.hits = found.slice(0, MAX_SHOWN);
		this.list.innerHTML = this.hits.map(renderHit).join('');
		const count = found.length ? `${found.length} ${found.length === 1 ? 'match' : 'matches'}` : 'No matches';
		this.status.textContent = [docs.some((d) => d.reading) ? 'Reading files…' : '', query && count].filter(Boolean).join(' ');
		this.setActive(0);
	}

	private setActive(i: number): void {
		this.list.children[this.active]?.classList.remove('active');
		this.active = Math.max(0, Math.min(this.hits.length - 1, i));
		this.list.children[this.active]?.classList.add('active');
		this.list.children[this.active]?.scrollIntoView({ block: 'nearest' });
	}

	private show(): void {
		clearTimeout(this.previewTimer);
		const hit = this.hits[this.active];
		if (hit) {
			this.host.show(hit);
		}
	}

	private accept(): void {
		if (this.hits.length) {
			this.show();
			this.close(false);
		}
	}

	private onKeyDown(e: KeyboardEvent): void {
		e.stopPropagation();
		const key = e.ctrlKey ? `Ctrl+${e.key}` : e.shiftKey ? `Shift+${e.key}` : e.key;
		const step = { ArrowDown: 1, Tab: 1, 'Ctrl+n': 1, 'Ctrl+j': 1, ArrowUp: -1, 'Shift+Tab': -1, 'Ctrl+p': -1, 'Ctrl+k': -1, PageDown: 8, PageUp: -8 }[key];
		if (step) {
			this.setActive(this.active + step);
			this.show();
		} else if (key === 'Enter') {
			this.accept();
		} else if (key === 'Escape') {
			this.close(true);
		} else if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
			this.input.select();
		} else {
			return;
		}
		e.preventDefault();
	}
}

function renderHit({ doc, lines }: NodeHit): string {
	const { node, pages } = doc;
	const isText = node.type === 'text';
	const name = lines.find((l) => l.line === 0);
	const body = lines.filter((l) => l.line > 0);
	const line = body[0]?.line;
	// Line 0 is the name, so line n of a file is its nth.
	const where = !line || node.type !== 'file' ? '' : pages ? ` · p. ${pages[line]}` : fileKind(node.file) === 'image' ? '' : `:${line}`;
	const icon = node.type === 'file' && fileKind(node.file) !== 'markdown' ? icons.file : node.type === 'link' ? icons.link : node.type === 'group' ? icons.group : icons.note;
	const title = isText ? escapeHtml(noteTitle(node.text)) : name || node.type !== 'file' ? mark(doc.lines[0], name?.positions ?? []) : escapeHtml(basename(node.file));
	return /* html */ `
		<li class="search-result" data-id="${escapeHtml(node.id)}">
			${icon}
			<div>
				<div class="result-title">${title}<span class="result-where">${where}</span></div>
				${body.map((l) => `<div class="result-snippet">${mark(doc.lines[l.line], l.positions)}</div>`).join('')}
			</div>
		</li>`;
}

/** `text` as HTML with the characters at `positions` marked, cut to the part around the first of them. */
function mark(text: string, positions: number[]): string {
	const marked = new Set(positions);
	const start = positions[0] > 60 ? positions[0] - 30 : 0;
	const chars = text
		.slice(start, start + 200)
		.split('')
		.map((c, i) => (marked.has(start + i) ? `<mark>${escapeHtml(c)}</mark>` : escapeHtml(c)));
	return (start ? '…' : '') + chars.join('').replaceAll('</mark><mark>', '');
}

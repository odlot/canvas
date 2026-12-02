import { MAX_HITS, type SearchHit, type SearchIndex } from '../shared/search';
import { icons } from './icons';
import { escapeHtml } from './markdown';

/** What the search panel needs from the canvas. */
export interface SearchHost {
	index(): SearchIndex;
	/** Icon markup for a node. */
	icon(id: string): string;
	/** Where a line of a node is, shown after its title: `:12` in a file, ` · p. 3` in a PDF; empty in a note. */
	where(id: string, line: number): string;
	/** Background work that may add results, e.g. "Reading PDF… 3/40 pages"; undefined when there is none. */
	status(): string | undefined;
	/** Show a hit on the canvas while it is the active result. */
	preview(hit: SearchHit): void;
	/** Close with `hit` chosen (Enter, click). */
	accept(hit: SearchHit): void;
	/** Close and put the canvas back as it was before searching (Escape). */
	cancel(): void;
	/** Focus left the panel: close, keeping the canvas as it is. */
	dismiss(): void;
}

/** Typing pauses this long before the canvas flies to the top result. */
const PREVIEW_DELAY = 120;

/**
 * A command-palette-style fuzzy finder over the canvas's notes, shown at the
 * top centre. It fades in on open and out on close (see `.search` in style.css).
 */
export class SearchPanel {
	readonly el: HTMLElement;
	private readonly input: HTMLInputElement;
	private readonly list: HTMLElement;
	private readonly count: HTMLElement;
	private readonly status: HTMLElement;
	private hits: SearchHit[] = [];
	private active = -1;
	private previewTimer: ReturnType<typeof setTimeout> | undefined;
	private opened = false;
	private runPending = false;

	constructor(private readonly host: SearchHost) {
		this.el = document.createElement('div');
		this.el.className = 'search';
		this.el.setAttribute('role', 'dialog');
		this.el.setAttribute('aria-label', 'Search notes');
		this.el.innerHTML = /* html */ `
			<div class="search-box">
				${icons.search}
				<input class="search-input" type="text" spellcheck="false" autocomplete="off"
					placeholder="Search notes and linked files…" role="combobox" aria-expanded="true" aria-controls="search-results" aria-autocomplete="list">
				<span class="search-status"></span>
				<span class="search-count"></span>
			</div>
			<ul class="search-results" id="search-results" role="listbox"></ul>
			<div class="search-footer">
				<span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>
				<span><kbd>↵</kbd> go to</span>
				<span><kbd>esc</kbd> close</span>
				<span class="search-syntax" title="Space-separated terms must all match: fuzzy by default, 'exact, ^start, end$, !exclude. Uppercase makes a term case-sensitive."><code>'exact</code> <code>^start</code> <code>end$</code> <code>!not</code></span>
			</div>`;
		this.input = this.el.querySelector('.search-input')!;
		this.list = this.el.querySelector('.search-results')!;
		this.count = this.el.querySelector('.search-count')!;
		this.status = this.el.querySelector('.search-status')!;
		this.input.addEventListener('input', () => {
			// Fast typing on a big canvas searches once per frame, not once per key.
			if (!this.runPending) {
				this.runPending = true;
				requestAnimationFrame(() => this.flush());
			}
		});
		this.input.addEventListener('keydown', (e) => this.onKeyDown(e));
		// Keep focus in the input when clicking results, so the click doesn't count as leaving.
		this.el.addEventListener('pointerdown', (e) => {
			if (e.target !== this.input) {
				e.preventDefault();
			}
			e.stopPropagation();
		});
		this.list.addEventListener('click', (e) => {
			const li = (e.target as Element).closest<HTMLElement>('.search-result');
			if (li) {
				this.setActive(Number(li.dataset.index), false);
				this.host.accept(this.hits[this.active]);
			}
		});
		this.el.addEventListener('focusout', () => {
			// Leaving for another app or VS Code's own UI keeps the panel; leaving for the canvas closes it.
			setTimeout(() => {
				if (this.opened && document.hasFocus() && !this.el.contains(document.activeElement)) {
					this.host.dismiss();
				}
			});
		});
	}

	get isOpen(): boolean {
		return this.opened;
	}

	/** Show the panel and focus it. The previous query is kept, selected, so typing replaces it. */
	open(): void {
		if (this.opened) {
			this.input.focus();
			return;
		}
		this.opened = true;
		this.el.classList.add('open');
		this.input.focus();
		this.input.select();
		this.run(false);
	}

	close(): void {
		this.cancelPreview();
		this.runPending = false;
		this.opened = false;
		this.el.classList.remove('open');
		if (this.el.contains(document.activeElement)) {
			(document.activeElement as HTMLElement).blur();
		}
	}

	/** Searchable content changed (e.g. a linked file loaded): search again, keeping the active result. */
	refresh(): void {
		if (!this.opened) {
			return;
		}
		const current = this.hits[this.active];
		// Results arriving for a query that had none (e.g. from a PDF still being read) are previewed like typed ones,
		// and a preview that typing scheduled must survive the refresh.
		const preview = !current || this.previewTimer !== undefined;
		this.run(preview);
		const i = current ? this.hits.findIndex((h) => h.id === current.id && h.lines[0]?.line === current.lines[0]?.line) : -1;
		if (i >= 0) {
			this.setActive(i, preview);
		}
	}

	/** Run a search that typing scheduled, if it has not run yet. */
	private flush(): void {
		if (this.runPending) {
			this.runPending = false;
			this.run(true);
		}
	}

	private run(preview: boolean): void {
		const index = this.host.index();
		const query = this.input.value;
		// One hit beyond the limit tells "exactly MAX_HITS" from "more than shown".
		const found = query.trim() ? index.search(query, MAX_HITS + 1) : [];
		this.hits = found.slice(0, MAX_HITS);
		this.active = -1;
		this.list.replaceChildren(...this.hits.map((h, i) => this.renderHit(h, i)));
		this.count.textContent = !query.trim()
			? `${index.size} ${index.size === 1 ? 'node' : 'nodes'}`
			: this.hits.length
				? `${this.hits.length}${found.length > MAX_HITS ? '+' : ''} ${this.hits.length === 1 ? 'match' : 'matches'}`
				: 'No matches';
		this.status.textContent = this.host.status() ?? '';
		this.el.classList.toggle('has-results', this.hits.length > 0);
		this.el.classList.toggle('no-match', !!query.trim() && !this.hits.length);
		if (this.hits.length) {
			this.setActive(0, preview);
		}
	}

	private renderHit(hit: SearchHit, i: number): HTMLElement {
		const li = document.createElement('li');
		li.className = 'search-result';
		li.dataset.index = String(i);
		li.dataset.id = hit.id;
		li.setAttribute('role', 'option');
		const where = hit.lines.length ? this.host.where(hit.id, hit.lines[0].line) : '';
		// A match spread over several lines shows each of them (they are few: at most one per term).
		const snippets = hit.lines.length
			? hit.lines.map((l) => `<span class="result-snippet">${markPositions(l.snippet, l.snippetPositions)}</span>`).join('')
			: hit.preview
				? `<span class="result-snippet">${escapeHtml(hit.preview)}</span>`
				: '';
		li.innerHTML = /* html */ `
			<span class="result-icon">${this.host.icon(hit.id)}</span>
			<span class="result-text">
				<span class="result-title">${markPositions(hit.title, hit.titlePositions)}${where ? `<span class="result-line">${escapeHtml(where)}</span>` : ''}</span>
				${snippets}
			</span>`;
		return li;
	}

	private setActive(i: number, preview: boolean): void {
		if (!this.hits.length) {
			return;
		}
		i = Math.max(0, Math.min(this.hits.length - 1, i));
		this.list.children[this.active]?.classList.remove('active');
		this.list.children[this.active]?.setAttribute('aria-selected', 'false');
		this.active = i;
		const li = this.list.children[i] as HTMLElement;
		li.classList.add('active');
		li.setAttribute('aria-selected', 'true');
		li.scrollIntoView({ block: 'nearest' });
		this.input.setAttribute('aria-activedescendant', (li.id = `search-result-${i}`));
		this.cancelPreview();
		if (preview) {
			const hit = this.hits[i];
			// Typing waits for a pause; arrowing through results previews at once.
			this.previewTimer = setTimeout(() => {
				this.previewTimer = undefined;
				this.host.preview(hit);
			}, PREVIEW_DELAY);
		}
	}

	private cancelPreview(): void {
		clearTimeout(this.previewTimer);
		this.previewTimer = undefined;
	}

	private move(delta: number): void {
		this.cancelPreview();
		if (this.hits.length) {
			this.setActive(this.active + delta, false);
			this.host.preview(this.hits[this.active]);
		}
	}

	private onKeyDown(e: KeyboardEvent): void {
		e.stopPropagation();
		this.flush();
		const ctrl = e.ctrlKey && !e.metaKey && !e.altKey;
		const key = e.key.toLowerCase();
		if (e.key === 'ArrowDown' || (e.key === 'Tab' && !e.shiftKey) || (ctrl && (key === 'n' || key === 'j'))) {
			e.preventDefault();
			this.move(1);
		} else if (e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey) || (ctrl && (key === 'p' || key === 'k'))) {
			e.preventDefault();
			this.move(-1);
		} else if (e.key === 'PageDown') {
			e.preventDefault();
			this.move(8);
		} else if (e.key === 'PageUp') {
			e.preventDefault();
			this.move(-8);
		} else if (e.key === 'Enter') {
			e.preventDefault();
			const hit = this.hits[this.active];
			if (hit) {
				this.cancelPreview();
				this.host.accept(hit);
			}
		} else if (e.key === 'Escape') {
			e.preventDefault();
			this.host.cancel();
		} else if ((e.metaKey || e.ctrlKey) && key === 'f') {
			e.preventDefault();
			this.input.select();
		}
	}
}

/** Escape `text`, wrapping the characters at `positions` (sorted) in `<mark>`, adjacent ones together. */
export function markPositions(text: string, positions: readonly number[]): string {
	let out = '';
	let i = 0;
	for (let p = 0; p < positions.length; ) {
		const start = positions[p];
		let end = start + 1;
		while (++p < positions.length && positions[p] === end) {
			end++;
		}
		out += escapeHtml(text.slice(i, start)) + `<mark>${escapeHtml(text.slice(start, end))}</mark>`;
		i = end;
	}
	return out + escapeHtml(text.slice(i));
}

/** Characters Markdown rendering drops, ignored when finding a raw line in rendered text. */
const MARKUP = new Set('*_`~#>[]()|\\');

/**
 * Find `needle` (raw text from a note's source line) in the text rendered
 * inside `root`, ignoring case, Markdown markup characters and whitespace
 * differences. Returns the matching DOM range.
 */
export function findTextRange(root: Element, needle: string): Range | undefined {
	const normal = (s: string): string => {
		let out = '';
		for (const ch of s) {
			if (MARKUP.has(ch)) {
				continue;
			}
			if (/\s/.test(ch)) {
				if (out && !out.endsWith(' ')) {
					out += ' ';
				}
				continue;
			}
			const l = ch.toLowerCase();
			out += l.length === ch.length ? l : ch;
		}
		return out;
	};
	const target = normal(needle).trim();
	if (target.length < 2) {
		return undefined;
	}
	// Normalized text of all text nodes, with each character's source node and offset.
	let text = '';
	const map: { node: Text; offset: number }[] = [];
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
		const s = n.data;
		for (let i = 0; i < s.length; i++) {
			const ch = s[i];
			if (MARKUP.has(ch)) {
				continue;
			}
			if (/\s/.test(ch)) {
				if (text && !text.endsWith(' ')) {
					text += ' ';
					map.push({ node: n, offset: i });
				}
				continue;
			}
			const l = ch.toLowerCase();
			text += l.length === 1 ? l : ch;
			map.push({ node: n, offset: i });
		}
	}
	const at = text.indexOf(target);
	if (at < 0) {
		return undefined;
	}
	const first = map[at];
	const last = map[at + target.length - 1];
	const range = document.createRange();
	range.setStart(first.node, first.offset);
	range.setEnd(last.node, last.offset + 1);
	return range;
}

/**
 * fzf-style fuzzy search over the notes of a canvas.
 *
 * A query is a list of space-separated terms that must all match (AND), like
 * fzf's extended search:
 *
 * | Term     | Matches lines that…                     |
 * | -------- | --------------------------------------- |
 * | `foo`    | contain f, o, o in order (fuzzy)        |
 * | `'foo`   | contain `foo`                           |
 * | `^foo`   | start with `foo`                        |
 * | `foo$`   | end with `foo`                          |
 * | `!foo`   | do not contain `foo` (also `!^`, `!$`)  |
 *
 * Terms are case-insensitive unless they contain an uppercase letter (smart
 * case). Terms match within a line, as in `rg . | fzf`; lines holding every
 * term rank first, but a document also matches when its terms are spread over
 * several lines. A term may also match the document's name (a file path, a
 * group label). A negated term excludes the whole document.
 * Scoring follows fzf's v1 algorithm: matches on word boundaries, camelCase
 * humps and consecutive characters score higher; gaps cost.
 */

/** What can be searched in one canvas node. */
export interface SearchDoc {
	id: string;
	/** Display title, e.g. a note's first line. */
	title: string;
	/** Searchable name independent of the text: file path, URL, group label. Shown instead of `title` when set. */
	name?: string;
	/** Body text, searched line by line. */
	text: string;
}

export interface HitLine {
	/** 0-based line in `doc.text`. */
	line: number;
	/** The line, trimmed to a window around the match. */
	snippet: string;
	snippetPositions: number[];
	/** The matched text of the line from its first to its last matched character, untrimmed. */
	matched: string;
}

export interface SearchHit {
	id: string;
	/** `doc.name ?? doc.title` */
	title: string;
	/** Matched character indexes in `title` (only when it is the doc's name). */
	titlePositions: number[];
	/** The matched lines in document order: one when a line holds every term, more when they are spread; none when only the name matched. */
	lines: HitLine[];
	/** When only the name matched: the document's first line, to show what it is. */
	preview?: string;
	score: number;
}

export type TermKind = 'fuzzy' | 'exact' | 'prefix' | 'suffix';

export interface Term {
	text: string;
	kind: TermKind;
	negate: boolean;
	caseSensitive: boolean;
}

export interface Match {
	score: number;
	positions: number[];
}

// Scores from fzf (src/algo/algo.go).
const SCORE_MATCH = 16;
const GAP_START = -3;
const GAP_EXTENSION = -1;
const BONUS_BOUNDARY = SCORE_MATCH / 2;
const BONUS_NON_WORD = SCORE_MATCH / 2;
const BONUS_CAMEL = BONUS_BOUNDARY + GAP_EXTENSION;
const BONUS_CONSECUTIVE = -(GAP_START + GAP_EXTENSION);
const BONUS_FIRST_CHAR_MULTIPLIER = 2;
const BONUS_BOUNDARY_WHITE = BONUS_BOUNDARY + 2;
const BONUS_BOUNDARY_DELIMITER = BONUS_BOUNDARY + 1;

/** Fuzzy matches spread wider than this (relative to the pattern) are noise in prose, not matches. */
const maxSpan = (patternLength: number): number => patternLength * 8 + 16;

export const MAX_HITS_PER_DOC = 3;
/** Score cost of each extra line a spread match needs: one line holding every term ranks first. */
export const SPREAD_PENALTY = 30;
export const MAX_HITS = 100;
const SNIPPET_LENGTH = 120;

export function parseQuery(query: string): Term[] {
	const terms: Term[] = [];
	for (let word of query.split(/\s+/)) {
		let negate = false;
		let kind: TermKind = 'fuzzy';
		if (word.startsWith('!')) {
			negate = true;
			kind = 'exact';
			word = word.slice(1);
		}
		if (word.startsWith("'")) {
			kind = 'exact';
			word = word.slice(1);
		} else if (word.startsWith('^')) {
			kind = 'prefix';
			word = word.slice(1);
		} else if (word.length > 1 && word.endsWith('$')) {
			kind = 'suffix';
			word = word.slice(0, -1);
		}
		if (word) {
			terms.push({ text: word, kind, negate, caseSensitive: word !== lower(word) });
		}
	}
	return terms;
}

/** Lowercase without changing the string's length, so match positions stay valid. */
export function lower(s: string): string {
	const l = s.toLowerCase();
	if (l.length === s.length) {
		return l;
	}
	let out = '';
	for (const ch of s) {
		const c = ch.toLowerCase();
		out += c.length === ch.length ? c : ch;
	}
	return out;
}

const enum CharClass {
	White,
	NonWord,
	Delimiter,
	Lower,
	Upper,
	Letter,
	Number,
}

/** Classes of the ASCII characters, looked up instead of computed: this runs for every character searched. */
const ASCII_CLASS = Array.from({ length: 128 }, (_, c) => unicodeClass(String.fromCharCode(c)));

function charClass(ch: string): CharClass {
	const c = ch.charCodeAt(0);
	return c < 128 ? ASCII_CLASS[c] : unicodeClass(ch);
}

function unicodeClass(ch: string): CharClass {
	if (ch >= 'a' && ch <= 'z') {
		return CharClass.Lower;
	}
	if (ch >= 'A' && ch <= 'Z') {
		return CharClass.Upper;
	}
	if (ch >= '0' && ch <= '9') {
		return CharClass.Number;
	}
	if (/\s/.test(ch)) {
		return CharClass.White;
	}
	if ('/,:;|'.includes(ch)) {
		return CharClass.Delimiter;
	}
	if (/\p{L}/u.test(ch)) {
		return ch !== ch.toLowerCase() ? CharClass.Upper : ch !== ch.toUpperCase() ? CharClass.Lower : CharClass.Letter;
	}
	return /\p{N}/u.test(ch) ? CharClass.Number : CharClass.NonWord;
}

function bonusFor(prev: CharClass, cls: CharClass): number {
	if (cls > CharClass.Delimiter) {
		switch (prev) {
			case CharClass.White:
				return BONUS_BOUNDARY_WHITE;
			case CharClass.Delimiter:
				return BONUS_BOUNDARY_DELIMITER;
			case CharClass.NonWord:
				return BONUS_BOUNDARY;
		}
	}
	if ((prev === CharClass.Lower && cls === CharClass.Upper) || (prev !== CharClass.Number && cls === CharClass.Number)) {
		return BONUS_CAMEL;
	}
	switch (cls) {
		case CharClass.NonWord:
		case CharClass.Delimiter:
			return BONUS_NON_WORD;
		case CharClass.White:
			return BONUS_BOUNDARY_WHITE;
	}
	return 0;
}

/** fzf's calculateScore: score `pattern` matched greedily inside `text[start, end)`. */
function scoreWindow(text: string, folded: string, pattern: string, start: number, end: number): Match {
	const positions: number[] = [];
	let score = 0;
	let inGap = false;
	let consecutive = 0;
	let firstBonus = 0;
	let pi = 0;
	let prev = start > 0 ? charClass(text[start - 1]) : CharClass.White;
	for (let i = start; i < end; i++) {
		const cls = charClass(text[i]);
		if (pi < pattern.length && folded[i] === pattern[pi]) {
			positions.push(i);
			score += SCORE_MATCH;
			let bonus = bonusFor(prev, cls);
			if (consecutive === 0) {
				firstBonus = bonus;
			} else {
				if (bonus >= BONUS_BOUNDARY && bonus > firstBonus) {
					firstBonus = bonus;
				}
				bonus = Math.max(bonus, firstBonus, BONUS_CONSECUTIVE);
			}
			score += pi === 0 ? bonus * BONUS_FIRST_CHAR_MULTIPLIER : bonus;
			inGap = false;
			consecutive++;
			pi++;
		} else {
			score += inGap ? GAP_EXTENSION : GAP_START;
			inGap = true;
			consecutive = 0;
			firstBonus = 0;
		}
		prev = cls;
	}
	return { score, positions };
}

/** Above this many text×pattern cells, skip the optimal match and take the first compact one. */
const MAX_DP_CELLS = 200_000;
/** Dynamic-programming tables, reused across calls: allocating them per line dominated search time. */
let buffers = { score: new Float64Array(1024), runBonus: new Float64Array(1024), from: new Int32Array(1024), bonus: new Float64Array(256) };

/**
 * Fuzzy-match `pattern` against `text`, like fzf: the best-scoring alignment
 * (fzf v2), as long as it is not spread wider than a compact match would be;
 * otherwise the first compact match (fzf v1). `folded` is `text` case-folded
 * the same way as `pattern`.
 */
export function fuzzyMatch(text: string, pattern: string, folded = text): Match | undefined {
	if (!pattern) {
		return { score: 0, positions: [] };
	}
	const compact = compactMatch(text, pattern, folded);
	// Nothing beats a run of consecutive characters starting at a word: skip the costlier search then.
	const perfect = SCORE_MATCH * pattern.length + BONUS_BOUNDARY_WHITE * (pattern.length + BONUS_FIRST_CHAR_MULTIPLIER - 1);
	if (!compact || compact.score >= perfect || folded.length * pattern.length > MAX_DP_CELLS) {
		return compact;
	}
	const best = optimalMatch(text, pattern, folded);
	const span = best.positions[best.positions.length - 1] - best.positions[0] + 1;
	return span <= maxSpan(pattern.length) && best.score > compact.score ? best : compact;
}

/**
 * The highest-scoring way to match `pattern` in `text` (fzf v2, a
 * Smith-Waterman-style dynamic program), scored exactly like `scoreWindow`.
 * Only call it when `pattern` is known to match.
 */
function optimalMatch(text: string, pattern: string, folded: string): Match {
	const n = folded.length;
	const m = pattern.length;
	const cells = m * n;
	if (buffers.score.length < cells) {
		const size = Math.max(cells, buffers.score.length * 2);
		buffers = { ...buffers, score: new Float64Array(size), runBonus: new Float64Array(size), from: new Int32Array(size) };
	}
	if (buffers.bonus.length < n) {
		buffers = { ...buffers, bonus: new Float64Array(Math.max(n, buffers.bonus.length * 2)) };
	}
	const { score, runBonus, from, bonus } = buffers;
	score.fill(-Infinity, 0, cells);
	from.fill(-1, 0, cells);
	let prev = CharClass.White;
	for (let j = 0; j < n; j++) {
		const cls = charClass(text[j]);
		bonus[j] = bonusFor(prev, cls);
		prev = cls;
	}
	// For pattern char i matched at text index j: best score, the first bonus of its consecutive run, and where i-1 matched.
	for (let i = 0; i < m; i++) {
		const row = i * n;
		const up = row - n;
		// Best `score[i-1][k] + k` over k <= j-2, for reaching j after a gap: a gap of L chars costs L + 2.
		let gapBest = -Infinity;
		let gapFrom = -1;
		for (let j = i; j < n; j++) {
			if (i > 0 && j >= 2 && score[up + j - 2] + (j - 2) > gapBest) {
				gapBest = score[up + j - 2] + (j - 2);
				gapFrom = j - 2;
			}
			if (folded[j] !== pattern[i]) {
				continue;
			}
			const b = bonus[j];
			if (i === 0) {
				score[row + j] = SCORE_MATCH + b * BONUS_FIRST_CHAR_MULTIPLIER;
				runBonus[row + j] = b;
				continue;
			}
			let best = -Infinity;
			if (score[up + j - 1] > -Infinity) {
				const first = b >= BONUS_BOUNDARY && b > runBonus[up + j - 1] ? b : runBonus[up + j - 1];
				best = score[up + j - 1] + SCORE_MATCH + Math.max(b, first, BONUS_CONSECUTIVE);
				runBonus[row + j] = first;
				from[row + j] = j - 1;
			}
			const gapped = gapBest - j - 1 + SCORE_MATCH + b;
			if (gapped > best) {
				best = gapped;
				runBonus[row + j] = b;
				from[row + j] = gapFrom;
			}
			score[row + j] = best;
		}
	}
	const last = (m - 1) * n;
	let end = -1;
	for (let j = m - 1; j < n; j++) {
		if (end < 0 || score[last + j] > score[last + end]) {
			end = j;
		}
	}
	const positions = new Array<number>(m);
	for (let i = m - 1, j = end; i >= 0; j = from[i * n + j], i--) {
		positions[i] = j;
	}
	return { score: score[last + end], positions };
}

/**
 * fzf v1: find the first occurrence of the pattern as a subsequence, shrink
 * it to the shortest window ending there, and score that window. Windows wider
 * than `maxSpan` are skipped.
 */
function compactMatch(text: string, pattern: string, folded: string): Match | undefined {
	// A window wider than maxSpan is rejected; a later, tighter one may still exist.
	for (let from = 0; ; ) {
		let pi = 0;
		let start = -1;
		let end = -1;
		for (let i = from; i < folded.length; i++) {
			if (folded[i] === pattern[pi]) {
				if (pi === 0) {
					start = i;
				}
				if (++pi === pattern.length) {
					end = i + 1;
					break;
				}
			}
		}
		if (end < 0) {
			return undefined;
		}
		pi = pattern.length - 1;
		for (let i = end - 1; i >= start; i--) {
			if (folded[i] === pattern[pi] && --pi < 0) {
				start = i;
				break;
			}
		}
		if (end - start <= maxSpan(pattern.length)) {
			return scoreWindow(text, folded, pattern, start, end);
		}
		from = start + 1;
	}
}

/** Match one (non-negated) term against a string. */
export function matchTerm(term: Term, text: string, folded = lower(text)): Match | undefined {
	const hay = term.caseSensitive ? text : folded;
	const pattern = term.caseSensitive ? term.text : lower(term.text);
	switch (term.kind) {
		case 'fuzzy':
			return fuzzyMatch(text, pattern, hay);
		case 'exact': {
			// Prefer an occurrence on a word boundary over the first one.
			let best: Match | undefined;
			for (let i = hay.indexOf(pattern); i >= 0; i = hay.indexOf(pattern, i + 1)) {
				const m = scoreWindow(text, hay, pattern, i, i + pattern.length);
				if (!best || m.score > best.score) {
					best = m;
				}
			}
			return best;
		}
		case 'prefix': {
			const start = hay.length - hay.trimStart().length;
			return hay.startsWith(pattern, start) ? scoreWindow(text, hay, pattern, start, start + pattern.length) : undefined;
		}
		case 'suffix': {
			const end = hay.trimEnd().length;
			const start = end - pattern.length;
			return start >= 0 && hay.startsWith(pattern, start) ? scoreWindow(text, hay, pattern, start, end) : undefined;
		}
	}
}

/** Whether a negated term excludes `text`. */
function excludes(term: Term, text: string, folded: string): boolean {
	return matchTerm({ ...term, negate: false }, text, folded) !== undefined;
}

interface IndexedDoc {
	doc: SearchDoc;
	order: number;
	name?: string;
	nameFolded?: string;
	lines: string[];
	folded: string[];
	textFolded: string;
}

/** A prebuilt index of documents; build it once per canvas change and query it per keystroke. */
export class SearchIndex {
	private readonly docs: IndexedDoc[];

	/**
	 * `previous`: an index to take prepared text from. Documents whose text is
	 * unchanged are not split and case-folded again, which matters for big PDFs.
	 */
	constructor(docs: readonly SearchDoc[], previous?: SearchIndex) {
		const prepared = new Map(previous?.docs.map((d) => [d.doc.text, d]));
		this.docs = docs.map((doc, order) => {
			const reuse = prepared.get(doc.text);
			const lines = reuse?.lines ?? doc.text.split(/\r?\n/);
			return {
				doc,
				order,
				name: doc.name,
				nameFolded: doc.name === undefined ? undefined : lower(doc.name),
				lines,
				folded: reuse?.folded ?? lines.map(lower),
				textFolded: reuse?.textFolded ?? lower(doc.text),
			};
		});
	}

	get size(): number {
		return this.docs.length;
	}

	search(query: string, limit = MAX_HITS): SearchHit[] {
		const terms = parseQuery(query);
		const positive = terms.filter((t) => !t.negate);
		const negative = terms.filter((t) => t.negate);
		if (!positive.length) {
			return [];
		}
		const hits: (SearchHit & { order: number })[] = [];
		for (const d of this.docs) {
			hits.push(...this.searchDoc(d, positive, negative).map((h) => ({ ...h, order: d.order })));
		}
		hits.sort((a, b) => b.score - a.score || a.order - b.order || (a.lines[0]?.line ?? -1) - (b.lines[0]?.line ?? -1));
		return hits.slice(0, limit).map(({ order: _, ...h }) => h);
	}

	private searchDoc(d: IndexedDoc, positive: Term[], negative: Term[]): SearchHit[] {
		const { doc } = d;
		const title = doc.name ?? doc.title;
		if (negative.some((t) => (d.name !== undefined && excludes(t, d.name, d.nameFolded!)) || d.lines.some((l, i) => excludes(t, l, d.folded[i])))) {
			return [];
		}
		// Each term matches the name, or else must match in the text.
		const nameMatches = positive.map((t) => (d.name === undefined ? undefined : matchTerm(t, d.name, d.nameFolded)));
		const lineTerms = positive.filter((t, i) => !nameMatches[i]);
		const nameScore = nameMatches.reduce((s, m) => s + (m?.score ?? 0), 0);
		const titlePositions = [...new Set(nameMatches.flatMap((m) => m?.positions ?? []))].sort((a, b) => a - b);
		const hit = (lines: { line: number; positions: number[] }[], score: number): SearchHit => ({
			id: doc.id,
			title,
			titlePositions,
			lines: lines.map(({ line, positions }) => ({
				line,
				...snippet(d.lines[line], positions),
				matched: d.lines[line].slice(positions[0], positions[positions.length - 1] + 1),
			})),
			score,
		});

		if (!lineTerms.length) {
			// The name alone matches: one hit for the whole document.
			const first = d.lines.find((l) => NON_BLANK.test(l));
			return [{ ...hit([], nameScore), preview: first === undefined ? undefined : snippet(first, []).snippet }];
		}
		// Cheap prefilter: every fuzzy term must at least be a subsequence of the whole text.
		if (lineTerms.some((t) => t.kind === 'fuzzy' && !isSubsequence(t.caseSensitive ? doc.text : d.textFolded, t.caseSensitive ? t.text : lower(t.text)))) {
			return [];
		}
		// The best few lines holding every term, best first; snippets are only made for these.
		const full: { line: number; score: number; positions: number[] }[] = [];
		// Each term's best line, for when no line holds them all.
		const single: ({ line: number } & Match)[] = [];
		for (let i = 0; i < d.lines.length; i++) {
			const text = d.lines[i];
			const folded = d.folded[i];
			if (!NON_BLANK.test(text)) {
				continue;
			}
			let score = nameScore;
			const positions = new Set<number>();
			let all = true;
			lineTerms.forEach((t, k) => {
				// Once a full line is found, spread matches are moot: stop at the first miss.
				const m = all || !full.length ? matchTerm(t, text, folded) : undefined;
				if (!m) {
					all = false;
					return;
				}
				if (!full.length && (!single[k] || m.score > single[k].score)) {
					single[k] = { line: i, ...m };
				}
				score += m.score;
				m.positions.forEach((p) => positions.add(p));
			});
			if (!all || (full.length === MAX_HITS_PER_DOC && score <= full[full.length - 1].score)) {
				continue;
			}
			const at = full.findIndex((b) => score > b.score);
			full.splice(at < 0 ? full.length : at, 0, { line: i, score, positions: [...positions].sort((a, b) => a - b) });
			full.length = Math.min(full.length, MAX_HITS_PER_DOC);
		}
		if (full.length) {
			return full.map(({ line, score, positions }) => hit([{ line, positions }], score));
		}
		if (lineTerms.some((_, k) => !single[k])) {
			return [];
		}
		// Every term matches, on different lines: one hit showing each of those lines.
		const byLine = new Map<number, Set<number>>();
		for (const m of single) {
			const set = byLine.get(m.line) ?? new Set<number>();
			m.positions.forEach((p) => set.add(p));
			byLine.set(m.line, set);
		}
		const lines = [...byLine].sort(([a], [b]) => a - b).map(([line, set]) => ({ line, positions: [...set].sort((a, b) => a - b) }));
		const score = nameScore + single.reduce((s, m) => s + m.score, 0) - SPREAD_PENALTY * (lines.length - 1);
		return [hit(lines, score)];
	}
}

const NON_BLANK = /\S/;

function isSubsequence(text: string, pattern: string): boolean {
	let pi = 0;
	for (let i = 0; i < text.length && pi < pattern.length; i++) {
		if (text[i] === pattern[pi]) {
			pi++;
		}
	}
	return pi === pattern.length;
}

/**
 * Trim a line for display: leading/trailing whitespace goes, and a long line
 * is cut to a window around its first match with `…` marking the cuts.
 * Positions are shifted to the snippet and those outside it dropped.
 */
export function snippet(line: string, positions: readonly number[], max = SNIPPET_LENGTH): { snippet: string; snippetPositions: number[] } {
	let start = line.length - line.trimStart().length;
	let end = line.trimEnd().length;
	let prefix = '';
	let suffix = '';
	if (end - start > max) {
		const first = positions.length ? positions[0] : start;
		const from = Math.max(start, Math.min(first - Math.floor(max / 4), end - max));
		if (from > start) {
			prefix = '…';
		}
		start = from;
		if (start + max < end) {
			end = start + max;
			suffix = '…';
		}
	}
	return {
		snippet: prefix + line.slice(start, end) + suffix,
		snippetPositions: positions.filter((p) => p >= start && p < end).map((p) => p - start + prefix.length),
	};
}

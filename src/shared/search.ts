/**
 * Fuzzy search in the spirit of fzf. A query is a list of space-separated
 * terms that must all match: `fuzzy`, `'exact`, `^start`, `end$` and `!not`
 * (which rules out the whole document). A term with an uppercase letter is
 * case-sensitive.
 */

export interface SearchDoc {
	/** Line 0 is the document's name (empty if it has none), so names are searched like any other line. */
	lines: string[];
}

export interface Hit<D extends SearchDoc = SearchDoc> {
	doc: D;
	score: number;
	/** The matched lines, in order, and the indexes of their matched characters. */
	lines: { line: number; positions: number[] }[];
}

interface Match {
	score: number;
	positions: number[];
}

type Matcher = (text: string) => Match | undefined;

const CHAR = 4;
/** Extra for a character that starts a word or directly follows the previous match. */
const BONUS = 4;
const GAP_COST = 0.5;
/** Characters further apart than this are noise, not a match. */
const MAX_GAP = 15;
/** Cost of each additional line a match is spread over. */
const LINE_COST = 20;
const MAX_HITS_PER_DOC = 3;

function startsWord(text: string, at: number): boolean {
	const prev = text[at - 1] ?? ' ';
	return !/[\p{L}\p{N}]/u.test(prev) || (/\p{Ll}/u.test(prev) && /\p{Lu}/u.test(text[at]));
}

/** Lowercase, keeping the length (only `İ` would grow) so indexes stay valid. */
function fold(text: string): string {
	const lower = text.toLowerCase();
	return lower.length === text.length ? lower : text.replace(/[^İ]+/g, (s) => s.toLowerCase());
}

/** Matches the characters of `pattern` in order, choosing the best-scoring way. */
function fuzzy(pattern: string, ignoreCase: boolean): Matcher {
	type Cell = { at: number; score: number; prev?: Cell };
	return (text) => {
		const hay = ignoreCase ? fold(text) : text;
		// Every place the pattern so far can end, with the best way to get there.
		let cells: Cell[] = [];
		for (let i = 0; i < pattern.length; i++) {
			const next: Cell[] = [];
			let near = 0;
			for (let at = hay.indexOf(pattern[i]); at >= 0; at = hay.indexOf(pattern[i], at + 1)) {
				let best: Cell | undefined = i ? undefined : { at, score: 0 };
				while (near < cells.length && cells[near].at < at - 1 - MAX_GAP) {
					near++;
				}
				for (let k = near; k < cells.length && cells[k].at < at; k++) {
					const gap = at - cells[k].at - 1;
					const score = cells[k].score + (gap ? -gap * GAP_COST : BONUS);
					if (!best || score > best.score) {
						best = { at, score, prev: cells[k] };
					}
				}
				if (best) {
					best.score += CHAR + (startsWord(text, at) ? BONUS : 0);
					next.push(best);
				}
			}
			if (!next.length) {
				return undefined;
			}
			cells = next;
		}
		const end = cells.reduce((a, b) => (b.score > a.score ? b : a));
		const positions: number[] = [];
		for (let c: Cell | undefined = end; c; c = c.prev) {
			positions.unshift(c.at);
		}
		return { score: end.score, positions };
	};
}

function exact(regex: RegExp): Matcher {
	return (text) => {
		const m = regex.exec(text);
		if (!m) {
			return undefined;
		}
		const positions = Array.from({ length: m[0].length }, (_, i) => m.index + i);
		return { score: positions.length * (CHAR + BONUS) - (startsWord(text, m.index) ? 0 : BONUS), positions };
	};
}

function parseQuery(query: string): { negate: boolean; match: Matcher }[] {
	return query.split(/\s+/).flatMap((word) => {
		const [, not, start, body, end] = /^(!?)(['^]?)(.*?)(\$?)$/.exec(word)!;
		if (!body) {
			return [];
		}
		const ignoreCase = body === body.toLowerCase();
		if (!not && !start && !end) {
			return [{ negate: false, match: fuzzy(body, ignoreCase) }];
		}
		const literal = body.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
		const source = (start === '^' ? '(?<=^\\s*)' : '') + literal + (end ? '(?=\\s*$)' : '');
		return [{ negate: !!not, match: exact(new RegExp(source, ignoreCase ? 'i' : '')) }];
	});
}

type LineMatch = Match & { line: number };

function toHit<D extends SearchDoc>(doc: D, matches: LineMatch[]): Hit<D> {
	const lines = [...new Set(matches.map((m) => m.line))].sort((a, b) => a - b);
	return {
		doc,
		score: matches.reduce((sum, m) => sum + m.score, 0) - LINE_COST * (lines.length - 1),
		lines: lines.map((line) => ({ line, positions: matches.flatMap((m) => (m.line === line ? m.positions : [])).sort((a, b) => a - b) })),
	};
}

/** The best lines matching every term or, if there are none, each term's best line as one hit. */
function searchDoc<D extends SearchDoc>(doc: D, terms: Matcher[]): Hit<D>[] {
	const full: LineMatch[][] = [];
	const best: LineMatch[] = [];
	doc.lines.forEach((text, line) => {
		const matches: LineMatch[] = [];
		terms.forEach((match, i) => {
			const m = match(text);
			if (m) {
				matches.push({ ...m, line });
				if (!best[i] || m.score > best[i].score) {
					best[i] = { ...m, line };
				}
			}
		});
		if (matches.length === terms.length) {
			full.push(matches);
		}
	});
	if (full.length) {
		return full
			.map((matches) => toHit(doc, matches))
			.sort((a, b) => b.score - a.score)
			.slice(0, MAX_HITS_PER_DOC);
	}
	return terms.every((_, i) => best[i]) ? [toHit(doc, best)] : [];
}

/** All hits for `query`, best first. */
export function search<D extends SearchDoc>(docs: readonly D[], query: string): Hit<D>[] {
	const terms = parseQuery(query);
	const wanted = terms.filter((t) => !t.negate).map((t) => t.match);
	const unwanted = terms.filter((t) => t.negate).map((t) => t.match);
	if (!wanted.length) {
		return [];
	}
	return docs
		.filter((doc) => !unwanted.some((match) => doc.lines.some(match)))
		.flatMap((doc) => searchDoc(doc, wanted))
		.sort((a, b) => b.score - a.score);
}

import { describe, expect, it } from 'vitest';
import { fuzzyMatch, lower, matchTerm, MAX_HITS, MAX_HITS_PER_DOC, parseQuery, SearchIndex, snippet, type SearchDoc, type Term } from '../../src/shared/search';

const term = (text: string): Term => parseQuery(text)[0];
const score = (text: string, pattern: string): number | undefined => fuzzyMatch(text, pattern, lower(text))?.score;

describe('parseQuery', () => {
	it('splits on whitespace and reads fzf operators', () => {
		expect(parseQuery("  foo  'bar ^baz qux$ !no !^pre $ ")).toEqual([
			{ text: 'foo', kind: 'fuzzy', negate: false, caseSensitive: false },
			{ text: 'bar', kind: 'exact', negate: false, caseSensitive: false },
			{ text: 'baz', kind: 'prefix', negate: false, caseSensitive: false },
			{ text: 'qux', kind: 'suffix', negate: false, caseSensitive: false },
			{ text: 'no', kind: 'exact', negate: true, caseSensitive: false },
			{ text: 'pre', kind: 'prefix', negate: true, caseSensitive: false },
			{ text: '$', kind: 'fuzzy', negate: false, caseSensitive: false },
		]);
	});

	it('makes a term case-sensitive only when it has an uppercase letter (smart case)', () => {
		expect(parseQuery('abc aBc').map((t) => t.caseSensitive)).toEqual([false, true]);
	});

	it('drops operators with nothing after them', () => {
		expect(parseQuery("' ! ^")).toEqual([]);
	});
});

describe('fuzzyMatch', () => {
	it('matches a subsequence and reports positions', () => {
		expect(fuzzyMatch('hello world', 'hwd')?.positions).toEqual([0, 6, 10]);
		expect(fuzzyMatch('hello', 'hx')).toBeUndefined();
	});

	it('reports the shortest window ending at the first full match', () => {
		// The first "a" is skipped: "a" at 4 starts a tighter window.
		expect(fuzzyMatch('a...ab', 'ab')?.positions).toEqual([4, 5]);
	});

	it('prefers word starts, camelCase humps and consecutive characters', () => {
		expect(score('foo bar', 'b')!).toBeGreaterThan(score('foobar', 'b')!);
		expect(score('fooBar', 'b')!).toBeGreaterThan(score('foobar', 'b')!);
		expect(score('src/view', 'v')!).toBeGreaterThan(score('srcview', 'v')!);
		expect(score('abc', 'abc')!).toBeGreaterThan(score('a_b_c', 'abc')!);
		expect(score('canvas search', 'cs')!).toBeGreaterThan(score('cats', 'cs')!);
	});

	it('picks the best alignment, not the first one (fzf v2)', () => {
		expect(fuzzyMatch('canvas search', 'cs')?.positions).toEqual([0, 7]);
		expect(fuzzyMatch('foobar foo-bar', 'fb')?.positions).toEqual([7, 11]);
	});

	it('rejects matches spread too thin, unless a tighter one exists later in the line', () => {
		const filler = 'x'.repeat(60);
		expect(fuzzyMatch(`a${filler}b`, 'ab')).toBeUndefined();
		expect(fuzzyMatch(`a${filler}b ab`, 'ab')?.positions).toEqual([63, 64]);
	});
});

describe('matchTerm', () => {
	it('is case-insensitive for lowercase terms and case-sensitive otherwise', () => {
		expect(matchTerm(term('hello'), 'HeLLo')).toBeDefined();
		expect(matchTerm(term('Hello'), 'hello')).toBeUndefined();
		expect(matchTerm(term('Hello'), 'Hello')).toBeDefined();
	});

	it('exact terms need a contiguous occurrence, preferring one on a word boundary', () => {
		expect(matchTerm(term("'ab"), 'a b')).toBeUndefined();
		expect(matchTerm(term("'cat"), 'concat cat')?.positions).toEqual([7, 8, 9]);
	});

	it('prefix and suffix terms anchor to the trimmed line', () => {
		expect(matchTerm(term('^todo'), '   TODO: x')?.positions).toEqual([3, 4, 5, 6]);
		expect(matchTerm(term('^todo'), 'a todo')).toBeUndefined();
		expect(matchTerm(term('.md$'), 'notes.md  ')?.positions).toEqual([5, 6, 7]);
		expect(matchTerm(term('.md$'), 'notes.mdx')).toBeUndefined();
	});
});

describe('snippet', () => {
	it('trims whitespace and shifts positions', () => {
		expect(snippet('\t  foo bar  ', [3, 7])).toEqual({ snippet: 'foo bar', snippetPositions: [0, 4] });
	});

	it('cuts long lines to a window around the first match', () => {
		const line = 'a'.repeat(100) + 'MATCH' + 'b'.repeat(100);
		const s = snippet(line, [100, 101], 40);
		expect(s.snippet.startsWith('…') && s.snippet.endsWith('…')).toBe(true);
		expect(s.snippet.length).toBe(42);
		expect(s.snippetPositions.map((p) => s.snippet[p])).toEqual(['M', 'A']);
	});

	it('does not cut before a match near the end', () => {
		const line = 'a'.repeat(100) + 'END';
		const s = snippet(line, [100], 40);
		expect(s.snippet.endsWith('END')).toBe(true);
		expect(s.snippet[s.snippetPositions[0]]).toBe('E');
	});
});

describe('SearchIndex', () => {
	const docs: SearchDoc[] = [
		{ id: 'welcome', title: 'Welcome', text: '# Welcome\nDrag nodes to move them\nScroll to pan' },
		{ id: 'file', title: 'notes.md', name: 'notes/notes.md', text: '# Project notes\n- Group related thoughts\n- Link notes with edges' },
		{ id: 'group', title: 'Ideas', name: 'Ideas', text: '' },
	];
	const index = new SearchIndex(docs);
	const ids = (q: string): (string | number | undefined)[][] => index.search(q).map((h) => [h.id, h.line]);

	it('finds lines in note text and in linked file content', () => {
		expect(ids('drag')).toEqual([['welcome', 1]]);
		expect(ids('grp thoughts')).toEqual([['file', 1]]);
	});

	it('requires every term to match the same line (or the name)', () => {
		expect(ids('drag pan')).toEqual([]);
		// "notes" matches the file's path; "edges" its line.
		const [hit] = index.search('notes edges');
		expect([hit.id, hit.line, hit.title]).toEqual(['file', 2, 'notes/notes.md']);
		expect(hit.titlePositions.length).toBeGreaterThan(0);
		expect(hit.snippetPositions.map((p) => hit.snippet[p]).join('')).toBe('edges');
	});

	it('reports a single hit for a document whose name alone matches', () => {
		const hits = index.search('ideas');
		expect(hits).toHaveLength(1);
		expect(hits[0]).toMatchObject({ id: 'group', line: undefined, title: 'Ideas', titlePositions: [0, 1, 2, 3, 4] });
	});

	it('excludes lines and documents with negated terms', () => {
		expect(ids('notes !edges')).toEqual([['file', undefined]]);
		expect(ids('to !pan')).toEqual(expect.not.arrayContaining([['welcome', 2]]));
		expect(ids('group !^notes/')).toEqual([]);
	});

	it('ranks better matches first', () => {
		const hits = new SearchIndex([
			{ id: 'weak', title: 'w', text: 'a canvas of sorts' },
			{ id: 'strong', title: 's', text: 'Canvas search' },
		]).search('cs');
		expect(hits.map((h) => h.id)).toEqual(['strong', 'weak']);
	});

	it('limits hits per document and keeps the matched text for highlighting', () => {
		const many = new SearchIndex([{ id: 'n', title: 'n', text: Array.from({ length: 10 }, (_, i) => `item **bold** ${i}`).join('\n') }]);
		const hits = many.search('item bold');
		expect(hits).toHaveLength(MAX_HITS_PER_DOC);
		expect(hits[0].matched).toBe('item **bold');
	});

	it('returns nothing for an empty or negation-only query', () => {
		expect(index.search('   ')).toEqual([]);
		expect(index.search('!x')).toEqual([]);
	});

	it('applies smart case to whole documents too', () => {
		expect(new SearchIndex([{ id: 'n', title: 'n', text: 'drag nodes' }]).search('Drag')).toEqual([]);
		expect(new SearchIndex([{ id: 'n', title: 'n', text: 'Drag nodes' }]).search('Drag')).toHaveLength(1);
	});

	it('limits the total number of hits', () => {
		const docs = Array.from({ length: 50 }, (_, i) => ({ id: `n${i}`, title: 't', text: 'idea\nidea\nidea' }));
		expect(new SearchIndex(docs).search('idea')).toHaveLength(MAX_HITS);
		expect(new SearchIndex(docs).search('idea', 7)).toHaveLength(7);
	});
});

describe('non-ASCII text', () => {
	it('lowercases without changing the length, so match positions stay valid', () => {
		expect('İ'.toLowerCase()).toHaveLength(2); // the case lower() guards against
		expect(lower('İstanbul')).toHaveLength('İstanbul'.length);
		expect(matchTerm(term('stanbul'), 'İstanbul')?.positions).toEqual([1, 2, 3, 4, 5, 6, 7]);
	});

	it('treats accented letters as letters: word starts and camelCase humps score', () => {
		expect(score('x über', 'ü')!).toBeGreaterThan(score('xüber', 'ü')!);
		expect(score('straßeÜber', 'ü')!).toBeGreaterThan(score('straßeüber', 'ü')!);
		expect(matchTerm(term('Über'), 'über')).toBeUndefined(); // smart case applies to non-ASCII too
	});

	it('treats emoji like other symbols', () => {
		expect(score('🙂 idea', 'i')).toBe(score('- idea', 'i'));
		expect(score('🙂idea', 'i')).toBe(score('-idea', 'i'));
	});
});

describe('long lines', () => {
	it('finds the best match in lines longer than the reusable tables', () => {
		expect(fuzzyMatch(`a_b${' '.repeat(2000)}ab`, 'ab')?.positions).toEqual([2003, 2004]);
		expect(fuzzyMatch('a_b ab', 'ab')?.positions).toEqual([4, 5]); // still right after the tables grew
	});

	it('takes the first compact match in huge lines, where the optimal search would be too slow', () => {
		expect(fuzzyMatch(`a_b${' '.repeat(120_000)}ab`, 'ab')?.positions).toEqual([0, 2]);
	});
});

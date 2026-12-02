import { describe, expect, it } from 'vitest';
import { search } from '../../src/shared/search';

/** The matched characters of the best hit for `query` in one line of text. */
function matched(text: string, query: string): string | undefined {
	const [hit] = search([{ lines: ['', text] }], query);
	return hit && hit.lines[0].positions.map((p) => text[p]).join('');
}

/** Indexes of the matched characters. */
const positions = (text: string, query: string): number[] | undefined => search([{ lines: [text] }], query)[0]?.lines[0].positions;

/** One-line documents matching `query`, best first. */
const ranked = (query: string, ...texts: string[]): string[] => search(texts.map((t) => ({ lines: [t] })), query).map((h) => h.doc.lines[0]);

describe('terms', () => {
	it('match fuzzily, choosing word starts, camelCase humps and runs over the first characters', () => {
		expect(positions('hello world', 'hwd')).toEqual([0, 6, 10]);
		expect(positions('canvas search', 'cs')).toEqual([0, 7]);
		expect(positions('fabric fooBar', 'fb')).toEqual([7, 10]);
		expect(positions('a b ab', 'ab')).toEqual([4, 5]);
		expect(positions('hello', 'hx')).toBeUndefined();
	});

	it('do not match characters scattered over a long line', () => {
		expect(positions(`a${'x'.repeat(60)}b`, 'ab')).toBeUndefined();
		expect(positions(`a${'x'.repeat(60)}b ab`, 'ab')).toEqual([63, 64]);
	});

	it('rank better matches first', () => {
		expect(ranked('idea', 'indexed area', 'unideal', 'my idea')).toEqual(['my idea', 'unideal', 'indexed area']);
	});

	it("support 'exact, ^start, end$ and !not", () => {
		expect(matched('a b', "'ab")).toBeUndefined();
		expect(matched('x (a.b) y', "'(a.b)")).toBe('(a.b)');
		expect(matched('  todo: x', '^todo')).toBe('todo');
		expect(matched('a todo', '^todo')).toBeUndefined();
		expect(matched('notes.md ', '.md$')).toBe('.md');
		expect(matched('notes.mdx', '.md$')).toBeUndefined();
		expect(ranked('note !draft', 'note', 'note draft')).toEqual(['note']);
	});

	it('are case-sensitive only with an uppercase letter', () => {
		expect(matched('HeLLo', 'hello')).toBe('HeLLo');
		expect(matched('hello', 'Hello')).toBeUndefined();
		expect(matched('hello', "'Hello")).toBeUndefined();
	});

	it('keep positions right after characters that grow when lowercased', () => {
		expect(matched('İİ Note', 'note')).toBe('Note');
	});

	it('need something to look for', () => {
		for (const query of ['', '  ', "' ^ ! $", '!x']) {
			expect(search([{ lines: ['x y'] }], query)).toEqual([]);
		}
	});
});

describe('documents', () => {
	const lines = (query: string, ...doc: string[]): number[][] => search([{ lines: doc }], query).map((h) => h.lines.map((l) => l.line));

	it('give their best lines holding every term, at most three', () => {
		expect(lines('kafka consumer', '', 'kafka', 'kafka consumer', 'consumer')).toEqual([[2]]);
		expect(lines('x', 'x', 'x', 'x', 'x')).toHaveLength(3);
	});

	it('match terms spread over lines and the name, as one hit', () => {
		expect(lines('consumer kafka', '', 'kafka', 'other', 'consumer')).toEqual([[1, 3]]);
		expect(lines('notes edges', 'notes.md', 'link with edges')).toEqual([[0, 1]]);
		expect(lines('kafka zebra', '', 'kafka', 'consumer')).toEqual([]);
	});

	it('rank below those with all terms on one line when spread', () => {
		const spread = { lines: ['', 'kafka', 'consumer'] };
		const full = { lines: ['', 'the kafka and its consumer'] };
		expect(search([spread, full], 'kafka consumer').map((h) => h.doc)).toEqual([full, spread]);
	});

	it('are excluded as a whole by a negated term', () => {
		expect(lines('kafka !draft', '', 'kafka', 'draft')).toEqual([]);
	});
});

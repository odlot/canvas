import { describe, expect, it } from 'vitest';
import { matchBoxes, pageLines, pageOfLine, pageStarts, type PdfTextItem } from '../../src/shared/pdfText';

/** A text item of `size`-point text with its baseline at (x, y) in PDF space (origin bottom-left). */
const item = (str: string, x: number, y: number, hasEOL = false, size = 12): PdfTextItem => ({
	str,
	transform: [size, 0, 0, size, x, y],
	width: str.length * size * 0.5,
	hasEOL,
});
/** pdf.js's scale-1 viewport of a US letter page: flips y so it grows downwards. */
const letter = { transform: [1, 0, 0, -1, 0, 792], width: 612, height: 792 };

describe('pageLines', () => {
	it('joins items into lines at end-of-line markers, skipping marked-content entries', () => {
		const items = [item('Hello ', 72, 700), { type: 'beginMarkedContent' }, item('world', 108, 700, true), item('Second line', 72, 680)];
		expect(pageLines(items)).toEqual(['Hello world', 'Second line']);
		expect(pageLines([])).toEqual([]);
	});
});

describe('pageStarts / pageOfLine', () => {
	const starts = pageStarts(['a\nb', '', 'c\nd\ne']);

	it('gives the first line of each page in the joined text', () => {
		expect(starts).toEqual([0, 2, 3]);
		expect(['a\nb', '', 'c\nd\ne'].join('\n').split('\n')[starts[2]]).toBe('c');
	});

	it('maps a line back to its 1-based page', () => {
		expect([0, 1, 2, 3, 5].map((l) => pageOfLine(starts, l))).toEqual([1, 1, 2, 3, 3]);
	});
});

describe('matchBoxes', () => {
	const items = [item('The Kafka ', 72, 700), item('consumer reads', 132, 700, true), item('records in order', 72, 680, true)];

	it('boxes the items holding the match, as fractions of the page from its top-left', () => {
		const [box] = matchBoxes(items, 'records', letter);
		expect(box.left).toBeCloseTo(72 / 612);
		expect(box.top).toBeCloseTo((792 - 680 - 12) / 792); // baseline minus font size
		expect(box.width).toBeCloseTo((16 * 6) / 612);
		expect(box.height).toBeCloseTo(12 / 792);
	});

	it('spans items and line breaks, ignoring case and whitespace', () => {
		expect(matchBoxes(items, 'KAFKA   consumer', letter)).toHaveLength(2);
		expect(matchBoxes(items, 'reads records', letter)).toHaveLength(2);
	});

	it('scales with the viewport', () => {
		const double = { transform: [2, 0, 0, -2, 0, 1584], width: 1224, height: 1584 };
		expect(matchBoxes(items, 'records', double)).toEqual(matchBoxes(items, 'records', letter).map((b) => ({ ...b, width: expect.closeTo(b.width) })));
	});

	it('finds nothing for text not on the page', () => {
		expect(matchBoxes(items, 'zookeeper', letter)).toEqual([]);
		expect(matchBoxes(items, '  ', letter)).toEqual([]);
	});
});

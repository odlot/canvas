import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { CanvasNode } from '../../src/shared/types';
import { useHarness } from './harness';
import { makePdf } from './makePdf';

// Search inside PDFs and SVG images, and across lines of a note.

const PAGES = 1500;
const harness = useHarness({
	'/test/fixtures/manual.pdf': makePdf({ pages: PAGES, linesPerPage: 30, marker: { page: PAGES - 3, word: 'zebracorn' } }),
	'/test/fixtures/topology.svg': Buffer.from(
		'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><title>Network topology</title>' +
			'<rect width="300" height="100" fill="#123"/><text x="10" y="40">Kafka <tspan font-weight="bold">broker</tspan></text>' +
			'<text x="10" y="80">ZooKeeper ensemble</text></svg>',
	),
});

const isOpen = (page: Page): Promise<boolean> => page.locator('.search').evaluate((el) => el.classList.contains('open'));
const resultIds = (page: Page): Promise<string[]> => page.locator('.search-result').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.id!));
const highlighted = (page: Page): Promise<string | undefined> =>
	page.evaluate(() => {
		const h = CSS.highlights.get('canvas-search');
		return h ? [...h].map((r) => r.toString()).join('|') : undefined;
	});

const fileNode = (id: string, file: string, x = 0, width = 300, height = 400): CanvasNode => ({ id, type: 'file', file, x, y: 0, width, height });
const textNode = (id: string, text: string, x = 0): CanvasNode => ({ id, type: 'text', text, x, y: 0, width: 260, height: 160 });

async function load(page: Page, nodes: CanvasNode[]): Promise<void> {
	await page.evaluate((nodes) => {
		const canvas = { nodes, edges: [] };
		window.postMessage({ type: 'load', canvas, issues: [], text: JSON.stringify(canvas) }, '*');
	}, nodes);
	await page.locator(`.node[data-id="${nodes[0].id}"]`).waitFor();
}

async function search(page: Page, query: string): Promise<void> {
	if (!(await isOpen(page))) {
		await page.keyboard.press('Control+f');
		await expect.poll(() => isOpen(page)).toBe(true);
	}
	await page.fill('.search-input', query);
}

describe('search inside PDFs', () => {
	it('finds text on a PDF page, reading the PDF in the background, and marks it on that page', async () => {
		const page = await harness.open();
		await load(page, [fileNode('manual', 'manual.pdf')]);
		await search(page, 'zebracorn');
		// The PDF is read when search first needs it; progress shows meanwhile.
		await expect.poll(() => page.locator('.search-status').textContent(), { timeout: 15000 }).toMatch(/^Reading PDF… \d+\/1500 pages$/);
		await expect.poll(() => resultIds(page), { timeout: 30000 }).toEqual(['manual']);
		await expect.poll(() => page.locator('.search-status').textContent()).toBe('');

		const result = page.locator('.search-result');
		expect(await result.locator('.result-title').textContent()).toBe(`manual.pdf · p. ${PAGES - 3}`);
		expect(await result.locator('mark').allTextContents()).toEqual(['zebracorn']);

		await page.keyboard.press('Enter');
		const pdf = page.locator('.node[data-id="manual"]');
		await expect.poll(() => pdf.locator('.pdf-nav span').textContent()).toBe(`${PAGES - 3} / ${PAGES}`);
		await expect.poll(() => pdf.locator('.pdf-mark').count()).toBe(1);
		// The mark sits inside the page and the page is scrolled to show it.
		const visible = await pdf.locator('.pdf-page').evaluate((scroller) => {
			const mark = scroller.querySelector('.pdf-mark')!.getBoundingClientRect();
			const box = scroller.getBoundingClientRect();
			return mark.width > 0 && mark.top >= box.top && mark.bottom <= box.bottom;
		});
		expect(visible).toBe(true);
	});

	it('finds the text of the PDF already on the sample canvas, and Escape clears the mark', async () => {
		const page = await harness.open();
		await search(page, 'sample document');
		// paper.pdf has the line on both of its pages.
		await expect.poll(() => resultIds(page)).toEqual(['pdf', 'pdf']);
		expect(await page.locator('.result-title').allTextContents()).toEqual(['paper.pdf · p. 1', 'paper.pdf · p. 2']);
		const marks = page.locator('.node[data-id="pdf"] .pdf-mark');
		await expect.poll(() => marks.count()).toBe(1);

		await page.keyboard.press('Escape');
		await expect.poll(() => marks.count()).toBe(0);
	});
});

describe('search inside SVG images', () => {
	it('finds the text and title of an SVG', async () => {
		const page = await harness.open();
		await load(page, [fileNode('topo', 'topology.svg', 0, 300, 100)]);
		await search(page, 'kafka broker');
		await expect.poll(() => resultIds(page)).toEqual(['topo']);
		expect(await page.locator('.result-snippet').textContent()).toBe('Kafka broker');

		await search(page, 'network');
		await expect.poll(() => page.locator('.result-snippet').textContent()).toBe('Network topology');
	});
});

describe('search across lines', () => {
	it('matches terms on different lines of a note, showing and marking each line', async () => {
		const page = await harness.open();
		await load(page, [textNode('n', '# Kafka\n\nSome text in between.\n\nThe consumer reads records.'), textNode('other', 'kafka consumer', 400)]);
		await search(page, 'consumer kafka');
		// The note with both words on one line first.
		await expect.poll(() => resultIds(page)).toEqual(['other', 'n']);
		const spread = page.locator('.search-result[data-id="n"]');
		expect(await spread.locator('.result-snippet').allTextContents()).toEqual(['# Kafka', 'The consumer reads records.']);

		await page.keyboard.press('ArrowDown');
		await expect.poll(() => highlighted(page)).toBe('Kafka|consumer');
	});
});

import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import type { CanvasNode } from '../../src/shared/types';
import { pointIn, useHarness } from './harness';
import { makePdf } from './makePdf';

// The harness canvas (test/fixtures/sample.canvas) has a "welcome" note, a
// "notes" file node linking notes.md, a code file, a link and an "Ideas" group.

const PAGES = 300;
const harness = useHarness({
	'/test/fixtures/manual.pdf': makePdf({ pages: PAGES, linesPerPage: 30, marker: { page: PAGES - 3, word: 'zebracorn' } }),
	'/test/fixtures/topology.svg': Buffer.from(
		'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><title>Network topology</title><text x="10" y="40">Kafka <tspan>broker</tspan></text></svg>',
	),
});

const isOpen = (page: Page): Promise<boolean> => page.locator('.search').evaluate((el) => el.classList.contains('open'));
const resultIds = (page: Page): Promise<string[]> => page.locator('.search-result').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.id!));
const activeId = (page: Page): Promise<string | undefined> =>
	page.evaluate(() => document.querySelector<HTMLElement>('.search-result.active')?.dataset.id);
const selected = (page: Page): Promise<string[]> => page.locator('.node.selected').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.id!));
const worldTransform = (page: Page): Promise<string> => page.locator('.world').evaluate((el) => (el as HTMLElement).style.transform);
/** Text marked by the search highlight inside notes, if any. */
const highlighted = (page: Page): Promise<string | undefined> =>
	page.evaluate(() => {
		const h = CSS.highlights.get('canvas-search');
		return h ? [...h].map((r) => r.toString()).join('|') : undefined;
	});

/** Whether a node is centred horizontally and fully visible between the search panel and the toolbar. */
async function shownBelowPanel(page: Page, id: string): Promise<boolean> {
	const box = async (sel: string): Promise<{ x: number; y: number; width: number; height: number }> => (await page.locator(sel).boundingBox())!;
	const node = await box(`.node[data-id="${id}"]`);
	const panel = await box('.search');
	const toolbar = await box('.toolbar');
	const vp = await box('.viewport');
	return (
		Math.abs(node.x + node.width / 2 - (vp.x + vp.width / 2)) < 2 &&
		node.y >= panel.y + panel.height - 1 &&
		node.y + node.height <= toolbar.y + 1
	);
}

/** Whether the marked text lies inside the visible box of `scroller`. */
const markVisible = (page: Page, scroller: string): Promise<boolean> =>
	page.locator(scroller).evaluate((el) => {
		const hit = ([...CSS.highlights.get('canvas-search')!][0] as Range).getBoundingClientRect();
		const box = el.getBoundingClientRect();
		return hit.width > 0 && hit.top >= box.top && hit.bottom <= box.bottom;
	});

async function openSearch(page: Page): Promise<void> {
	await page.keyboard.press('Control+f');
	await expect.poll(() => isOpen(page)).toBe(true);
}

describe('search', () => {
	it('opens on Ctrl/⌘+F with the input focused, and fades away on Escape', async () => {
		const page = await harness.open();
		expect(await isOpen(page)).toBe(false);
		expect(await page.locator('.search').evaluate((el) => getComputedStyle(el).visibility)).toBe('hidden');

		await openSearch(page);
		expect(await page.evaluate(() => document.activeElement?.className)).toBe('search-input');

		await page.keyboard.press('Escape');
		await expect.poll(() => isOpen(page)).toBe(false);
		await expect.poll(() => page.locator('.search').evaluate((el) => getComputedStyle(el).visibility)).toBe('hidden');
	});

	it('the canvas.search command message opens it too', async () => {
		const page = await harness.open();
		await page.evaluate(() => window.postMessage({ type: 'openSearch' }, '*'));
		await expect.poll(() => isOpen(page)).toBe(true);
	});

	it('finds text inside a linked Markdown file and goes there on Enter', async () => {
		const page = await harness.open();
		await openSearch(page);
		await page.keyboard.type('grp thoughts');

		const first = page.locator('.search-result').first();
		await expect.poll(() => first.locator('.result-snippet mark').allTextContents()).toEqual(['Gr', 'p', 'thoughts']);
		expect(await resultIds(page)).toEqual(['notes']);
		expect(await first.locator('.result-title').textContent()).toBe('notes.md:7');
		expect(await first.locator('.result-snippet').textContent()).toBe('- Group related thoughts');

		await page.keyboard.press('Enter');
		await expect.poll(() => isOpen(page)).toBe(false);
		await expect.poll(() => selected(page)).toEqual(['notes']);
		await expect.poll(() => shownBelowPanel(page, 'notes')).toBe(true);
		// The matched words are marked inside the rendered note.
		await expect.poll(() => highlighted(page)).toBe('Group related thoughts');
		expect(await page.evaluate(() => document.activeElement?.className)).toBe('viewport');
	});

	it('finds notes, file paths, links and group labels, best match first', async () => {
		const page = await harness.open();
		await openSearch(page);
		await page.keyboard.type('scroll zoom');
		await expect.poll(() => resultIds(page)).toEqual(['welcome']);

		await page.fill('.search-input', 'jsoncanvas');
		await expect.poll(() => resultIds(page)).toEqual(['link']);

		await page.fill('.search-input', 'ideas');
		// The group's label, then the "## Ideas" heading in notes.md, then weaker fuzzy matches.
		await expect.poll(async () => (await resultIds(page)).slice(0, 2)).toEqual(['group-ideas', 'notes']);

		await page.fill('.search-input', 'zzzz');
		await expect.poll(() => page.locator('.search-status').textContent()).toBe('No matches');
		expect(await resultIds(page)).toEqual([]);
	});

	it('arrow keys preview each result on the canvas; Escape puts the view and selection back', async () => {
		const page = await harness.open();
		const p = await pointIn(page, 'code');
		await page.mouse.click(p.x, p.y);
		await expect.poll(() => selected(page)).toEqual(['code']);
		const before = await worldTransform(page);

		await openSearch(page);
		await page.keyboard.type('ideas');
		await expect.poll(async () => (await resultIds(page)).slice(0, 2)).toEqual(['group-ideas', 'notes']);
		// The top result is previewed once typing pauses.
		await expect.poll(() => selected(page)).toEqual(['group-ideas']);

		await page.keyboard.press('ArrowDown');
		expect(await activeId(page)).toBe('notes');
		await expect.poll(() => selected(page)).toEqual(['notes']);
		await expect.poll(() => shownBelowPanel(page, 'notes')).toBe(true);
		expect(await worldTransform(page)).not.toBe(before);

		await page.keyboard.press('Escape');
		await expect.poll(() => isOpen(page)).toBe(false);
		await expect.poll(() => selected(page)).toEqual(['code']);
		await expect.poll(() => worldTransform(page)).toBe(before);
		expect(await highlighted(page)).toBeUndefined();
	});

	it('updates open results when the canvas changes on disk', async () => {
		const page = await harness.open();
		await openSearch(page);
		await page.keyboard.type('quokka');
		await expect.poll(() => page.locator('.search-status').textContent()).toBe('No matches');

		await page.evaluate(() => {
			const canvas = { nodes: [{ id: 'q', type: 'text', text: 'A quokka appears', x: 0, y: 0, width: 200, height: 100 }], edges: [] };
			window.postMessage({ type: 'load', canvas, issues: [], text: JSON.stringify(canvas) }, '*');
		});
		await expect.poll(() => resultIds(page)).toEqual(['q']);
	});

	it('clicking a result goes there; clicking the canvas closes the search and keeps the view', async () => {
		const page = await harness.open();
		await openSearch(page);
		await page.keyboard.type('snippet');
		await expect.poll(() => resultIds(page)).toContain('code');
		await page.locator('.search-result[data-id="code"]').first().click();
		await expect.poll(() => isOpen(page)).toBe(false);
		await expect.poll(() => selected(page)).toEqual(['code']);

		await openSearch(page);
		// The previous query is kept and selected, so typing replaces it.
		expect(await page.locator('.search-input').inputValue()).toBe('snippet');
		expect(await page.evaluate(() => (document.activeElement as HTMLInputElement).selectionEnd)).toBe('snippet'.length);
		await page.mouse.click(5, 5);
		await expect.poll(() => isOpen(page)).toBe(false);
	});

	it('shows note text in results as text, never as HTML', async () => {
		const page = await harness.open();
		await load(page, [textNode('x', '<img src=x onerror="window.__xss=1"> <b>bold</b> & more')]);
		await openSearch(page);
		await page.keyboard.type('bold');
		const result = page.locator('.search-result');
		await expect.poll(() => result.locator('mark').allTextContents()).toEqual(['bold']);
		expect(await resultIds(page)).toEqual(['x']);
		expect(await result.locator('img, b').count()).toBe(0);
		expect(await result.locator('.result-snippet').textContent()).toBe('<img src=x onerror="window.__xss=1"> <b>bold</b> & more');
		expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
	});

	it('marks a match inside Markdown formatting and in a code file', async () => {
		const page = await harness.open();
		await openSearch(page);
		// The source line is "- **Drag** nodes to move them"; the note shows "Drag nodes to move them".
		await page.keyboard.type('drag nodes move');
		await expect.poll(() => resultIds(page)).toEqual(['welcome']);
		await expect.poll(() => highlighted(page)).toBe('Drag nodes to move');

		await page.fill('.search-input', 'edgemidpoint');
		await expect.poll(() => resultIds(page)).toEqual(['code']);
		expect(await page.locator('.result-title').textContent()).toBe('snippet.ts:2');
		await expect.poll(() => highlighted(page)).toBe('edgeMidpoint');
	});

	it('still previews what was typed when a file finishes loading before the preview', async () => {
		const page = await harness.open();
		await openSearch(page);
		await page.fill('.search-input', 'drag nodes move');
		await expect.poll(() => highlighted(page)).toBe('Drag nodes to move');
		// Type and deliver a file inside the page, so the file always lands within the preview delay.
		await page.evaluate(async () => {
			const input = document.querySelector<HTMLInputElement>('.search-input')!;
			input.value = 'thoughts connecting';
			input.dispatchEvent(new Event('input'));
			await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
			window.postMessage({ type: 'file', file: { path: 'unrelated.md', exists: true, text: 'x' } }, '*');
		});
		await expect.poll(() => highlighted(page)).toBe('connecting your thoughts');
	});

	it('does not go to a match that typing has ruled out before its preview', async () => {
		const page = await harness.open();
		// No files: one finishing to load would refresh the results and hide a stale preview.
		await load(page, [textNode('a', 'snippet')]);
		await openSearch(page);
		const before = await worldTransform(page);
		await page.evaluate(async () => {
			const input = document.querySelector<HTMLInputElement>('.search-input')!;
			for (const query of ['snippet', 'zzzz']) {
				input.value = query;
				input.dispatchEvent(new Event('input'));
				await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
			}
			await new Promise((r) => setTimeout(r, 400));
		});
		expect(await page.locator('.search-status').textContent()).toBe('No matches');
		expect(await selected(page)).toEqual([]);
		expect(await worldTransform(page)).toBe(before);
	});

	it('finds text in a PDF, turns to its page and marks it there', async () => {
		const page = await harness.open();
		await load(page, [fileNode('manual', 'manual.pdf')]);
		await openSearch(page);
		await page.keyboard.type('zebracorn');
		await expect.poll(() => resultIds(page), { timeout: 30000 }).toEqual(['manual']);
		expect(await page.locator('.result-title').textContent()).toBe(`manual.pdf · p. ${PAGES - 3}`);
		await page.keyboard.press('Enter');
		await expect.poll(() => highlighted(page)).toBe('zebracorn');
		expect(await page.locator('.pdf-nav span').textContent()).toBe(`${PAGES - 3} / ${PAGES}`);
		await expect.poll(() => markVisible(page, '.pdf-page')).toBe(true);
	});

	it('keeps up when moving quickly between pages of a PDF', async () => {
		const page = await harness.open();
		const errors: string[] = [];
		page.on('pageerror', (e) => errors.push(e.message));
		await openSearch(page);
		await page.keyboard.type('sample document');
		await expect.poll(() => page.locator('.result-title').allTextContents()).toEqual(['paper.pdf · p. 1', 'paper.pdf · p. 2']);
		for (const key of ['ArrowDown', 'ArrowUp', 'ArrowDown']) {
			await page.keyboard.press(key);
		}
		await expect.poll(() => page.locator('.node[data-id="pdf"] .pdf-nav span').textContent()).toBe('2 / 2');
		await expect.poll(() => highlighted(page)).toMatch(/sample document/i);
		expect(errors).toEqual([]);
	});

	it('finds the text and title of an SVG image', async () => {
		const page = await harness.open();
		await load(page, [fileNode('topo', 'topology.svg')]);
		await openSearch(page);
		await page.keyboard.type('kafka broker');
		await expect.poll(() => page.locator('.result-snippet').allTextContents()).toEqual(['Kafka broker']);
		await page.fill('.search-input', 'network');
		await expect.poll(() => page.locator('.result-snippet').allTextContents()).toEqual(['Network topology']);
	});

	it('shows and marks every line when the words are on different lines', async () => {
		const page = await harness.open();
		await load(page, [textNode('n', '# Kafka\n\nSome text.\n\nThe consumer reads.')]);
		await openSearch(page);
		await page.keyboard.type('consumer kafka');
		await expect.poll(() => page.locator('.result-snippet').allTextContents()).toEqual(['# Kafka', 'The consumer reads.']);
		await expect.poll(() => highlighted(page)).toBe('Kafka|consumer');
	});

	it('scrolls a long note to the match', async () => {
		const page = await harness.open();
		const text = Array.from({ length: 80 }, (_, i) => (i === 70 ? 'the hidden quokka' : `line ${i}`)).join('\n\n');
		await load(page, [textNode('long', text, 300, 200)]);
		await openSearch(page);
		await page.keyboard.type('quokka');
		await expect.poll(() => highlighted(page)).toBe('quokka');
		expect(await markVisible(page, '.node[data-id="long"] .node-content')).toBe(true);
	});

	it('Escape does not restore the selection of nodes deleted meanwhile', async () => {
		const page = await harness.open();
		await load(page, [textNode('a', 'alpha'), textNode('b', 'beta', 200, 100, 400)]);
		const p = await pointIn(page, 'a');
		await page.mouse.click(p.x, p.y);
		await expect.poll(() => selected(page)).toEqual(['a']);
		await openSearch(page);
		await page.keyboard.type('beta');
		await expect.poll(() => selected(page)).toEqual(['b']);

		await load(page, [textNode('b', 'beta', 200, 100, 400)]);
		await page.keyboard.press('Escape');
		await expect.poll(() => isOpen(page)).toBe(false);
		await expect.poll(() => selected(page)).toEqual([]);
		// Nothing is selected, so there is nothing to delete or color.
		expect(await page.locator('[data-action="delete"]').isDisabled()).toBe(true);
	});

	it('Ctrl/⌘+F while writing a note saves the edit and opens the search', async () => {
		const page = await harness.open();
		const p = await pointIn(page, 'welcome');
		await page.mouse.dblclick(p.x, p.y);
		await page.locator('textarea.node-editor').waitFor();
		await page.keyboard.type(' platypus');
		await page.keyboard.press('Control+f');
		await expect.poll(() => isOpen(page)).toBe(true);
		expect(await page.locator('textarea.node-editor').count()).toBe(0);
		await page.keyboard.type('platypus');
		await expect.poll(() => resultIds(page)).toEqual(['welcome']);
	});
});

function textNode(id: string, text: string, width = 200, height = 100, x = 0): CanvasNode {
	return { id, type: 'text', text, x, y: 0, width, height };
}

const fileNode = (id: string, file: string): CanvasNode => ({ id, type: 'file', file, x: 0, y: 0, width: 300, height: 400 });

/** Replace the canvas, as when its file changes on disk. */
async function load(page: Page, nodes: CanvasNode[]): Promise<void> {
	await page.evaluate((nodes) => {
		const canvas = { nodes, edges: [] };
		window.postMessage({ type: 'load', canvas, issues: [], text: JSON.stringify(canvas) }, '*');
	}, nodes);
	await page.locator(`.node[data-id="${nodes[0].id}"]`).waitFor();
}

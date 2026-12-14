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
	'/test/fixtures/rotated.pdf': makePdf({ pages: 1, linesPerPage: 1, marker: { page: 1, word: 'zebracorn' }, rotate: 90 }),
	'/test/fixtures/broken.pdf': Buffer.from('not a PDF'),
	'/test/fixtures/topology.svg': Buffer.from(
		'<svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><title>Network topology</title><text x="10" y="40">Kafka <tspan>broker</tspan></text></svg>',
	),
});

const isOpen = (page: Page): Promise<boolean> => page.locator('.search').evaluate((el) => el.classList.contains('open'));
const resultIds = (page: Page): Promise<string[]> => page.locator('.search-result').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.id!));
const activeId = (page: Page): Promise<string | undefined> =>
	page.evaluate(() => document.querySelector<HTMLElement>('.search-result[aria-selected="true"]')?.dataset.id);
const selected = (page: Page): Promise<string[]> => page.locator('.node.selected').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.id!));
const worldTransform = (page: Page): Promise<string> => page.locator('.world').evaluate((el) => (el as HTMLElement).style.transform);
const status = (page: Page): Promise<string | null> => page.locator('.search-status').textContent();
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
		// Weaker fuzzy matches in the PDF follow once its text has been read.
		await expect.poll(async () => (await resultIds(page))[0]).toBe('link');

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

	it.each(['rotated.pdf', 'manual.pdf'])('puts the mark right over the text drawn in %s', async (file) => {
		const page = await harness.open();
		await load(page, [fileNode('pdf', file)]);
		await openSearch(page);
		await page.keyboard.type('zebracorn');
		await expect.poll(() => highlighted(page), { timeout: 30000 }).toBe('zebracorn');
		// The share of dark pixels in the marked box: text if it is in place, blank paper (or transparent, off the page) if not.
		const ink = await page.locator('.pdf-page canvas').evaluate((el) => {
			const canvas = el as HTMLCanvasElement;
			const mark = ([...CSS.highlights.get('canvas-search')!][0] as Range).getBoundingClientRect();
			const box = canvas.getBoundingClientRect();
			const k = canvas.width / box.width;
			const { data } = canvas.getContext('2d')!.getImageData((mark.x - box.x) * k, (mark.y - box.y) * k, mark.width * k, mark.height * k);
			return data.filter((v, i) => i % 4 === 0 && v < 128 && data[i + 3] === 255).length / (data.length / 4);
		});
		expect(ink).toBeGreaterThan(0.08);
	});

	it('finds a PDF that cannot be read by name, without staying busy', async () => {
		const page = await harness.open();
		await load(page, [fileNode('bad', 'broken.pdf'), textNode('a', 'broken too', 200, 100, 400)]);
		await openSearch(page);
		await page.keyboard.type('broken');
		await expect.poll(async () => (await resultIds(page)).sort()).toEqual(['a', 'bad']);
		await expect.poll(() => status(page)).toBe('2 matches');
	});

	it('reads an SVG again when it changes on disk', async () => {
		const page = await harness.open();
		await load(page, [fileNode('topo', 'topology.svg')]);
		await openSearch(page);
		await page.keyboard.type('kafka');
		await expect.poll(() => resultIds(page)).toEqual(['topo']);
		await page.evaluate(() => {
			const uri = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"><text>Pulsar</text></svg>');
			window.postMessage({ type: 'file', file: { path: 'topology.svg', exists: true, uri } }, '*');
		});
		await expect.poll(() => resultIds(page)).toEqual([]);
		await page.fill('.search-input', 'pulsar');
		await expect.poll(() => resultIds(page)).toEqual(['topo']);
	});

	it('gives line numbers for files but not for a section of one', async () => {
		const page = await harness.open();
		await load(page, [fileNode('whole', 'notes.md'), { ...fileNode('section', 'notes.md'), subpath: '#Later' } as CanvasNode]);
		await openSearch(page);
		await page.keyboard.type("'nothing 'here");
		await expect.poll(() => resultIds(page)).toEqual(['whole', 'section']);
		expect(await page.locator('.result-title').allTextContents()).toEqual([expect.stringMatching(/^notes\.md:\d+$/), 'notes.md']);
	});

	it('marks a matching file name, and cuts long lines to the part that matches', async () => {
		const page = await harness.open();
		await load(page, [fileNode('code', 'snippet.ts'), textNode('long', `${'x '.repeat(300)}quokka`, 200, 100, 400)]);
		await openSearch(page);
		await page.keyboard.type("^snip");
		await expect.poll(() => page.locator('.result-title mark').allTextContents()).toEqual(['snip']);
		await page.fill('.search-input', 'quokka');
		await expect.poll(() => page.locator('.result-snippet').textContent()).toBe(`…${'x '.repeat(15)}quokka`);
	});

	it('moves through results with Tab, Ctrl+N/P and Page keys, stopping at the ends', async () => {
		const page = await harness.open();
		await load(page, ideas(12));
		await openSearch(page);
		await page.keyboard.type('idea');
		await expect.poll(() => activeId(page)).toBe('n0');
		for (const [key, id] of [['Tab', 'n1'], ['Control+n', 'n2'], ['Control+p', 'n1'], ['Shift+Tab', 'n0'], ['ArrowUp', 'n0'], ['PageDown', 'n8'], ['PageDown', 'n11'], ['PageUp', 'n3']]) {
			await page.keyboard.press(key);
			expect([key, await activeId(page)]).toEqual([key, id]);
			// Screen readers follow the active result through the input.
			expect(await page.evaluate(() => document.getElementById(document.activeElement!.getAttribute('aria-activedescendant')!)?.dataset.id)).toBe(id);
		}
	});

	it('keeps the active result when the canvas changes and when the search is opened again', async () => {
		const page = await harness.open();
		await load(page, ideas(3));
		await openSearch(page);
		await page.keyboard.type('idea');
		await expect.poll(() => resultIds(page)).toEqual(['n0', 'n1', 'n2']);
		await page.keyboard.press('ArrowDown');
		await load(page, [textNode('new', 'idea', 200, 100, -400), ...ideas(3)]);
		await expect.poll(() => resultIds(page)).toEqual(['new', 'n0', 'n1', 'n2']);
		expect(await activeId(page)).toBe('n1');

		// VS Code sends the command for ⌘F even while the search is open.
		await page.evaluate(() => window.postMessage({ type: 'openSearch' }, '*'));
		await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLInputElement).selectionStart)).toBe(0);
		expect(await activeId(page)).toBe('n1');
	});

	it('lists the best 100 matches but counts them all', async () => {
		const page = await harness.open();
		await load(page, ideas(101));
		await openSearch(page);
		await page.keyboard.type('idea');
		await expect.poll(() => status(page)).toBe('101 matches');
		expect(await page.locator('.search-result').count()).toBe(100);
	});

	it('leaves Enter to an input method that is composing text', async () => {
		const page = await harness.open();
		await openSearch(page);
		await page.keyboard.type('snippet');
		await expect.poll(() => resultIds(page)).toContain('code');
		await page.locator('.search-input').evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })));
		expect(await isOpen(page)).toBe(true);
	});

	it('Escape selects an edge again that was selected before', async () => {
		const page = await harness.open();
		await page.locator('.edge-label').first().click();
		const selectedEdges = (): Promise<number> => page.locator('.edge.selected').count();
		await expect.poll(selectedEdges).toBe(1);
		await openSearch(page);
		await page.keyboard.type('snippet');
		await expect.poll(() => selected(page)).toEqual(['code']);
		expect(await selectedEdges()).toBe(0);
		await page.keyboard.press('Escape');
		await expect.poll(selectedEdges).toBe(1);
		expect(await selected(page)).toEqual([]);
	});

	it('does not mark a PDF match left before its page was drawn', async () => {
		const page = await harness.open();
		await openSearch(page);
		await page.keyboard.type('sample document');
		await expect.poll(() => highlighted(page)).toMatch(/sample document/i);
		await page.locator('.search-input').evaluate(async (el) => {
			for (const key of ['ArrowDown', 'Escape']) {
				el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
			}
			await new Promise((r) => setTimeout(r, 500));
		});
		await expect.poll(() => page.locator('.node[data-id="pdf"] .pdf-nav span').textContent()).toBe('2 / 2');
		expect(await highlighted(page)).toBeUndefined();
	});

	it('fits a tall note below the search bar; a click on the canvas clears the mark', async () => {
		const page = await harness.open();
		await load(page, [textNode('tall', 'quokka', 300, 1500)]);
		await openSearch(page);
		await page.keyboard.type('quokka');
		await expect.poll(() => highlighted(page)).toBe('quokka');
		await expect.poll(() => shownBelowPanel(page, 'tall')).toBe(true);
		await page.keyboard.press('Enter');
		await expect.poll(() => isOpen(page)).toBe(false);
		expect(await highlighted(page)).toBe('quokka');
		await page.mouse.click(5, 5);
		await expect.poll(() => highlighted(page)).toBeUndefined();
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

const ideas = (n: number): CanvasNode[] => Array.from({ length: n }, (_, i) => textNode(`n${i}`, 'idea', 200, 100, i * 250));

const fileNode = (id: string, file: string): CanvasNode => ({ id, type: 'file', file, x: 0, y: 0, width: 300, height: 400 });

/** Replace the canvas, as when its file changes on disk. */
async function load(page: Page, nodes: CanvasNode[]): Promise<void> {
	await page.evaluate((nodes) => {
		const canvas = { nodes, edges: [] };
		window.postMessage({ type: 'load', canvas, issues: [], text: JSON.stringify(canvas) }, '*');
	}, nodes);
	await page.locator(`.node[data-id="${nodes[0].id}"]`).waitFor();
}

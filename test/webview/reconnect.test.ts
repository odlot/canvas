import type { Page } from 'playwright';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Canvas, CanvasEdge } from '../../src/shared/types';
import { pointIn, posted, useHarness } from './harness';

// Edges can be rearranged: either end can be dragged to another node or side.
// In the fixture, e1 runs from welcome (right) to notes (left), and e3 from
// notes to image without explicit sides.

const harness = useHarness();
let page: Page;

beforeEach(async () => {
	page = await harness.open();
});

type P = { x: number; y: number };

const edits = async (): Promise<Canvas[]> => (await posted(page)).filter((m) => m.type === 'edit').map((m) => m.canvas as Canvas);
const lastEdge = async (id: string): Promise<CanvasEdge | undefined> => (await edits()).at(-1)?.edges.find((e) => e.id === id);
const targets = (): Promise<(string | undefined)[]> =>
	page.locator('.node.connect-target').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.id));
const frames = (): Promise<unknown> => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

/** Screen point at fraction `t` along an edge's line. */
const onEdge = (id: string, t: number): Promise<P> =>
	page.locator(`.edge[data-id="${id}"] .edge-hit`).evaluate((el, at) => {
		const path = el as unknown as SVGPathElement;
		const p = path.getPointAtLength(path.getTotalLength() * at).matrixTransform(path.getScreenCTM()!);
		return { x: p.x, y: p.y };
	}, t);

/** Press at `from` and drag to `to`, without releasing. */
async function drag(from: P, to: P): Promise<void> {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(to.x, to.y, { steps: 5 });
	await frames();
}

/** Selects an edge by clicking its line and returns the center of one of its grips. */
async function grip(id: string, tip: 'from' | 'to'): Promise<P> {
	const p = await onEdge(id, 0.2);
	await page.mouse.click(p.x, p.y);
	const el = page.locator(`.edge-grip[data-tip="${tip}"]`);
	await el.waitFor({ state: 'visible' });
	const box = (await el.boundingBox())!;
	return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

describe('reconnecting edges', () => {
	it('moves the head to another node by its grip, keeping everything else', async () => {
		await drag(await grip('e1', 'to'), await pointIn(page, 'code', 1, 0.5));
		expect(await targets()).toEqual(['code']);
		expect(await edits()).toEqual([]);
		await page.mouse.up();

		expect(await lastEdge('e1')).toEqual({ id: 'e1', fromNode: 'welcome', fromSide: 'right', toNode: 'code', toSide: 'right', label: 'read more' });
		expect(await edits()).toHaveLength(1);
		expect(await targets()).toEqual([]);
	});

	it('moves the tail to another node by its grip', async () => {
		await drag(await grip('e1', 'from'), await pointIn(page, 'link', 0.5, 0));
		await page.mouse.up();
		expect(await lastEdge('e1')).toMatchObject({ fromNode: 'link', fromSide: 'top', toNode: 'notes', toSide: 'left' });
	});

	it('moves an end to another side of the same node, dropped just outside its border', async () => {
		const p = await pointIn(page, 'notes', 0.5, 0);
		await drag(await grip('e1', 'to'), { x: p.x, y: p.y - 5 });
		await page.mouse.up();
		expect(await lastEdge('e1')).toMatchObject({ toNode: 'notes', toSide: 'top' });
	});

	it('moves the nearer end when the line itself is dragged, without selecting first', async () => {
		await drag(await onEdge('e3', 0.7), await pointIn(page, 'pdf', 0.5, 0));
		await page.mouse.up();
		// The untouched end keeps choosing its side automatically.
		expect(await lastEdge('e3')).toEqual({ id: 'e3', fromNode: 'notes', toNode: 'pdf', toSide: 'top', fromEnd: 'arrow', toEnd: 'arrow' });
	});

	it('changes nothing when dropped on empty canvas', async () => {
		const nodes = await page.locator('.node').count();
		await drag(await grip('e1', 'to'), { x: 20, y: 20 });
		await page.mouse.up();
		expect(await edits()).toEqual([]);
		expect(await page.locator('.node').count()).toBe(nodes);
	});

	it('changes nothing when dropped on the node at the other end, even inside a group', async () => {
		await drag(await grip('e1', 'to'), await pointIn(page, 'welcome'));
		expect(await targets()).toEqual([]);
		await page.mouse.up();
		expect(await edits()).toEqual([]);
	});

	it('changes nothing when dropped back where it was', async () => {
		const p = await grip('e3', 'to');
		await drag(p, { x: p.x + 5, y: p.y });
		await page.mouse.up();
		expect(await edits()).toEqual([]);
	});

	it('cancels with Escape', async () => {
		await drag(await grip('e1', 'to'), await pointIn(page, 'code'));
		expect(await targets()).toEqual(['code']);
		await page.keyboard.press('Escape');
		expect(await targets()).toEqual([]);
		await page.mouse.up();
		expect(await edits()).toEqual([]);
		expect(await page.locator('.edge.selected').count()).toBe(1);
	});

	it('shows grips only while a single edge is selected', async () => {
		const visible = (): Promise<number> => page.locator('.edge-grip:visible').count();
		expect(await visible()).toBe(0);
		await grip('e1', 'to');
		expect(await visible()).toBe(2);
		const p = await onEdge('e3', 0.5);
		await page.keyboard.down('Shift');
		await page.mouse.click(p.x, p.y);
		await page.keyboard.up('Shift');
		expect(await page.locator('.edge.selected').count()).toBe(2);
		expect(await visible()).toBe(0);
	});

	it('still edits the label when the line is double-clicked', async () => {
		const p = await onEdge('e3', 0.5);
		await page.mouse.dblclick(p.x, p.y);
		await expect.poll(() => page.locator('input.edge-label-editor').count()).toBe(1);
	});
});

describe('connecting nodes', () => {
	it('keeps the drop target highlighted while dragging from a handle', async () => {
		const box = (await page.locator('.node[data-id="link"] > .handle[data-side="left"]').boundingBox())!;
		await drag({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, await pointIn(page, 'code'));
		expect(await targets()).toEqual(['code']);
		await page.mouse.up();
		expect(await targets()).toEqual([]);
		expect((await edits()).at(-1)!.edges.at(-1)).toEqual({ id: expect.any(String), fromNode: 'link', toNode: 'code' });
	});

	it('fixes the side when dropped on a side handle', async () => {
		const box = (await page.locator('.node[data-id="link"] > .handle[data-side="left"]').boundingBox())!;
		await drag({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, await pointIn(page, 'code', 0.5, 1));
		await page.mouse.up();
		expect((await edits()).at(-1)!.edges.at(-1)).toEqual({ id: expect.any(String), fromNode: 'link', toNode: 'code', toSide: 'bottom' });
	});

	it('does nothing when dropped back on the node it started from, even inside a group', async () => {
		const box = (await page.locator('.node[data-id="link"] > .handle[data-side="left"]').boundingBox())!;
		const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		await drag(from, { x: from.x + 80, y: from.y });
		expect(await targets()).toEqual([]);
		await page.mouse.up();
		expect(await edits()).toEqual([]);
	});

	it('leaves the sides automatic when dropped on empty canvas, creating a note', async () => {
		const box = (await page.locator('.node[data-id="pdf"] > .handle[data-side="right"]').boundingBox())!;
		const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		await drag(from, { x: from.x + 60, y: from.y });
		await page.mouse.up();
		const c = (await edits()).at(-1)!;
		expect(c.edges.at(-1)).toEqual({ id: expect.any(String), fromNode: 'pdf', toNode: c.nodes.at(-1)!.id });
	});
});

describe('automatic routing', () => {
	/** Whether e3's arrowhead currently points at the given spot of a node. */
	const endsOn = async (node: string, fx: number, fy: number): Promise<boolean> => {
		const tip = await page
			.locator('.edge[data-id="e3"] .edge-arrow')
			.first()
			.evaluate((el) => {
				const polygon = el as unknown as SVGPolygonElement;
				const p = polygon.points.getItem(0).matrixTransform(polygon.getScreenCTM()!);
				return { x: p.x, y: p.y };
			});
		const p = await pointIn(page, node, fx, fy);
		return Math.hypot(tip.x - p.x, tip.y - p.y) < 4;
	};
	const button = () => page.locator('[data-action="route"]');

	/** Drags `image` from the right of `notes` to well above it. */
	async function moveImageAboveNotes(): Promise<void> {
		const image = await pointIn(page, 'image');
		const notes = await pointIn(page, 'notes', 0.5, 0);
		await drag(image, { x: notes.x, y: notes.y - 160 });
		await page.mouse.up();
		await frames();
	}

	it('switches sides when a node moves', async () => {
		expect(await endsOn('image', 0, 0.5)).toBe(true);
		await moveImageAboveNotes();
		expect(await endsOn('image', 0.5, 1)).toBe(true);
	});

	it('lets a fixed side give way while the line would run through the node, and restores it afterwards', async () => {
		await drag(await grip('e3', 'to'), await pointIn(page, 'image', 0.5, 0));
		await page.mouse.up();
		await frames();
		expect(await endsOn('image', 0.5, 0)).toBe(true);
		const home = await pointIn(page, 'image', 0.5, 0.9);

		await moveImageAboveNotes();
		expect(await endsOn('image', 0.5, 1)).toBe(true);
		expect(await lastEdge('e3')).toMatchObject({ toSide: 'top' });

		await drag(await pointIn(page, 'image', 0.5, 0.9), home);
		await page.mouse.up();
		await frames();
		expect(await endsOn('image', 0.5, 0)).toBe(true);
	});

	it('frees a fixed end dropped on the body of its node', async () => {
		await drag(await grip('e1', 'to'), await pointIn(page, 'notes'));
		await page.mouse.up();
		expect(await lastEdge('e1')).toEqual({ id: 'e1', fromNode: 'welcome', fromSide: 'right', toNode: 'notes', label: 'read more' });
	});

	it('frees a selected edge with the toolbar button', async () => {
		expect(await button().isDisabled()).toBe(true);
		await grip('e1', 'to');
		await button().click();
		expect(await lastEdge('e1')).toEqual({ id: 'e1', fromNode: 'welcome', toNode: 'notes', label: 'read more' });
		expect(await lastEdge('e2')).toMatchObject({ fromSide: 'bottom', toSide: 'top' });
		expect(await button().isDisabled()).toBe(true);
	});

	it('frees every edge of the selected nodes with the toolbar button', async () => {
		const p = await pointIn(page, 'welcome');
		await page.mouse.click(p.x, p.y);
		await button().click();
		for (const id of ['e1', 'e2']) {
			const e = (await lastEdge(id))!;
			expect([e.fromSide, e.toSide]).toEqual([undefined, undefined]);
		}
	});
});

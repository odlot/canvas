import type { Page } from 'playwright';
import { beforeEach, describe, expect, it } from 'vitest';
import { pointIn as pointInPage, posted, useHarness } from './harness';

// Selecting several nodes (modifier+click, Shift+drag box) and moving them together.

interface Point {
	x: number;
	y: number;
}

const harness = useHarness();
let page: Page;

beforeEach(async () => {
	page = await harness.open();
});

const pointIn = (id: string, fx?: number, fy?: number): Promise<Point> => pointInPage(page, id, fx, fy);

const selected = (): Promise<string[]> =>
	page.locator('.node.selected').evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.id!).sort());

async function drag(from: Point, to: Point): Promise<void> {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(to.x, to.y, { steps: 5 });
	await page.mouse.up();
}

async function withKey(key: string, action: () => Promise<void>): Promise<void> {
	await page.keyboard.down(key);
	await action();
	await page.keyboard.up(key);
}

/** Positions from the sample canvas, to compare against the committed edit. */
const ORIGINAL: Record<string, Point> = {
	'group-ideas': { x: -460, y: -300 },
	welcome: { x: -420, y: -240 },
	notes: { x: 60, y: -240 },
	code: { x: -420, y: 80 },
	image: { x: 560, y: -240 },
	pdf: { x: 560, y: 20 },
	link: { x: 100, y: 120 },
};

/** The canvas of the only edit posted so far. */
async function edited(): Promise<{ nodes: (Point & { id: string })[]; edges: { id: string; fromNode: string; toNode: string }[] }> {
	const edits = (await posted(page)).filter((m) => m.type === 'edit');
	expect(edits).toHaveLength(1);
	return edits[0].canvas as Awaited<ReturnType<typeof edited>>;
}

/** How far each moved node went in the only edit posted so far. */
async function movedBy(): Promise<Record<string, Point>> {
	const { nodes } = await edited();
	const deltas = nodes.map((n) => [n.id, { x: n.x - ORIGINAL[n.id].x, y: n.y - ORIGINAL[n.id].y }] as const);
	return Object.fromEntries(deltas.filter(([, d]) => d.x || d.y));
}

async function expectMovedTogether(ids: string[]): Promise<void> {
	const moved = await movedBy();
	expect(Object.keys(moved).sort()).toEqual(ids);
	for (const id of ids) {
		expect(moved[id]).toEqual(moved[ids[0]]);
	}
}

/** Selects nodes by clicking near their top, with Shift for all but the first. */
async function select(...ids: string[]): Promise<void> {
	for (const [i, id] of ids.entries()) {
		const p = await pointIn(id, 0.5, 0.2);
		const click = (): Promise<void> => page.mouse.click(p.x, p.y);
		await (i ? withKey('Shift', click) : click());
	}
	await expect.poll(selected).toEqual([...ids].sort());
}

describe('selecting and moving multiple nodes', () => {
	for (const key of ['Shift', 'Meta', 'Control']) {
		it(`${key}+click adds a note, and dragging one moves both`, async () => {
			const a = await pointIn('welcome', 0.5, 0.2);
			const b = await pointIn('notes', 0.5, 0.3);
			await page.mouse.click(a.x, a.y);
			await withKey(key, () => page.mouse.click(b.x, b.y));
			await expect.poll(selected).toEqual(['notes', 'welcome']);

			await drag(a, { x: a.x + 50, y: a.y + 30 });

			await expectMovedTogether(['notes', 'welcome']);
			expect(await selected()).toEqual(['notes', 'welcome']);
		});
	}

	it('Shift+click does not select text, so copying copies the nodes', async () => {
		const a = await pointIn('welcome', 0.5, 0.2);
		const b = await pointIn('notes', 0.5, 0.3);
		await page.mouse.click(a.x, a.y);
		await withKey('Shift', () => page.mouse.click(b.x, b.y));
		await expect.poll(selected).toEqual(['notes', 'welcome']);

		expect(await page.evaluate(() => getSelection()!.toString())).toBe('');
		const copied = await page.evaluate(() => {
			const e = new ClipboardEvent('copy', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
			document.activeElement!.dispatchEvent(e);
			return e.clipboardData!.getData('text/plain');
		});
		expect((JSON.parse(copied || '{"nodes":[]}') as { nodes: { id: string }[] }).nodes.map((n) => n.id).sort()).toEqual(['notes', 'welcome']);
	});

	it('moves the notes when the drag starts on selected text', async () => {
		const a = await pointIn('welcome', 0.5, 0.2);
		const b = await pointIn('notes', 0.5, 0.3);
		await page.mouse.click(a.x, a.y);
		await withKey('Shift', () => page.mouse.click(b.x, b.y));
		await page.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('.node[data-id="welcome"] .markdown')!));

		await page.mouse.move(a.x, a.y);
		await page.mouse.down();
		// On macOS, Chromium only starts a native text drag after the button was held for a moment.
		await page.waitForTimeout(250);
		await page.mouse.move(a.x + 50, a.y + 30, { steps: 5 });
		await page.mouse.up();

		await expectMovedTogether(['notes', 'welcome']);
	});

	it('Shift+drag inside a group box-selects its notes, which then move without the group', async () => {
		const from = await pointIn('group-ideas', 0.01, 0.03);
		const to = await pointIn('notes', 0.5, 0.5);
		await withKey('Shift', () => drag(from, to));
		await expect.poll(selected).toEqual(['notes', 'welcome']);
		expect((await posted(page)).filter((m) => m.type === 'edit')).toEqual([]);

		const p = await pointIn('welcome', 0.5, 0.2);
		await drag(p, { x: p.x + 50, y: p.y + 30 });

		await expectMovedTogether(['notes', 'welcome']);
	});

	it('a box that only touches a group leaves the group unselected', async () => {
		const from = await pointIn('image', 0.5, -0.15);
		const to = await pointIn('notes', 0.8, 0.5);
		await withKey('Shift', () => drag(from, to));
		await expect.poll(selected).toEqual(['image', 'notes']);
	});

	it('a box around a whole group selects the group too', async () => {
		const from = await pointIn('group-ideas', -0.02, -0.08);
		const to = await pointIn('group-ideas', 1.02, 1.02);
		await withKey('Shift', () => drag(from, to));
		await expect.poll(selected).toEqual(expect.arrayContaining(['code', 'group-ideas', 'link', 'notes', 'welcome']));
	});

	it('Shift+click on the body of a group toggles the group', async () => {
		const note = await pointIn('image');
		const body = await pointIn('group-ideas', 0.9, 0.9);
		await page.mouse.click(note.x, note.y);
		await withKey('Shift', () => page.mouse.click(body.x, body.y));
		await expect.poll(selected).toEqual(['group-ideas', 'image']);
		await withKey('Shift', () => page.mouse.click(body.x, body.y));
		await expect.poll(selected).toEqual(['image']);
	});

	it('Shift+drag on the label of a group still moves the group', async () => {
		const box = (await page.locator('.node[data-id="group-ideas"] .node-label').boundingBox())!;
		const p = { x: box.x + 10, y: box.y + box.height / 2 };
		await withKey('Shift', () => drag(p, { x: p.x + 50, y: p.y + 30 }));
		await expectMovedTogether(['code', 'group-ideas', 'link', 'notes', 'welcome']);
	});
});

describe('changing a selection of multiple nodes', () => {
	it('a plain click on one of the selected notes selects only that note', async () => {
		await select('welcome', 'notes', 'image');
		const p = await pointIn('notes', 0.5, 0.2);
		await page.mouse.click(p.x, p.y);
		await expect.poll(selected).toEqual(['notes']);
	});

	it('Shift+click on a selected note removes it, and it stays behind when the rest moves', async () => {
		await select('welcome', 'notes', 'image');
		const p = await pointIn('notes', 0.5, 0.2);
		await withKey('Shift', () => page.mouse.click(p.x, p.y));
		await expect.poll(selected).toEqual(['image', 'welcome']);

		const a = await pointIn('welcome', 0.5, 0.2);
		await drag(a, { x: a.x + 50, y: a.y + 30 });
		await expectMovedTogether(['image', 'welcome']);
	});

	it('dragging an unselected note moves only that note', async () => {
		await select('welcome', 'notes');
		const p = await pointIn('image');
		await drag(p, { x: p.x + 50, y: p.y + 30 });
		await expectMovedTogether(['image']);
		expect(await selected()).toEqual(['image']);
	});

	it('a click on empty canvas clears the selection', async () => {
		await select('welcome', 'notes');
		await page.mouse.click(20, 20);
		await expect.poll(selected).toEqual([]);
	});

	it('a box adds to the existing selection', async () => {
		await select('welcome');
		await withKey('Shift', async () => drag(await pointIn('image', 1.1, -0.1), await pointIn('pdf')));
		await expect.poll(selected).toEqual(['image', 'pdf', 'welcome']);
	});

	it('a box drawn from bottom right to top left selects the same notes', async () => {
		await withKey('Shift', async () => drag(await pointIn('pdf', 1.1, 0.5), await pointIn('image', 0.5, -0.1)));
		await expect.poll(selected).toEqual(['image', 'pdf']);
	});

	it('shrinking a box deselects the notes it no longer touches', async () => {
		const from = await pointIn('image', 1.1, -0.1);
		const far = await pointIn('pdf');
		const near = await pointIn('image');
		await page.keyboard.down('Shift');
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		await page.mouse.move(far.x, far.y, { steps: 5 });
		await expect.poll(selected).toEqual(['image', 'pdf']);
		await page.mouse.move(near.x, near.y, { steps: 5 });
		await expect.poll(selected).toEqual(['image']);
		await page.mouse.up();
		await page.keyboard.up('Shift');
	});
});

describe('moving a selection of multiple nodes', () => {
	it('moves a note once when it is selected together with its group', async () => {
		const body = await pointIn('group-ideas', 0.9, 0.9);
		await page.mouse.click(body.x, body.y);
		const note = await pointIn('welcome', 0.5, 0.2);
		await withKey('Shift', () => page.mouse.click(note.x, note.y));
		await expect.poll(selected).toEqual(['group-ideas', 'welcome']);

		await drag(note, { x: note.x + 50, y: note.y + 30 });
		await expectMovedTogether(['code', 'group-ideas', 'link', 'notes', 'welcome']);
	});

	for (const [name, key] of [['in', '+'], ['out', '-']]) {
		it(`box-selects and follows the mouse when zoomed ${name}`, async () => {
			const scale = (): Promise<number> =>
				page.locator('.world').evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);
			const before = await scale();
			await page.mouse.click(20, 20);
			await page.keyboard.press(key);
			await expect.poll(scale).not.toBeCloseTo(before, 3);
			const zoom = await scale();

			await withKey('Shift', async () => drag(await pointIn('image', 0.5, -0.1), await pointIn('pdf', 0.4, 0.2)));
			await expect.poll(selected).toEqual(['image', 'pdf']);
			const p = await pointIn('image');
			await drag(p, { x: p.x + 60, y: p.y + 30 });

			await expectMovedTogether(['image', 'pdf']);
			const { image } = await movedBy();
			expect(Math.abs(image.x - 60 / zoom)).toBeLessThanOrEqual(1);
			expect(Math.abs(image.y - 30 / zoom)).toBeLessThanOrEqual(1);
		});
	}

	it('a cancelled drag puts every note back and posts no edit', async () => {
		await select('welcome', 'notes');
		const boxes = async () => [await pointIn('welcome'), await pointIn('notes')];
		const before = await boxes();
		const p = await pointIn('welcome', 0.5, 0.2);
		await page.mouse.move(p.x, p.y);
		await page.mouse.down();
		await page.mouse.move(p.x + 50, p.y + 30, { steps: 5 });
		await expect.poll(boxes).not.toEqual(before);

		await page.locator('.viewport').dispatchEvent('pointercancel');
		await expect.poll(boxes).toEqual(before);
		await page.mouse.up();

		expect(await boxes()).toEqual(before);
		expect(await selected()).toEqual(['notes', 'welcome']);
		expect((await posted(page)).filter((m) => m.type === 'edit')).toEqual([]);
	});
});

describe('keyboard with multiple nodes selected', () => {
	for (const [key, dx, dy] of [['ArrowRight', 10, 0], ['ArrowUp', 0, -10], ['Shift+ArrowLeft', -1, 0], ['Shift+ArrowDown', 0, 1]] as const) {
		it(`${key} nudges all selected notes`, async () => {
			await select('welcome', 'notes');
			await page.keyboard.press(key);
			expect(await movedBy()).toEqual({ welcome: { x: dx, y: dy }, notes: { x: dx, y: dy } });
		});
	}

	for (const mod of ['Meta', 'Control']) {
		it(`${mod}+A selects every node, and Escape clears the selection`, async () => {
			await page.mouse.click(20, 20);
			await page.keyboard.press(`${mod}+a`);
			await expect.poll(selected).toEqual(Object.keys(ORIGINAL).sort());
			await page.keyboard.press('Escape');
			await expect.poll(selected).toEqual([]);
		});
	}

	for (const key of ['Delete', 'Backspace']) {
		it(`${key} removes all selected notes and their edges`, async () => {
			await select('welcome', 'image');
			await page.keyboard.press(key);
			const { nodes, edges } = await edited();
			expect(nodes.map((n) => n.id).sort()).toEqual(['code', 'group-ideas', 'link', 'notes', 'pdf']);
			expect(edges).toEqual([]);
			expect(await selected()).toEqual([]);
		});
	}

	it('Ctrl+D duplicates all selected notes with the edge between them, and selects the copies', async () => {
		await select('welcome', 'notes');
		await page.keyboard.press('Control+d');
		const { nodes, edges } = await edited();
		const copies = nodes.map((n) => n.id).filter((id) => !(id in ORIGINAL));
		expect(copies).toHaveLength(2);
		expect(nodes).toHaveLength(Object.keys(ORIGINAL).length + 2);
		const added = edges.filter((e) => !['e1', 'e2', 'e3'].includes(e.id));
		expect(added).toHaveLength(1);
		expect([added[0].fromNode, added[0].toNode].sort()).toEqual([...copies].sort());
		await expect.poll(selected).toEqual([...copies].sort());
	});
});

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

/** How far each moved node went in the only edit posted so far. */
async function movedBy(): Promise<Record<string, Point>> {
	const edits = (await posted(page)).filter((m) => m.type === 'edit');
	expect(edits).toHaveLength(1);
	const { nodes } = edits[0].canvas as { nodes: (Point & { id: string })[] };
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

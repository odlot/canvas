import type { Page } from 'playwright';
import { beforeEach, describe, expect, it } from 'vitest';
import { pointIn as pointInPage, useHarness } from './harness';

// A plain mouse wheel never pans the canvas; it only scrolls selected node
// content. Ctrl/Cmd+wheel zooms.

const harness = useHarness();
let page: Page;

beforeEach(async () => {
	page = await harness.open();
});

const pointIn = (id: string, fx?: number, fy?: number): ReturnType<typeof pointInPage> => pointInPage(page, id, fx, fy);
const worldTransform = (): Promise<string> => page.locator('.world').evaluate((el) => (el as HTMLElement).style.transform);
const contentOf = (id: string) => page.locator(`.node[data-id="${id}"] .node-content`);
const scrollTop = (id: string): Promise<number> => contentOf(id).evaluate((el) => el.scrollTop);

async function select(id: string): Promise<{ x: number; y: number }> {
	const p = await pointIn(id);
	await page.mouse.click(p.x, p.y);
	await expect.poll(() => page.locator(`.node[data-id="${id}"].selected`).count()).toBe(1);
	return p;
}

/** Selects a note and pads its content so that it overflows and can scroll. */
async function selectTall(id: string): Promise<{ x: number; y: number }> {
	const p = await select(id);
	await contentOf(id).evaluate((el) => {
		const pad = document.createElement('div');
		pad.style.height = '2000px';
		el.append(pad);
	});
	expect(await contentOf(id).evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
	return p;
}

async function wheel(p: { x: number; y: number }, deltaY: number, deltaX = 0): Promise<void> {
	await page.mouse.move(p.x, p.y);
	await page.mouse.wheel(deltaX, deltaY);
	// Let the wheel event and the scheduled render land.
	await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

describe('mouse wheel', () => {
	it('does not pan the canvas over empty space', async () => {
		const p = { x: 20, y: 20 };
		// Empty canvas: the wheel reaches the viewport itself, not a node or the toolbar.
		expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.classList.contains('viewport'), p)).toBe(true);
		const before = await worldTransform();

		await wheel(p, 200);
		await wheel(p, -200);
		await wheel(p, 0, 200);

		expect(await worldTransform()).toBe(before);
	});

	it('neither pans the canvas nor scrolls the content over an unselected node', async () => {
		const p = await pointIn('welcome');
		await page.mouse.click(20, 20);
		await contentOf('welcome').evaluate((el) => {
			const pad = document.createElement('div');
			pad.style.height = '2000px';
			el.append(pad);
		});
		const before = await worldTransform();

		await wheel(p, 200);

		expect(await worldTransform()).toBe(before);
		expect(await scrollTop('welcome')).toBe(0);
	});

	it('scrolls the content of a selected node without panning the canvas', async () => {
		const p = await selectTall('welcome');
		const before = await worldTransform();

		await wheel(p, 100);

		expect(await scrollTop('welcome')).toBeGreaterThan(0);
		expect(await worldTransform()).toBe(before);
	});

	it('does not pan the canvas once the selected content has reached its end', async () => {
		const p = await selectTall('welcome');
		const before = await worldTransform();

		// Scroll far past the end, then keep going; then back past the top.
		for (let i = 0; i < 5; i++) {
			await wheel(p, 2000);
		}
		await expect.poll(() => contentOf('welcome').evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1)).toBe(true);
		await wheel(p, 500);
		expect(await worldTransform()).toBe(before);

		for (let i = 0; i < 5; i++) {
			await wheel(p, -2000);
		}
		await expect.poll(() => scrollTop('welcome')).toBe(0);
		await wheel(p, -500);
		expect(await worldTransform()).toBe(before);
	});

	it('does not pan the canvas over a selected node whose content fits', async () => {
		const p = await select('link');
		const before = await worldTransform();
		await wheel(p, 300);
		expect(await worldTransform()).toBe(before);
	});

	it('does not pan the canvas over the body of a selected group', async () => {
		const p = await pointIn('group-ideas', 0.9, 0.9);
		await page.mouse.click(p.x, p.y);
		await expect.poll(() => page.locator('.node[data-id="group-ideas"].selected').count()).toBe(1);
		const before = await worldTransform();

		await wheel(p, 200);

		expect(await worldTransform()).toBe(before);
	});

	it('still zooms with Ctrl+wheel over selected content', async () => {
		const p = await select('welcome');
		const before = await worldTransform();
		await page.keyboard.down('Control');
		await wheel(p, 100);
		await page.keyboard.up('Control');
		expect(await worldTransform()).not.toBe(before);
		expect(await scrollTop('welcome')).toBe(0);
	});
});

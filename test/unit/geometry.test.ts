import { describe, expect, it } from 'vitest';
import {
	arrowHead,
	bezierPoint,
	boundingBox,
	containsRect,
	edgeGeometry,
	fitViewport,
	intersects,
	MAX_ZOOM,
	MIN_ZOOM,
	nearestSide,
	nodeAt,
	rectFromPoints,
	screenToWorld,
	sideAnchor,
	sideAt,
	snap,
	worldToScreen,
	zoomAt,
} from '../../src/shared/geometry';
import type { CanvasNode } from '../../src/shared/types';

const r = { x: 0, y: 0, width: 100, height: 50 };

describe('anchors and sides', () => {
	it('places anchors at side midpoints', () => {
		expect(sideAnchor(r, 'top')).toEqual({ x: 50, y: 0 });
		expect(sideAnchor(r, 'right')).toEqual({ x: 100, y: 25 });
		expect(sideAnchor(r, 'bottom')).toEqual({ x: 50, y: 50 });
		expect(sideAnchor(r, 'left')).toEqual({ x: 0, y: 25 });
	});

	it('finds the nearest side to a point', () => {
		expect(nearestSide(r, { x: 50, y: -100 })).toBe('top');
		expect(nearestSide(r, { x: 300, y: 30 })).toBe('right');
		expect(nearestSide(r, { x: 40, y: 60 })).toBe('bottom');
		expect(nearestSide(r, { x: -10, y: 25 })).toBe('left');
	});

	it('finds a side only close to its anchor', () => {
		const big = { x: 0, y: 0, width: 400, height: 200 };
		expect(sideAt(big, { x: 205, y: -5 }, 14)).toBe('top');
		expect(sideAt(big, { x: 395, y: 100 }, 14)).toBe('right');
		expect(sideAt(big, { x: 200, y: 30 }, 14)).toBeUndefined();
		// Zoomed far out the radius is huge in world units; the middle must stay free.
		expect(sideAt(big, { x: 200, y: 100 }, 140)).toBeUndefined();
	});
});

describe('edge routing', () => {
	const rect = (x: number, y: number, width = 160, height = 80) => ({ x, y, width, height });
	const sides = (...args: Parameters<typeof edgeGeometry>): string => {
		const g = edgeGeometry(...args);
		return `${g.fromSide}-${g.toSide}`;
	};
	const samples = (g: ReturnType<typeof edgeGeometry>) => Array.from({ length: 49 }, (_, i) => bezierPoint(g, (i + 1) / 50));

	it('connects the sides that face each other', () => {
		expect(sides(rect(0, 0), rect(500, 0))).toBe('right-left');
		expect(sides(rect(500, 0), rect(0, 0))).toBe('left-right');
		expect(sides(rect(0, 0), rect(0, 500))).toBe('bottom-top');
		expect(sides(rect(0, 500), rect(0, 0))).toBe('top-bottom');
	});

	it('connects stacked wide nodes vertically even when they are offset', () => {
		expect(sides(rect(0, 0, 400, 50), rect(250, 150, 400, 50))).toBe('bottom-top');
	});

	it('picks an automatic side that suits the fixed one', () => {
		// Entering p2 from the left would cut through the corner of p1.
		expect(sides(rect(0, 0), rect(300, 40), 'top')).toBe('top-top');
	});

	it('keeps two fixed sides while the line stays clear of both nodes', () => {
		expect(sides(rect(0, 0), rect(300, 0), 'top', 'top')).toBe('top-top');
	});

	it('gives up fixed sides when the line would run through a node', () => {
		expect(sides(rect(0, 0), rect(300, 0), 'left')).toBe('right-left');
		expect(sides(rect(0, 0), rect(300, 0), undefined, 'right')).toBe('right-left');
		expect(sides(rect(300, 0), rect(0, 0), 'right', 'left')).toBe('left-right');
	});

	it('connects a group and a node inside it without leaving the group', () => {
		const group = rect(0, 0, 500, 300);
		const child = rect(280, 100);
		for (const g of [edgeGeometry(group, child), edgeGeometry(child, group)]) {
			expect([g.fromSide, g.toSide]).toEqual(['right', 'right']);
			for (const p of samples(g)) {
				expect(p.x).toBeGreaterThanOrEqual(440);
				expect(p.x).toBeLessThanOrEqual(500);
			}
		}
		expect(edgeGeometry(group, child).fromNormal).toEqual({ x: -1, y: 0 });
	});

	it('takes a visible corner route between overlapping nodes', () => {
		const a = rect(0, 0);
		const b = rect(80, 40);
		const g = edgeGeometry(a, b);
		expect(g.fromSide).not.toBe(g.toSide);
		expect(Math.hypot(g.end.x - g.start.x, g.end.y - g.start.y)).toBeLessThan(60);
	});

	it('does not squiggle between close, offset nodes', () => {
		const ys = samples(edgeGeometry(rect(0, 0, 300, 80), rect(150, 110, 300, 80))).map((p) => p.y);
		expect(ys).toEqual([...ys].sort((a, b) => a - b)); // the line only ever goes down
	});

	it('keeps fixed sides for a small detour but not for doubling back', () => {
		const a = rect(0, 0, 260, 140);
		expect(sides(a, rect(400, 60, 260, 140), 'right', 'left')).toBe('right-left');
		expect(sides(a, rect(400, 60, 260, 140), 'bottom', 'bottom')).toBe('bottom-bottom');
		// Moved straight below: right-left would be a long S through the gap.
		expect(sides(a, rect(0, 300, 260, 140), 'right', 'left')).toBe('bottom-top');
	});
});

describe('edgeGeometry', () => {
	const a = { x: 0, y: 0, width: 100, height: 100 };
	const b = { x: 400, y: 0, width: 100, height: 100 };

	it('uses explicit sides when given', () => {
		const g = edgeGeometry(a, b, 'bottom', 'bottom');
		expect(g.start).toEqual({ x: 50, y: 100 });
		expect(g.end).toEqual({ x: 450, y: 100 });
		// Control points leave perpendicular to the sides.
		expect(g.c1.x).toBe(50);
		expect(g.c1.y).toBeGreaterThan(100);
		expect(g.c2.x).toBe(450);
		expect(g.c2.y).toBeGreaterThan(100);
	});

	it('chooses facing sides when omitted (spec leaves this to the app)', () => {
		const g = edgeGeometry(a, b);
		expect(g.fromSide).toBe('right');
		expect(g.toSide).toBe('left');
		expect(g.start).toEqual({ x: 100, y: 50 });
		expect(g.end).toEqual({ x: 400, y: 50 });
	});

	it('bezier starts and ends at the anchors', () => {
		const g = edgeGeometry(a, b);
		expect(bezierPoint(g, 0)).toEqual(g.start);
		expect(bezierPoint(g, 1)).toEqual(g.end);
		expect(bezierPoint(g, 0.5).y).toBeCloseTo(50);
	});

	it('arrowhead tip sits on the anchor and points into the node', () => {
		const pts = arrowHead({ x: 400, y: 50 }, { x: -1, y: 0 }, 10)
			.split(' ')
			.map((p) => p.split(',').map(Number));
		expect(pts[0]).toEqual([400, 50]);
		expect(pts[1][0]).toBe(390);
		expect(pts[2][0]).toBe(390);
	});
});

describe('rect helpers', () => {
	it('containsRect', () => {
		expect(containsRect({ x: 0, y: 0, width: 100, height: 100 }, { x: 10, y: 10, width: 20, height: 20 })).toBe(true);
		expect(containsRect({ x: 0, y: 0, width: 100, height: 100 }, { x: 90, y: 10, width: 20, height: 20 })).toBe(false);
	});

	it('intersects', () => {
		expect(intersects(r, { x: 99, y: 49, width: 10, height: 10 })).toBe(true);
		expect(intersects(r, { x: 100, y: 0, width: 10, height: 10 })).toBe(false);
	});

	it('rectFromPoints normalizes corners', () => {
		expect(rectFromPoints({ x: 10, y: 50 }, { x: 0, y: 20 })).toEqual({ x: 0, y: 20, width: 10, height: 30 });
	});

	it('boundingBox', () => {
		expect(boundingBox([])).toBeUndefined();
		expect(boundingBox([r, { x: -50, y: 100, width: 10, height: 10 }])).toEqual({ x: -50, y: 0, width: 150, height: 110 });
	});

	it('snap', () => {
		expect(snap(23, 20)).toBe(20);
		expect(snap(31, 20)).toBe(40);
		expect(snap(2.6, 0)).toBe(3);
	});
});

describe('viewport', () => {
	const v = { x: 100, y: 50, zoom: 2 };

	it('screen/world transforms are inverse', () => {
		const p = { x: 37, y: -12 };
		expect(screenToWorld(v, worldToScreen(v, p))).toEqual(p);
		expect(worldToScreen(v, { x: 0, y: 0 })).toEqual({ x: 100, y: 50 });
	});

	it('zoomAt keeps the anchor point fixed', () => {
		const anchor = { x: 300, y: 200 };
		const before = screenToWorld(v, anchor);
		const after = screenToWorld(zoomAt(v, anchor, 1.5), anchor);
		expect(after.x).toBeCloseTo(before.x);
		expect(after.y).toBeCloseTo(before.y);
	});

	it('zoomAt clamps', () => {
		expect(zoomAt(v, { x: 0, y: 0 }, 1000).zoom).toBe(MAX_ZOOM);
		expect(zoomAt(v, { x: 0, y: 0 }, 0.0001).zoom).toBe(MIN_ZOOM);
	});

	it('fitViewport centers content and never zooms past 100%', () => {
		const fit = fitViewport({ x: 0, y: 0, width: 100, height: 100 }, 800, 600);
		expect(fit.zoom).toBe(1);
		expect(worldToScreen(fit, { x: 50, y: 50 })).toEqual({ x: 400, y: 300 });
		const big = fitViewport({ x: 0, y: 0, width: 4000, height: 1000 }, 800, 600);
		expect(big.zoom).toBeCloseTo((800 - 120) / 4000);
	});

	it('fitViewport on an empty canvas centers the origin', () => {
		expect(fitViewport(undefined, 800, 600)).toEqual({ x: 400, y: 300, zoom: 1 });
	});
});

describe('nodeAt', () => {
	const nodes = [
		{ id: 'g', type: 'group', x: 0, y: 0, width: 500, height: 500 },
		{ id: 'a', type: 'text', text: '', x: 10, y: 10, width: 100, height: 100 },
		{ id: 'b', type: 'text', text: '', x: 50, y: 50, width: 100, height: 100 },
	] as CanvasNode[];

	it('returns the topmost (last) node', () => {
		expect(nodeAt(nodes, { x: 60, y: 60 })?.id).toBe('b');
		expect(nodeAt(nodes, { x: 20, y: 20 })?.id).toBe('a');
		expect(nodeAt(nodes, { x: 400, y: 400 })?.id).toBe('g');
		expect(nodeAt(nodes, { x: 900, y: 900 })).toBeUndefined();
	});

	it('can skip groups', () => {
		expect(nodeAt(nodes, { x: 400, y: 400 }, { skipGroups: true })).toBeUndefined();
	});

	it('accepts points within the margin around a node', () => {
		expect(nodeAt(nodes, { x: 155, y: 100 }, { skipGroups: true })).toBeUndefined();
		expect(nodeAt(nodes, { x: 155, y: 100 }, { skipGroups: true, margin: 10 })?.id).toBe('b');
		expect(nodeAt(nodes, { x: 165, y: 100 }, { skipGroups: true, margin: 10 })).toBeUndefined();
	});
});

import type { CanvasNode, Side } from './types';

export interface Point {
	x: number;
	y: number;
}

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Viewport: world point `p` maps to screen point `p * zoom + (x, y)`. */
export interface Viewport {
	x: number;
	y: number;
	zoom: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;

export function clamp(v: number, lo: number, hi: number): number {
	return Math.min(hi, Math.max(lo, v));
}

export function center(r: Rect): Point {
	return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

/** Midpoint of the given side of a rectangle — where edges attach. */
export function sideAnchor(r: Rect, side: Side): Point {
	switch (side) {
		case 'top':
			return { x: r.x + r.width / 2, y: r.y };
		case 'bottom':
			return { x: r.x + r.width / 2, y: r.y + r.height };
		case 'left':
			return { x: r.x, y: r.y + r.height / 2 };
		case 'right':
			return { x: r.x + r.width, y: r.y + r.height / 2 };
	}
}

/** Unit normal of a side, pointing outward unless `inward` is set. */
export function sideNormal(side: Side, inward = false): Point {
	switch (inward ? OPPOSITE[side] : side) {
		case 'top':
			return { x: 0, y: -1 };
		case 'bottom':
			return { x: 0, y: 1 };
		case 'left':
			return { x: -1, y: 0 };
		case 'right':
			return { x: 1, y: 0 };
	}
}

/** The side of `r` whose anchor is closest to `p`. */
export function nearestSide(r: Rect, p: Point): Side {
	let best: Side = 'top';
	let bestDist = Infinity;
	for (const side of ['top', 'right', 'bottom', 'left'] as const) {
		const a = sideAnchor(r, side);
		const d = (a.x - p.x) ** 2 + (a.y - p.y) ** 2;
		if (d < bestDist) {
			bestDist = d;
			best = side;
		}
	}
	return best;
}

/** The side of `r` whose anchor lies within `radius` of `p`, if any. The radius is capped so small nodes keep a body. */
export function sideAt(r: Rect, p: Point, radius: number): Side | undefined {
	const side = nearestSide(r, p);
	const a = sideAnchor(r, side);
	return Math.hypot(a.x - p.x, a.y - p.y) <= Math.min(radius, Math.min(r.width, r.height) / 4) ? side : undefined;
}

/** A cubic bezier. */
export interface Curve {
	start: Point;
	c1: Point;
	c2: Point;
	end: Point;
}

export interface EdgeGeometry extends Curve {
	fromSide: Side;
	toSide: Side;
	/** Direction in which the line leaves each node: outward, or inward from a group to a node inside it. */
	fromNormal: Point;
	toNormal: Point;
}

const ALL_SIDES: readonly Side[] = ['right', 'left', 'bottom', 'top'];
const OPPOSITE: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };

/**
 * Route an edge between two rectangles: of all possible routes, take the one
 * that runs least through the two nodes, then the shortest one that doesn't
 * double back on itself.
 *
 * `fromSide`/`toSide` are kept as long as they allow a route at least as clear
 * as the automatic one; once the line would have to run through a node (because
 * the nodes have moved), the edge is routed automatically instead.
 */
export function edgeGeometry(from: Rect, to: Rect, fromSide?: Side, toSide?: Side): EdgeGeometry {
	const fromInside = containsRect(to, from);
	const toInside = containsRect(from, to);
	const nested = fromInside !== toInside;
	const route = (fs: Side, ts: Side): { geometry: EdgeGeometry; hidden: number; cost: number } => {
		const start = sideAnchor(from, fs);
		const end = sideAnchor(to, ts);
		const fromNormal = sideNormal(fs, nested && toInside);
		const toNormal = sideNormal(ts, nested && fromInside);
		const geometry = { start, end, fromSide: fs, toSide: ts, fromNormal, toNormal, ...controlPoints(start, fromNormal, end, toNormal) };
		// A line between a group and a node inside it necessarily runs through the group.
		const obstacles = [...(nested && toInside ? [] : [from]), ...(nested && fromInside ? [] : [to])];
		const { hidden, length } = measure(geometry, obstacles);
		// How far the line has to come back after leaving a node away from the other end.
		const back = (n: Point, p: Point, other: Point): number => Math.max(0, (p.x - other.x) * n.x + (p.y - other.y) * n.y);
		return { geometry, hidden, cost: length + 2 * (back(fromNormal, start, end) + back(toNormal, end, start)) };
	};
	const best = (routes: ReturnType<typeof route>[]): ReturnType<typeof route> =>
		routes.reduce((x, y) => (y.hidden < x.hidden || (y.hidden === x.hidden && y.cost < x.cost) ? y : x));

	const among = (from: readonly Side[], to: readonly Side[]): ReturnType<typeof route> => best(from.flatMap((fs) => to.map((ts) => route(fs, ts))));

	// Automatic routes connect sides that face each other, or any two if that isn't clear (overlapping nodes).
	const facing = best(ALL_SIDES.map((side) => route(side, nested ? side : OPPOSITE[side])));
	const auto = facing.hidden ? among(ALL_SIDES, ALL_SIDES) : facing;
	if (!fromSide && !toSide) {
		return auto.geometry;
	}
	const fixed = among(fromSide ? [fromSide] : ALL_SIDES, toSide ? [toSide] : ALL_SIDES);
	return (fixed.hidden <= auto.hidden ? fixed : auto).geometry;
}

/** Approximate length of a curve, and how many of its sample points lie within any of the rectangles. */
function measure(curve: Curve, obstacles: readonly Rect[]): { hidden: number; length: number } {
	const steps = 16;
	let hidden = 0;
	let length = 0;
	let prev = curve.start;
	for (let i = 1; i <= steps; i++) {
		const p = bezierPoint(curve, i / steps);
		length += Math.hypot(p.x - prev.x, p.y - prev.y);
		prev = p;
		// Strictly inside, so running along a border or ending on it is fine.
		if (i < steps && obstacles.some((r) => p.x > r.x + 1 && p.x < r.x + r.width - 1 && p.y > r.y + 1 && p.y < r.y + r.height - 1)) {
			hidden++;
		}
	}
	return { hidden, length };
}

/** Bezier control points that leave `start` and enter `end` along the given directions. */
export function controlPoints(start: Point, startNormal: Point, end: Point, endNormal: Point): { c1: Point; c2: Point } {
	const control = (p: Point, n: Point, other: Point): Point => {
		// Reach halfway towards the other end, so the curve never overshoots it; swing out moderately if it lies behind.
		const ahead = (other.x - p.x) * n.x + (other.y - p.y) * n.y;
		const k = ahead >= 0 ? clamp(ahead / 2, 24, 300) : 24 + Math.min(150, 6 * Math.sqrt(-ahead));
		return { x: p.x + n.x * k, y: p.y + n.y * k };
	};
	return { c1: control(start, startNormal, end), c2: control(end, endNormal, start) };
}

export function bezierPoint(g: Curve, t: number): Point {
	const u = 1 - t;
	const a = u * u * u;
	const b = 3 * u * u * t;
	const c = 3 * u * t * t;
	const d = t * t * t;
	return {
		x: a * g.start.x + b * g.c1.x + c * g.c2.x + d * g.end.x,
		y: a * g.start.y + b * g.c1.y + c * g.c2.y + d * g.end.y,
	};
}

export function bezierPath(g: Curve): string {
	const f = (p: Point): string => `${round2(p.x)} ${round2(p.y)}`;
	return `M ${f(g.start)} C ${f(g.c1)}, ${f(g.c2)}, ${f(g.end)}`;
}

/**
 * Triangle (as an SVG points string) for an arrowhead whose tip is at `tip`,
 * pointing against `n`, the direction in which the line leaves the node.
 */
export function arrowHead(tip: Point, n: Point, size = 12): string {
	const bx = tip.x + n.x * size;
	const by = tip.y + n.y * size;
	const px = -n.y * (size / 2);
	const py = n.x * (size / 2);
	return [
		[tip.x, tip.y],
		[bx + px, by + py],
		[bx - px, by - py],
	]
		.map(([x, y]) => `${round2(x)},${round2(y)}`)
		.join(' ');
}

function round2(v: number): number {
	return Math.round(v * 100) / 100;
}

export function containsPoint(r: Rect, p: Point): boolean {
	return p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;
}

/** True if `inner` lies entirely within `outer`. */
export function containsRect(outer: Rect, inner: Rect): boolean {
	return (
		inner.x >= outer.x &&
		inner.y >= outer.y &&
		inner.x + inner.width <= outer.x + outer.width &&
		inner.y + inner.height <= outer.y + outer.height
	);
}

export function intersects(a: Rect, b: Rect): boolean {
	return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

/** Normalize a rect drawn between two arbitrary corners. */
export function rectFromPoints(a: Point, b: Point): Rect {
	return {
		x: Math.min(a.x, b.x),
		y: Math.min(a.y, b.y),
		width: Math.abs(a.x - b.x),
		height: Math.abs(a.y - b.y),
	};
}

export function boundingBox(rects: readonly Rect[]): Rect | undefined {
	if (rects.length === 0) {
		return undefined;
	}
	let minX = Infinity;
	let minY = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	for (const r of rects) {
		minX = Math.min(minX, r.x);
		minY = Math.min(minY, r.y);
		maxX = Math.max(maxX, r.x + r.width);
		maxY = Math.max(maxY, r.y + r.height);
	}
	return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function screenToWorld(v: Viewport, p: Point): Point {
	return { x: (p.x - v.x) / v.zoom, y: (p.y - v.y) / v.zoom };
}

export function worldToScreen(v: Viewport, p: Point): Point {
	return { x: p.x * v.zoom + v.x, y: p.y * v.zoom + v.y };
}

/** Zoom by `factor` keeping the screen point `anchor` fixed. */
export function zoomAt(v: Viewport, anchor: Point, factor: number): Viewport {
	const zoom = clamp(v.zoom * factor, MIN_ZOOM, MAX_ZOOM);
	const world = screenToWorld(v, anchor);
	return { zoom, x: anchor.x - world.x * zoom, y: anchor.y - world.y * zoom };
}

/** Viewport that fits `bounds` into a `width`×`height` screen with padding. */
export function fitViewport(bounds: Rect | undefined, width: number, height: number, padding = 60): Viewport {
	if (!bounds || bounds.width <= 0 || bounds.height <= 0) {
		return { x: width / 2, y: height / 2, zoom: 1 };
	}
	const zoom = clamp(
		Math.min((width - padding * 2) / bounds.width, (height - padding * 2) / bounds.height),
		MIN_ZOOM,
		1,
	);
	const c = center(bounds);
	return { zoom, x: width / 2 - c.x * zoom, y: height / 2 - c.y * zoom };
}

/**
 * Topmost node under a world point. Later nodes are on top (spec: ascending z-index).
 * `margin` also accepts points up to that far outside a node.
 */
export function nodeAt(nodes: readonly CanvasNode[], p: Point, opts: { skipGroups?: boolean; margin?: number } = {}): CanvasNode | undefined {
	const m = opts.margin ?? 0;
	for (let i = nodes.length - 1; i >= 0; i--) {
		const n = nodes[i];
		if (opts.skipGroups && n.type === 'group') {
			continue;
		}
		if (containsPoint({ x: n.x - m, y: n.y - m, width: n.width + m * 2, height: n.height + m * 2 }, p)) {
			return n;
		}
	}
	return undefined;
}

export function snap(v: number, grid: number): number {
	return grid > 0 ? Math.round(v / grid) * grid : Math.round(v);
}

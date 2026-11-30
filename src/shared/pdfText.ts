/** Pure helpers for searching the text layer of PDFs (pdf.js text content). */

/** The parts of a pdf.js `TextItem` used here. */
export interface PdfTextItem {
	str: string;
	/** Affine transform from text space to PDF user space: [a, b, c, d, e, f]. */
	transform: number[];
	/** Width in user-space units. */
	width: number;
	hasEOL: boolean;
}

/** A box on a page as fractions of the page's width and height, from its top-left corner. */
export interface PageBox {
	left: number;
	top: number;
	width: number;
	height: number;
}

const isText = (item: unknown): item is PdfTextItem => typeof item === 'object' && item !== null && 'str' in item;

/** Lines of text on one page, in the order pdf.js reports its items. */
export function pageLines(items: readonly unknown[]): string[] {
	const lines: string[] = [];
	let line = '';
	for (const item of items) {
		if (!isText(item)) {
			continue;
		}
		line += item.str;
		if (item.hasEOL) {
			lines.push(line);
			line = '';
		}
	}
	if (line) {
		lines.push(line);
	}
	return lines;
}

/** Line index where each page starts in `pages.join('\n')`. */
export function pageStarts(pages: readonly string[]): number[] {
	const starts: number[] = [];
	let line = 0;
	for (const page of pages) {
		starts.push(line);
		line += page.split('\n').length;
	}
	return starts;
}

/** 1-based page holding `line`, given `pageStarts`. */
export function pageOfLine(starts: readonly number[], line: number): number {
	let page = 0;
	while (page + 1 < starts.length && starts[page + 1] <= line) {
		page++;
	}
	return page + 1;
}

/**
 * Boxes around the text items holding `needle` on a page, matching like the
 * search highlight in notes: ignoring case and differences in whitespace.
 * `viewport` is the page's scale-1 viewport transform and size.
 */
export function matchBoxes(items: readonly unknown[], needle: string, viewport: { transform: number[]; width: number; height: number }): PageBox[] {
	const target = needle.toLowerCase().replace(/\s+/g, ' ').trim();
	if (!target) {
		return [];
	}
	// Normalized page text, with the text item each character came from.
	let text = '';
	const owner: number[] = [];
	const push = (ch: string, i: number): void => {
		if (/\s/.test(ch)) {
			if (!text || text.endsWith(' ')) {
				return;
			}
			ch = ' ';
		}
		text += ch.toLowerCase().length === 1 ? ch.toLowerCase() : ch;
		owner.push(i);
	};
	items.forEach((item, i) => {
		if (isText(item)) {
			for (const ch of item.str) {
				push(ch, i);
			}
			if (item.hasEOL) {
				push(' ', i);
			}
		}
	});
	const at = text.indexOf(target);
	if (at < 0) {
		return [];
	}
	const hit = new Set(owner.slice(at, at + target.length));
	return [...hit].map((i) => {
		const item = items[i] as PdfTextItem;
		const [, , c, d, e, f] = multiply(viewport.transform, item.transform);
		const size = Math.hypot(c, d);
		const width = item.width * Math.hypot(viewport.transform[0], viewport.transform[1]);
		// (e, f) is the baseline start in viewport space, where y grows downwards.
		return { left: e / viewport.width, top: (f - size) / viewport.height, width: width / viewport.width, height: size / viewport.height };
	});
}

/** The affine transform applying `n` then `m` (pdf.js `Util.transform(m, n)`). */
function multiply(m: number[], n: number[]): number[] {
	return [
		m[0] * n[0] + m[2] * n[1],
		m[1] * n[0] + m[3] * n[1],
		m[0] * n[2] + m[2] * n[3],
		m[1] * n[2] + m[3] * n[3],
		m[0] * n[4] + m[2] * n[5] + m[4],
		m[1] * n[4] + m[3] * n[5] + m[5],
	];
}

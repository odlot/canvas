/** Marks search matches in rendered content with a CSS highlight (see `::highlight` in style.css). */

const HIGHLIGHT = 'canvas-search';

/** Markdown syntax and whitespace, which differ between a source line and its rendering. */
const IGNORED = /[\s*_`~#>[\]()|\\]/;

/** Mark each of `needles`, pieces of source lines, inside `content` and scroll to the first. */
export function markMatches(content: HTMLElement, needles: string[]): void {
	const ranges = needles.flatMap((needle) => findTextRange(content, needle) ?? []);
	if (!ranges.length) {
		return;
	}
	CSS.highlights.set(HIGHLIGHT, new Highlight(...ranges));
	const scroller = content.querySelector<HTMLElement>('.pdf-page') ?? content;
	const box = scroller.getBoundingClientRect();
	// Rects are in zoomed screen pixels, scrollTop in the node's own.
	const offset = (ranges[0].getBoundingClientRect().top - box.top) * (scroller.offsetHeight / box.height);
	scroller.scrollTop += offset - scroller.clientHeight / 3;
}

export function clearMatches(): void {
	CSS.highlights.delete(HIGHLIGHT);
}

function findTextRange(root: Element, needle: string): Range | undefined {
	const target = needle.split('').filter((c) => !IGNORED.test(c)).join('');
	let text = '';
	/** The text node and offset each character of `text` comes from. */
	const origin: [Text, number][] = [];
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	while (walker.nextNode()) {
		const node = walker.currentNode as Text;
		node.data.split('').forEach((c, i) => {
			if (!IGNORED.test(c)) {
				text += c;
				origin.push([node, i]);
			}
		});
	}
	// A single character would be found anywhere but where it matched.
	const start = target.length > 1 ? text.indexOf(target) : -1;
	if (start < 0) {
		return undefined;
	}
	const range = document.createRange();
	range.setStart(...origin[start]);
	const [node, i] = origin[start + target.length - 1];
	range.setEnd(node, i + 1);
	return range;
}

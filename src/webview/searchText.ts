import { fileKind, sliceMarkdown } from '../shared/fileKinds';
import type { ResolvedFile } from '../shared/protocol';
import type { Hit, SearchDoc } from '../shared/search';
import type { CanvasNode } from '../shared/types';
import { loadDocument } from './pdf';

/** What can be searched in one node. */
export interface NodeDoc extends SearchDoc {
	node: CanvasNode;
	/** For a PDF: the page each line is on. */
	pages?: number[];
	/** The file is still being read; `lines` grows meanwhile. */
	reading?: boolean;
}

export type NodeHit = Hit<NodeDoc>;

type FileText = Pick<NodeDoc, 'lines' | 'pages' | 'reading'>;

/** Text of PDFs and SVGs. A changed file arrives as a new `ResolvedFile`, so it is read again. */
const texts = new WeakMap<ResolvedFile, FileText>();

/** `onProgress` is called whenever more text of a PDF or SVG has been read. */
export function nodeDoc(node: CanvasNode, file: ResolvedFile | undefined, onProgress: () => void): NodeDoc {
	switch (node.type) {
		case 'text':
			return { node, lines: ['', ...node.text.split('\n')] };
		case 'link':
			return { node, lines: [node.url] };
		case 'group':
			return { node, lines: [node.label ?? ''] };
		case 'file': {
			const kind = fileKind(node.file);
			if (file?.uri && (kind === 'pdf' || /\.svg$/i.test(node.file))) {
				return { node, ...readText(file, kind === 'pdf' ? readPdf : readSvg, onProgress) };
			}
			const text = file?.text ?? '';
			return { node, lines: [node.file + (node.subpath ?? ''), ...(kind === 'markdown' ? sliceMarkdown(text, node.subpath) : text).split('\n')] };
		}
	}
}

function readText(file: ResolvedFile, read: (uri: string, text: FileText, onProgress: () => void) => Promise<void>, onProgress: () => void): FileText {
	let text = texts.get(file);
	if (!text) {
		const started: FileText = (text = { lines: [file.path], reading: true });
		texts.set(file, started);
		void read(file.uri!, started, onProgress)
			.catch((err) => console.error(`Canvas: could not read the text of ${file.path}`, err))
			.then(() => {
				started.reading = false;
				onProgress();
			});
	}
	return text;
}

async function readPdf(uri: string, text: FileText, onProgress: () => void): Promise<void> {
	const pages = (text.pages = [0]);
	const doc = await loadDocument(uri);
	for (let n = 1; n <= doc.numPages; n++) {
		const { items } = await (await doc.getPage(n)).getTextContent();
		const lines = items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : '') : '')).join('').split('\n');
		for (const line of lines) {
			text.lines.push(line);
			pages.push(n);
		}
		if (n % 50 === 0) {
			onProgress();
		}
	}
}

async function readSvg(uri: string, text: FileText): Promise<void> {
	const svg = new DOMParser().parseFromString(await (await fetch(uri)).text(), 'image/svg+xml');
	for (const el of svg.querySelectorAll('text, title, desc')) {
		text.lines.push(el.textContent!.replace(/\s+/g, ' ').trim());
	}
}

/** Markdown syntax and whitespace, which differ between a source line and its rendering. */
const IGNORED = /[\s*_`~#>[\]()|\\]/;

/** Find `needle`, text from a source line, in the text rendered inside `root`. */
export function findTextRange(root: Element, needle: string): Range | undefined {
	const target = [...needle].filter((c) => !IGNORED.test(c)).join('');
	let text = '';
	const at: [Text, number][] = [];
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	while (walker.nextNode()) {
		const node = walker.currentNode as Text;
		for (let i = 0; i < node.data.length; i++) {
			if (!IGNORED.test(node.data[i])) {
				text += node.data[i];
				at.push([node, i]);
			}
		}
	}
	const start = target.length > 1 ? text.indexOf(target) : -1;
	if (start < 0) {
		return undefined;
	}
	const range = document.createRange();
	range.setStart(...at[start]);
	const [node, i] = at[start + target.length - 1];
	range.setEnd(node, i + 1);
	return range;
}

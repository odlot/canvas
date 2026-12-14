import { basename, fileKind, isTextKind, sliceMarkdown } from '../shared/fileKinds';
import { noteTitle } from '../shared/notes';
import type { ResolvedFile } from '../shared/protocol';
import type { Hit, SearchDoc } from '../shared/search';
import type { CanvasNode, FileNode } from '../shared/types';
import { icons } from './icons';
import { loadDocument } from './pdf';

/** Text of a file; for a PDF or SVG, `lines` grows while it is being read. */
interface FileText extends SearchDoc {
	/** For a PDF: the page each line is on. */
	pages?: number[];
	reading?: boolean;
}

/** What can be searched in one node, and how its results are presented. */
export interface NodeDoc extends FileText {
	node: CanvasNode;
	icon: string;
	title: string;
	/** Where in the file a line is, e.g. `:12`. */
	where?: (line: number) => string;
}

export type NodeHit = Hit<NodeDoc>;

/** A changed file arrives as a new `ResolvedFile`, so it is read again. */
const texts = new WeakMap<ResolvedFile, FileText>();

/** `onProgress` is called whenever more text of a PDF or SVG has been read. */
export function nodeDoc(node: CanvasNode, file: ResolvedFile | undefined, onProgress: () => void): NodeDoc {
	switch (node.type) {
		case 'text':
			return { node, icon: icons.note, title: noteTitle(node.text), lines: ['', ...node.text.split('\n')] };
		case 'link':
			return { node, icon: icons.link, title: node.url, lines: [node.url] };
		case 'group':
			return { node, icon: icons.group, title: node.label ?? '', lines: [node.label ?? ''] };
		case 'file':
			return fileDoc(node, file, onProgress);
	}
}

function fileDoc(node: FileNode, file: ResolvedFile | undefined, onProgress: () => void): NodeDoc {
	const kind = fileKind(node.file);
	const doc = { node, icon: kind === 'markdown' ? icons.note : icons.file, title: basename(node.file) };
	if (file?.uri && kind === 'pdf') {
		const text = readText(file, readPdf, onProgress);
		return { ...doc, ...text, where: (line) => ` · p. ${text.pages![line]}` };
	}
	if (file?.uri && /\.svg$/i.test(node.file)) {
		return { ...doc, ...readText(file, readSvg, onProgress) };
	}
	const name = node.file + (node.subpath ?? '');
	const text = (isTextKind(kind) && file?.text) || '';
	if (kind === 'markdown' && node.subpath) {
		// Lines of a section are not numbered like the file's.
		return { ...doc, lines: [name, ...sliceMarkdown(text, node.subpath).split('\n')] };
	}
	// The name is line 0, so line n of the file is line n here.
	return { ...doc, lines: [name, ...text.split('\n')], where: (line) => `:${line}` };
}

type Reader = (uri: string, text: FileText, onProgress: () => void) => Promise<void>;

function readText(file: ResolvedFile, read: Reader, onProgress: () => void): FileText {
	const known = texts.get(file);
	if (known) {
		return known;
	}
	const text: FileText = { lines: [file.path], reading: true };
	texts.set(file, text);
	void read(file.uri!, text, onProgress)
		.catch((err) => console.error(`Canvas: could not read the text of ${file.path}`, err))
		.then(() => {
			text.reading = false;
			onProgress();
		});
	return text;
}

const readPdf: Reader = async (uri, text, onProgress) => {
	const pages = (text.pages = [0]);
	const doc = await loadDocument(uri);
	for (let n = 1; n <= doc.numPages; n++) {
		const { items } = await (await doc.getPage(n)).getTextContent();
		const pageText = items.map((i) => ('str' in i ? i.str + (i.hasEOL ? '\n' : '') : '')).join('');
		for (const line of pageText.split('\n')) {
			text.lines.push(line);
			pages.push(n);
		}
		if (n % 50 === 0) {
			onProgress();
		}
	}
};

const readSvg: Reader = async (uri, text) => {
	const svg = new DOMParser().parseFromString(await (await fetch(uri)).text(), 'image/svg+xml');
	for (const el of svg.querySelectorAll('text, title, desc')) {
		text.lines.push(el.textContent!.replace(/\s+/g, ' ').trim());
	}
};

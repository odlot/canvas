# Change Log

## Unreleased

- Search: <kbd>⌘F</kbd> / <kbd>Ctrl+F</kbd> (**Canvas: Search Notes**) opens an fzf-style fuzzy finder over notes, the content of linked Markdown and code files, the text of PDFs and SVG images, file paths, links and group labels. Terms may match on different lines of a note. Results preview on the canvas as you move through them (PDFs turn to the matching page); <kbd>Enter</kbd> goes there, <kbd>Esc</kbd> returns to where you were.
- Mouse wheel: a plain wheel no longer pans the canvas. Pan by dragging; <kbd>Ctrl/⌘</kbd>+wheel or pinch zooms; the wheel scrolls the content of a selected node.
- Vault folder: the `canvas.vault` setting (or **Canvas: Select Vault Folder**) sets where canvas file paths are resolved and where new files are created.
- Notes as Markdown files: the toolbar's *Save as Markdown file* button turns selected notes into `.md` files in the vault (`canvas.notesFolder`), and `canvas.newNoteFormat: "markdownFile"` does it automatically for new notes.
- PDF viewer: double-clicking a PDF node opens it in a pdf.js viewer built for very large documents. It streams byte ranges and renders lazily. It has an outline, links with back/forward, find, page jump and zoom.

## 0.0.1

- Initial MVP: JSON Canvas 1.0 editor for `.canvas` files with text, file (Markdown, code, images, PDF), link and group nodes; drag, resize, pan, zoom, edge creation, colors, labels.

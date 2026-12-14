# Change Log

## Unreleased

- Reconnect edges: drag either end of an edge to another node or another side of the same node.
- Automatic edge routing: edges switch sides as their nodes move. Dropping an end on a side handle fixes that side; it gives way only while it would force the line through a node or into a long detour.
- The node an edge would attach to stays highlighted while dragging.
- Box select works inside groups: <kbd>Shift</kbd>+drag on a group's body selects the notes in it instead of moving the group. A box selects a group only when it fully encloses it.
- Dragging selected notes no longer fails when the drag starts on selected text, and <kbd>Shift</kbd>+click no longer selects the text between notes.
- Search: <kbd>⌘F</kbd> / <kbd>Ctrl+F</kbd> (**Canvas: Search Notes**) opens an fzf-style fuzzy finder over notes, linked files (including the text of PDFs and SVG images), links and group labels.
- Mouse wheel: a plain wheel no longer pans the canvas. Pan by dragging; <kbd>Ctrl/⌘</kbd>+wheel or pinch zooms; the wheel scrolls the content of a selected node.
- Vault folder: the `canvas.vault` setting (or **Canvas: Select Vault Folder**) sets where canvas file paths are resolved and where new files are created.
- Notes as Markdown files: the toolbar's *Save as Markdown file* button turns selected notes into `.md` files in the vault (`canvas.notesFolder`), and `canvas.newNoteFormat: "markdownFile"` does it automatically for new notes.
- PDF viewer: double-clicking a PDF node opens it in a pdf.js viewer built for very large documents. It streams byte ranges and renders lazily. It has an outline, links with back/forward, find, page jump and zoom.

## 0.0.1

- Initial MVP: JSON Canvas 1.0 editor for `.canvas` files with text, file (Markdown, code, images, PDF), link and group nodes; drag, resize, pan, zoom, edge creation, colors, labels.

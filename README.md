# Plumilla

A quiet place to read and write Markdown. It runs in your browser, with no account and no server.

**[Open Plumilla](https://rautility.github.io/plumilla/)**

![Plumilla in split view: Markdown source on the left, the finished page on the right](test/screenshot.png)

## What it does

- **Write, Split and Read** views that scroll together, with an outline of your headings.
- **Tables, task lists, code, math and Mermaid diagrams.** Tick a box in the finished page and the source changes with it.
- **Saves to the real file** in Chrome and Edge. Other browsers open a copy and download the result.
- **Installs as an app** and works offline. Installed from Chrome or Edge, it can open `.md` files with a double-click.
- **Copies with formatting**, so a page can be pasted into mail or a document.
- Light and dark, phone and desktop.

## Install it as an app

- **Chrome or Edge:** choose **Install as an app** at the bottom of the window.
- **Safari on a Mac:** File → Add to Dock.

## Privacy

Your documents stay in your browser's storage, or in the file you opened. Plumilla has no analytics and no backend.

The page does load its libraries from cdnjs and jsDelivr and its fonts from Google Fonts, and those services see an ordinary web request. Pictures that a document links from the web load from wherever they are.

## Opening files from strangers

A Markdown file can carry HTML, so Plumilla treats every file as untrusted:

- Everything is cleaned with DOMPurify before it is shown.
- A content security policy stops scripts that were not part of the page, and stops the page from sending data out.
- Each library is pinned to a version and checked against a hash.

Found a way around it? Please [report it privately](https://github.com/rautility/plumilla/security/advisories/new).

## Run it yourself

There is no build step. The app is `index.html`, `app.js` and `styles.css`.

```bash
npm start
```

Then open <http://localhost:4173>. To run the checks in your own copy of Chrome:

```bash
npm install && npm test
```

## Credits

Made by [Raul Vecchione](https://www.raulvecchione.com/) with Claude. Built on CodeMirror, marked, DOMPurify, highlight.js, KaTeX and Mermaid.

*Plumilla* is Spanish for the nib of a pen. [MIT license](LICENSE).

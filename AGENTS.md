# Working on Plumilla

A Markdown reader and editor that runs in the browser. `index.html`, `app.js` and `styles.css` are the whole app.

- **No build step and no framework.** Someone should be able to read the source and change it.
- **One set of files, two homes.** The same files run as the website and as a Claude artifact. `standalone` in `app.js` tells them apart.
- **Ask for no permissions.** The artifact must never declare `full-access`: it could not be shared publicly.
- **Every opened file is untrusted.** Keep DOMPurify, the content security policy and the library hashes. Before changing a library, check the new version for known vulnerabilities and update its hash.
- **Never lose a reader's words.** Saving checks whether the file changed on disk, and two tabs merge instead of overwriting each other.
- **Run `npm test` before every push.** It drives a real Chrome and takes seconds. `npm run draw` redraws the icons, the preview image and the README screenshot while `npm start` is running.

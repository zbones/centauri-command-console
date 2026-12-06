# Build your own panel

The dashboard is plain HTML, CSS and JavaScript with a small Node server behind it. A panel is usually three small pieces. The easiest way to add one is to ask Claude (in the CLAUDE panel in BUILD mode, or in a terminal in this folder): *"add a panel to Centauri that does X"*. This page is what Claude (or you) needs to know.

## The three pieces
1. **The box** in `public/index.html`: a `<section class="panel" id="myPanel">` with a `<span class="plate">` label and a `<div class="panel-head"><h2>NAME</h2></div>`. Put it in `<aside class="side">` (the right column) or in `<main class="deck">` for a wide one (give it `wide-panel`).
2. **The behavior** in `public/app.js`: a small block that finds your elements with `$('#id')`, and talks to the server with `api('/api/my-thing', { body: {...} })`. (`api` adds the header the server requires.) Use `toast('message')` for a short notice. Follow the pattern of the CALENDAR block near the end of the file.
3. **The server route** in `server.js`: add a line to the `routes` table, e.g. `'GET /api/my-thing': async () => ({ hello: OWNER })`. A handler gets `(req, url)` and returns an object (or throws an Error, which the page shows as the message).

Then press **RESTART** in the SYSTEMS panel (server changes) or Ctrl+F5 (page-only changes).

## Rules that keep it safe
- Never build a shell command by pasting typed text into it. Pass arguments as a list (`execFile(program, [arg1, arg2])`), as `server.js` does.
- Any path that comes from the page must go through `inside(baseFolder, relativePath)`, which refuses anything outside the folder.
- The server listens on `127.0.0.1` only; keep it that way.
- Show text with `esc(...)` when you put it in `innerHTML`.

## Make it optional
For a panel only some people want, add a switch to `config.json` (e.g. `"myPanelEnabled": false`), report it from `/api/status`, and hide the panel with a `body.no-mypanel` class like `no-hermes` and `no-comfy` in `public/style.css`.

## Test it
Add a few lines to a copy of `test-solid.js` (it starts a second copy of Centauri on a spare port and checks it) and run `node test-solid.js`.

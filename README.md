# Centauri Command Console

A dashboard on your own Windows PC or Mac for working with **Claude Code** and a folder of plain notes. It runs on your computer, opens in its own window, and has no add-on packages to install (just Node).

You talk to Claude in one panel, keep notes and projects in a folder Claude also reads, and the dashboard adds the small things that make that comfortable: pop-up questions instead of walls of text, a safe list for Claude's permission requests, a box for passwords Claude never sees, a calendar, a layout board for pictures, and a backup button.

> **Claude is the builder, not the engine.** You use Claude to build and change this dashboard to fit your life. Once it is built it keeps running on your computer; Claude is only needed to fix or add things.

**What you need:** Windows 10 or 11, or a Mac (macOS 13 or newer), [Node.js](https://nodejs.org) 22.5 or newer, and [Claude Code](https://claude.com/claude-code) (it comes with Claude's paid Pro plan or higher; not the free plan).

## Quick start (let your own Claude do it)
1. Download or clone this folder, e.g. to `C:\Centauri` (Windows) or your home folder (Mac).
2. Open a terminal in that folder, run `claude`, and say: **"set this up for me"**. The `CLAUDE.md` file here tells it exactly what to do.

Or do it by hand:
1. Double-click **`Setup.cmd`** (Windows) or **`Setup.command`** (Mac). It asks five questions (your name, where your notes go, where backups go, safe list "careful" or "loose", phone page yes or no) and writes `config.json`.
2. Double-click **`Start Centauri.cmd`** (Windows) or **`Start Centauri.command`** (Mac). The dashboard opens in its own window.
3. Check it works: `node test-solid.js`.

**Mac notes:** if the Mac says a `.command` file "can't be opened because it is from an unidentified developer", right-click it, choose **Open**, then **Open** again (only needed the first time). The window opens in Chrome or Edge if you have one, otherwise as a tab in your normal browser. To stop Centauri on a Mac, run `pkill -f "node server.js"` in Terminal (or just restart the Mac).

## What is in the window
| Panel | What it does |
|---|---|
| **CLAUDE** (and HERMES, if you add it) | Chat with Claude. TALK mode = Claude can read and plan but not change files; BUILD = it can edit. Pick the model and how hard it thinks. A thumbs box rates its jobs. |
| **NOTE BOX** | Your notes: newest notes, search, folders, quick capture to the Inbox, a copy box (code blocks from replies land here), a jot pad, and TIPS (hover anything, read what it does). |
| **PROJECTS** | One card per note in `Projects/`. Click to tell Claude you are working on it. |
| **CALENDAR** | A month grid. Your own items live in `Schedule.md`; an optional shared Google Calendar can show too. Timed items alert you an hour before. |
| **LAYOUT** | Put text, logos, outlines and tick boxes on a picture. DONE saves it and sends the exact numbers to Claude. |
| **SYSTEMS** | Safe-list pop-ups, saved secrets, telemetry dials, RESTART, and the skin picker. |
| **Pop-ups** | When Claude needs a decision it asks you with buttons instead of text. A LISTEN box lets it play you audio files to choose from. |
| **ARCHIVE** | Zips your notes folder into the backups folder (keeps the newest 30). Also runs by itself when something changed. If you add a small local helper model (see the Hermes recipe) it also writes a short summary of the chats into `Sessions.md`; without one it only makes the zip. |
| **REC** | Starts a screen video with private things hidden (names you list, paths, addresses). Needs `ffmpeg` installed (Mac: `brew install ffmpeg`; the Mac asks once to allow screen recording and the mic). Always watch the video before you post it. |

### The safe list
Claude asks permission before many actions. Centauri answers the harmless ones for you. **careful** (the default) still asks before installing things, using the internet, other computers, or writing outside your notes and this folder. **loose** only asks before spending money, deleting or moving files, risky git commands, shutting things down and similar. Change it any time in `config.json` (`"autoAllow": "careful"`, `"loose"` or `false` for "always ask"), then press RESTART.

### Passwords
If Claude needs a password or key, it opens the **SECRET box**; you type it there (shown as dots) and Claude only ever sees a stand-in like `[SECRET:router-code]`. The real value is swapped in when the command runs. It is saved in `data/secrets.json` on your computer, locked with the system's own file protection so only your account on that computer can open it. It is **not encrypted** (an administrator can still read it), so use it for keys you could replace, and don't copy `data/` anywhere.

## The phone page (optional, off by default)
The dashboard has a phone page for lists, quick notes, the calendar and Claude in TALK mode. It is **off** until you say yes in Setup.
- It only works over your own [Tailscale](https://tailscale.com) private network (`tailscale serve`), never the open internet.
- The first time, the phone asks for a **pairing code** (Setup shows it; it is also in `config.json`). 5 wrong tries in a minute locks pairing for a minute.
- A paired phone can do everything the dashboard can, including starting Claude jobs and answering permission pop-ups. Treat the pairing code like a password.

## Optional add-ons (recipes, not built in)
Centauri works with only Claude Code. These are extras you add if you want them; each has a note in [`docs/recipes/`](docs/recipes):
- **Hermes**: a small helper that runs on your own graphics card (free, private) for quick notes and lookups.
- **ComfyUI**: free picture and video making on your own graphics card, with a gallery panel.
- **Voice**: talk to it and hear replies (Whisper + Piper).
- **A second always-on computer** that takes over the phone page when your PC is off.
- **A shared Google Calendar** in the CALENDAR panel.

Switches for these live in `config.json` (`hermesEnabled`, `comfyEnabled`, `voiceEnabled`). Their panels stay hidden until you turn them on.

The recipes were written on Windows. On a Mac, ask your Claude to adapt them (for example, the COMFYUI switch can't start or stop ComfyUI on a Mac; you start ComfyUI yourself and the gallery still works).

## Make it yours
- **Logo:** replace `public/brand/logo.svg` (a white shape on transparent; the dashboard colors it) and `public/brand/icon.svg`. Run `make-icon.ps1` for the desktop icon (Windows only).
- **Name:** `ownerName` in `config.json` is what Claude calls you.
- **Add a panel:** see [`docs/build-your-own-panel.md`](docs/build-your-own-panel.md). The easiest way is to ask Claude: "add a panel to Centauri that does X".

## Where things live
- `server.js`: the local server (listens on `127.0.0.1` only). `public/`: the page. Other `*.js` files: small helpers (calendar, layout, secrets, safe list...).
- `config.json`: your settings (made by Setup, never shared). `data/`: your saved secrets, chat history and state (never shared).
- Your notes folder: made by Setup from `starter-vault/`. Its own `CLAUDE.md` holds the memory rules Claude follows there.

## Honest limits
- Windows and Mac. Tested on one Windows machine; the Mac version has not been tried on a real Mac yet. If something breaks, tell Claude what you saw.
- Linux isn't supported yet (most of it would work; the start files are Windows and Mac only).
- The GPU meter only works with NVIDIA cards (it just shows nothing on others).
- It shows Claude model names from a fixed list in `public/index.html`; edit it when new models come out.

## License
MIT. See [LICENSE](LICENSE) and [CREDITS.md](CREDITS.md).

# Setting up Centauri Command Console (for Claude)

The person who gave you this folder wants it running on their Windows PC or Mac (check which with `node -p process.platform`: `win32` = Windows, `darwin` = Mac). They may be new to AI tools: explain in plain English, one step at a time, and don't paste walls of text.
When they say "set this up for me", do these steps in order.

1. **Check Node.** Run `node --version`. It must be 22.5 or newer. If it is missing or old, tell them to install the LTS version from https://nodejs.org and come back. (Centauri has no add-on packages, so there is no `npm install`.)
2. **Check Claude Code.** Run `claude --version`. If it is missing, they need to install Claude Code and log in once. Do not try to log in for them.
3. **Run Setup.** It asks five questions: what to call them, where their notes folder goes, where backups go, "careful" or "loose" for the safe list, and whether to turn on the phone page. Ask them these questions in chat, then run it with their answers, for example:
   ```
   node setup.js --yes --name "Sam" --vault "C:\Users\Sam\Documents\Centauri Notes" --backups "C:\Users\Sam\Documents\Centauri Backups" --safe careful --phone no
   ```
   On a Mac the folders look like `"/Users/sam/Documents/Centauri Notes"`.
   - **Default to "careful".** Only use "loose" if they clearly choose it after you explain: loose lets Claude install things, use the internet and write files almost anywhere without a pop-up.
   - Leave the phone page **off** unless they ask. If they turn it on, tell them the pairing code Setup prints, and that it only works through their own Tailscale network.
4. **Run the self-test:** `node test-solid.js`. It starts a second copy on a spare port. Report the result honestly, including failures.
5. **Start it:** Windows: `Start Centauri.cmd`. Mac: `"./Start Centauri.command"` (if Finder blocks a double-click, they right-click it → Open → Open, once). Or `node server.js` for the hidden server plus opening http://127.0.0.1:4747.
6. **Tell them what they see:** the two chat panels, the NOTE BOX, PROJECTS, CALENDAR, LAYOUT, the SYSTEMS panel and the RESTART button. `README.md` explains each.

## Rules while setting up
- Never change `config.json` values the person didn't ask about. Never turn on Hermes, ComfyUI or voice (`hermesEnabled`, `comfyEnabled`, `voiceEnabled`) unless they ask. Each needs its own program installed first, and `docs/recipes/` explains how.
- Never put a password or key in chat or in a file you write. Centauri has a SECRET box for that (see `README.md`).
- If a step fails, say exactly what failed and stop. Don't guess.
- After code changes to Centauri itself, the person presses RESTART in the SYSTEMS panel (or a full restart for page-only changes: Ctrl+F5).
- Their notes folder has its own `CLAUDE.md` (copied from `starter-vault/`) with the memory rules. Read that one when you work inside their notes.

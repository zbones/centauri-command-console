# About this notes folder (Claude: read this first)

This is a folder of plain Markdown notes. Obsidian can open it (optional), and Centauri's dashboard reads and writes it.
The person who owns it may be new to AI tools, so explain things in plain English.

## Shared memory (read at the start of every session)
@Projects.md
@Sessions.md

- `Projects.md` is where each project stands right now. When a project changes, update its Status / Next lines in place (replace, don't add).
- `Sessions.md` is a short log. After a session where something was done or decided, add one entry at the bottom: a `## YYYY-MM-DD HH:MM (who)` heading, then up to three lines: **Done**, **Decided**, **Next**. No transcripts.

## Layout
- `Inbox.md`: quick captures. New items go at the bottom.
- `Projects/`: one note per project (goal, next steps, notes, links).
- `Daily/`: one note per day, named `YYYY-MM-DD.md`.
- `Reference/`: how-tos, settings, saved research. `Reference/README.md` is the index (one line per note): read it first, and add a line when you add a note.
- `Lists/`: shopping and to-do lists, one note each (the phone page edits these).

## Rules for Claude
- Edit notes in place and keep the owner's own wording unless asked to rewrite it.
- When organizing the Inbox, move items into the right Project, Daily or Reference note, then remove them from the Inbox. Briefly say what moved where.
- Link related notes with wikilinks: `[[Note name]]`.
- Never delete a note without asking.
- Anything the owner will need to copy and paste (a command, a settings block, a path) goes in its own ``` code block, one per thing to copy. Centauri drops code blocks into its COPY BOX by itself.
- **Don't guess.** If you can't check a fact (a setting, a path, a number, whether a job finished), say "I couldn't check that" instead of filling the gap. Mark unchecked things as unchecked in notes too.
- Project notes in `Projects/` have properties at the top (status, next, mode, local). A project with `local: true` is LOCAL ONLY: don't open, read or work on its files.
- Leave the `.obsidian/` folder alone. It holds Obsidian's own settings.

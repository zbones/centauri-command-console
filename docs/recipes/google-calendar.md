# Recipe: show a shared Google Calendar in the CALENDAR panel

**What it adds:** a second color in the month grid (pale blue) showing a Google Calendar you can read, such as a family or team calendar. It is read-only: change events in Google, not here.

**Steps:**
1. In Google Calendar on the web: Settings, pick the calendar, then "Integrate calendar", and copy the **"Secret address in iCal format"**. That link is a private key to the calendar. Don't paste it in chat, in a note or in a public place.
2. Save it as a single line in `data/calendar-link.txt` (inside this folder; `data/` is never shared). The easiest safe way: ask Claude to open the SECRET box for it, or create the file yourself in Notepad.
3. Press RESTART. Centauri fetches it every 15 minutes and keeps the last good copy in `data/calendar-cache.ics`, so the grid still works offline.

**Check:** the key above the grid shows the calendar's real name, and its events appear in pale blue. The REFRESH button fetches it now.

**Not checked:** only Google's iCal link format was tried.

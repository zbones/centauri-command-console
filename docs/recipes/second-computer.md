# Recipe: a second always-on computer (the "Rylos" idea)

**The idea:** your main PC is not always on. A small always-on computer (a mini PC or an old laptop running Linux) can keep your phone page working when your main PC is off: lists, calendar, quick notes and Claude in TALK mode. The phone page already knows how to ask a second computer when the first doesn't answer.

**This is a recipe, not a built-in part.** The small server that runs on the second computer is not included in this package, so you build it with Claude:

```
I want a second always-on computer to serve my Centauri phone page when my main PC is off. It runs <Linux or Windows>. Build a small Node server for it that serves public/phone.html and a copy of my notes folder (lists, Inbox, Schedule.md), reachable only through my Tailscale network, with the same pairing code. Then show me how to tell the phone its address.
```

**What Claude should ask you first:** which computer; how the notes get there (Syncthing is a free way to keep a copy in sync); whether Claude should be able to answer there (it needs its own login, and TALK-only is the safe choice); how to shut it down cleanly.

**How the phone finds it:** the phone page only uses a second computer if its address was saved on the phone (`rylosUrl` in the phone page's saved settings). It never guesses a name.

**The name:** "Rylos" is just what the original author called theirs, from *The Last Starfighter*. Call yours anything.

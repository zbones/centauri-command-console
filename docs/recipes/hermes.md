# Recipe: Hermes (a free helper on your own graphics card)

**What it adds:** a second chat panel (HERMES) for quick notes, lookups and small jobs, running on your own computer, so it is free and private. It also adds the PRIVATE switch (nothing leaves the computer) and the TOOLS switches. Claude stays the builder; Hermes does the daily small stuff.

**What you need first (not included):**
- [Hermes](https://github.com/NousResearch) from Nous Research, installed and working on its own. Follow its own install notes; this recipe only plugs it in.
- [Ollama](https://ollama.com) with a small chat model pulled (any model that fits your graphics card). Ask Claude which size fits yours.
- An NVIDIA card helps a lot. Not checked: how it behaves without one.

**How to plug it in:** tell your Claude:

```
Add Hermes to my Centauri. Hermes is installed at <folder>. Ollama is running. Use the model <model name>. Set hermesEnabled to true in config.json, fill in hermesHome, hermesExe, hermesApi, ollamaApi and ollamaModel, then restart and run node test-solid.js.
```

**What Claude should ask you first (20-questions style):** which model; should it start with Windows; should small talk always stay local (it does by default); which tools (web search on or off).

**Settings in `config.json`:** `hermesEnabled`, `hermesHome`, `hermesExe`, `hermesApi` (default `http://127.0.0.1:8642`), `ollamaApi` (default `http://127.0.0.1:11434`), `ollamaModel`.

**How to test:** the HERMES light at the top turns on, the HERMES panel appears, and a message in CHAT mode gets a reply.

**Honest note:** the Hermes panel was built around one person's setup. Expect to ask Claude to adjust a few things.

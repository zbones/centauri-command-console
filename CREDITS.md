# Credits

Centauri Command Console was written with Claude Code. Some ideas came from other people's work. Thank you to them.
"Not checked" means the maker's name or license was not confirmed.

## Ideas borrowed (built fresh here; none of their code was copied unless it says so)
| What | From |
|---|---|
| REC button (hide private things while filming) | The "Recording Mode" idea by **Nate Herk** (repo `nateherkai/claude-code-mods`, MIT). Built from scratch here. |
| Needle dials for memory, usage and work | **Flightdeck** (GitHub project; maker not checked) |
| A phone view of the dashboard | **CloudCLI** (GitHub project; maker not checked) |
| "Map, not a pile": a short signpost file plus an index (`Reference/README.md`) | **Pav Rusovs**, and Karpathy-style folder indexes via **Chase AI** |
| Repeated jobs become buttons or skills (the monthly check-up idea) | **Chase AI**, **Nate Herk**, **Jack Roberts**, **Albert Olgaard** |
| "Agentic OS" thinking: skills + memory + routines matter more than the screen | The same group of YouTube builders |
| The name **Rylos** (for an always-on second computer) | Inspired by *The Last Starfighter*, the way other people name theirs "Jarvis" |

## Bundled files
| File | License |
|---|---|
| **Barlow Condensed** (`public/fonts/BarlowCondensed-*.ttf`), Copyright 2017 The Barlow Project Authors | SIL Open Font License 1.1 (`public/fonts/OFL-BarlowCondensed.txt`). Checked in the font files themselves. |
| **Share Tech Mono** (`public/fonts/ShareTechMono-Regular.ttf`), Copyright 2012 Carrois Type Design | SIL Open Font License 1.1 (`public/fonts/OFL-ShareTechMono.txt`). Checked in the font files themselves. |
| **Silero VAD** speech detector, the `vad-web` bundle and **ONNX Runtime Web** (`public/vendor/vad/`, only loaded when the optional voice add-on is on) | ONNX Runtime Web says "Licensed under the MIT License" in its own file (checked). **Not checked:** the `vad-web` bundle points to a `bundle.min.js.LICENSE.txt` that is not in the folder, and the Silero model's license was not looked up. Confirm both before publishing. |

## Free tools you can plug in (not included)
Hermes (Nous Research), Ollama, ComfyUI, FreeLLMAPI, Obsidian, Syncthing, Tailscale. Each has its own license and its own makers.

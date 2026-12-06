# Recipe: voice (talk to it, hear replies)

**What it adds:** a TALK button on each chat panel (hands-free, or push-to-talk for loud places), spoken replies with a highlight that follows the sentence, and SILENCE in the top bar to mute everything. Speech to text uses Whisper; speech out uses Piper. Both run on your own computer.

**What you need first (not included):**
- Python 3.10 or newer with `faster-whisper` and `piper-tts` installed (put them in their own virtual environment).
- A Piper voice file (an `.onnx` file with its `.onnx.json`). Piper's own site lists the voices and their licenses; pick one whose license suits you.
- A microphone. An NVIDIA graphics card makes Whisper fast; without one it runs on the processor (slower).

**How to plug it in:** tell your Claude:

```
Add voice to my Centauri. Create a Python environment for it, install faster-whisper and piper-tts, download a Piper voice, then set voiceEnabled to true in config.json and fill in voicePython, piperVoice and (if I have several mics) micName. Restart and test the TALK button.
```

**Settings in `config.json`:** `voiceEnabled`, `voicePython` (the environment's `python.exe`), `piperVoice` (the `.onnx` voice file), `micName` (part of your mic's name, optional).
Optional: `data/mic-hints.txt` is a list of unusual words (names, product words), separated by commas, so the mic spells them right.

**Not checked:** the first start downloads the Whisper model (about 1.6 GB). The speech-detection files in `public/vendor/vad/` load only when voice is on; see `CREDITS.md` for their license status.

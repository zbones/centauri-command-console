"""Centauri voice worker: keeps Whisper (speech-to-text) and Piper (text-to-speech) loaded.

Laptop: runs with Hermes's own Python so it reuses Hermes's Piper voice.
Desktop: runs with Centauri's own voice-venv (voicePython in config.json) and calls Piper directly. Whisper is loaded here directly,
on the graphics card (NVIDIA libraries live in Centauri\\cuda), and stays loaded until Centauri stops.
If the graphics card can't be used it falls back to the processor, like before.
Protocol: one JSON request per line on stdin, one reply per line on stdout prefixed with @@C@@.
  {"id": 1, "op": "stt", "path": "C:/.../clip.webm"}  -> {"id": 1, "ok": true, "text": "..."}
  {"id": 2, "op": "tts", "text": "hi", "out": "C:/.../reply.wav"} -> {"id": 2, "ok": true, "path": "..."}
"""
import json
import os
import sys
import threading
import time

REPLY = sys.stdout
sys.stdout = sys.stderr  # anything Hermes prints goes to stderr, keeping our replies clean

HERE = os.path.dirname(os.path.abspath(__file__))
for lib in ("cublas", "cudnn"):
    b = os.path.join(HERE, "cuda", "nvidia", lib, "bin")
    if os.path.isdir(b):
        os.add_dll_directory(b)
        os.environ["PATH"] = b + os.pathsep + os.environ.get("PATH", "")

PIPER_VOICE = os.environ.get("CENTAURI_PIPER_VOICE", "")
OWN_PYTHON = os.environ.get("CENTAURI_OWN_PYTHON") == "1"
_piper = None


def piper_speak(text, out):
    """Desktop: Centauri's own Python calls Piper directly (no Hermes needed). Returns the same JSON shape as Hermes."""
    global _piper
    if not PIPER_VOICE or not os.path.isfile(PIPER_VOICE):
        return json.dumps({"success": False, "error": "No Piper voice is set up yet (piperVoice in config.json)."})
    import wave
    from piper import PiperVoice
    if _piper is None:
        _piper = PiperVoice.load(PIPER_VOICE)
    with wave.open(out, "wb") as w:
        _piper.synthesize_wav(text, w)
    return json.dumps({"success": True, "file_path": out})


if OWN_PYTHON:
    text_to_speech_tool = lambda text, output_path: piper_speak(text, output_path)  # noqa: E731
else:  # laptop: reuse Hermes's Piper voice through Hermes's own code
    sys.path.insert(0, os.getcwd())
    from tools.tts_tool import text_to_speech_tool  # noqa: E402

# large-v3-turbo copes with background music far better than "small" and is still fast on the GPU.
# The first start downloads it once (~1.6 GB). If it won't load on the GPU, "small" is used instead.
MODEL = os.environ.get("CENTAURI_WHISPER", "large-v3-turbo")
FALLBACK = "small"
# Optional: a text file of words the mic should expect (names, product words), comma separated. Path in CENTAURI_HINTS.
HINTS_FILE = os.environ.get("CENTAURI_HINTS", "")
whisper = None
whisper_where = "loading"
whisper_lock = threading.Lock()


def log(*a):
    print("[voice]", *a, file=sys.stderr, flush=True)


def load_whisper():
    """Load Whisper on the GPU and run it once on silence (the first run compiles the GPU code, ~7 s).
    Tries the big model on the GPU, then "small" on the GPU, then "small" on the processor."""
    global whisper, whisper_where, MODEL
    import numpy as np
    from faster_whisper import WhisperModel
    with whisper_lock:
        t = time.time()
        for name, device, ctype in ((MODEL, "cuda", "float16"), (FALLBACK, "cuda", "float16"), (FALLBACK, "cpu", "int8")):
            try:
                m = WhisperModel(name, device=device, compute_type=ctype)
                list(m.transcribe(np.zeros(16000, dtype=np.float32), language="en")[0])
                whisper, whisper_where, MODEL = m, "gpu" if device == "cuda" else "cpu", name
                break
            except Exception as e:  # missing model / no GPU libraries / card full: try the next option
                log(f"Whisper '{name}' on {device} failed:", e)
        log(f"Whisper '{MODEL}' ready on {whisper_where} in {time.time() - t:.1f}s")


# Words to expect (optional): the file named in CENTAURI_HINTS, so unusual names come out spelled right.
# Whisper only takes a short hint, so it is cut to about 700 letters. Re-read at most once a minute.
_hints = {"at": 0, "text": ""}


def hint_words():
    if time.time() - _hints["at"] < 60:
        return _hints["text"]
    text = ""
    if HINTS_FILE:
        try:
            text = open(HINTS_FILE, encoding="utf-8").read().replace(chr(10), ", ").strip()[:700]
        except OSError:
            text = ""
    _hints.update(at=time.time(), text=text)
    return _hints["text"]


def read_audio(path):
    """Read the recording (webm or wav) into 16 kHz mono sound for Whisper.
    Done here instead of inside faster-whisper, because faster-whisper 1.2.1 passes a setting
    ("metadata_errors") that newer PyAV versions (19+) no longer accept, which broke the mic."""
    import av
    import numpy as np
    resampler = av.audio.resampler.AudioResampler(format="s16", layout="mono", rate=16000)
    parts = []
    with av.open(path, mode="r") as container:
        frames = container.decode(audio=0)
        while True:
            try:
                frame = next(frames)
            except StopIteration:
                break
            except av.error.InvalidDataError:  # a damaged bit of the recording: skip it
                continue
            frame.pts = None
            parts.extend(f.to_ndarray().reshape(-1) for f in resampler.resample(frame))
        parts.extend(f.to_ndarray().reshape(-1) for f in resampler.resample(None))  # flush the last bit
    if not parts:
        return np.zeros(0, dtype=np.float32)
    return np.concatenate(parts).astype(np.float32) / 32768.0


def transcribe(path):
    path = read_audio(path)
    hints = hint_words()
    with whisper_lock:  # waits for the warm-up if it's still running
        # condition_on_previous_text=False stops Whisper feeding its own mistakes back in,
        # which is what makes it loop ("D-mail, D-mail, D-mail...") over loud music.
        opts = dict(language="en", beam_size=5, vad_filter=True, condition_on_previous_text=False)
        try:
            segs, _ = whisper.transcribe(path, hotwords=hints or None, **opts)
        except TypeError:  # older faster-whisper: no hotwords, use the prompt instead
            segs, _ = whisper.transcribe(path, initial_prompt=("Artists: " + hints) if hints else None, **opts)
        return squash_repeats(" ".join(s.text.strip() for s in segs).strip())


def squash_repeats(text):
    """If a word or short phrase repeats more than 3 times in a row, keep it twice. Real speech never does that."""
    import re
    return re.sub(r"\b((?:[\w'-]+[,.!?]?\s+){1,4}?)\1{3,}", r"\1\1", text + " ", flags=re.I).strip()


def reply(obj):
    REPLY.write("@@C@@" + json.dumps(obj) + "\n")
    REPLY.flush()


threading.Thread(target=load_whisper, daemon=True).start()
time.sleep(0.2)  # let the warm-up grab the lock first
reply({"id": 0, "ok": True, "ready": True})

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
    except json.JSONDecodeError:
        continue
    rid = req.get("id")
    try:
        if req.get("op") == "stt":
            t = time.time()
            text = transcribe(req["path"])
            reply({"id": rid, "ok": True, "text": text, "where": whisper_where, "secs": round(time.time() - t, 2)})
        elif req.get("op") == "tts":
            r = json.loads(text_to_speech_tool(req["text"], output_path=req["out"]))
            if r.get("success"):
                reply({"id": rid, "ok": True, "path": r.get("file_path") or req["out"]})
            else:
                reply({"id": rid, "ok": False, "error": r.get("error") or "speech failed"})
        elif req.get("op") == "info":
            reply({"id": rid, "ok": True, "whisper": whisper_where, "model": MODEL})
        else:
            reply({"id": rid, "ok": False, "error": "unknown op"})
    except Exception as e:  # keep the worker alive no matter what
        reply({"id": rid, "ok": False, "error": f"{type(e).__name__}: {e}"})

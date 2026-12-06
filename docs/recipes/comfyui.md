# Recipe: ComfyUI (free pictures and video on your own graphics card)

**What it adds:** a COMFYUI switch in SYSTEMS (start and stop it), a COMFY light at the top, a job counter, and the GALLERY panel that shows what ComfyUI has made (view big, check several, delete to the Recycle Bin, organize into folders, send checked pictures straight to Claude or the LAYOUT panel).

**What you need first (not included):** [ComfyUI](https://www.comfy.org) installed and working (the Windows portable version is the easiest) and a graphics card that can run the models you want.

**How to plug it in:** tell your Claude:

```
Add ComfyUI to my Centauri. ComfyUI is in <folder> and I start it with <the .bat file>. Set comfyEnabled to true in config.json and fill in comfyDir, comfyStart, comfyOutput and comfyUrl, then restart and run node test-solid.js.
```

**Settings in `config.json`:** `comfyEnabled`, `comfyDir` (the ComfyUI folder), `comfyStart` (the .bat that starts it, e.g. `run_nvidia_gpu.bat`), `comfyOutput` (its `output` folder), `comfyUrl` (default `http://127.0.0.1:8188`).

**What Claude should ask you first:** what you want to make (pictures, short videos, both); how much video memory you have; whether the ComfyUI drive is always plugged in (the self-check warns if it is missing).

**How to test:** the COMFYUI switch lights when ComfyUI is running; the GALLERY panel lists the newest files in `comfyOutput`.

**Tip:** if you also run Hermes or voice, they share the graphics card. Turn them off before big picture or video jobs (the HERMES switch in SYSTEMS does this).

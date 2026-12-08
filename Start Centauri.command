#!/bin/bash
# Mac: starts Centauri (if it is not running yet) and opens its window. Double-click it in Finder.
# The Windows version of this file is "Start Centauri.cmd".
cd "$(dirname "$0")" || exit 1

# Finder starts this with a short PATH; add the usual places Node is installed.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo "Node is not installed. Get it from https://nodejs.org (version 22 or newer), then try again."
  read -r -p "Press Enter to close."
  exit 1
fi

if [ ! -f config.json ]; then
  echo "Centauri is not set up yet. Running Setup first..."
  node setup.js
  if [ ! -f config.json ]; then read -r -p "Press Enter to close."; exit 1; fi
fi

PORT=$(node -e "try{process.stdout.write(String(require('./config.json').port||4747))}catch{process.stdout.write('4747')}")
URL="http://127.0.0.1:$PORT"
up() { curl -s -o /dev/null -m 2 "$URL/"; }

if ! up; then
  mkdir -p data
  # nohup: Centauri keeps running after this Terminal window is closed.
  nohup node server.js > data/server.log 2> data/server.log.err < /dev/null &
  disown
  for _ in $(seq 1 30); do up && break; sleep 0.3; done
fi

# Own window, no address bar or tabs (Chrome or Edge "app mode"). Without either, the default browser opens a tab.
if [ -d "/Applications/Google Chrome.app" ]; then
  open -na "Google Chrome" --args --app="$URL"
elif [ -d "/Applications/Microsoft Edge.app" ]; then
  open -na "Microsoft Edge" --args --app="$URL"
else
  open "$URL"
fi
echo "Centauri is running. You can close this window."

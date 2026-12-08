#!/bin/bash
# Mac: asks a few questions and writes config.json. Double-click it in Finder; run it again any time to change an answer.
# The Windows version of this file is "Setup.cmd".
cd "$(dirname "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$PATH"
if command -v node >/dev/null 2>&1; then
  node setup.js
else
  echo "Node is not installed. Get it from https://nodejs.org (version 22 or newer), then try again."
fi
read -r -p "Press Enter to close."

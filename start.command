#!/bin/bash
# Double-click to start the MineskiBR server.
cd "$(dirname "$0")" || exit 1

# Finder-launched shells may not have node on PATH
export PATH="/usr/local/bin:/opt/homebrew/bin:$HOME/.nvm/versions/node/$(ls "$HOME/.nvm/versions/node" 2>/dev/null | tail -1)/bin:$PATH"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js not found. Install it from https://nodejs.org"
  read -n 1 -s -r -p "Press any key to close..."
  exit 1
fi

[ -d node_modules ] || npm install

echo "Starting MineskiBR server (Ctrl+C to stop)..."
node server.js
echo
read -n 1 -s -r -p "Server stopped. Press any key to close..."

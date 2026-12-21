#!/bin/bash
# Double-click on a Mac to run Together on this computer.
cd "$(dirname "$0")/server" || exit 1
if ! command -v node >/dev/null; then
  echo "Together needs Node.js. Install it from https://nodejs.org, then open this file again."
  read -r -p "Press Enter to close."
  exit 1
fi
[ -d node_modules/ws ] || npm install --omit=dev || exit 1
(sleep 1.5; open "http://localhost:3000") &
node index.js

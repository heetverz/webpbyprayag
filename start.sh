#!/bin/sh
# Linux / macOS launcher. Add --network to let other devices on the network open it.
cd "$(dirname "$0")" || exit 1
command -v node >/dev/null 2>&1 || { echo "Node.js was not found. Install it from https://nodejs.org"; exit 1; }
exec node server/server.js --open "$@"

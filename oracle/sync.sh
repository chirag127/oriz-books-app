#!/usr/bin/env bash
# Pull the private library repo into the WebDAV folder. Reading progress now lives in the Readest app,
# so nothing is posted to the Worker API.
# Run from cron, e.g. */30 * * * * cd ~/oriz-books/oracle && ./sync.sh >> sync.log 2>&1
set -euo pipefail
cd "$(dirname "$0")"
set -a; . ./.env; set +a

if [ -d library/.git ]; then git -C library pull --ff-only; else git clone --depth 1 "$LIBRARY_REPO" library; fi

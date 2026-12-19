#!/usr/bin/env bash
# Pull the private library repo into the WebDAV folder, then push positions to the Worker API.
# Positions file: library/positions.json written by you or a KOReader export, shape
#   [{"book_id": 3, "percent": 42.5, "device": "moon"}]
# Run from cron, e.g. */30 * * * * cd ~/oriz-books/oracle && ./sync.sh >> sync.log 2>&1
set -euo pipefail
cd "$(dirname "$0")"
set -a; . ./.env; set +a

if [ -d library/.git ]; then git -C library pull --ff-only; else git clone --depth 1 "$LIBRARY_REPO" library; fi

[ -f library/positions.json ] || { echo "no positions.json"; exit 0; }
jq -c '.[]' library/positions.json | while read -r row; do
  id=$(jq -r .book_id <<<"$row")
  curl --fail-with-body -sS -X POST "$API_BASE/api/books/$id/progress" \
    -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
    -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
    -H 'content-type: application/json' \
    -d "$(jq -c '{percent, device: (.device // "oracle")}' <<<"$row")"
  echo
done

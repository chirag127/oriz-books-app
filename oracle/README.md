# Oracle sidecar (manual, not deployed)

WebDAV for Moon+ Reader Pro and a KOReader kosync server. Both listen on the Tailscale IP only.

## Setup

1. Install Docker, Tailscale, git and jq on the Oracle VM (free tier).
2. `cp .env.example .env`. Set `TS_IP` to `tailscale ip -4`. Set a WebDAV password.
3. Add a read-only deploy key for `chirag127/oriz-books-library` to the VM.
4. `docker compose up -d`.
5. Moon+ Reader Pro: Sync, WebDAV, `http://<TS_IP>:8080/`, your user and password. The phone must be on Tailscale.
6. KOReader: Progress sync, custom server `http://<TS_IP>:7200`, register a user.
7. Put the public Firebase web API key and the owner account's Firebase refresh token in `.env`. `sync.sh` trades the refresh token for a 1-hour ID token on each run. Keep `.env` private (chmod 600).
8. `chmod +x sync.sh` and add the cron line from the top of `sync.sh`.

Check that nothing listens on the public IP: `ss -ltnp | grep -E '8080|7200'` should show only the 100.x address.

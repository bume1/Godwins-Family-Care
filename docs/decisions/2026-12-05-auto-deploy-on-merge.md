# Auto-deploy on merge (2026-12-05)

Owner-directed: rebuilding the EC2 container by hand after every merge was a
manual step, and the AWS console stopped opening for Claude's browsers.

## What changed
- `deploy/autodeploy.sh`, run every 2 minutes by a systemd timer on the EC2
  box, fetches `main` and, when it moved, fast-forwards `/opt/gfc/app` and runs
  `docker compose up -d --build`. A merge is live within a few minutes.
- `/healthz` now reports `version`, the commit the running image was built
  from (written to the untracked `BUILD_SHA` file before each build, since the
  image carries no `.git`). This is how anyone, Claude included, confirms a
  deploy from the browser without a terminal.

## Must not undo
- Fast-forward only. Local edits to tracked files on the server, or a diverged
  checkout, are REFUSED and logged, never overwritten.
- A failed build changes nothing: compose builds before it replaces the
  running container, and `BUILD_SHA` is put back.
- Git runs as the checkout's owner, never root, so a manual `git pull` still works.
- One run at a time (flock). The script body is one function so a pull that
  edits the script mid-run cannot run half-old lines.
- No credentials: the repo is public and fetched over HTTPS.

## Install (once, on the EC2 box)
    cd /opt/gfc/app && git pull -q && sudo bash deploy/install-autodeploy.sh

Logs: `journalctl -u gfc-autodeploy.service -n 50`. Turn off:
`sudo systemctl disable --now gfc-autodeploy.timer`.

## Verified
`test/autodeploy.test.js` runs the real script against a throwaway origin and
a stub docker: first deploy, no-op when nothing changed, merge pulled and
confirmed live, local edits refused, failed build, unconfirmed build, and the
lock. `/healthz` version read back from a booted server.

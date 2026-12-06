#!/usr/bin/env bash
# GFC auto-deploy: rebuilds the app on the EC2 box whenever main moves.
#
# Run every 2 minutes by gfc-autodeploy.timer (see install-autodeploy.sh).
# It needs no credentials: the repo is fetched over HTTPS, and Docker runs
# locally. A merge to main is live a few minutes later with nobody pasting
# anything into a terminal.
#
# Safe by construction:
#   - one run at a time (flock), so a slow build is never started twice;
#   - fast-forward only: if the server's copy has local edits or has diverged,
#     it refuses and logs why, and touches nothing;
#   - `docker compose up -d --build` builds BEFORE it replaces anything, so a
#     failed build leaves the running app as it was;
#   - git runs as the owner of the checkout, never root, so a later manual
#     `git pull` by that user still works.
#
# The app port is not published on the host (Caddy reaches it over the
# compose network), so health is read from INSIDE the app container unless
# HEALTH_URL is given.
#
# Settings can be overridden for testing: APP_DIR, BRANCH, HEALTH_URL,
# APP_SERVICE, DOCKER, LOCK_FILE, HEALTH_TRIES, HEALTH_WAIT.
set -uo pipefail

# The whole body is one function, read in full before it runs, so a pull that
# changes this very file mid-run cannot make bash execute half-old lines.
main() {

APP_DIR="${APP_DIR:-/opt/gfc/app}"
BRANCH="${BRANCH:-main}"
HEALTH_URL="${HEALTH_URL:-}"
APP_SERVICE="${APP_SERVICE:-app}"
DOCKER="${DOCKER:-docker}"
LOCK_FILE="${LOCK_FILE:-/run/lock/gfc-autodeploy.lock}"
HEALTH_TRIES="${HEALTH_TRIES:-30}"
HEALTH_WAIT="${HEALTH_WAIT:-5}"

read_health() {
  if [ -n "$HEALTH_URL" ]; then curl -fsS --max-time 5 "$HEALTH_URL"
  else "$DOCKER" compose exec -T "$APP_SERVICE" wget -qO- -T 5 http://127.0.0.1:3000/healthz
  fi
}
log() { echo "[gfc-autodeploy] $(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }

exec 9>"$LOCK_FILE" || { log "cannot open lock file $LOCK_FILE"; exit 1; }
if ! flock -n 9; then log "another deploy is still running; skipping"; exit 0; fi

cd "$APP_DIR" || { log "app directory $APP_DIR not found"; exit 1; }

# Run git as whoever owns the checkout, so root never takes ownership of files.
OWNER="$(stat -c %U "$APP_DIR/.git")"
as_owner() {
  if [ "$(id -un)" = "$OWNER" ]; then "$@"; else sudo -u "$OWNER" -H "$@"; fi
}

if ! as_owner git fetch -q origin "$BRANCH"; then log "git fetch failed; will retry next run"; exit 1; fi
LOCAL="$(as_owner git rev-parse HEAD)"
REMOTE="$(as_owner git rev-parse "origin/$BRANCH")"
DEPLOYED="$(cat "$APP_DIR/BUILD_SHA" 2>/dev/null || true)"

if [ "$LOCAL" = "$REMOTE" ] && [ "$DEPLOYED" = "$REMOTE" ]; then exit 0; fi

if [ "$LOCAL" != "$REMOTE" ]; then
  if [ -n "$(as_owner git status --porcelain --untracked-files=no)" ]; then
    log "REFUSED: tracked files on the server have local edits; not pulling. Run 'git status' in $APP_DIR."
    exit 1
  fi
  if ! as_owner git merge --ff-only -q "origin/$BRANCH"; then
    log "REFUSED: the server's copy has diverged from origin/$BRANCH; not pulling."
    exit 1
  fi
  log "pulled ${LOCAL:0:7} -> ${REMOTE:0:7}"
fi

# The image has no .git, so the commit it was built from rides in this file
# and /healthz reports it. Written before the build so the image carries it.
echo "$REMOTE" > "$APP_DIR/BUILD_SHA"

log "building ${REMOTE:0:7}"
if ! "$DOCKER" compose up -d --build; then
  log "BUILD FAILED for ${REMOTE:0:7}; the running app was left as it was"
  echo "$DEPLOYED" > "$APP_DIR/BUILD_SHA"
  exit 1
fi

for _ in $(seq 1 "$HEALTH_TRIES"); do
  if read_health 2>/dev/null | grep -q "${REMOTE:0:12}"; then
    log "LIVE ${REMOTE:0:7} (healthz confirms)"
    exit 0
  fi
  sleep "$HEALTH_WAIT"
done
log "WARNING: ${REMOTE:0:7} built, but $HEALTH_URL did not report it in time"
  log "(the build itself succeeded; check: docker compose ps, docker compose logs $APP_SERVICE)"
exit 1
}
main "$@"; exit $?

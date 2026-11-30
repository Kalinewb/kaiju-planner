#!/usr/bin/env bash
# kaiju-autoupdate: keeps Kaiju Planner on the commit that the `deploy` branch points to.
#
#   kaiju-autoupdate enable    turn automatic updates on
#   kaiju-autoupdate disable   turn them off
#   kaiju-autoupdate status    show what is running and what happened last
#   kaiju-autoupdate check     look for an update now (the timer runs this every 5 minutes)
#   kaiju-autoupdate install   (re)install this script and its timer from /opt/kaiju-planner/deploy
#
# Every path and the health URL can be overridden with environment variables so the logic can be tested
# without root (see deploy/test-autoupdate.sh).
set -u

APP_DIR="${KAIJU_APP_DIR:-/opt/kaiju-planner}"
DATA_DIR="${KAIJU_DATA:-/var/lib/kaiju-planner}"
STATE_DIR="${KAIJU_STATE_DIR:-$DATA_DIR/autoupdate}"
BRANCH="${KAIJU_DEPLOY_BRANCH:-deploy}"
SERVICE="${KAIJU_SERVICE:-kaiju-planner}"
HEALTH_URL="${KAIJU_HEALTH_URL:-http://127.0.0.1:3210/api/health}"
HEALTH_SECONDS="${KAIJU_HEALTH_SECONDS:-60}"
HEALTH_INTERVAL="${KAIJU_HEALTH_INTERVAL:-2}"
BIN_DIR="${KAIJU_BIN_DIR:-/usr/local/bin}"
UNIT_DIR="${KAIJU_UNIT_DIR:-/etc/systemd/system}"
COPIES_DIR="$DATA_DIR/pre-update-copies"
DB="$DATA_DIR/kaiju.db"
LOG="$STATE_DIR/autoupdate.log"
RESULT="$STATE_DIR/last-result.json"
TIMER="kaiju-autoupdate.timer"

log() { mkdir -p "$STATE_DIR"; printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>"$LOG"; }
say() { printf '%s\n' "$*"; }

need_root() {
  if [[ "${KAIJU_SKIP_ROOT_CHECK:-}" != 1 && "$(id -u)" != 0 ]]; then
    say "This needs to run as root. In the container console you already are; otherwise put 'sudo' in front."
    exit 1
  fi
}

own() { id kaiju >/dev/null 2>&1 && chown -R kaiju:kaiju "$@" 2>/dev/null; return 0; }
short() { printf '%s' "${1:0:7}"; }
read_file() { [[ -f "$1" ]] && head -n 1 "$1" || true; }
app_git() { git -C "$APP_DIR" "$@"; }

# ── result record (read by the app: /api/deploy-status) ───────────────────────
write_result() { # result commit previous reason
  mkdir -p "$STATE_DIR"
  local reason="${4//[\"\\]/ }"
  printf '{"result":"%s","commit":"%s","previous":"%s","time":"%s","reason":"%s"}\n' \
    "$1" "$2" "$3" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$reason" >"$RESULT.tmp" && mv "$RESULT.tmp" "$RESULT"
  own "$STATE_DIR"
}

# ── pieces ────────────────────────────────────────────────────────────────────
# A short fingerprint of the database layout (tables and columns, not the data). It tells us whether starting the
# new version changed the layout, which decides how a rollback treats the database.
schema_fingerprint() {
  [[ -f "$DB" ]] || { echo none; return; }
  node --disable-warning=ExperimentalWarning -e '
    const { DatabaseSync } = require("node:sqlite"); const { createHash } = require("node:crypto");
    const db = new DatabaseSync(process.argv[1], { readOnly: true });
    const rows = db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all();
    console.log(createHash("sha256").update(JSON.stringify(rows)).digest("hex").slice(0, 16));
  ' "$DB" 2>>"$LOG" || echo unreadable
}

build_app() {
  ( cd "$APP_DIR" && npm ci && npm run build && npm prune --omit=dev ) >>"$LOG" 2>&1
}

# Waits until /api/health answers 200 (up to HEALTH_SECONDS).
health_ok() {
  local deadline=$((SECONDS + HEALTH_SECONDS)) body
  while :; do
    if body="$(curl -fsS --max-time 5 "$HEALTH_URL" 2>>"$LOG")" && [[ "$body" == *'"ok":true'* ]]; then
      return 0
    fi
    (( SECONDS >= deadline )) && return 1
    sleep "$HEALTH_INTERVAL"
  done
}

save_db_copy() { # label -> prints path of the copy ("" when there is no database)
  [[ -f "$DB" ]] || return 0
  mkdir -p "$COPIES_DIR" || return 1
  local stamp dest n=2
  stamp="$(date +%Y%m%d-%H%M%S)"; dest="$COPIES_DIR/kaiju-$stamp-$1.db"
  while [[ -e "$dest" ]]; do dest="$COPIES_DIR/kaiju-$stamp-$1-$n.db"; n=$((n + 1)); done
  cp -n "$DB" "$dest" || return 1
  own "$COPIES_DIR"
  printf '%s' "$dest"
}

install_files() {
  local src="$APP_DIR/deploy"
  [[ -f "$src/kaiju-autoupdate.sh" ]] || { say "Cannot find $src/kaiju-autoupdate.sh"; return 1; }
  mkdir -p "$BIN_DIR" "$UNIT_DIR"
  # Copy to a new file and rename it, so a copy of this script that is running right now is not cut in half.
  cp "$src/kaiju-autoupdate.sh" "$BIN_DIR/.kaiju-autoupdate.new" && chmod 755 "$BIN_DIR/.kaiju-autoupdate.new" \
    && mv "$BIN_DIR/.kaiju-autoupdate.new" "$BIN_DIR/kaiju-autoupdate"
  cp "$src/kaiju-autoupdate.service" "$src/kaiju-autoupdate.timer" "$UNIT_DIR/"
  systemctl daemon-reload
}

# ── the update ────────────────────────────────────────────────────────────────
# Put the previous version back. The database is only restored when it has to be (see the README).
rollback() { # previous target pre_copy fp_before reason
  local prev="$1" target="$2" pre_copy="$3" fp_before="$4" reason="$5"
  log "Update to $(short "$target") failed ($reason). Going back to $(short "$prev")."
  systemctl stop "$SERVICE"
  local fp_after; fp_after="$(schema_fingerprint)"

  local back_ok=1
  { app_git reset --hard "$prev" >>"$LOG" 2>&1 && build_app; } || back_ok=0
  systemctl start "$SERVICE"
  if (( back_ok )) && health_ok; then
    if [[ "$fp_after" != "$fp_before" ]]; then
      log "Rolled back. The database was kept as it is now (the new version changed its layout; the old version runs on it fine). Nothing written since the update was lost. A copy from before the update: ${pre_copy:-none}"
    else
      log "Rolled back. The database was not touched by the failed update, so it was kept as it is."
    fi
    echo "$target" >>"$STATE_DIR/failed-commits"
    printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$(short "$target"): $reason. Rolled back to $(short "$prev")." >"$STATE_DIR/last-failure"
    write_result failed "$target" "$prev" "$reason; rolled back to the previous version"
    return 0
  fi

  # The old code does not come up either. If the update changed the database layout, the old code may be unable to
  # read it: put the pre-update copy back, and keep what was written since in a file of its own.
  if [[ "$fp_after" != "$fp_before" && -n "$pre_copy" && -f "$pre_copy" ]]; then
    systemctl stop "$SERVICE"
    local kept
    kept="$COPIES_DIR/kaiju-written-after-failed-update-$(date +%Y%m%d-%H%M%S).db"
    if cp -n "$DB" "$kept" && cp "$pre_copy" "$DB"; then
      own "$COPIES_DIR" "$DB"
      log "The previous version could not read the updated database. Restored the copy from before the update. Anything written after the update started is NOT in the live database; it is saved in $kept"
      systemctl start "$SERVICE"
      if health_ok; then
        echo "$target" >>"$STATE_DIR/failed-commits"
        printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$(short "$target"): $reason. Rolled back to $(short "$prev") and restored the database copy; newer data is in $kept" >"$STATE_DIR/last-failure"
        write_result failed "$target" "$prev" "$reason; rolled back and database copy restored"
        return 0
      fi
    fi
  fi

  echo "$target" >>"$STATE_DIR/failed-commits"
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$(short "$target"): $reason. Rollback to $(short "$prev") did NOT bring the app back. Needs a manual fix (see the README)." >"$STATE_DIR/last-failure"
  write_result failed "$target" "$prev" "$reason; rollback failed, manual fix needed"
  log "Rollback did not bring the app back. Manual fix needed: see the README section 'Automatic updates'."
  return 1
}

check() {
  need_root
  mkdir -p "$STATE_DIR"; own "$STATE_DIR"
  exec 9>"$STATE_DIR/lock"
  command -v flock >/dev/null && { flock -n 9 || exit 0; }

  [[ -d "$APP_DIR/.git" ]] || { log "No git checkout in $APP_DIR; nothing to update."; return 0; }
  local prev target
  prev="$(app_git rev-parse HEAD)" || { log "Cannot read the running commit."; return 1; }

  if ! app_git fetch --depth 1 origin "$BRANCH" >>"$LOG" 2>&1; then
    log "Could not reach GitHub or there is no '$BRANCH' branch yet. Will try again later."
    return 0
  fi
  target="$(app_git rev-parse FETCH_HEAD)" || return 0

  if [[ "$target" == "$prev" ]]; then
    [[ "$(read_file "$STATE_DIR/last-good")" == "$prev" ]] || echo "$prev" >"$STATE_DIR/last-good"
    return 0
  fi
  if grep -qx "$target" "$STATE_DIR/failed-commits" 2>/dev/null; then
    return 0   # this exact commit already failed here; wait for a new one
  fi

  log "New version $(short "$target") found (running $(short "$prev")). Updating."
  local fp_before pre_copy
  systemctl stop "$SERVICE"
  if ! pre_copy="$(save_db_copy "$(short "$prev")")"; then
    log "Could not save a copy of the database. Not updating."
    systemctl start "$SERVICE"
    return 1
  fi
  fp_before="$(schema_fingerprint)"
  [[ -n "$pre_copy" ]] && log "Saved a database copy: $pre_copy"

  local reason=""
  if ! app_git reset --hard "$target" >>"$LOG" 2>&1; then reason="could not unpack the new version"
  elif ! build_app; then reason="the new version did not build"
  fi
  if [[ -n "$reason" ]]; then
    rollback "$prev" "$target" "$pre_copy" "$fp_before" "$reason"; return $?
  fi

  systemctl start "$SERVICE"
  if ! health_ok; then
    rollback "$prev" "$target" "$pre_copy" "$fp_before" "the new version did not answer within ${HEALTH_SECONDS} seconds"; return $?
  fi

  echo "$target" >"$STATE_DIR/last-good"
  write_result ok "$target" "$prev" "updated"
  log "Updated to $(short "$target"). The app is answering."
  install_files >>"$LOG" 2>&1 || log "Could not refresh the update script (the old one keeps working)."
  # Keep the log short.
  if [[ -f "$LOG" ]] && (( $(wc -l <"$LOG") > 400 )); then tail -n 200 "$LOG" >"$LOG.tmp" && mv "$LOG.tmp" "$LOG"; fi
  return 0
}

# ── owner commands ────────────────────────────────────────────────────────────
timer_enabled() { systemctl is-enabled "$TIMER" >/dev/null 2>&1; }

enable_cmd() {
  need_root
  install_files || exit 1
  systemctl enable --now "$TIMER"
  say "Automatic updates are ON."
  say "Every 5 minutes this container checks GitHub for a new tested version and installs it by itself."
  say "Before each update it saves a copy of your data. If a new version does not start, it goes back to the old one."
  say "Turn it off any time with: kaiju-autoupdate disable"
}

disable_cmd() {
  need_root
  systemctl disable --now "$TIMER" 2>/dev/null
  say "Automatic updates are OFF. Nothing will be changed unless you update by hand."
  say "Turn them on again with: kaiju-autoupdate enable"
}

status_cmd() {
  if timer_enabled; then say "Automatic updates: ON"; else say "Automatic updates: OFF (turn on with: kaiju-autoupdate enable)"; fi
  local running; running="$(app_git rev-parse HEAD 2>/dev/null || echo unknown)"
  say "Running version:    $(short "$running")"
  local good; good="$(read_file "$STATE_DIR/last-good")"
  say "Last good version:  ${good:+$(short "$good")}${good:-none recorded yet}"
  if [[ -f "$STATE_DIR/last-failure" ]]; then say "Last problem:       $(read_file "$STATE_DIR/last-failure")"; else say "Last problem:       none"; fi
  if [[ -f "$LOG" ]]; then say ""; say "Recent activity:"; tail -n 5 "$LOG" | sed 's/^/  /'; fi
}

usage() {
  say "Usage: kaiju-autoupdate enable | disable | status | check | install"
  say "  enable   turn automatic updates on"
  say "  disable  turn automatic updates off"
  say "  status   show what is running and what happened last"
  say "  check    look for an update right now"
}

case "${1:-}" in
  enable) enable_cmd ;;
  disable) disable_cmd ;;
  status) status_cmd ;;
  check) check ;;
  install) need_root; install_files && say "Installed. Turn it on with: kaiju-autoupdate enable" ;;
  *) usage; [[ -z "${1:-}" ]] ;;
esac

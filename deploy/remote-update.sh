#!/usr/bin/env bash
# Run on the container by the build loop on the laptop, as root, over SSH:
#
#   ssh root@<host> bash -s -- <sha> [--rollback-to <sha>] < deploy/remote-update.sh
#
#   <sha>              full 40-character commit to deploy. Only moves forward: the running commit must be an
#                      ancestor of it.
#   --rollback-to <sha>  the only way to go backwards, and only to a commit this script deployed before.
#                      <sha> may be left out when this is used.
#
# The last line printed is one JSON object:
#   {"result":"deployed"|"rolled_back"|"refused"|"failed","commit":...,"previous":...,"message":...}
# Exit status is 0 only for "deployed".
#
# Paths and the health URL can be overridden with environment variables so the logic can be tested without root.

main() {
  exec </dev/null   # the script itself arrives on stdin; keep git and npm away from it
  set -u

  APP_DIR="${KAIJU_APP_DIR:-/opt/kaiju-planner}"
  DATA_DIR="${KAIJU_DATA:-/var/lib/kaiju-planner}"
  STATE_DIR="${KAIJU_DEPLOY_STATE:-/var/lib/kaiju-deploy}"   # root's own; the app user must not be able to write here
  LOCK="${KAIJU_UPDATE_LOCK:-/run/kaiju-planner-update.lock}"
  SERVICE="${KAIJU_SERVICE:-kaiju-planner}"
  HEALTH_URL="${KAIJU_HEALTH_URL:-http://127.0.0.1:3210/api/health}"
  HEALTH_SECONDS="${KAIJU_HEALTH_SECONDS:-60}"
  HEALTH_INTERVAL="${KAIJU_HEALTH_INTERVAL:-2}"
  FETCH_DEPTH="${KAIJU_FETCH_DEPTH:-1000}"
  SOURCE_BRANCH="${KAIJU_SOURCE_BRANCH:-next}"   # the build loop deploys commits from here
  APP_USER="${KAIJU_USER:-kaiju}"
  ROOT_UID="${KAIJU_ROOT_UID:-0}"
  COPIES_DIR="$DATA_DIR/pre-update-copies"
  DB="$DATA_DIR/kaiju.db"
  LOG="$STATE_DIR/deploy.log"
  DEPLOYED="$STATE_DIR/deployed"
  RESULT="$STATE_DIR/last-result.json"

  local target="" rollback_to="" mode=forward prev=""

  while (($#)); do
    case "$1" in
      --rollback-to) [[ $# -ge 2 ]] || { emit refused "" "" "--rollback-to needs a commit"; return 1; }; rollback_to="$2"; shift 2 ;;
      *) [[ -z "$target" ]] || { emit refused "" "" "unexpected argument"; return 1; }; target="$1"; shift ;;
    esac
  done
  if [[ -n "$rollback_to" ]]; then
    mode=rollback
    [[ -z "$target" || "$target" == "$rollback_to" ]] || { emit refused "$target" "" "the commit and --rollback-to disagree"; return 1; }
    target="$rollback_to"
  fi
  [[ "$target" =~ ^[0-9a-f]{40}$ ]] || { emit refused "" "" "give the full 40-character commit hash"; return 1; }

  if [[ "${KAIJU_SKIP_ROOT_CHECK:-}" != 1 && "$(id -u)" != 0 ]]; then emit refused "$target" "" "must run as root"; return 1; fi

  # One update at a time (the manual update in ct/kaijuplanner.sh takes the same lock).
  [[ -L "$LOCK" ]] && { emit refused "$target" "" "lock file is a symlink"; return 1; }
  exec 9>"$LOCK" || { emit failed "$target" "" "cannot open the lock file"; return 1; }
  flock -n 9 || { emit refused "$target" "" "another update is running; try again later"; return 1; }

  prepare_state "$target" || return 1

  prev="$(git -C "$APP_DIR" rev-parse HEAD 2>/dev/null)" || { emit failed "$target" "" "cannot read the running commit"; return 1; }
  note "running ${prev:0:7}, asked for ${target:0:7} ($mode)"

  if [[ "$target" == "$prev" ]]; then
    finish deployed "$target" "$prev" "already running this commit"; return 0
  fi

  # Get the exact commit, and the branch the build loop deploys from. Fail closed: a commit that exists is not
  # enough (GitHub also serves commits of forks by hash), so a forward deploy must be on the source branch.
  if [[ "$mode" == forward ]]; then
    git -C "$APP_DIR" fetch --no-tags --depth "$FETCH_DEPTH" origin "+$SOURCE_BRANCH:refs/remotes/origin/$SOURCE_BRANCH" >>"$LOG" 2>&1 \
      || { finish failed "$target" "$prev" "could not fetch the '$SOURCE_BRANCH' branch from GitHub, nothing was changed"; return 1; }
  fi
  if ! git -C "$APP_DIR" fetch --no-tags --depth "$FETCH_DEPTH" origin "$target" >>"$LOG" 2>&1 && [[ "$mode" == forward ]]; then
    finish refused "$target" "$prev" "could not fetch that commit from GitHub"; return 1
  fi
  git -C "$APP_DIR" cat-file -e "$target^{commit}" 2>/dev/null \
    && [[ "$(git -C "$APP_DIR" rev-parse "$target^{commit}" 2>/dev/null)" == "$target" ]] \
    || { finish refused "$target" "$prev" "that commit is not available"; return 1; }

  if [[ "$mode" == rollback ]]; then
    grep -qx "$target" "$DEPLOYED" 2>/dev/null || { finish refused "$target" "$prev" "rollback is only allowed to a commit this script deployed before"; return 1; }
  else
    git -C "$APP_DIR" merge-base --is-ancestor "$target" "origin/$SOURCE_BRANCH" 2>/dev/null \
      || { finish refused "$target" "$prev" "that commit is not part of the '$SOURCE_BRANCH' branch"; return 1; }
    git -C "$APP_DIR" merge-base --is-ancestor "$prev" "$target" 2>/dev/null \
      || { finish refused "$target" "$prev" "the running commit is not an ancestor of that commit (a deploy only moves forward; use --rollback-to to go back)"; return 1; }
  fi

  check_data_paths || { finish refused "$target" "$prev" "$DATA_PROBLEM; nothing was changed"; return 1; }

  # ── do it ──
  local pre_copy fp_before reason=""
  systemctl stop "$SERVICE" || { finish failed "$target" "$prev" "could not stop the app, nothing was changed"; return 1; }
  if ! pre_copy="$(save_db_copy "${prev:0:7}")"; then
    systemctl start "$SERVICE"
    finish failed "$target" "$prev" "could not save a copy of the database, nothing was changed"; return 1
  fi
  fp_before="$(schema_fingerprint)"
  note "database copy: ${pre_copy:-none}"

  if ! git -C "$APP_DIR" reset --hard "$target" >>"$LOG" 2>&1; then reason="could not unpack the new version"
  elif ! build_app; then reason="the new version did not build"
  fi
  if [[ -z "$reason" ]]; then
    systemctl start "$SERVICE"
    health_ok "$target" || reason="the new version did not answer with its own commit within ${HEALTH_SECONDS} seconds"
  fi

  if [[ -z "$reason" ]]; then
    echo "$target" >>"$DEPLOYED"
    finish deployed "$target" "$prev" "deployed"; return 0
  fi

  roll_back "$prev" "$target" "$pre_copy" "$fp_before" "$reason"
}

# ── helpers ───────────────────────────────────────────────────────────────────
note() {
  local line; line="$(date '+%Y-%m-%d %H:%M:%S') $*"
  printf '%s\n' "$line" >&2
  [[ -d "$STATE_DIR" && ! -L "$LOG" ]] && printf '%s\n' "$line" >>"$LOG"
}

json_text() { local t="${1//[$'\n\r\t']/ }"; t="${t//\\/ }"; printf '%s' "${t//\"/ }"; }

# The one JSON line, always last.
emit() { # result commit previous message
  printf '{"result":"%s","commit":"%s","previous":"%s","message":"%s"}\n' "$1" "$2" "$3" "$(json_text "$4")"
}

# Record the result for the laptop to read later, print it.
finish() { # result commit previous message
  local line; line="$(emit "$@")"
  note "$1: $4"
  if [[ -d "$STATE_DIR" && ! -L "$RESULT" && ! -L "$RESULT.tmp" ]]; then
    ( set -C; printf '%s\n' "$line" >"$RESULT.tmp" ) 2>/dev/null && mv -f -T "$RESULT.tmp" "$RESULT"
    rm -f "$RESULT.tmp"
  fi
  trim_log
  printf '%s\n' "$line"
}

trim_log() {
  if [[ -f "$LOG" && ! -L "$LOG" ]] && (( $(wc -l <"$LOG") > 500 )); then
    tail -n 250 "$LOG" >"$LOG.tmp" 2>/dev/null && mv -f -T "$LOG.tmp" "$LOG"
  fi
}

# The state directory is root's. Refuse to use it if the app user (or anyone else) could have tampered with it.
prepare_state() {
  local target="$1" mode owner f
  if [[ -L "$STATE_DIR" ]]; then emit refused "$target" "" "state directory is a symlink"; return 1; fi
  if [[ ! -e "$STATE_DIR" ]]; then
    mkdir -p "${STATE_DIR%/*}" && mkdir -m 755 "$STATE_DIR" 2>/dev/null || { emit failed "$target" "" "cannot create the state directory"; return 1; }
  fi
  [[ -d "$STATE_DIR" ]] || { emit refused "$target" "" "state path is not a directory"; return 1; }
  owner="$(stat -c %u "$STATE_DIR")"; mode="$(stat -c %a "$STATE_DIR")"
  if [[ "$owner" != "$ROOT_UID" ]]; then emit refused "$target" "" "state directory is not owned by root"; return 1; fi
  if (( (8#$mode & 8#022) != 0 )); then emit refused "$target" "" "state directory is writable by others"; return 1; fi
  for f in "$LOG" "$DEPLOYED" "$RESULT" "$RESULT.tmp" "$LOG.tmp"; do
    if [[ -L "$f" ]]; then emit refused "$target" "" "state file ${f##*/} is a symlink"; return 1; fi
    if [[ -e "$f" && ( ! -f "$f" || "$(stat -c %u "$f")" != "$ROOT_UID" ) ]]; then emit refused "$target" "" "state file ${f##*/} is not a plain root-owned file"; return 1; fi
  done
  return 0
}

# A short fingerprint of the database layout (tables and columns, not the data): did starting the new version change it?
schema_fingerprint() {
  [[ -f "$DB" && ! -L "$DB" ]] || { echo none; return; }
  as_app node --disable-warning=ExperimentalWarning -e '
    const { DatabaseSync } = require("node:sqlite"); const { createHash } = require("node:crypto");
    const db = new DatabaseSync(process.argv[1], { readOnly: true });
    const rows = db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all();
    console.log(createHash("sha256").update(JSON.stringify(rows)).digest("hex").slice(0, 16));
  ' "$DB" 2>>"$LOG" || echo unreadable
}

build_app() {
  ( cd "$APP_DIR" && npm ci && npm run build && npm prune --omit=dev ) >>"$LOG" 2>&1
}

# Waits until /api/health answers 200 with the expected commit (up to HEALTH_SECONDS).
health_ok() { # expected commit
  local deadline=$((SECONDS + HEALTH_SECONDS)) body
  while :; do
    if body="$(curl -fsS --max-time 5 "$HEALTH_URL" 2>>"$LOG")" && [[ "$body" == *'"ok":true'* && "$body" == *"\"commit\":\"$1\""* ]]; then
      return 0
    fi
    (( SECONDS >= deadline )) && return 1
    sleep "$HEALTH_INTERVAL"
  done
}

# Everything that touches the app's data directory (which the app user owns) is done as that user, never as root,
# so a symlink planted there cannot make root read or overwrite another file.
as_app() { runuser -u "$APP_USER" -- "$@"; }

# Refuse to work when the data paths are not what they should be.
check_data_paths() {
  DATA_PROBLEM=""
  if [[ -L "$DATA_DIR" ]]; then DATA_PROBLEM="the data directory is a symlink"
  elif [[ -L "$DB" ]]; then DATA_PROBLEM="kaiju.db is a symlink"
  elif [[ -e "$DB" && ( ! -f "$DB" || "$(stat -c %U "$DB")" != "$APP_USER" ) ]]; then DATA_PROBLEM="kaiju.db is not a regular file owned by $APP_USER"
  elif [[ -L "$COPIES_DIR" ]]; then DATA_PROBLEM="pre-update-copies is a symlink"
  elif [[ -e "$COPIES_DIR" && ( ! -d "$COPIES_DIR" || "$(stat -c %U "$COPIES_DIR")" != "$APP_USER" ) ]]; then DATA_PROBLEM="pre-update-copies is not a directory owned by $APP_USER"
  fi
  [[ -z "$DATA_PROBLEM" ]]
}

# Copy the live database, as the app user, to a new file that does not exist yet. Prints the path (nothing without a database).
# A file ending in ".db" is always a complete copy: the data is written to "unfinished-<name>.db.part" and renamed (never
# over another file) only when the copy worked, so a copy cut short never looks finished.
save_db_copy() { # short commit
  [[ -f "$DB" ]] || return 0
  check_data_paths || return 1
  as_app mkdir -p "$COPIES_DIR" || return 1
  local stamp dest part n=2
  stamp="$(date +%Y%m%d-%H%M%S)"; dest="$COPIES_DIR/kaiju-$stamp-$1.db"; part="$COPIES_DIR/unfinished-${dest##*/}.part"
  while [[ -e "$dest" || -L "$dest" || -e "$part" || -L "$part" ]]; do
    dest="$COPIES_DIR/kaiju-$stamp-$1-$n.db"; part="$COPIES_DIR/unfinished-${dest##*/}.part"; n=$((n + 1))
  done
  # The name was free a moment ago, so a failed copy only ever leaves a file made here, which is removed again.
  if ! { as_app cp --no-clobber --no-dereference "$DB" "$part" && [[ -f "$part" && ! -L "$part" ]] &&
    as_app mv --no-clobber -T "$part" "$dest" && [[ ! -e "$part" && -f "$dest" && ! -L "$dest" ]]; }; then
    as_app rm -f -- "$part" || true
    return 1
  fi
  printf '%s' "$dest"
}

# Put the previous version back. The live database is kept unless the old version cannot start on it.
roll_back() { # previous target pre_copy fp_before reason
  local prev="$1" target="$2" pre_copy="$3" fp_before="$4" reason="$5" fp_after built=1 stamp
  note "going back to ${prev:0:7}: $reason"
  systemctl stop "$SERVICE" || { finish failed "$target" "$prev" "$reason; and the app could not be stopped to go back. Needs a manual fix (see the README)"; return 1; }
  fp_after="$(schema_fingerprint)"

  { git -C "$APP_DIR" reset --hard "$prev" >>"$LOG" 2>&1 && build_app; } || built=0
  if (( ! built )); then
    # Not a database problem: do not touch the database. Try to start whatever is on disk.
    systemctl start "$SERVICE"
    finish failed "$target" "$prev" "$reason; going back also failed to unpack or build the previous version, so the database was left alone. Needs a manual fix (see the README)"
    return 1
  fi
  systemctl start "$SERVICE"
  if health_ok "$prev"; then
    if [[ "$fp_after" != "$fp_before" ]]; then
      finish rolled_back "$target" "$prev" "$reason; went back to the previous version. The database was kept as it is (the new version had changed its layout, the old one runs on it). Nothing written meanwhile was lost. Copy from before: ${pre_copy:-none}"
    else
      finish rolled_back "$target" "$prev" "$reason; went back to the previous version. The database was not changed by the update and was kept."
    fi
    return 1
  fi

  # The previous version was built and started but does not answer. Only now, and only when the update changed the
  # database layout, put the pre-update copy back, after saving the live database next to it.
  if [[ "$fp_after" != "$fp_before" && -n "$pre_copy" && -f "$pre_copy" && ! -L "$pre_copy" ]]; then
    check_data_paths && systemctl stop "$SERVICE" || { finish failed "$target" "$prev" "$reason; the previous version did not come back and the database copy could not be put back safely. Needs a manual fix (see the README)"; return 1; }
    stamp="$(date +%Y%m%d-%H%M%S)"
    local kept="$COPIES_DIR/kaiju-written-after-failed-update-$stamp.db" tmp="$DATA_DIR/.kaiju.db.restore.$$"
    if as_app cp --no-clobber --no-dereference "$DB" "$kept" && [[ -f "$kept" && ! -L "$kept" ]] \
      && as_app cp --no-clobber --no-dereference "$pre_copy" "$tmp" && as_app mv -f -T "$tmp" "$DB"; then
      systemctl start "$SERVICE"
      if health_ok "$prev"; then
        finish rolled_back "$target" "$prev" "$reason; the previous version could not read the updated database, so the copy from before the update was put back. Anything written after the update started is NOT in the live database; it is saved in $kept"
        return 1
      fi
    fi
    as_app rm -f "$tmp"
  fi
  finish failed "$target" "$prev" "$reason; the previous version did not come back either. Needs a manual fix (see the README)"
  return 1
}

main "$@"

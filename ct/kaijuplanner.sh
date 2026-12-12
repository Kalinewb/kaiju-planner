#!/usr/bin/env bash
# Resolve ct/ and install/ scripts from this repo; the engine still comes from community-scripts/core.
export COMMUNITY_SCRIPTS_URL="${COMMUNITY_SCRIPTS_URL:-https://raw.githubusercontent.com/Kalinewb/kaiju-planner/main}"
source <(curl -fsSL "${COMMUNITY_SCRIPTS_CORE_URL:-https://raw.githubusercontent.com/community-scripts/core/main}/core/build.func")
# Copyright (c) 2026 Kalinewb
# License: MIT | https://github.com/Kalinewb/kaiju-planner/raw/main/LICENSE
# Source: https://github.com/Kalinewb/kaiju-planner

APP="Kaiju Planner"
var_tags="${var_tags:-planning;productivity}"
var_cpu="${var_cpu:-1}"
var_ram="${var_ram:-1024}"
var_disk="${var_disk:-4}"
var_os="${var_os:-debian}"
var_version="${var_version:-13}"
var_arm64="${var_arm64:-yes}"
var_unprivileged="${var_unprivileged:-1}"

# ── Banner ────────────────────────────────────────────────────────────────────
# The engine keeps its banners in its own repo, so this script draws its own.
header_info() {
  declare -f _cs_clear >/dev/null 2>&1 && _cs_clear || clear
  local art=(
    '██╗  ██╗  █████╗  ██╗      ██╗ ██╗   ██╗'
    '██║ ██╔╝ ██╔══██╗ ██║      ██║ ██║   ██║'
    '█████╔╝  ███████║ ██║      ██║ ██║   ██║'
    '██╔═██╗  ██╔══██║ ██║ ██   ██║ ██║   ██║'
    '██║  ██╗ ██║  ██║ ██║ ╚█████╔╝ ╚██████╔╝'
    '╚═╝  ╚═╝ ╚═╝  ╚═╝ ╚═╝  ╚════╝   ╚═════╝'
  )
  local shades=(93 99 105 111 117 123)
  local i
  echo
  for i in "${!art[@]}"; do
    if [[ -t 1 ]]; then printf '  \033[1;38;5;%sm%s\033[0m\n' "${shades[$i]}" "${art[$i]}"; else printf '  %s\n' "${art[$i]}"; fi
  done
  if [[ -t 1 ]]; then
    printf '  \033[38;5;245m%s\033[0m\n' 'P L A N N E R   ·   you decide, it organises'
    printf '  \033[38;5;240m%s\033[0m\n\n' '────────────────────────────────────────────'
  else
    printf '  P L A N N E R   ·   you decide, it organises\n\n'
  fi
}

header_info "$APP"
variables
color
catch_errors

# ── Update helpers ────────────────────────────────────────────────────────────
# The data folder belongs to the kaiju user. Everything the update does there is done as that user, never as root,
# so a link planted there cannot make root read or change another file (the same rules as deploy/remote-update.sh).

# Prints what is wrong with the data folder, in plain words with what to do, or nothing when it is fine.
data_paths_problem() { # data_dir app_user
  local dir="$1" user="$2" db="$1/kaiju.db" copies="$1/pre-update-copies" pictures="$1/files"
  if [[ -L "$dir" ]]; then
    echo "$dir is a link to another place, not a real folder. Make it a real folder owned by $user, then run the update again."
  elif [[ -L "$db" ]]; then
    echo "$db is a link to another file, not your database. Put the real database file there, then run the update again."
  elif [[ -e "$db" && ! -f "$db" ]]; then
    echo "$db is not a file. Move it somewhere else and put your database file there, then run the update again."
  elif [[ -e "$db" && "$(stat -c %U "$db")" != "$user" ]]; then
    echo "$db does not belong to the $user user. If it is your database, run: chown $user:$user $db  and then run the update again."
  elif [[ -L "$pictures" ]]; then
    echo "$pictures is a link to another place, not a real folder, so your pictures cannot be copied safely. Make it a real folder owned by $user (move your pictures into it), then run the update again."
  elif [[ -e "$pictures" && ! -d "$pictures" ]]; then
    echo "$pictures is not a folder, so your pictures cannot be copied. Move it somewhere else, then run the update again."
  elif [[ -L "$copies" ]]; then
    echo "$copies is a link to another place, not a real folder. Rename or remove it, then run the update again."
  elif [[ -e "$copies" && ( ! -d "$copies" || "$(stat -c %U "$copies")" != "$user" ) ]]; then
    echo "$copies is not a folder that belongs to the $user user. Rename it (for example to pre-update-copies-old), then run the update again."
  fi
}

# Copies the live database, as the app user, to a new file in pre-update-copies (never over an earlier copy), and the
# pictures folder (data/files) beside it as kaiju-<time>-<label>-files. Links inside the pictures folder are not
# followed and are left out of the copy, so nothing outside the folder is read. Prints the database copy's path, or
# nothing when there is no database yet. Fails if the folder is not safe or a copy could not be made. A file ending in
# ".db" or a folder ending in "-files" is always a complete copy: the database is written to "unfinished-<name>.db.part"
# and renamed (never over another file) only when the copy worked, and the pictures are built under another name too.
# A copy cut short by Ctrl+C or a closed window leaves only the "unfinished" file, which nothing ever restores from.
save_data_copy() { # data_dir app_user label
  local dir="$1" user="$2" label="$3" db="$1/kaiju.db" copies="$1/pre-update-copies" pictures="$1/files" stamp dest base part n=2
  [[ -z "$(data_paths_problem "$dir" "$user")" ]] || return 1
  [[ -f "$db" ]] || return 0
  runuser -u "$user" -- mkdir -p "$copies" || return 1
  stamp="$(date +%Y%m%d-%H%M%S)"; base="$copies/kaiju-$stamp-$label"
  while [[ -e "$base.db" || -L "$base.db" || -e "$base-files" || -L "$base-files" || -e "$base-files.incomplete" || -L "$base-files.incomplete" ||
    -e "$copies/unfinished-${base##*/}.db.part" || -L "$copies/unfinished-${base##*/}.db.part" ]]; do
    base="$copies/kaiju-$stamp-$label-$n"; n=$((n + 1))
  done
  dest="$base.db"; part="$copies/unfinished-${base##*/}.db.part"
  # The name was free a moment ago, so a failed copy only ever leaves a file made here, which is removed again.
  if ! { runuser -u "$user" -- cp --no-clobber --no-dereference "$db" "$part" && [[ -f "$part" && ! -L "$part" ]] &&
    runuser -u "$user" -- mv --no-clobber -T "$part" "$dest" && [[ ! -e "$part" && -f "$dest" && ! -L "$dest" ]]; }; then
    runuser -u "$user" -- rm -f -- "$part" || true
    return 1
  fi
  if [[ -e "$pictures" ]]; then
    if ! { runuser -u "$user" -- cp -R --no-dereference --no-clobber "$pictures" "$base-files.incomplete" &&
      runuser -u "$user" -- find "$base-files.incomplete" -type l -delete &&
      runuser -u "$user" -- mv -T "$base-files.incomplete" "$base-files"; }; then
      runuser -u "$user" -- rm -rf "$base-files.incomplete" || true
      return 1
    fi
  fi
  printf '%s' "$dest"
}

# Unpacks one version and builds it, and fails if any step does, so the caller can put the previous version back.
# Chained with &&, because set -e does not apply inside an "if". In a subshell, so that whatever the engine's $STD
# does on a failure (return it, or end its shell) and the shell options it changes stay inside.
install_version() { # commit
  (
    $STD git reset --hard "$1" &&
      $STD npm ci &&
      $STD npm run build &&
      $STD npm prune --omit=dev
  )
}

# Where the previous version's packages and build are kept while an update runs, so going back never needs the
# internet (the registry may be the very reason the update failed). Beside the app, on the same disk, so keeping and
# putting back are renames and use no extra space.
kept_build_dir() { printf '%s/.kaiju-previous-build' "${KAIJU_APP_DIR:-/opt/kaiju-planner}"; }

# Sets the installed packages (node_modules) and the build (dist) aside, in the folder above. Best effort: when there is
# nothing complete to keep, or it cannot be moved, the previous version is rebuilt with npm when going back, as before.
# Run in the app folder. Whatever an earlier update left in that folder is removed first (it is from an older version).
keep_current_build() { # keep_dir
  local keep="$1"
  rm -rf -- "$keep" || true
  [[ -d node_modules && ! -L node_modules && -d dist && ! -L dist ]] || return 0
  if ! { mkdir "$keep" && mv -T node_modules "$keep/node_modules" && mv -T dist "$keep/dist"; }; then
    # Put back whatever was moved, so the folder is as it was.
    [[ ! -e "$keep/node_modules" || -e node_modules ]] || mv -T "$keep/node_modules" node_modules || true
    [[ ! -e "$keep/dist" || -e dist ]] || mv -T "$keep/dist" dist || true
    rm -rf -- "$keep" || true
  fi
  return 0
}

# Puts the version before the update back with no download: the code at that commit, and the packages and build kept
# before the update in place of the new ones. The new ones are only moved aside (into "failed" in the kept folder), not
# deleted. Fails, so the caller rebuilds with npm, when nothing complete was kept or a step does not work.
restore_kept_build() { # commit keep_dir
  local keep="$2"
  [[ -d "$keep/node_modules" && -d "$keep/dist" ]] || return 1
  (
    $STD git reset --hard "$1" &&
      mkdir -p "$keep/failed" &&
      { [[ ! -e node_modules && ! -L node_modules ]] || mv -T node_modules "$keep/failed/node_modules"; } &&
      { [[ ! -e dist && ! -L dist ]] || mv -T dist "$keep/failed/dist"; } &&
      mv -T "$keep/node_modules" node_modules &&
      mv -T "$keep/dist" dist
  )
}

# Removes the kept packages and build. Only called once the version running now has answered its health check.
discard_kept_build() { # keep_dir
  rm -rf -- "$1" || true
}

# Where the planner answers: this computer, on the port and address set in its settings file.
health_url() {
  local settings="${KAIJU_ENV_FILE:-/etc/kaiju-planner.env}" port="" host=""
  if [[ -r "$settings" ]]; then
    port="$(sed -n "s/^PORT=[\"']\{0,1\}\([0-9]\{1,\}\).*/\1/p" "$settings" | tail -n 1)"
    host="$(sed -n "s/^HOST=[\"']\{0,1\}\([0-9A-Za-z.:-]\{1,\}\).*/\1/p" "$settings" | tail -n 1)"
  fi
  case "$host" in
    "" | 0.0.0.0 | ::) host=127.0.0.1 ;;
    *:*) host="[$host]" ;;
  esac
  printf '%s' "${KAIJU_HEALTH_URL:-http://$host:${port:-3210}/api/health}"
}

# Waits until the planner answers that it is running this version (as health_ok in deploy/remote-update.sh does).
planner_answers() { # commit
  local url body seconds="${KAIJU_HEALTH_SECONDS:-60}" interval="${KAIJU_HEALTH_INTERVAL:-2}"
  local deadline=$((SECONDS + seconds))
  url="$(health_url)"
  while :; do
    if body="$(curl -fsS --noproxy '*' --max-time 5 "$url" 2>/dev/null)" && [[ "$body" == *'"ok":true'* && "$body" == *"\"commit\":\"$1\""* ]]; then
      return 0
    fi
    ((SECONDS >= deadline)) && return 1
    sleep "$interval"
  done
}

# Which file is there now (inode, size and last change), without reading it or following a link: "none" when there is
# none. Taken just before the new version starts, it tells whether the new version wrote to the database at all.
file_state() { # path
  stat -c '%i %s %y' -- "$1" 2>/dev/null || printf none
}

# A short fingerprint of a database's layout (its tables and columns, not the data), read as the app user, as
# schema_fingerprint in deploy/remote-update.sh does. Prints "unreadable" when it cannot be read.
layout_fingerprint() { # file app_user
  local out
  out="$(runuser -u "$2" -- node --disable-warning=ExperimentalWarning -e '
    const { DatabaseSync } = require("node:sqlite"); const { createHash } = require("node:crypto");
    const db = new DatabaseSync(process.argv[1], { readOnly: true });
    const rows = db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all();
    console.log(createHash("sha256").update(JSON.stringify(rows)).digest("hex").slice(0, 16));
  ' "$1" 2>/dev/null)" || out=""
  if [[ "$out" =~ ^[0-9a-f]{16}$ ]]; then printf '%s' "$out"; else printf unreadable; fi
}

# How the new version, once started, left the database: "untouched" (not written at all), "written" (same layout),
# "changed" (another layout) or "unknown" (could not be read). The copy made before the update is the database exactly
# as it was when the new version started (the app was stopped in between), so its layout is the one from before.
data_after_start() { # data_dir app_user
  local db="$1/kaiju.db" before after
  if [[ "$(file_state "$db")" == "$UPDATE_DB_STATE" ]]; then echo untouched; return 0; fi
  if [[ -z "$UPDATE_COPY" ]]; then echo written; return 0; fi # no database before the update: nothing to go back to
  if [[ -n "$(data_paths_problem "$1" "$2")" ]]; then echo unknown; return 0; fi
  before="$(layout_fingerprint "$UPDATE_COPY" "$2")"
  if [[ -e "$db" ]]; then after="$(layout_fingerprint "$db" "$2")"; else after=none; fi
  if [[ "$before" == unreadable || "$after" == unreadable ]]; then echo unknown
  elif [[ "$before" == "$after" ]]; then echo written
  else echo changed; fi
}

# After the new version changed the database layout: saves the live database, as the app user, beside the copies as
# kaiju-written-after-failed-update-<time>.db (never over an existing file), then puts the copy from before the update
# in its place. Sets UPDATE_KEPT to the saved file. Deletes nothing but its own unfinished file; fails, leaving the live
# database as it is, when anything is not what it should be (also when SQLite left a journal beside it).
put_copy_back() { # data_dir app_user copy
  local dir="$1" user="$2" copy="$3" db="$1/kaiju.db" copies="$1/pre-update-copies" tmp="$1/.kaiju.db.restore.$$"
  local stamp kept side n=2
  [[ -z "$(data_paths_problem "$dir" "$user")" && -d "$copies" && -f "$copy" && ! -L "$copy" ]] || return 1
  for side in "$db-journal" "$db-wal" "$db-shm" "$tmp"; do
    if [[ -e "$side" || -L "$side" ]]; then return 1; fi
  done
  if [[ -e "$db" ]]; then
    stamp="$(date +%Y%m%d-%H%M%S)"; kept="$copies/kaiju-written-after-failed-update-$stamp.db"
    while [[ -e "$kept" || -L "$kept" ]]; do
      kept="$copies/kaiju-written-after-failed-update-$stamp-$n.db"; n=$((n + 1))
    done
    runuser -u "$user" -- cp --no-clobber --no-dereference "$db" "$kept" || return 1
    [[ -f "$kept" && ! -L "$kept" ]] || return 1
    UPDATE_KEPT="$kept"
  fi
  if runuser -u "$user" -- cp --no-clobber --no-dereference "$copy" "$tmp" && [[ -f "$tmp" && ! -L "$tmp" ]] &&
    runuser -u "$user" -- mv -f -T "$tmp" "$db"; then
    return 0
  fi
  runuser -u "$user" -- rm -f "$tmp" || true
  return 1
}

# What to tell the user about their data after an update that did not finish. It says "not changed" only when the new
# version never started.
data_note() {
  local saved=""
  [[ -z "$UPDATE_COPY" ]] || saved=" A copy of it from before the update is in $UPDATE_COPY."
  if [[ "$UPDATE_STARTED" != yes ]]; then
    printf 'Your data was not changed.%s' "$saved"
    return 0
  fi
  case "$UPDATE_DATA" in
    put_back)
      printf 'The new version had changed how your data is stored, so the copy from before the update (%s) was put back. Anything saved after the update started is not in %s now: your data as the new version left it is saved in %s.' "$UPDATE_COPY" "$APP" "$UPDATE_KEPT" ;;
    changed | not_put_back)
      printf 'The new version had changed how your data is stored, and the copy from before the update could not be put back, so your data was kept as the new version left it.%s' "$saved"
      if [[ -n "$UPDATE_KEPT" ]]; then printf ' It is also saved in %s.' "$UPDATE_KEPT"; fi ;;
    unknown)
      printf 'Your data was kept as it is, but the new version may have changed it, and that could not be checked.%s' "$saved" ;;
    *)
      printf 'Your data was kept as it is, with anything the new version saved to it.%s' "$saved" ;;
  esac
}

# The "Go back by hand" steps from the README, with the commit filled in, ready to paste into the container console.
# Printed after a message that says the update needs a manual fix. Keep it the same as the README block (a test checks).
print_go_back_by_hand() { # commit
  printf '%s\n' "Paste these lines into this console (they are the \"Go back by hand\" steps from the README):" \
    "" \
    "systemctl stop kaiju-planner" \
    "git -C /opt/kaiju-planner fetch --depth 50 origin" \
    "git -C /opt/kaiju-planner reset --hard $1" \
    "cd /opt/kaiju-planner && npm ci && npm run build && npm prune --omit=dev" \
    "systemctl start kaiju-planner"
}

# After an update that did not finish: puts the previous version back, starts the app whether or not that worked, waits
# for it to answer, says in plain words where things stand, and ends the script.
# why: "failed" (a step failed before the new version started, the app is stopped), "no_answer" (the new version was
# started and did not answer) or "interrupted". For the last two the app may be running, so it is stopped first.
# The data folder is only touched when the new version had started and changed the database layout: then the live
# database is saved beside the copies and the copy from before the update is put back, before the previous version starts.
put_previous_version_back() { # commit copy [why]
  local previous="$1" why="${3:-failed}" restored=yes started=yes answers=yes stopped=yes what either="" traps
  local manual="in the README, follow \"Go back by hand\" and use $previous as the <commit>, or paste the commands printed below."
  case "$why" in
    no_answer) what="The new version did not start" either=" either" ;;
    interrupted) what="The update was interrupted" ;;
    *) what="The update did not work" ;;
  esac

  if [[ "$why" == interrupted ]]; then
    msg_info "$what. Putting the previous version back. Please wait, and do not press Ctrl+C again"
  else
    msg_info "$what. Putting the previous version back"
  fi
  if [[ "$why" != failed ]]; then systemctl stop kaiju-planner || stopped=no; fi
  if [[ "$UPDATE_STARTED" == yes && -z "$UPDATE_DATA" ]]; then
    UPDATE_DATA="$(data_after_start "$UPDATE_DATA_DIR" "$UPDATE_APP_USER")"
  fi
  # Go back with the packages and build kept before the update (no download), or rebuild them when none were kept.
  if restore_kept_build "$previous" "$(kept_build_dir)" || install_version "$previous"; then
    if [[ "$UPDATE_DATA" == changed ]]; then
      # A few quick steps that must not be cut in half by a signal.
      traps="$(trap -p INT TERM HUP)"
      trap '' INT TERM HUP
      if [[ "$stopped" == yes ]] && put_copy_back "$UPDATE_DATA_DIR" "$UPDATE_APP_USER" "$UPDATE_COPY"; then
        UPDATE_DATA=put_back
      else
        UPDATE_DATA=not_put_back
      fi
      trap - INT TERM HUP
      eval "$traps"
    fi
    UPDATE_CODE_CHANGED=no
  else
    restored=no
  fi
  systemctl start kaiju-planner || started=no
  if [[ "$restored" == yes && "$started" == yes ]]; then
    planner_answers "$previous" || answers=no
    # The kept packages and build were needed until now.
    [[ "$answers" == no ]] || discard_kept_build "$(kept_build_dir)"
  fi

  if [[ "$restored" == no ]]; then
    msg_error "$what, and the previous version could not be put back, so ${APP} may not run. It needs a manual fix: $manual $(data_note)"
  elif [[ "$started" == no ]]; then
    msg_error "$what. The previous version was put back, but ${APP} could not be started. It needs a manual fix: restart the container, and if it still does not open, $manual $(data_note)"
  elif [[ "$answers" == no ]]; then
    msg_error "$what. The previous version was put back, but it does not answer$either, so ${APP} may not run. It needs a manual fix: restart the container, and if it still does not open, $manual $(data_note)"
  else
    msg_error "$what, so the previous version was put back and started. $(data_note) Try the update again later. If it keeps failing, see \"Update\" in the README."
  fi
  # Whenever the message sent the person to "Go back by hand", the steps are printed with the commit filled in.
  if [[ "$restored" == no || "$started" == no || "$answers" == no ]]; then print_go_back_by_hand "$previous"; fi
  exit 1
}

# Runs when Ctrl+C, a closed window, a dropped connection or a shutdown request arrives while the app is stopped or
# the new version is not yet checked: leaves the previous version in place and started, and ends the script.
update_interrupted() { # signal
  # A second signal, strict mode or writing to a window that is gone must not stop this script here. (npm resets its
  # signals, so a second Ctrl+C can still stop a rebuild; the app is then started anyway and the message says so.)
  # TERM gets an empty handler instead of being ignored, so the engine can still end its own helpers (the spinner).
  trap '' INT HUP PIPE
  trap ':' TERM
  set +Eeuo pipefail
  trap - ERR
  if [[ "$1" == HUP ]]; then exec >/dev/null 2>&1; fi

  if [[ "$UPDATE_CODE_CHANGED" == yes ]]; then
    put_previous_version_back "$UPDATE_PREVIOUS" "$UPDATE_COPY" interrupted
  fi
  if ! systemctl start kaiju-planner; then
    msg_error "The update was interrupted, and ${APP} could not be started. It needs a manual fix: restart the container, and if it still does not open, see \"Update\" in the README. $(data_note)"
  elif ! planner_answers "$UPDATE_PREVIOUS"; then
    msg_error "The update was interrupted. ${APP} is on the version you had before and was started again, but it does not answer, so it may not run. It needs a manual fix: restart the container, and if it still does not open, in the README, follow \"Go back by hand\" and use $UPDATE_PREVIOUS as the <commit>, or paste the commands printed below. $(data_note)"
    print_go_back_by_hand "$UPDATE_PREVIOUS"
  else
    msg_error "The update was interrupted. ${APP} is on the version you had before and was started again. $(data_note) Run the update again when you are ready."
  fi
  exit 1
}

function update_script() {
  # The paths can be changed with environment variables so deploy/test-ct-update.sh can test this without root.
  local app_dir="${KAIJU_APP_DIR:-/opt/kaiju-planner}" data_dir="${KAIJU_DATA:-/var/lib/kaiju-planner}"
  local lock="${KAIJU_UPDATE_LOCK:-/run/kaiju-planner-update.lock}" app_user="${KAIJU_USER:-kaiju}"
  local problem copy label previous new signal engine_traps

  header_info
  check_container_storage
  check_container_resources

  if [[ ! -d "$app_dir/.git" ]]; then
    msg_error "No ${APP} Installation Found!"
    exit
  fi

  # One update at a time: the same lock deploy/remote-update.sh takes (held until this script exits).
  exec 9>"$lock"
  if ! flock -n 9; then
    msg_error "Another update is running right now. Wait a minute and try again."
    exit
  fi

  cd "$app_dir" || exit
  msg_info "Checking for updates"
  $STD git fetch --depth 1 origin main
  if [[ "$(git rev-parse HEAD)" == "$(git rev-parse FETCH_HEAD)" ]]; then
    msg_ok "${APP} is already up to date"
    exit
  fi
  msg_ok "An update is available"

  # Check the data folder before stopping anything.
  problem="$(data_paths_problem "$data_dir" "$app_user")"
  if [[ -n "$problem" ]]; then
    msg_error "Your data folder does not look right, so nothing was updated and ${APP} keeps running. $problem"
    exit 1
  fi

  # From here until the new version answers, an interrupted update must not leave the app stopped.
  # UPDATE_STARTED: whether the new version was started (and may have written to the database); UPDATE_DATA: how it
  # left the database once that has been checked, then whether the copy from before the update was put back.
  previous="$(git rev-parse HEAD)"
  UPDATE_PREVIOUS="$previous" UPDATE_COPY="" UPDATE_CODE_CHANGED=no UPDATE_STARTED=no UPDATE_DB_STATE=""
  UPDATE_DATA="" UPDATE_KEPT="" UPDATE_DATA_DIR="$data_dir" UPDATE_APP_USER="$app_user"
  engine_traps="$(trap -p INT TERM HUP)"
  # shellcheck disable=SC2064  # the signal name is meant to be filled in now
  for signal in INT TERM HUP; do trap "update_interrupted $signal" "$signal"; done

  msg_info "Stopping ${APP}"
  systemctl stop kaiju-planner
  msg_ok "Stopped ${APP}"

  # Keep a copy of the data before touching anything, made as the app user, never over an existing copy.
  msg_info "Saving a copy of your data and pictures"
  label="$(git rev-parse --short HEAD)"
  if ! copy="$(save_data_copy "$data_dir" "$app_user" "$label")"; then
    systemctl start kaiju-planner
    msg_error "Could not save a copy of your data and your pictures, so nothing was updated and ${APP} was started again. Check that the disk is not full (df -h $data_dir) and that $data_dir/files is an ordinary folder the $app_user user can read, then run the update again."
    exit 1
  fi
  if [[ -n "$copy" ]]; then
    msg_ok "Saved a copy of your data in $copy"
  else
    msg_ok "No data to copy yet"
  fi
  UPDATE_COPY="$copy"

  msg_info "Updating ${APP}"
  UPDATE_CODE_CHANGED=yes
  keep_current_build "$(kept_build_dir)"
  if ! install_version FETCH_HEAD; then
    put_previous_version_back "$previous" "$copy"
  fi
  msg_ok "Updated ${APP}"

  msg_info "Starting ${APP}"
  new="$(git rev-parse HEAD)"
  # Note which database file is there before the new version can write to it.
  UPDATE_DB_STATE="$(file_state "$data_dir/kaiju.db")" UPDATE_STARTED=yes
  if ! { systemctl start kaiju-planner && planner_answers "$new"; }; then
    put_previous_version_back "$previous" "$copy" no_answer
  fi
  # The new version runs: hand the signals back to the engine.
  trap - INT TERM HUP
  eval "$engine_traps"
  # It answers, so the previous packages and build are no longer needed.
  discard_kept_build "$(kept_build_dir)"
  msg_ok "Started ${APP}"
  msg_ok "Updated successfully!"
  exit
}

start
build_container
description

msg_ok "Completed successfully!\n"
echo -e "${CREATING}${GN}${APP} setup has been successfully initialized!${CL}"
echo -e "${INFO}${YW}Open it on your network at:${CL}"
echo -e "${TAB}${GATEWAY}${BGN}http://${IP}:3210${CL}"
echo -e "${INFO}${YW}Your login password is stored inside the container:${CL}"
echo -e "${TAB}${BGN}pct exec ${CTID} -- cat /root/kaiju-planner.creds${CL}"
echo -e "${INFO}${YW}Going online? Put an HTTPS reverse proxy (e.g. Nginx) in front, then add its address to${CL}"
echo -e "${TAB}${BGN}KAIJU_TRUSTED_PROXIES${CL}${YW} in /etc/kaiju-planner.env (see the README).${CL}"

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
  local dir="$1" user="$2" db="$1/kaiju.db" copies="$1/pre-update-copies"
  if [[ -L "$dir" ]]; then
    echo "$dir is a link to another place, not a real folder. Make it a real folder owned by $user, then run the update again."
  elif [[ -L "$db" ]]; then
    echo "$db is a link to another file, not your database. Put the real database file there, then run the update again."
  elif [[ -e "$db" && ! -f "$db" ]]; then
    echo "$db is not a file. Move it somewhere else and put your database file there, then run the update again."
  elif [[ -e "$db" && "$(stat -c %U "$db")" != "$user" ]]; then
    echo "$db does not belong to the $user user. If it is your database, run: chown $user:$user $db  and then run the update again."
  elif [[ -L "$copies" ]]; then
    echo "$copies is a link to another place, not a real folder. Rename or remove it, then run the update again."
  elif [[ -e "$copies" && ( ! -d "$copies" || "$(stat -c %U "$copies")" != "$user" ) ]]; then
    echo "$copies is not a folder that belongs to the $user user. Rename it (for example to pre-update-copies-old), then run the update again."
  fi
}

# Copies the live database, as the app user, to a new file in pre-update-copies (never over an earlier copy).
# Prints the new copy's path, or nothing when there is no database yet. Fails if the folder is not safe or the copy
# could not be made.
save_data_copy() { # data_dir app_user label
  local dir="$1" user="$2" label="$3" db="$1/kaiju.db" copies="$1/pre-update-copies" stamp dest n=2
  [[ -z "$(data_paths_problem "$dir" "$user")" ]] || return 1
  [[ -f "$db" ]] || return 0
  runuser -u "$user" -- mkdir -p "$copies" || return 1
  stamp="$(date +%Y%m%d-%H%M%S)"; dest="$copies/kaiju-$stamp-$label.db"
  while [[ -e "$dest" || -L "$dest" ]]; do dest="$copies/kaiju-$stamp-$label-$n.db"; n=$((n + 1)); done
  runuser -u "$user" -- cp --no-clobber --no-dereference "$db" "$dest" || return 1
  [[ -f "$dest" && ! -L "$dest" ]] || return 1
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

# After a failed update: puts the previous version back, starts the app whether or not that worked, says in plain
# words where things stand, and ends the script. It never touches the data folder or the copy.
put_previous_version_back() { # commit copy
  local previous="$1" copy="$2" restored=yes started=yes data="Your data was not changed."
  local manual="in the README, follow \"Go back by hand\" and use $previous as the <commit>."
  [[ -z "$copy" ]] || data="$data A copy of it from before the update is in $copy."

  msg_info "The update did not work. Putting the previous version back"
  install_version "$previous" || restored=no
  systemctl start kaiju-planner || started=no

  if [[ "$restored" == no ]]; then
    msg_error "The update did not work, and the previous version could not be put back, so ${APP} may not run. It needs a manual fix: $manual $data"
  elif [[ "$started" == no ]]; then
    msg_error "The update did not work. The previous version was put back, but ${APP} could not be started. It needs a manual fix: restart the container, and if it still does not open, $manual $data"
  else
    msg_error "The update did not work, so the previous version was put back and started. $data Try the update again later. If it keeps failing, see \"Update\" in the README."
  fi
  exit 1
}

function update_script() {
  # The paths can be changed with environment variables so deploy/test-ct-update.sh can test this without root.
  local app_dir="${KAIJU_APP_DIR:-/opt/kaiju-planner}" data_dir="${KAIJU_DATA:-/var/lib/kaiju-planner}"
  local lock="${KAIJU_UPDATE_LOCK:-/run/kaiju-planner-update.lock}" app_user="${KAIJU_USER:-kaiju}"
  local problem copy label previous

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

  msg_info "Stopping ${APP}"
  systemctl stop kaiju-planner
  msg_ok "Stopped ${APP}"

  # Keep a copy of the data before touching anything, made as the app user, never over an existing copy.
  msg_info "Saving a copy of your data"
  label="$(git rev-parse --short HEAD)"
  if ! copy="$(save_data_copy "$data_dir" "$app_user" "$label")"; then
    systemctl start kaiju-planner
    msg_error "Could not save a copy of your data, so nothing was updated and ${APP} was started again. Check that the disk is not full (df -h $data_dir), then run the update again."
    exit 1
  fi
  if [[ -n "$copy" ]]; then
    msg_ok "Saved a copy of your data in $copy"
  else
    msg_ok "No data to copy yet"
  fi

  msg_info "Updating ${APP}"
  previous="$(git rev-parse HEAD)"
  if ! install_version FETCH_HEAD; then
    put_previous_version_back "$previous" "$copy"
  fi
  msg_ok "Updated ${APP}"

  msg_info "Starting ${APP}"
  systemctl start kaiju-planner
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

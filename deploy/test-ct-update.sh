#!/usr/bin/env bash
# Tests the manual update in ct/kaijuplanner.sh (update_script) with the community-scripts engine, git, npm,
# systemctl, curl, runuser and chown faked. Needs no root: the app user is the user running the test.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../ct/kaijuplanner.sh"
PASS=0; FAIL=0
REAL_NODE="$(command -v node)"; export REAL_NODE
ok() { PASS=$((PASS + 1)); }
bad() { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }
expect() { if [[ "$2" == "$3" ]]; then ok; else bad "$1 (got '$2', wanted '$3')"; fi; }
has() { if grep -q -- "$3" <<<"$2"; then ok; else bad "$1 (missing '$3' in: $2)"; fi; }

# Every case's folder is made inside this one (so cases run in a subshell are covered too), removed on exit.
ENVS="$(mktemp -d)" || exit 1
trap 'rm -rf "$ENVS"' EXIT

new_env() {
  T="$(mktemp -d -p "$ENVS")"; export FAKE="$T/fake"
  mkdir -p "$FAKE/bin" "$T/app/.git" "$T/data"
  local me; me="$(id -un)"
  export PATH="$FAKE/bin:$PATH" KAIJU_APP_DIR="$T/app" KAIJU_DATA="$T/data" KAIJU_UPDATE_LOCK="$T/lock" \
    KAIJU_USER="$me" COMMUNITY_SCRIPTS_CORE_URL=http://fake.invalid \
    KAIJU_ENV_FILE="$T/env" KAIJU_HEALTH_SECONDS=1 KAIJU_HEALTH_INTERVAL=0.1
  unset KAIJU_HEALTH_URL
  P=1111111111111111111111111111111111111111; N=2222222222222222222222222222222222222222
  echo $P >"$FAKE/head"; echo $N >"$FAKE/remote"; : >"$FAKE/calls"
  echo "live data" >"$T/data/kaiju.db"; : >"$FAKE/health"

  # The engine: only what update_script uses. catch_errors turns on the same strict mode as the real one.
  cat >"$FAKE/build.func" <<'ENGINE'
variables() { :; }; color() { :; }; _cs_clear() { :; }
echo $$ >"$FAKE/pid"   # the update script's own bash process
catch_errors() { set -Eeuo pipefail; trap 'echo "ERROR the engine stopped the script"; exit 1' ERR; }
msg_info() { echo "INFO $*"; }; msg_ok() { echo "OK $*"; }; msg_error() { echo "ERROR $*"; }
check_container_storage() { :; }; check_container_resources() { :; }; description() { :; }
start() { update_script; }; build_container() { echo "build_container must not run"; exit 99; }
# Like the real one (core/core.func): runs the command quietly outside strict mode, turns strict mode back on and
# returns the failure. FAKE_SILENT_EXITS=1 ends the shell instead; FAKE_STD= runs the commands with no wrapper.
silent() {
  local rc strict=no trap_was
  [[ "$-" == *e* ]] && strict=yes
  trap_was="$(trap -p ERR)"
  set +Eeuo pipefail; trap - ERR
  "$@" >>"$FAKE/log" 2>&1; rc=$?
  if [[ $strict == yes ]]; then set -Eeuo pipefail; eval "$trap_was"; fi
  [[ $rc -ne 0 && -n "${FAKE_SILENT_EXITS:-}" ]] && exit "$rc"
  return "$rc"
}
STD="${FAKE_STD-silent}"
ENGINE
  # interrupt <name>: once, when the file $FAKE/<name> exists, sends the signal named in it (INT when empty) to the
  # update script's bash process, or with "group" after the name to every process of the update, as a terminal does.
  cat >"$FAKE/bin/interrupt" <<'INT'
#!/usr/bin/env bash
[[ -f "$FAKE/$1" ]] || exit 0
read -r signal whom <"$FAKE/$1"
rm "$FAKE/$1"
if [[ "$whom" == group ]]; then kill -s "${signal:-INT}" 0; else kill -s "${signal:-INT}" "$(cat "$FAKE/pid")"; fi
INT
  # Answers the health check with the checked out commit; health_fails: no answer while the new commit is checked
  # out ("all" in the file: never). Any other address gets the engine.
  cat >"$FAKE/bin/curl" <<'CURL'
#!/usr/bin/env bash
if [[ "$*" == */api/health* ]]; then
  echo "curl $*" >>"$FAKE/health"
  interrupt health_interrupted
  head="$(cat "$FAKE/head")"
  [[ -f "$FAKE/health_fails" && ( "$head" == "$(cat "$FAKE/remote")" || "$(cat "$FAKE/health_fails")" == all ) ]] && exit 22
  echo "{\"ok\":true,\"version\":\"1.0.0\",\"commit\":\"$head\"}"
  exit 0
fi
cat "$FAKE/build.func"
CURL
  cat >"$FAKE/bin/git" <<'GIT'
#!/usr/bin/env bash
echo "git $*" >>"$FAKE/calls"
case "$1" in
  rev-parse) case "$2" in
      HEAD) cat "$FAKE/head" ;;
      FETCH_HEAD) cat "$FAKE/remote" ;;
      --short) cut -c1-7 "$FAKE/head" ;; esac ;;
  reset)
    [[ "$3" == FETCH_HEAD && -f "$FAKE/reset_fails" ]] && exit 1
    if [[ "$3" == FETCH_HEAD ]]; then cat "$FAKE/remote"; else echo "$3"; fi >"$FAKE/head" ;;
esac
exit 0
GIT
  cat >"$FAKE/bin/npm" <<'NPM'
#!/usr/bin/env bash
echo "npm $*" >>"$FAKE/calls"
if [[ "$(cat "$FAKE/head")" == "$(cat "$FAKE/remote")" ]]; then interrupt npm_interrupted; else interrupt rollback_interrupted; fi
# npm_writes: like the real npm, "ci" empties node_modules first and fills it, and "run build" rewrites dist; each
# file says which commit it was made for. A failing "ci" leaves node_modules gone (the real one does too).
npm_write() { # folder
  rm -rf "$KAIJU_APP_DIR/$1"; mkdir -p "$KAIJU_APP_DIR/$1"; cat "$FAKE/head" >"$KAIJU_APP_DIR/$1/made-for"
}
if [[ -f "$FAKE/npm_writes" && "$*" == ci ]]; then rm -rf "$KAIJU_APP_DIR/node_modules"; fi
# npm_fails: fails only while the new commit is checked out (for the command named in the file, or for all).
if [[ -f "$FAKE/npm_fails" && "$(cat "$FAKE/head")" == "$(cat "$FAKE/remote")" ]]; then
  only="$(cat "$FAKE/npm_fails")"
  [[ -z "$only" || "$*" == "$only" ]] && exit 1
fi
[[ -f "$FAKE/npm_always_fails" ]] && exit 1
if [[ -f "$FAKE/npm_writes" ]]; then
  [[ "$*" == ci ]] && npm_write node_modules
  [[ "$*" == "run build" ]] && npm_write dist
fi
exit 0
NPM
  cat >"$FAKE/bin/systemctl" <<'SYS'
#!/usr/bin/env bash
echo "systemctl $*" >>"$FAKE/calls"
[[ "$1" == start && -f "$FAKE/start_fails" ]] && exit 1
exit 0
SYS
  cat >"$FAKE/bin/chown" <<'CHOWN'
#!/usr/bin/env bash
echo "chown $*" >>"$FAKE/calls"
CHOWN
  cat >"$FAKE/bin/runuser" <<'RU'
#!/usr/bin/env bash
echo "runuser $*" >>"$FAKE/calls"
[[ "$4" == cp && -f "$FAKE/copy_fails" ]] && exit 1
[[ "$4" == cp && "$5" == -R && -f "$FAKE/pictures_copy_fails" ]] && exit 1
# copy_partial: the copy writes the first bytes of the file to its destination and then stops half way: it fails
# ("fail" in the file) or is interrupted (the signal in the file, then "group" for the whole group, as with INT).
if [[ "$4" == cp && "$5" != -R && -f "$FAKE/copy_partial" ]]; then
  head -c 4 "${@: -2:1}" >"${@: -1}"
  [[ "$(cat "$FAKE/copy_partial")" == fail ]] || interrupt copy_partial
  exit 1
fi
[[ "$4" == cp ]] && interrupt copy_interrupted
shift 3   # -u <user> --
exec "$@"
RU
  # A fixed time, so a copy with the same name can already be there.
  cat >"$FAKE/bin/date" <<'DATE'
#!/usr/bin/env bash
[[ "$*" == "+%Y%m%d-%H%M%S" ]] && { echo 20260101-000000; exit 0; }
PATH="${PATH//"$FAKE\/bin:"/}" exec date "$@"
DATE
  # The database layout fingerprint. The real one reads the tables of a SQLite file; this one hashes the lines of the
  # file that start with "layout", so a test can change the layout or only the data. A real SQLite file goes to node.
  cat >"$FAKE/bin/node" <<'NODE'
#!/usr/bin/env bash
file="${*: -1}"
echo "node layout of $file" >>"$FAKE/calls"
[[ -f "$FAKE/node_fails" ]] && exit 1
[[ "$(head -c 15 "$file")" == "SQLite format 3" ]] && exec "$REAL_NODE" "$@"
grep '^layout' "$file" | md5sum | cut -c1-16
NODE
  chmod +x "$FAKE/bin/"*
}
# Its own process group, with the signals a terminal sends not ignored, however this test itself was started.
run() { setsid --wait env --default-signal=INT,TERM,HUP bash "$SCRIPT" >"$T/out" 2>&1; RC=$?; OUT="$(cat "$T/out")"; }
calls() { cat "$FAKE/calls"; }
count() { calls | grep -c -- "$1"; }
files() { find "$1" -type f | wc -l | tr -d ' '; }
line() { calls | grep -n -m1 -- "$1" | cut -d: -f1; }

# The pictures folder (data/files) is copied beside the database copy.
pictures_section() {
  local copies fcopy
  echo "19. the pictures folder is copied beside the database copy, as the app user, links left out"
  new_env; mkdir -p "$T/data/files/sub"; echo "picture one" >"$T/data/files/one.png"; echo "picture two" >"$T/data/files/sub/two.png"
  echo secret >"$T/outside"; ln -s "$T/outside" "$T/data/files/link.png"; run
  copies="$T/data/pre-update-copies"; fcopy="$copies/kaiju-20260101-000000-1111111-files"
  expect "exit" "$RC" 0; has "says updated" "$OUT" "Updated successfully"
  expect "database copy made" "$(cat "$copies/kaiju-20260101-000000-1111111.db")" "live data"
  expect "picture copied" "$(cat "$fcopy/one.png")" "picture one"; expect "picture in a folder copied" "$(cat "$fcopy/sub/two.png")" "picture two"
  [[ ! -e "$fcopy/link.png" && ! -L "$fcopy/link.png" ]] && ok || bad "a link inside the pictures folder is left out of the copy"
  expect "nothing outside was read into the copy" "$(grep -rl secret "$copies" | wc -l | tr -d ' ')" 0
  [[ ! -e "$fcopy.incomplete" ]] && ok || bad "no half-made folder left"
  expect "live pictures untouched" "$(cat "$T/data/files/one.png")" "picture one"
  has "pictures copied as the app user" "$(calls)" "runuser -u $(id -un) -- cp -R --no-dereference --no-clobber $T/data/files $fcopy.incomplete"
  expect "nothing chowned" "$(count chown)" 0
  (( $(line 'systemctl stop') < $(line 'cp -R') && $(line 'cp -R') < $(line 'git reset') )) && ok || bad "order: stop, copy pictures, unpack"

  echo "20. an earlier pictures copy with the same name is never overwritten"
  new_env; mkdir -p "$T/data/files" "$T/data/pre-update-copies/kaiju-20260101-000000-1111111-files"
  echo "p" >"$T/data/files/new.png"; echo "older pictures" >"$T/data/pre-update-copies/kaiju-20260101-000000-1111111-files/old.png"; run
  expect "exit" "$RC" 0
  expect "older pictures kept" "$(cat "$T/data/pre-update-copies/kaiju-20260101-000000-1111111-files/old.png")" "older pictures"
  expect "new pictures copy beside it" "$(cat "$T/data/pre-update-copies/kaiju-20260101-000000-1111111-2-files/new.png")" "p"
  expect "database copy has the same name" "$(cat "$T/data/pre-update-copies/kaiju-20260101-000000-1111111-2.db")" "live data"

  echo "21. no pictures folder yet: only the database is copied"
  new_env; run
  expect "exit" "$RC" 0; expect "no pictures copy" "$(calls | grep -c 'cp -R')" 0
  expect "only the database copy" "$(files "$T/data/pre-update-copies")" 1

  echo "22. the pictures folder is a link: refused, nothing stopped, nothing read through it"
  new_env; mkdir "$T/elsewhere"; echo "other" >"$T/elsewhere/x.png"; ln -s "$T/elsewhere" "$T/data/files"; run
  expect "exit nonzero" "$((RC != 0))" 1; has "says it is a link" "$OUT" "files is a link"; has "says nothing was updated" "$OUT" "nothing was updated"
  expect "not stopped" "$(count 'systemctl stop')" 0; expect "no command ran as the app user" "$(count runuser)" 0
  expect "not updated" "$(cat "$FAKE/head")" "$P"; [[ ! -e "$T/data/pre-update-copies" ]] && ok || bad "no copies folder made"
  new_env; echo x >"$T/data/files"; run
  expect "pictures a file: refused" "$((RC != 0))" 1; has "says it is not a folder" "$OUT" "files is not a folder"; expect "not stopped" "$(count 'systemctl stop')" 0

  echo "23. the pictures cannot be copied: nothing updated, app started again, no half copy, clear message"
  new_env; mkdir "$T/data/files"; echo "p" >"$T/data/files/a.png"; touch "$FAKE/pictures_copy_fails"; run
  expect "exit nonzero" "$((RC != 0))" 1; has "says could not save" "$OUT" "Could not save a copy of your data and your pictures"
  has "says what to check" "$OUT" "is an ordinary folder"; has "says nothing was updated" "$OUT" "nothing was updated"
  expect "started again" "$(count 'systemctl start')" 1; expect "stopped once" "$(count 'systemctl stop')" 1
  expect "not updated" "$(cat "$FAKE/head")" "$P"; expect "no npm" "$(count npm)" 0; expect "no git reset" "$(count 'git reset')" 0
  expect "no pictures folder made" "$(find "$T/data/pre-update-copies" -name '*files*' | wc -l | tr -d ' ')" 0
  expect "live pictures untouched" "$(cat "$T/data/files/a.png")" "p"
  new_env; mkdir "$T/data/files"; touch "$FAKE/copy_fails"; run
  expect "database copy fails: refused too" "$((RC != 0))" 1; expect "no pictures copied" "$(calls | grep -c 'cp -R')" 0
}
# The kept packages and build: going back to the previous version never runs npm, so it works with no internet.
KEPT=".kaiju-previous-build"
with_packages() { # sets up an installed previous version: node_modules and dist made for the previous commit
  mkdir -p "$T/app/node_modules/pkg" "$T/app/dist"; echo "$P" >"$T/app/node_modules/made-for"; echo "$P" >"$T/app/dist/made-for"
  echo "package code" >"$T/app/node_modules/pkg/index.js"; touch "$FAKE/npm_writes"
}
# The health check also notes whether the kept folder is still there when it is asked.
health_notes_kept() {
  cat >"$FAKE/bin/curl" <<'CURL'
#!/usr/bin/env bash
if [[ "$*" == */api/health* ]]; then
  echo "curl $*" >>"$FAKE/health"
  [[ -d "$KAIJU_APP_DIR/.kaiju-previous-build" ]] && echo yes >>"$FAKE/kept_at_health" || echo no >>"$FAKE/kept_at_health"
  head="$(cat "$FAKE/head")"
  [[ -f "$FAKE/health_fails" && ( "$head" == "$(cat "$FAKE/remote")" || "$(cat "$FAKE/health_fails")" == all ) ]] && exit 22
  echo "{\"ok\":true,\"commit\":\"$head\"}"; exit 0
fi
cat "$FAKE/build.func"
CURL
  chmod +x "$FAKE/bin/curl"
}
# What must hold after going back with the kept packages and build: the old ones are in place, nothing ran npm after
# going back, the app answers, and the kept folder is gone.
back_with_kept() { # label
  expect "$1: exit nonzero" "$((RC != 0))" 1
  expect "$1: old version checked out" "$(cat "$FAKE/head")" "$P"
  expect "$1: old packages in place" "$(cat "$T/app/node_modules/made-for")" "$P"
  expect "$1: old package files in place" "$(cat "$T/app/node_modules/pkg/index.js")" "package code"
  expect "$1: old build in place" "$(cat "$T/app/dist/made-for")" "$P"
  expect "$1: npm not run after going back" "$(after_reset | grep -c '^npm')" 0
  expect "$1: last systemctl call is a start" "$(calls | grep '^systemctl' | tail -n 1)" "systemctl start kaiju-planner"
  has "$1: says put back and started" "$OUT" "previous version was put back and started"
  [[ ! -e "$T/app/$KEPT" ]] && ok || bad "$1: the kept folder is removed once the version put back answers"
  expect "$1: the version put back was asked last, with the kept folder still there" "$(tail -n 1 "$FAKE/kept_at_health")" yes
  expect "$1: data unchanged" "$(cat "$T/data/kaiju.db")" "live data"
}
offline_section() {
  local how
  echo "27. the package install always fails (no internet): the previous version is put back from what was kept"
  for mode in "${MODES[@]}"; do
    new_env; with_packages; health_notes_kept; touch "$FAKE/npm_always_fails"; std_mode "$mode"; run
    back_with_kept "install always fails ($mode)"
    expect "install always fails ($mode): the install was tried once" "$(count '^npm ci')" 1
    expect "install always fails ($mode): no rebuild" "$(count 'npm run build')" 0
  done
  std_mode silent

  echo "28. only the build fails, or the new version does not answer, or it is interrupted: same"
  new_env; with_packages; health_notes_kept; echo "run build" >"$FAKE/npm_fails"; touch "$FAKE/npm_always_fails"; run
  back_with_kept "build fails"
  new_env; with_packages; health_notes_kept; touch "$FAKE/health_fails"; run
  back_with_kept "new version does not answer"
  expect "new version does not answer: new version was installed first" "$(calls | grep -c 'npm run build')" 1
  new_env; with_packages; health_notes_kept; touch "$FAKE/npm_always_fails"; echo INT >"$FAKE/npm_interrupted"; run
  back_with_kept "interrupted while installing"; has "says interrupted" "$OUT" "The update was interrupted"
  new_env; with_packages; health_notes_kept; touch "$FAKE/reset_fails"; run
  expect "git step fails: old packages in place" "$(cat "$T/app/node_modules/made-for")" "$P"
  expect "git step fails: old build in place" "$(cat "$T/app/dist/made-for")" "$P"

  echo "29. the kept packages and build stay until the version put back answers"
  new_env; with_packages; health_notes_kept; echo all >"$FAKE/health_fails"; run
  has "no answer: says manual fix" "$OUT" "needs a manual fix"
  expect "no answer: old packages in place" "$(cat "$T/app/node_modules/made-for")" "$P"
  [[ -d "$T/app/$KEPT/failed/node_modules" && -d "$T/app/$KEPT/failed/dist" ]] && ok || bad "no answer: nothing was deleted"
  expect "no answer: always asked with the kept folder there" "$(sort -u "$FAKE/kept_at_health")" yes

  echo "30. a good update removes the kept packages and build, and keeps the new ones"
  new_env; with_packages; health_notes_kept; run
  expect "exit" "$RC" 0; has "says updated" "$OUT" "Updated successfully"
  expect "new packages in place" "$(cat "$T/app/node_modules/made-for")" "$N"; expect "new build in place" "$(cat "$T/app/dist/made-for")" "$N"
  [[ ! -e "$T/app/$KEPT" ]] && ok || bad "kept folder removed after the new version answers"
  expect "the new version was asked while the old was still kept" "$(cat "$FAKE/kept_at_health")" yes
  expect "stale kept folder from an earlier update is removed first" "$(
    new_env; with_packages; mkdir -p "$T/app/$KEPT/node_modules"; echo old >"$T/app/$KEPT/node_modules/stale"; run; ls -A "$T/app" | grep -c kept)" 0

  echo "31. nothing complete was kept: the previous version is rebuilt with npm, as before"
  new_env; mkdir -p "$T/app/node_modules"; touch "$FAKE/npm_writes"; echo "run build" >"$FAKE/npm_fails"; run   # no dist
  expect "no dist: exit nonzero" "$((RC != 0))" 1; has "no dist: says put back" "$OUT" "previous version was put back and started"
  expect "no dist: rebuilt" "$(after_reset | grep '^npm' | paste -sd,)" "npm ci,npm run build,npm prune --omit=dev"
  expect "no dist: nothing kept left" "$(ls -A "$T/app" | grep -c kept)" 0
  new_env; with_packages; health_notes_kept; touch "$FAKE/health_fails"
  # the kept folder cannot be used (its build is gone): falls back to the rebuild
  cat >"$FAKE/bin/git" <<'GIT'
#!/usr/bin/env bash
echo "git $*" >>"$FAKE/calls"
case "$1" in
  rev-parse) case "$2" in HEAD) cat "$FAKE/head" ;; FETCH_HEAD) cat "$FAKE/remote" ;; --short) cut -c1-7 "$FAKE/head" ;; esac ;;
  reset) if [[ "$3" == FETCH_HEAD ]]; then cat "$FAKE/remote"; else echo "$3"; rm -rf "$KAIJU_APP_DIR/.kaiju-previous-build/dist"; fi >"$FAKE/head" ;;
esac
exit 0
GIT
  run
  has "kept build unusable: says put back and started" "$OUT" "previous version was put back and started"
  expect "kept build unusable: rebuilt" "$(after_reset | grep '^npm' | paste -sd,)" "npm ci,npm run build,npm prune --omit=dev"
}
# Every file in the data folder before the run is still there after it.
remember_files() { find "$T/data" -type f | sort >"$T/files-before"; }
nothing_deleted() { # label
  local f gone=0
  while read -r f; do [[ -f "$f" ]] || { gone=1; bad "$1: $f was deleted"; }; done <"$T/files-before"
  ((gone)) || ok
  expect "$1: no unfinished file left" "$(find "$T/data" -name '.kaiju.db.restore*' | wc -l | tr -d ' ')" 0
}
COPY_NAME=kaiju-20260101-000000-1111111.db
SAVED_NAME=kaiju-written-after-failed-update-20260101-000000.db
copies_list() { (cd "$T/data/pre-update-copies" && find . -type f | sed 's|^\./||' | sort | paste -sd,); }
# The version put back does not answer either. "slow": the first health request takes more than a second.
no_answer_case() { # how [slow]
  local how="$1" slow="${2:-}" label
  new_env; echo all >"$FAKE/health_fails"; remember_files
  # Longer than new_env's 1 s: SECONDS counts whole seconds, so 1 s can be over before the first answer is back.
  KAIJU_HEALTH_SECONDS=3
  if [[ "$slow" == slow ]]; then
    cat >"$FAKE/bin/curl" <<'CURL'
#!/usr/bin/env bash
[[ "$*" == */api/health* ]] || exec cat "$FAKE/build.func"
echo "curl $*" >>"$FAKE/health"
(( $(wc -l <"$FAKE/health") == 1 )) && sleep 1.1
exit 22
CURL
  fi
  case "$how" in
    "build fails") touch "$FAKE/npm_fails" ;;
    "interrupted while installing") echo INT >"$FAKE/npm_interrupted" ;;
    *) echo INT >"$FAKE/copy_interrupted" ;;
  esac
  run
  label="$how, then no answer${slow:+ ($slow)}"
  expect "$label: exit nonzero" "$((RC != 0))" 1
  expect "$label: old version checked out" "$(cat "$FAKE/head")" "$P"
  expect "$label: last systemctl call is a start" "$(calls | grep '^systemctl' | tail -n 1)" "systemctl start kaiju-planner"
  has "$label: says it does not answer" "$OUT" "but it does not answer, so"
  has "$label: says manual fix" "$OUT" "needs a manual fix"
  has "$label: points to the README" "$OUT" "Go back by hand"; has "$label: gives the version to use" "$OUT" "use $P as the <commit>"
  if grep -q "put back and started\|Run the update again when\|Updated successfully\|engine stopped" <<<"$OUT"; then
    bad "$label: must not say it runs: $OUT"
  else ok; fi
  # The new version never started: the data was not changed, and nothing was put in its place.
  has "$label: says data unchanged" "$OUT" "Your data was not changed"
  expect "$label: data unchanged" "$(cat "$T/data/kaiju.db")" "live data"
  if [[ "$how" != "interrupted while copying" ]]; then
    expect "$label: only the copy from before" "$(copies_list)" "$COPY_NAME"
    has "$label: names the copy" "$OUT" "$T/data/pre-update-copies/$COPY_NAME"
  fi
  nothing_deleted "$label"
  # It waited for the version put back: health was asked after going back.
  (( $(wc -l <"$FAKE/health") >= 2 )) && ok || bad "$label: asked whether the version put back answers"
}
slow_health_section() {
  echo "24b. build fails, then no answer, with a slow first health answer"
  no_answer_case "build fails" slow
}
# The "Go back by hand" steps are printed with the commit filled in, whenever the message sends the person to them.
# KAIJU_TEST_KEEP_OUT=<folder> keeps each case's output there as <name>.txt (test/update-manual-commands.test.ts reads it).
manual_commands_section() {
  echo "33. a manual fix is needed: the Go back by hand commands are printed with the previous commit filled in"
  local want shown
  keep_and_check() { # name yes|no
    [[ -z "${KAIJU_TEST_KEEP_OUT:-}" ]] || printf '%s\n' "$OUT" >"$KAIJU_TEST_KEEP_OUT/$1.txt"
    if [[ "$2" == yes ]]; then
      want="systemctl stop kaiju-planner
git -C /opt/kaiju-planner fetch --depth 50 origin
git -C /opt/kaiju-planner reset --hard $P
cd /opt/kaiju-planner && npm ci && npm run build && npm prune --omit=dev
systemctl start kaiju-planner"
      shown="$(grep -A4 '^systemctl stop kaiju-planner$' <<<"$OUT")"
      expect "$1: prints the README steps with the previous commit" "$shown" "$want"
      has "$1: still points to the README" "$OUT" "Go back by hand"
    elif grep -q "reset --hard\|npm ci" <<<"$OUT"; then bad "$1: must not print commands: $OUT"; else ok; fi
  }
  new_env; touch "$FAKE/npm_always_fails"; run; keep_and_check cannot-put-back yes
  new_env; touch "$FAKE/npm_fails" "$FAKE/start_fails"; run; keep_and_check cannot-start yes
  new_env; echo all >"$FAKE/health_fails"; run; keep_and_check neither-answers yes
  new_env; echo INT >"$FAKE/copy_interrupted"; echo all >"$FAKE/health_fails"; run; keep_and_check interrupted-no-answer yes
  new_env; touch "$FAKE/npm_fails"; run; keep_and_check put-back-works no
  new_env; run; keep_and_check updated no
}
if [[ "${KAIJU_TEST_ONLY:-}" == offline ]]; then
  MODES=(silent "silent exits" verbose)
  std_mode() { export FAKE_STD=silent FAKE_SILENT_EXITS=; case "$1" in verbose) FAKE_STD= ;; "silent exits") FAKE_SILENT_EXITS=1 ;; esac; }
  after_reset() { calls | sed -n "/git reset --hard $P/,\$ p"; }
  offline_section; echo "passed: $PASS  failed: $FAIL"; [[ $FAIL -eq 0 ]]; exit
fi
if [[ "${KAIJU_TEST_ONLY:-}" == slow-health ]]; then
  slow_health_section; echo "passed: $PASS  failed: $FAIL"; [[ $FAIL -eq 0 ]]; exit
fi
if [[ "${KAIJU_TEST_ONLY:-}" == manual ]]; then
  manual_commands_section; echo "passed: $PASS  failed: $FAIL"; [[ $FAIL -eq 0 ]]; exit
fi
if [[ "${KAIJU_TEST_ONLY:-}" == pictures ]]; then
  pictures_section; echo "passed: $PASS  failed: $FAIL"; [[ $FAIL -eq 0 ]]; exit
fi

echo "1. normal update: the copy is made as the app user, nothing is chowned"
new_env; run
expect "exit" "$RC" 0; has "says updated" "$OUT" "Updated successfully"
has "asks the health address" "$(cat "$FAKE/health")" "--max-time 5 http://127.0.0.1:3210/api/health"
has "never through a proxy" "$(cat "$FAKE/health")" "--noproxy"
has "copy made as the app user" "$(calls)" "runuser -u $(id -un) -- cp --no-clobber --no-dereference $T/data/kaiju.db"
has "copies folder made as the app user" "$(calls)" "runuser -u $(id -un) -- mkdir -p $T/data/pre-update-copies"
expect "copy holds the data" "$(cat "$T/data/pre-update-copies/kaiju-20260101-000000-1111111.db")" "live data"
expect "nothing chowned" "$(count chown)" 0
expect "stopped once" "$(count 'systemctl stop')" 1; expect "started once" "$(count 'systemctl start')" 1
expect "running the new version" "$(cat "$FAKE/head")" "$N"
(( $(line 'systemctl stop') < $(line 'runuser .* cp ') && $(line 'runuser .* cp ') < $(line 'git reset') )) && ok \
  || bad "order: stop, then copy, then unpack the new version"

echo "2. an earlier copy with the same name is never overwritten"
new_env; mkdir "$T/data/pre-update-copies"; echo "older copy" >"$T/data/pre-update-copies/kaiju-20260101-000000-1111111.db"; run
expect "exit" "$RC" 0
expect "older copy kept" "$(cat "$T/data/pre-update-copies/kaiju-20260101-000000-1111111.db")" "older copy"
expect "new copy beside it" "$(cat "$T/data/pre-update-copies/kaiju-20260101-000000-1111111-2.db")" "live data"

echo "3. symlinked kaiju.db: refused, nothing read, copied or chowned"
new_env; echo secret >"$T/shadow"; rm "$T/data/kaiju.db"; ln -s "$T/shadow" "$T/data/kaiju.db"; run
expect "exit nonzero" "$((RC != 0))" 1; has "says it is a link" "$OUT" "kaiju.db is a link"
has "says nothing was updated" "$OUT" "nothing was updated"
expect "not stopped" "$(count 'systemctl stop')" 0; expect "no command ran as the app user" "$(count runuser)" 0
expect "nothing chowned" "$(count chown)" 0; expect "nothing copied" "$(files "$T/data")" 0
[[ ! -e "$T/data/pre-update-copies" ]] && ok || bad "no copies folder made"
expect "target untouched" "$(cat "$T/shadow")" secret; expect "not updated" "$(cat "$FAKE/head")" "$P"

echo "4. symlinked pre-update-copies: refused, nothing written through the link"
new_env; mkdir "$T/elsewhere"; ln -s "$T/elsewhere" "$T/data/pre-update-copies"; run
expect "exit nonzero" "$((RC != 0))" 1; has "says it is a link" "$OUT" "pre-update-copies is a link"
expect "not stopped" "$(count 'systemctl stop')" 0; expect "no command ran as the app user" "$(count runuser)" 0
expect "nothing chowned" "$(count chown)" 0; expect "nothing written through the link" "$(files "$T/elsewhere")" 0
expect "not updated" "$(cat "$FAKE/head")" "$P"

echo "5. other things that are not what they should be"
new_env; rm "$T/data/kaiju.db"; mkdir "$T/data/kaiju.db"; run
expect "kaiju.db a folder: refused" "$((RC != 0))" 1; expect "not stopped" "$(count 'systemctl stop')" 0
new_env; echo x >"$T/data/pre-update-copies"; run
expect "copies a file: refused" "$((RC != 0))" 1; has "says rename" "$OUT" "Rename it"; expect "not stopped" "$(count 'systemctl stop')" 0
new_env; mv "$T/data" "$T/realdata"; ln -s "$T/realdata" "$T/data"; run
expect "data folder a link: refused" "$((RC != 0))" 1; expect "not stopped" "$(count 'systemctl stop')" 0

echo "6. the copy fails: nothing updated, the app is started again"
new_env; touch "$FAKE/copy_fails"; run
expect "exit nonzero" "$((RC != 0))" 1; has "says could not save" "$OUT" "Could not save a copy"
expect "started again" "$(count 'systemctl start')" 1; expect "not updated" "$(cat "$FAKE/head")" "$P"
expect "no npm" "$(count npm)" 0

echo "7. no database yet: updates without a copy"
new_env; rm "$T/data/kaiju.db"; run
expect "exit" "$RC" 0; has "says no data yet" "$OUT" "No data to copy yet"; expect "no copy" "$(count runuser)" 0

echo "8. already up to date: nothing stopped"
new_env; echo $P >"$FAKE/remote"; run
expect "exit" "$RC" 0; has "says up to date" "$OUT" "already up to date"; expect "not stopped" "$(count 'systemctl stop')" 0

# What must hold after any failed update: nonzero exit, back on the old commit, one start after the rollback, data as it was.
rolled_back() { # label
  local copy="$T/data/pre-update-copies/kaiju-20260101-000000-1111111.db"
  expect "$1: exit nonzero" "$((RC != 0))" 1
  local back new; back="$(line "git reset --hard $P")"; new="$(line 'git reset --hard FETCH_HEAD')"
  (( ${back:-0} > ${new:-0} && ${new:-0} > 0 )) && ok || bad "$1: reset back after the update"
  expect "$1: old version checked out" "$(cat "$FAKE/head")" "$P"
  expect "$1: stopped once" "$(count 'systemctl stop')" 1; expect "$1: started once" "$(count 'systemctl start')" 1
  expect "$1: start comes last" "$(calls | tail -n 1)" "systemctl start kaiju-planner"
  expect "$1: data unchanged" "$(cat "$T/data/kaiju.db")" "live data"
  expect "$1: copy unchanged" "$(cat "$copy")" "live data"
  expect "$1: only the copy touched the data folder" "$(count runuser)" 3
  expect "$1: the third app-user call is the rename of the unfinished copy" "$(calls | grep '^runuser' | sed -n 3p)" \
    "runuser -u $(id -un) -- mv --no-clobber -T $T/data/pre-update-copies/unfinished-${copy##*/}.part $copy"
  expect "$1: nothing chowned" "$(count chown)" 0
  has "$1: says data unchanged" "$OUT" "Your data was not changed"; has "$1: names the copy" "$OUT" "$copy"
  if grep -q "Updated successfully\|engine stopped" <<<"$OUT"; then bad "$1: wrong ending: $OUT"; else ok; fi
}

echo "9. a step of the update fails: the previous version is put back and started"
# The three ways $STD can behave: "silent exits" is a quiet wrapper that ends its shell on a failure.
std_mode() { # mode
  export FAKE_STD=silent FAKE_SILENT_EXITS=
  case "$1" in verbose) FAKE_STD= ;; "silent exits") FAKE_SILENT_EXITS=1 ;; esac
}
MODES=(silent "silent exits" verbose)
for mode in "${MODES[@]}"; do
  for step in "" "run build" "prune --omit=dev" reset; do
    new_env
    if [[ "$step" == reset ]]; then touch "$FAKE/reset_fails"; else echo "$step" >"$FAKE/npm_fails"; fi
    std_mode "$mode"; run
    label="${step:-npm ci} fails ($mode)"
    rolled_back "$label"
    has "$label: says put back" "$OUT" "previous version was put back and started"
    has "$label: says try again" "$OUT" "Try the update again later"
    # The old version is built again in full after going back to it.
    expect "$label: rebuilt" "$(calls | sed -n "/git reset --hard $P/,\$ p" | grep '^npm' | paste -sd,)" \
      "npm ci,npm run build,npm prune --omit=dev"
  done
done

echo "10. putting the previous version back fails too: still started, says it needs a manual fix"
for mode in "${MODES[@]}"; do
  new_env; touch "$FAKE/npm_always_fails"; std_mode "$mode"; run
  rolled_back "both fail ($mode)"
  has "says manual fix" "$OUT" "needs a manual fix"; has "points to the README" "$OUT" "Go back by hand"
  has "gives the version to use" "$OUT" "$P"
  if grep -q "put back and started" <<<"$OUT"; then bad "must not claim it was put back: $OUT"; else ok; fi
done

std_mode silent

echo "11. the previous version is put back but does not start"
new_env; touch "$FAKE/npm_fails" "$FAKE/start_fails"; run
rolled_back "start fails"
has "says not started" "$OUT" "could not be started"; has "says manual fix" "$OUT" "needs a manual fix"
new_env; touch "$FAKE/npm_always_fails" "$FAKE/start_fails"; run
rolled_back "nothing works"; has "says manual fix" "$OUT" "needs a manual fix"

echo "12. a failed update without a database names no copy"
new_env; rm "$T/data/kaiju.db"; touch "$FAKE/npm_fails"; run
expect "exit nonzero" "$((RC != 0))" 1; has "says put back" "$OUT" "put back"; expect "started" "$(count 'systemctl start')" 1
if grep -q "A copy of it" <<<"$OUT"; then bad "names a copy that was not made: $OUT"; else ok; fi

# What must hold when the new version was installed but the app did not stay on it.
went_back() { # label
  local copy="$T/data/pre-update-copies/kaiju-20260101-000000-1111111.db"
  expect "$1: exit nonzero" "$((RC != 0))" 1
  expect "$1: old version checked out" "$(cat "$FAKE/head")" "$P"
  expect "$1: last systemctl call is a start" "$(calls | grep '^systemctl' | tail -n 1)" "systemctl start kaiju-planner"
  expect "$1: data unchanged" "$(cat "$T/data/kaiju.db")" "live data"
  expect "$1: copy unchanged" "$(cat "$copy")" "live data"
  expect "$1: only the copy touched the data folder" "$(count runuser)" 3
  expect "$1: the third app-user call is the rename of the unfinished copy" "$(calls | grep '^runuser' | sed -n 3p)" \
    "runuser -u $(id -un) -- mv --no-clobber -T $T/data/pre-update-copies/unfinished-${copy##*/}.part $copy"
  expect "$1: nothing chowned" "$(count chown)" 0
  if grep -q "Updated successfully\|engine stopped" <<<"$OUT"; then bad "$1: wrong ending: $OUT"; else ok; fi
}
# The calls from going back to the old version on.
after_reset() { calls | sed -n "/git reset --hard $P/,\$ p"; }

echo "13. the new version builds but does not answer: stopped, previous version put back, started and checked"
for mode in "${MODES[@]}"; do
  new_env; touch "$FAKE/health_fails"; std_mode "$mode"; run
  label="health fails ($mode)"
  went_back "$label"
  has "$label: says it did not start" "$OUT" "The new version did not start"
  has "$label: says put back" "$OUT" "previous version was put back and started"
  # The new version had started, so the data may have been written to: no claim that it was not changed.
  has "$label: says data kept" "$OUT" "Your data was kept as it is"
  if grep -q "Your data was not changed" <<<"$OUT"; then bad "$label: false claim that the data was not changed"; else ok; fi
  has "$label: names the copy" "$OUT" "$T/data/pre-update-copies/kaiju-20260101-000000-1111111.db"
  has "$label: says try again" "$OUT" "Try the update again later"
  expect "$label: stopped again before going back" \
    "$(calls | grep -E '^systemctl|^git reset' | paste -sd,)" \
    "systemctl stop kaiju-planner,git reset --hard FETCH_HEAD,systemctl start kaiju-planner,systemctl stop kaiju-planner,git reset --hard $P,systemctl start kaiju-planner"
  expect "$label: rebuilt" "$(after_reset | grep '^npm' | paste -sd,)" "npm ci,npm run build,npm prune --omit=dev"
done
std_mode silent
new_env; touch "$FAKE/start_fails" "$FAKE/health_fails"; run
went_back "new and old do not start"; has "says not started" "$OUT" "could not be started"; has "says manual fix" "$OUT" "needs a manual fix"
new_env
cat >"$FAKE/bin/systemctl" <<'SYS'
#!/usr/bin/env bash
echo "systemctl $*" >>"$FAKE/calls"
# Only the first start (of the new version) fails.
[[ "$1" == start && ! -f "$FAKE/started_once" ]] && { touch "$FAKE/started_once"; exit 1; }
exit 0
SYS
run
went_back "start of the new version fails"; has "says put back" "$OUT" "previous version was put back and started"

echo "14. neither version answers: says it needs a manual fix"
new_env; echo all >"$FAKE/health_fails"; run
went_back "no version answers"
has "says it did not start" "$OUT" "The new version did not start"
has "says neither answers" "$OUT" "does not answer either"; has "says manual fix" "$OUT" "needs a manual fix"
has "points to the README" "$OUT" "Go back by hand"; has "gives the version to use" "$OUT" "use $P"
if grep -q "put back and started" <<<"$OUT"; then bad "must not claim it runs: $OUT"; else ok; fi

echo "15. the health address follows the planner's settings, and can be overridden"
new_env; printf 'PORT=4000\nHOST=0.0.0.0\n' >"$T/env"; run
expect "exit" "$RC" 0; has "own port" "$(cat "$FAKE/health")" "http://127.0.0.1:4000/api/health"
new_env; printf 'PORT="4001"\nHOST=192.0.2.7\n' >"$T/env"; run
has "own address" "$(cat "$FAKE/health")" "http://192.0.2.7:4001/api/health"
new_env; KAIJU_HEALTH_URL=http://fake.invalid:9/api/health; export KAIJU_HEALTH_URL; run
expect "exit" "$RC" 0; has "override" "$(cat "$FAKE/health")" "http://fake.invalid:9/api/health"

echo "16. interrupted while the new version is installed: previous version put back and started"
for mode in "${MODES[@]}"; do
  for how in INT TERM HUP "INT group" "TERM group" "HUP group"; do
    new_env; echo "$how" >"$FAKE/npm_interrupted"; std_mode "$mode"; run
    label="$how during npm ($mode)"
    went_back "$label"
    expect "$label: rebuilt" "$(after_reset | grep '^npm' | paste -sd,)" "npm ci,npm run build,npm prune --omit=dev"
    # A closed window cannot show anything.
    if [[ "$how" != HUP* ]]; then
      has "$label: says interrupted" "$OUT" "The update was interrupted, so the previous version was put back and started"
      has "$label: says data unchanged" "$OUT" "Your data was not changed"
    fi
  done
done
std_mode silent

echo "17. interrupted before the new version was unpacked: the app is only started again"
for how in INT TERM HUP "INT group"; do
  new_env; echo "$how" >"$FAKE/copy_interrupted"; run
  expect "$how during the copy: exit nonzero" "$((RC != 0))" 1
  expect "$how during the copy: not updated" "$(cat "$FAKE/head")" "$P"
  expect "$how during the copy: no reset" "$(count 'git reset')" 0; expect "$how during the copy: no npm" "$(count npm)" 0
  expect "$how during the copy: last call is a start" "$(calls | tail -n 1)" "systemctl start kaiju-planner"
  expect "$how during the copy: data unchanged" "$(cat "$T/data/kaiju.db")" "live data"
  [[ "$how" == HUP ]] || has "$how during the copy: says started" "$OUT" "was started again"
done
new_env; echo INT >"$FAKE/copy_interrupted"; touch "$FAKE/start_fails"; run
has "interrupted and cannot start: says manual fix" "$OUT" "needs a manual fix"

echo "18. interrupted while waiting for the new version, or while going back"
new_env; echo INT >"$FAKE/health_interrupted"; run
went_back "during the health check"; has "says interrupted" "$OUT" "The update was interrupted"
for how in INT "INT group" "HUP group"; do
  new_env; touch "$FAKE/npm_fails"; echo "$how" >"$FAKE/rollback_interrupted"; run
  went_back "$how during the rollback"
  expect "$how during the rollback: built to the end" "$(calls | grep '^npm' | tail -n 3 | paste -sd,)" \
    "npm ci,npm run build,npm prune --omit=dev"
done
# A second Ctrl+C does not cut the handling of the first one short.
new_env; echo INT >"$FAKE/npm_interrupted"; echo INT >"$FAKE/rollback_interrupted"; run
went_back "two interrupts"; has "two interrupts: finished" "$OUT" "put back and started"
# Also when the second one reaches every process: the commands run while going back keep the signal ignored (the
# fakes do; the real npm does not).
for how in INT HUP; do
  new_env; echo INT >"$FAKE/npm_interrupted"; echo "$how group" >"$FAKE/rollback_interrupted"; run
  went_back "second $how to the group"; has "second $how to the group: finished" "$OUT" "put back and started"
done

pictures_section

# When the new version is started it writes to the database: a line to add to the fake one ("layout..." changes its
# layout, anything else only its data), or "sql:<statement>" to run on a real SQLite file.
new_version_writes() { # what
  printf '%s' "$1" >"$FAKE/new_writes"
  cat >"$FAKE/bin/systemctl" <<'SYS'
#!/usr/bin/env bash
echo "systemctl $*" >>"$FAKE/calls"
if [[ "$1" == start && "$(cat "$FAKE/head")" == "$(cat "$FAKE/remote")" ]]; then
  what="$(cat "$FAKE/new_writes")"
  if [[ "$what" == sql:* ]]; then
    "$REAL_NODE" --disable-warning=ExperimentalWarning -e \
      'new (require("node:sqlite").DatabaseSync)(process.argv[1]).exec(process.argv[2])' "$KAIJU_DATA/kaiju.db" "${what#sql:}"
  else
    echo "$what" >>"$KAIJU_DATA/kaiju.db"
  fi
  [[ -f "$FAKE/leaves_journal" ]] && echo "unfinished" >"$KAIJU_DATA/kaiju.db-journal"
  [[ -f "$FAKE/new_start_fails" ]] && exit 1
fi
[[ "$1" == start && -f "$FAKE/start_fails" ]] && exit 1
exit 0
SYS
}
# A real SQLite database in place of the fake one; sql_rows <file> <query> prints the rows as JSON.
real_database() {
  rm "$T/data/kaiju.db"
  "$REAL_NODE" --disable-warning=ExperimentalWarning -e 'new (require("node:sqlite").DatabaseSync)(process.argv[1]).exec(process.argv[2])' \
    "$T/data/kaiju.db" "CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT); INSERT INTO notes (text) VALUES ('before the update')"
}
sql_rows() {
  "$REAL_NODE" --disable-warning=ExperimentalWarning -e 'const db = new (require("node:sqlite").DatabaseSync)(process.argv[1],
    { readOnly: true }); console.log(JSON.stringify(db.prepare(process.argv[2]).all()))' "$1" "$2"
}
no_false_claim() { # label
  if grep -q "Your data was not changed" <<<"$OUT"; then bad "$1: says the data was not changed after the new version started"; else ok; fi
}

echo "24. the put-back version does not answer: says it needs a manual fix"
# A step fails before the new version starts, it is interrupted while being installed, or while the data is copied.
for how in "build fails" "interrupted while installing" "interrupted while copying"; do
  no_answer_case "$how"
done
slow_health_section
# The version put back answers only when it is asked again: it is waited for, not asked once.
new_env; touch "$FAKE/npm_fails"
cat >"$FAKE/bin/curl" <<'CURL'
#!/usr/bin/env bash
[[ "$*" == */api/health* ]] || exec cat "$FAKE/build.func"
echo "curl $*" >>"$FAKE/health"
(( $(wc -l <"$FAKE/health") < 3 )) && exit 7
echo "{\"ok\":true,\"commit\":\"$(cat "$FAKE/head")\"}"
CURL
KAIJU_HEALTH_SECONDS=5; run; KAIJU_HEALTH_SECONDS=1
has "answers late: waited and says put back and started" "$OUT" "previous version was put back and started"
expect "answers late: asked three times" "$(wc -l <"$FAKE/health" | tr -d ' ')" 3
# It answers, but with another version: that is not the version put back.
new_env; touch "$FAKE/npm_fails"
cat >"$FAKE/bin/curl" <<'CURL'
#!/usr/bin/env bash
[[ "$*" == */api/health* ]] || exec cat "$FAKE/build.func"
echo "curl $*" >>"$FAKE/health"
echo '{"ok":true,"commit":"3333333333333333333333333333333333333333"}'
CURL
KAIJU_HEALTH_SECONDS=3; run
has "another version answers: manual fix" "$OUT" "but it does not answer, so"; has "another version answers: says manual fix" "$OUT" "needs a manual fix"

echo "25. the new version started and changed the database: the live database is kept and the copy is put back"
for how in "does not answer" "interrupted while waiting" "start fails"; do
  new_env; new_version_writes "layout: a new table"
  mkdir "$T/data/pre-update-copies"; echo "older" >"$T/data/pre-update-copies/$SAVED_NAME"; remember_files
  case "$how" in
    "does not answer") touch "$FAKE/health_fails" ;;
    "interrupted while waiting") echo INT >"$FAKE/health_interrupted" ;;
    *) touch "$FAKE/new_start_fails" ;; # it writes to the database, then fails to start
  esac
  run
  label="layout changed, $how"
  saved="$T/data/pre-update-copies/${SAVED_NAME%.db}-2.db"; copy="$T/data/pre-update-copies/$COPY_NAME"
  expect "$label: exit nonzero" "$((RC != 0))" 1
  expect "$label: old version checked out" "$(cat "$FAKE/head")" "$P"
  expect "$label: last systemctl call is a start" "$(calls | grep '^systemctl' | tail -n 1)" "systemctl start kaiju-planner"
  expect "$label: the copy from before is the live database again" "$(cat "$T/data/kaiju.db")" "live data"
  expect "$label: the live database is saved" "$(cat "$saved")" "live data
layout: a new table"
  expect "$label: an earlier saved file is not overwritten" "$(cat "$T/data/pre-update-copies/$SAVED_NAME")" "older"
  expect "$label: the copy from before is unchanged" "$(cat "$copy")" "live data"
  expect "$label: files in pre-update-copies" "$(copies_list)" "$COPY_NAME,${SAVED_NAME%.db}-2.db,$SAVED_NAME"
  nothing_deleted "$label"
  has "$label: saved as the app user" "$(calls)" "runuser -u $(id -un) -- cp --no-clobber --no-dereference $T/data/kaiju.db $saved"
  has "$label: put back as the app user" "$(calls)" "runuser -u $(id -un) -- mv -f -T $T/data/.kaiju.db.restore"
  has "$label: layout read as the app user" "$(calls)" "runuser -u $(id -un) -- node"
  expect "$label: nothing chowned" "$(count chown)" 0
  (( $(line "git reset --hard $P") < $(line 'runuser .* mv -f -T') &&
    $(line 'runuser .* mv -f -T') < $(calls | grep -n 'systemctl start' | tail -n 1 | cut -d: -f1) )) && ok \
    || bad "$label: the copy is put back after going back to the old version and before starting it"
  has "$label: says the copy was put back" "$OUT" "so the copy from before the update ($copy) was put back"
  has "$label: says where the live database is" "$OUT" "your data as the new version left it is saved in $saved"
  has "$label: says the previous version runs" "$OUT" "put back and started"
  no_false_claim "$label"
done
# The previous version does not answer either: the copy is still put back, and the message says both.
new_env; new_version_writes "layout: a new table"; echo all >"$FAKE/health_fails"; remember_files; run
saved="$T/data/pre-update-copies/$SAVED_NAME"
expect "layout changed, nothing answers: copy put back" "$(cat "$T/data/kaiju.db")" "live data"
expect "layout changed, nothing answers: live database saved" "$(tail -n 1 "$saved")" "layout: a new table"
has "layout changed, nothing answers: manual fix" "$OUT" "needs a manual fix"
has "layout changed, nothing answers: says where" "$OUT" "is saved in $saved"
nothing_deleted "layout changed, nothing answers"; no_false_claim "layout changed, nothing answers"
# A real SQLite database that the new version gave another column.
new_env; real_database; new_version_writes "sql:ALTER TABLE notes ADD COLUMN done INTEGER; INSERT INTO notes (text) VALUES ('after')"
touch "$FAKE/health_fails"; remember_files; run
saved="$T/data/pre-update-copies/$SAVED_NAME"
expect "real database, new column: the copy from before is back" "$(sql_rows "$T/data/kaiju.db" 'SELECT * FROM notes')" \
  '[{"id":1,"text":"before the update"}]'
expect "real database, new column: the saved one has what the new version wrote" "$(sql_rows "$saved" 'SELECT text, done FROM notes')" \
  '[{"text":"before the update","done":null},{"text":"after","done":null}]'
has "real database, new column: says put back" "$OUT" "was put back"; nothing_deleted "real database, new column"
# SQLite left an unfinished journal beside the database: the copy is not put back over it.
new_env; new_version_writes "layout: a new table"; touch "$FAKE/health_fails" "$FAKE/leaves_journal"; remember_files; run
expect "journal left: the live database is kept" "$(tail -n 1 "$T/data/kaiju.db")" "layout: a new table"
expect "journal left: the journal is kept" "$(cat "$T/data/kaiju.db-journal")" "unfinished"
expect "journal left: only the copy from before" "$(copies_list)" "$COPY_NAME"
has "journal left: says it could not be put back" "$OUT" "could not be put back, so your data was kept as the new version left it"
has "journal left: names the copy" "$OUT" "$T/data/pre-update-copies/$COPY_NAME"
nothing_deleted "journal left"; no_false_claim "journal left"
# The previous version cannot be built: the database is left alone.
new_env; new_version_writes "layout: a new table"; touch "$FAKE/health_fails"
cat >"$FAKE/bin/npm" <<'NPM'
#!/usr/bin/env bash
echo "npm $*" >>"$FAKE/calls"
# Only the previous version fails to build.
[[ "$(cat "$FAKE/head")" == "$(cat "$FAKE/remote")" ]]
NPM
remember_files; run
expect "previous version not built: database left alone" "$(tail -n 1 "$T/data/kaiju.db")" "layout: a new table"
expect "previous version not built: only the copy from before" "$(copies_list)" "$COPY_NAME"
has "previous version not built: manual fix" "$OUT" "could not be put back, so Kaiju Planner may not run"
nothing_deleted "previous version not built"; no_false_claim "previous version not built"

echo "26. the new version started without changing the database: data kept, no false claim"
for how in "does not answer" "interrupted while waiting"; do
  new_env; new_version_writes "a note written by the new version"; remember_files
  if [[ "$how" == "does not answer" ]]; then touch "$FAKE/health_fails"; else echo INT >"$FAKE/health_interrupted"; fi
  run
  label="data written, $how"
  expect "$label: exit nonzero" "$((RC != 0))" 1
  expect "$label: old version checked out" "$(cat "$FAKE/head")" "$P"
  expect "$label: the live database is kept" "$(cat "$T/data/kaiju.db")" "live data
a note written by the new version"
  expect "$label: only the copy from before" "$(copies_list)" "$COPY_NAME"
  expect "$label: the copy from before is unchanged" "$(cat "$T/data/pre-update-copies/$COPY_NAME")" "live data"
  nothing_deleted "$label"
  expect "$label: layout read twice as the app user" "$(count "runuser -u $(id -un) -- node")" 2
  expect "$label: nothing moved" "$(count 'mv -f -T')" 0
  has "$label: says the data was kept" "$OUT" "Your data was kept as it is, with anything the new version saved to it"
  has "$label: names the copy" "$OUT" "A copy of it from before the update is in $T/data/pre-update-copies/$COPY_NAME"
  has "$label: says the previous version runs" "$OUT" "put back and started"
  if grep -q "was put back)\|is saved in" <<<"$OUT"; then bad "$label: says a copy was put back: $OUT"; else ok; fi
  no_false_claim "$label"
done
# The new version started but did not write to the database at all: not even read, still no claim it was not changed.
new_env; touch "$FAKE/health_fails"; remember_files; run
has "not written: says kept" "$OUT" "Your data was kept as it is"; no_false_claim "not written"
expect "not written: layout not read" "$(count node)" 0; nothing_deleted "not written"
# A real SQLite database that the new version only added a row to.
new_env; real_database; new_version_writes "sql:INSERT INTO notes (text) VALUES ('after')"; touch "$FAKE/health_fails"; run
expect "real database, new row: kept as it is" "$(sql_rows "$T/data/kaiju.db" 'SELECT text FROM notes')" \
  '[{"text":"before the update"},{"text":"after"}]'
expect "real database, new row: only the copy from before" "$(copies_list)" "$COPY_NAME"
has "real database, new row: says kept" "$OUT" "Your data was kept as it is"; no_false_claim "real database, new row"
# The layout cannot be read: the database is kept as it is, and the message says it could not be checked.
new_env; new_version_writes "layout: a new table"; touch "$FAKE/health_fails" "$FAKE/node_fails"; remember_files; run
expect "layout unreadable: the live database is kept" "$(tail -n 1 "$T/data/kaiju.db")" "layout: a new table"
expect "layout unreadable: only the copy from before" "$(copies_list)" "$COPY_NAME"
has "layout unreadable: says it could not be checked" "$OUT" "may have changed it, and that could not be checked"
nothing_deleted "layout unreadable"; no_false_claim "layout unreadable"

offline_section

manual_commands_section

echo "32. interrupted copy never looks finished: a copy cut short leaves no .db file, a normal one leaves exactly one"
for how in INT "INT group" TERM fail; do
  new_env; echo "$how" >"$FAKE/copy_partial"; run; copies="$T/data/pre-update-copies"
  expect "$how: exit nonzero" "$((RC != 0))" 1
  expect "$how: no .db file in pre-update-copies, so nothing partial looks finished" "$(find "$copies" -name '*.db' | wc -l | tr -d ' ')" 0
  expect "$how: the live database is unchanged" "$(cat "$T/data/kaiju.db")" "live data"
  expect "$how: not updated" "$(cat "$FAKE/head")" "$P"; expect "$how: no reset" "$(count 'git reset')" 0
  expect "$how: the app was started again" "$(calls | grep '^systemctl' | tail -n 1)" "systemctl start kaiju-planner"
  expect "$how: started once" "$(count 'systemctl start')" 1
  # Whatever is left from the cut-short copy is named "unfinished" and does not end in .db.
  expect "$how: only unfinished files are left" "$(find "$copies" -type f ! -name 'unfinished*' | wc -l | tr -d ' ')" 0
  [[ "$how" == fail || "$how" == "INT group" ]] && ok || { expect "$how: no unfinished file left either" "$(find "$copies" -type f | wc -l | tr -d ' ')" 0; }
done
new_env; run; copies="$T/data/pre-update-copies"
expect "normal update: exit" "$RC" 0
expect "normal update: exactly one finished copy" "$(find "$copies" -type f -name '*.db' | wc -l | tr -d ' ')" 1
expect "normal update: it holds all the data" "$(cat "$copies/kaiju-20260101-000000-1111111.db")" "live data"
expect "normal update: no unfinished file" "$(find "$copies" -name '*unfinished*' | wc -l | tr -d ' ')" 0
expect "normal update: nothing else in the folder" "$(find "$copies" -type f | wc -l | tr -d ' ')" 1
# An earlier copy and an earlier unfinished file are never touched or overwritten.
new_env; mkdir -p "$T/data/pre-update-copies"; copies="$T/data/pre-update-copies"
echo "older copy" >"$copies/kaiju-20260101-000000-1111111.db"; echo "older half" >"$copies/unfinished-kaiju-20260101-000000-1111111-2.db.part"
run
expect "earlier files: exit" "$RC" 0
expect "earlier copy kept" "$(cat "$copies/kaiju-20260101-000000-1111111.db")" "older copy"
expect "earlier unfinished file kept" "$(cat "$copies/unfinished-kaiju-20260101-000000-1111111-2.db.part")" "older half"
expect "new copy under the next free name" "$(cat "$copies/kaiju-20260101-000000-1111111-3.db")" "live data"

echo "passed: $PASS  failed: $FAIL"
[[ $FAIL -eq 0 ]]

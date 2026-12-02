#!/usr/bin/env bash
# Tests the manual update in ct/kaijuplanner.sh (update_script) with the community-scripts engine, git, npm,
# systemctl, curl, runuser and chown faked. Needs no root: the app user is the user running the test.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../ct/kaijuplanner.sh"
PASS=0; FAIL=0
ok() { PASS=$((PASS + 1)); }
bad() { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }
expect() { if [[ "$2" == "$3" ]]; then ok; else bad "$1 (got '$2', wanted '$3')"; fi; }
has() { if grep -q -- "$3" <<<"$2"; then ok; else bad "$1 (missing '$3' in: $2)"; fi; }

new_env() {
  T="$(mktemp -d)"; export FAKE="$T/fake"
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
# npm_fails: fails only while the new commit is checked out (for the command named in the file, or for all).
if [[ -f "$FAKE/npm_fails" && "$(cat "$FAKE/head")" == "$(cat "$FAKE/remote")" ]]; then
  only="$(cat "$FAKE/npm_fails")"
  [[ -z "$only" || "$*" == "$only" ]] && exit 1
fi
[[ -f "$FAKE/npm_always_fails" ]] && exit 1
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
  expect "$1: only the copy touched the data folder" "$(count runuser)" 2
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
  expect "$1: only the copy touched the data folder" "$(count runuser)" 2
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
  has "$label: says data unchanged" "$OUT" "Your data was not changed"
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

echo "passed: $PASS  failed: $FAIL"
[[ $FAIL -eq 0 ]]

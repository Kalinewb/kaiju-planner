#!/usr/bin/env bash
# Tests the manual update in ct/kaijuplanner.sh (update_script) with the community-scripts engine, git, npm,
# systemctl, runuser and chown faked. Needs no root: the app user is the user running the test.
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
    KAIJU_USER="$me" COMMUNITY_SCRIPTS_CORE_URL=http://fake.invalid
  P=1111111111111111111111111111111111111111; N=2222222222222222222222222222222222222222
  echo $P >"$FAKE/head"; echo $N >"$FAKE/remote"; : >"$FAKE/calls"
  echo "live data" >"$T/data/kaiju.db"

  # The engine: only what update_script uses. catch_errors turns on the same strict mode as the real one.
  cat >"$FAKE/build.func" <<'ENGINE'
variables() { :; }; color() { :; }; catch_errors() { set -Eeuo pipefail; }; _cs_clear() { :; }
msg_info() { echo "INFO $*"; }; msg_ok() { echo "OK $*"; }; msg_error() { echo "ERROR $*"; }
check_container_storage() { :; }; check_container_resources() { :; }; description() { :; }
start() { update_script; }; build_container() { echo "build_container must not run"; exit 99; }
STD=""
ENGINE
  cat >"$FAKE/bin/curl" <<'CURL'
#!/usr/bin/env bash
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
  reset) cat "$FAKE/remote" >"$FAKE/head" ;;
esac
exit 0
GIT
  cat >"$FAKE/bin/npm" <<'NPM'
#!/usr/bin/env bash
echo "npm $*" >>"$FAKE/calls"
NPM
  cat >"$FAKE/bin/systemctl" <<'SYS'
#!/usr/bin/env bash
echo "systemctl $*" >>"$FAKE/calls"
SYS
  cat >"$FAKE/bin/chown" <<'CHOWN'
#!/usr/bin/env bash
echo "chown $*" >>"$FAKE/calls"
CHOWN
  cat >"$FAKE/bin/runuser" <<'RU'
#!/usr/bin/env bash
echo "runuser $*" >>"$FAKE/calls"
[[ "$4" == cp && -f "$FAKE/copy_fails" ]] && exit 1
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
run() { bash "$SCRIPT" >"$T/out" 2>&1; RC=$?; OUT="$(cat "$T/out")"; }
calls() { cat "$FAKE/calls"; }
count() { calls | grep -c -- "$1"; }
files() { find "$1" -type f | wc -l | tr -d ' '; }

echo "1. normal update: the copy is made as the app user, nothing is chowned"
new_env; run
expect "exit" "$RC" 0; has "says updated" "$OUT" "Updated successfully"
has "copy made as the app user" "$(calls)" "runuser -u $(id -un) -- cp --no-clobber --no-dereference $T/data/kaiju.db"
has "copies folder made as the app user" "$(calls)" "runuser -u $(id -un) -- mkdir -p $T/data/pre-update-copies"
expect "copy holds the data" "$(cat "$T/data/pre-update-copies/kaiju-20260101-000000-1111111.db")" "live data"
expect "nothing chowned" "$(count chown)" 0
expect "stopped once" "$(count 'systemctl stop')" 1; expect "started once" "$(count 'systemctl start')" 1
expect "running the new version" "$(cat "$FAKE/head")" "$N"
line() { calls | grep -n -m1 -- "$1" | cut -d: -f1; }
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

echo "passed: $PASS  failed: $FAIL"
[[ $FAIL -eq 0 ]]

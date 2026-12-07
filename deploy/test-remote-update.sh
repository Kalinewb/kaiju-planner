#!/usr/bin/env bash
# Tests the decision logic of kaiju-autoupdate with git, npm, curl and systemctl faked. Needs no root.
# The database is real (node:sqlite) so "was data kept?" is checked on an actual file.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/remote-update.sh"
PASS=0; FAIL=0
ok() { PASS=$((PASS + 1)); }
bad() { FAIL=$((FAIL + 1)); echo "FAIL: $1"; }
expect() { if [[ "$2" == "$3" ]]; then ok; else bad "$1 (got '$2', wanted '$3')"; fi; }
has() { if grep -q -- "$3" <<<"$2"; then ok; else bad "$1 (missing '$3' in: $2)"; fi; }
hasnt() { if grep -q -- "$3" <<<"$2"; then bad "$1 (unexpected '$3' in: $2)"; else ok; fi; }

NODE="$(command -v node)"
sql() { "$NODE" --disable-warning=ExperimentalWarning -e '
  const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.argv[1]);
  const rows = db.prepare(process.argv[2]).all(); if (rows.length) console.log(rows.map((r) => Object.values(r).join("|")).join("\n"));' "$1" "$2"; }

# Every case's folder is made inside this one (so cases run in a subshell are covered too), removed on exit.
ENVS="$(mktemp -d)" || exit 1
trap 'rm -rf "$ENVS"' EXIT

new_env() {
  T="$(mktemp -d -p "$ENVS")"; export FAKE="$T/fake"
  mkdir -p "$FAKE/bin" "$T/app/.git" "$T/data" "$T/bin" "$T/units"
  MYUID="$(id -u)"; MYNAME="$(id -un)"
  export PATH="$FAKE/bin:$PATH" KAIJU_APP_DIR="$T/app" KAIJU_DATA="$T/data" KAIJU_DEPLOY_STATE="$T/state" \
    KAIJU_UPDATE_LOCK="$T/lock" KAIJU_ROOT_UID="$MYUID" KAIJU_USER="$MYNAME" KAIJU_SKIP_ROOT_CHECK=1 KAIJU_HEALTH_SECONDS=1 KAIJU_HEALTH_INTERVAL=0.2 KAIJU_HEALTH_URL=http://fake/api/health
  P=1111111111111111111111111111111111111111; N=2222222222222222222222222222222222222222; N2=3333333333333333333333333333333333333333
  echo $P >"$FAKE/head"; echo $P >"$FAKE/remote"; : >"$FAKE/calls"; : >"$FAKE/migrates"; : >"$FAKE/unhealthy"; : >"$FAKE/nobuild"; : >"$FAKE/broken_if_migrated"; : >"$FAKE/not_on_next"; printf '%s\n' "$P" "$N" "$N2" >"$FAKE/known"
  echo yes >"$FAKE/up"
  "$NODE" --disable-warning=ExperimentalWarning -e '
    const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.argv[1]);
    db.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('"'"'original'"'"')")' "$T/data/kaiju.db"

  cat >"$FAKE/bin/git" <<'GIT'
#!/usr/bin/env bash
[[ "$1" == -C ]] && shift 2
echo "git $*" >>"$FAKE/calls"
known() { grep -qx "$1" "$FAKE/known"; }
case "$1" in
  rev-parse) case "$2" in
      *'^{commit}') c="${2%^\{commit\}}"; known "$c" && echo "$c" || exit 128 ;;
      HEAD) cat "$FAKE/head" ;; esac ;;
  fetch)
    [[ -f "$FAKE/fetch_fails" ]] && exit 128
    for a in "$@"; do
      [[ "$a" == +next:* && -f "$FAKE/next_fails" ]] && exit 128
      [[ "$a" =~ ^[0-9a-f]{40}$ ]] && ! known "$a" && exit 128
    done; exit 0 ;;
  reset) echo "$3" >"$FAKE/head" ;;
  cat-file) known "${3%^\{commit\}}" || exit 128 ;;
  merge-base)
    if [[ "$4" == origin/next ]]; then grep -qx "$3" "$FAKE/not_on_next" && exit 1; exit 0; fi
    [[ -f "$FAKE/not_ancestor" ]] && exit 1; exit 0 ;;
esac
GIT
  cat >"$FAKE/bin/npm" <<'NPM'
#!/usr/bin/env bash
echo "npm $*" >>"$FAKE/calls"
grep -qx "$(cat "$FAKE/head")" "$FAKE/nobuild" && exit 1
exit 0
NPM
  cat >"$FAKE/bin/curl" <<'CURL'
#!/usr/bin/env bash
[[ "$(cat "$FAKE/up")" == yes ]] && { printf '{"ok":true,"version":"0","commit":"%s"}\n' "$(cat "$FAKE/head")"; exit 0; }
exit 22
CURL
  # "start" plays the part of the app starting: it may migrate the database, write some data, and be healthy or not.
  cat >"$FAKE/bin/systemctl" <<'SYS'
#!/usr/bin/env bash
echo "systemctl $*" >>"$FAKE/calls"
case "$1" in
  start)
    head="$(cat "$FAKE/head")"
    "$NODE" --disable-warning=ExperimentalWarning -e '
      const { DatabaseSync } = require("node:sqlite"); const fs = require("node:fs");
      const [db, head, fake] = process.argv.slice(1); const d = new DatabaseSync(db);
      const lines = (f) => fs.readFileSync(fake + "/" + f, "utf8").split("\n");
      if (lines("migrates").includes(head)) { try { d.exec("ALTER TABLE t ADD COLUMN extra TEXT"); } catch {} }
      d.prepare("INSERT INTO t (v) VALUES (?)").run("written-by-" + head.slice(0, 4));
      const migrated = d.prepare("PRAGMA table_info(t)").all().some((c) => c.name === "extra");
      const healthy = !lines("unhealthy").includes(head) && !(migrated && lines("broken_if_migrated").includes(head));
      fs.writeFileSync(fake + "/up", healthy ? "yes\n" : "no\n");
    ' "$KAIJU_DATA/kaiju.db" "$head" "$FAKE" ;;
  is-enabled) [[ -f "$FAKE/timer_on" ]]; exit $? ;;
  enable) touch "$FAKE/timer_on" ;;
  disable) rm -f "$FAKE/timer_on" ;;
esac
exit 0
SYS
  cat >"$FAKE/bin/runuser" <<'RU'
#!/usr/bin/env bash
echo "runuser $*" >>"$FAKE/calls"
# copy_partial: the copy writes the first bytes to its destination and then stops half way: it fails ("fail" in the
# file), or is interrupted ("interrupt": the process that runs the copy is killed, so nothing after it runs).
if [[ "$4" == cp && -f "$FAKE/copy_partial" ]]; then
  head -c 8 "${@: -2:1}" >"${@: -1}"
  [[ "$(cat "$FAKE/copy_partial")" == interrupt ]] && kill -s TERM "$PPID"
  exit 1
fi
shift 3   # -u <user> --
exec "$@"
RU
  chmod +x "$FAKE/bin/"*
  export NODE
}
run() { bash "$SCRIPT" check; }
calls() { cat "$FAKE/calls"; }
state() { echo "$T/data/autoupdate"; }

run() { bash -s -- "$@" <"$SCRIPT" 2>/dev/null >"$T/out"; RC=$?; OUT="$(tail -n 1 "$T/out")"; }
calls() { cat "$FAKE/calls"; }
resv() { sed -n 's/.*"result":"\([a-z_]*\)".*/\1/p' <<<"$OUT"; }
stops() { calls | grep -c 'systemctl stop'; }
rows() { sql "$T/data/kaiju.db" 'SELECT v FROM t ORDER BY rowid'; }

echo "1. already running"
new_env; run $P
expect "result" "$(resv)" deployed; expect "exit" "$RC" 0; expect "no stop" "$(stops)" 0

echo "2. forward deploy: copy first, build, health, recorded"
new_env; run $N
expect "result" "$(resv)" deployed; expect "exit" "$RC" 0
has "json names both" "$OUT" "\"commit\":\"$N\",\"previous\":\"$P\""
expect "running new" "$(cat "$FAKE/head")" "$N"
expect "one db copy" "$(find "$T/data/pre-update-copies" -type f | wc -l | tr -d ' ')" 1
expect "copy holds the old data only" "$(sql "$T/data/pre-update-copies/"*.db 'SELECT v FROM t')" original
expect "recorded as deployed" "$(cat "$T/state/deployed")" "$N"
has "result file for later" "$(cat "$T/state/last-result.json")" '"result":"deployed"'
expect "state dir mode" "$(stat -c %a "$T/state")" 755
expect "JSON is the last line of stdout" "$(node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8").trim().split("\n").pop());console.log("ok")' "$T/out")" ok

echo "3. unhealthy, layout untouched: back to old code, database kept"
new_env; echo $N >"$FAKE/unhealthy"; run $N
expect "result" "$(resv)" rolled_back; expect "exit nonzero" "$((RC != 0))" 1
expect "back on previous" "$(cat "$FAKE/head")" "$P"
expect "data kept" "$(rows)" "$(printf 'original\nwritten-by-2222\nwritten-by-1111')"
[[ ! -s "$T/state/deployed" ]] && ok || bad "failed commit must not be recorded as deployed"

echo "4. migrated then failed, old code runs: database kept, nothing lost"
new_env; echo $N >"$FAKE/migrates"; echo $N >"$FAKE/unhealthy"; run $N
expect "result" "$(resv)" rolled_back
has "data written by failed version kept" "$(rows)" written-by-2222
has "message says kept" "$OUT" "kept"

echo "5. migrated and old code cannot read it: copy restored, newer data saved aside"
new_env; echo $N >"$FAKE/migrates"; echo $N >"$FAKE/unhealthy"; echo $P >"$FAKE/broken_if_migrated"; run $N
expect "result" "$(resv)" rolled_back
expect "live db is the copy" "$(rows)" "$(printf 'original\nwritten-by-1111')"
kept="$(find "$T/data/pre-update-copies" -name 'kaiju-written-after-failed-update-*' | head -1)"
[[ -n "$kept" ]] && ok || bad "newer data saved aside"
has "newer data preserved" "$(sql "$kept" 'SELECT v FROM t')" written-by-2222
has "message names file" "$OUT" kaiju-written-after-failed-update

echo "6. new version does not build"
new_env; echo $N >"$FAKE/nobuild"; run $N
expect "result" "$(resv)" rolled_back; expect "back" "$(cat "$FAKE/head")" "$P"

echo "7. npm fails during the rollback: no database restore"
new_env; echo $N >"$FAKE/migrates"; echo $N >"$FAKE/unhealthy"; echo $P >"$FAKE/nobuild"; run $N
expect "result" "$(resv)" failed
has "message says manual fix" "$OUT" "manual fix"
has "database not restored (new version's data and layout still live)" "$(rows)" written-by-2222
expect "no written-after file" "$(find "$T/data/pre-update-copies" -name 'kaiju-written-after*' | wc -l | tr -d ' ')" 0

echo "8. rewound sha is refused, nothing touched"
new_env; touch "$FAKE/not_ancestor"; run $N
expect "result" "$(resv)" refused; expect "no stop" "$(stops)" 0; expect "head unchanged" "$(cat "$FAKE/head")" "$P"
run abc123
expect "short sha refused" "$(resv)" refused

echo "8b. commits that are not safe to deploy"
new_env; U=9999999999999999999999999999999999999999; run $U
expect "unknown sha refused" "$(resv)" refused; expect "no stop" "$(stops)" 0
new_env; echo $N >"$FAKE/not_on_next"; run $N
expect "known but not on next refused" "$(resv)" refused; has "says branch" "$OUT" "next"; expect "no stop" "$(stops)" 0
new_env; touch "$FAKE/next_fails"; run $N
expect "next fetch fails: closed" "$(resv)" failed; expect "no stop" "$(stops)" 0

echo "8c. stop fails"
new_env; sed -i 's/^case "\$1" in$/[[ "$1" == stop ]] \&\& exit 1\ncase "$1" in/' "$FAKE/bin/systemctl"; run $N
expect "result" "$(resv)" failed; has "says could not stop" "$OUT" "stop"; expect "head unchanged" "$(cat "$FAKE/head")" "$P"

echo "8d. data directory is not trustworthy"
new_env; echo secret >"$T/shadow"; rm "$T/data/kaiju.db"; ln -s "$T/shadow" "$T/data/kaiju.db"; run $N
expect "symlinked kaiju.db refused" "$(resv)" refused; expect "no stop" "$(stops)" 0
expect "nothing copied" "$(find "$T/data" -type f | wc -l | tr -d ' ')" 0
expect "no command ran as the app user" "$(calls | grep -c runuser)" 0
expect "target untouched" "$(cat "$T/shadow")" secret
new_env; mkdir "$T/elsewhere"; ln -s "$T/elsewhere" "$T/data/pre-update-copies"; run $N
expect "symlinked copies dir refused" "$(resv)" refused; expect "no stop" "$(stops)" 0
expect "nothing written through the link" "$(find "$T/elsewhere" | wc -l | tr -d ' ')" 1
expect "no command ran as the app user" "$(calls | grep -c runuser)" 0
new_env; run $N
has "copy made as the app user" "$(calls)" "runuser -u $(id -un) -- cp --no-clobber"

echo "9. --rollback-to: only to a commit this script deployed"
new_env; run $N; run $N2
expect "two deploys" "$(cat "$T/state/deployed" | wc -l | tr -d ' ')" 2
touch "$FAKE/not_ancestor"
run --rollback-to $P
expect "never deployed: refused" "$(resv)" refused; expect "still on N2" "$(cat "$FAKE/head")" "$N2"
run $N
expect "plain backwards deploy refused" "$(resv)" refused
run --rollback-to $N
expect "rollback to deployed commit" "$(resv)" deployed; expect "now on N" "$(cat "$FAKE/head")" "$N"; expect "exit 0" "$RC" 0

echo "10. symlinks and loose permissions in the state dir"
new_env; mkdir -m 755 "$T/state"; echo x >"$T/elsewhere"; ln -s "$T/elsewhere" "$T/state/deployed"; run $N
expect "symlinked state file refused" "$(resv)" refused; expect "no stop" "$(stops)" 0; expect "target untouched" "$(cat "$T/elsewhere")" x
new_env; mkdir "$T/realstate"; ln -s "$T/realstate" "$T/state"; run $N
expect "symlinked state dir refused" "$(resv)" refused; expect "no stop" "$(stops)" 0
new_env; mkdir -m 775 "$T/state"; run $N
expect "group-writable state dir refused" "$(resv)" refused; expect "no stop" "$(stops)" 0
new_env; mkdir -m 755 "$T/state"; ln -s "$T/nowhere" "$T/state/last-result.json.tmp"; run $N
expect "symlinked tmp refused" "$(resv)" refused

echo "11. overlapping runs: the lock"
new_env; flock "$T/lock" sleep 4 & holder=$!; sleep 0.5
run $N
expect "second run refused" "$(resv)" refused; has "says another update" "$OUT" "another update"; expect "no stop" "$(stops)" 0
pkill -P "$holder" 2>/dev/null; kill "$holder" 2>/dev/null; wait "$holder" 2>/dev/null
run $N
expect "runs once the lock is free" "$(resv)" deployed

echo "12. cannot fetch"
new_env; touch "$FAKE/fetch_fails"; run $N
expect "result" "$(resv)" failed; expect "no stop" "$(stops)" 0

echo "13. interrupted copy never looks finished: a copy that fails or is cut short leaves no .db file, the update stops"
for how in fail interrupt; do
  new_env; echo $how >"$FAKE/copy_partial"; run $N; copies="$T/data/pre-update-copies"
  expect "$how: result" "$(resv)" failed; expect "$how: exit nonzero" "$((RC != 0))" 1
  has "$how: says no copy could be saved and nothing was changed" "$OUT" "could not save a copy of the database, nothing was changed"
  expect "$how: no .db file in pre-update-copies, so nothing partial looks finished" "$(find "$copies" -name '*.db' | wc -l | tr -d ' ')" 0
  expect "$how: only unfinished files are left" "$(find "$copies" -type f ! -name 'unfinished*' | wc -l | tr -d ' ')" 0
  expect "$how: the update stopped, still on the old version" "$(cat "$FAKE/head")" "$P"
  expect "$how: nothing unpacked or built" "$(calls | grep -c 'git reset\|npm')" 0
  expect "$how: the app was started again, once" "$(calls | grep -c 'systemctl start')" 1
  expect "$how: the live database was not changed (only the old version started again)" "$(rows)" "$(printf 'original\nwritten-by-1111')"
  [[ ! -s "$T/state/deployed" ]] && ok || bad "$how: a stopped update must not be recorded as deployed"
done
new_env; run $N; copies="$T/data/pre-update-copies"
expect "normal: result" "$(resv)" deployed
expect "normal: exactly one finished copy" "$(find "$copies" -type f -name '*.db' | wc -l | tr -d ' ')" 1
expect "normal: it holds all the data" "$(sql "$copies/"*.db 'SELECT v FROM t')" original
expect "normal: no unfinished file" "$(find "$copies" -name '*unfinished*' | wc -l | tr -d ' ')" 0
expect "normal: nothing else in the folder" "$(find "$copies" -type f | wc -l | tr -d ' ')" 1
has "normal: the copy was renamed as the app user, without overwriting" "$(calls)" "runuser -u $(id -un) -- mv --no-clobber -T $copies/unfinished-"
# An earlier copy and an earlier unfinished file are never touched or overwritten.
new_env; mkdir -p "$T/data/pre-update-copies"; copies="$T/data/pre-update-copies"
stamp="$(date +%Y%m%d-%H%M%S)"
for f in "$copies/kaiju-$stamp-1111111.db" "$copies/unfinished-kaiju-$stamp-1111111-2.db.part"; do echo "older" >"$f"; done
run $N
expect "earlier files: result" "$(resv)" deployed
expect "earlier copy kept" "$(cat "$copies/kaiju-$stamp-1111111.db")" older
expect "earlier unfinished file kept" "$(cat "$copies/unfinished-kaiju-$stamp-1111111-2.db.part")" older

echo "passed: $PASS  failed: $FAIL"
[[ $FAIL -eq 0 ]]

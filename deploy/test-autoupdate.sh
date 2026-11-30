#!/usr/bin/env bash
# Tests the decision logic of kaiju-autoupdate with git, npm, curl and systemctl faked. Needs no root.
# The database is real (node:sqlite) so "was data kept?" is checked on an actual file.
set -u
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/kaiju-autoupdate.sh"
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

new_env() {
  T="$(mktemp -d)"; export FAKE="$T/fake"
  mkdir -p "$FAKE/bin" "$T/app/.git" "$T/data" "$T/bin" "$T/units"
  cp -r "$HERE" "$T/app/deploy"
  export PATH="$FAKE/bin:$PATH" KAIJU_APP_DIR="$T/app" KAIJU_DATA="$T/data" KAIJU_BIN_DIR="$T/bin" KAIJU_UNIT_DIR="$T/units" \
    KAIJU_SKIP_ROOT_CHECK=1 KAIJU_HEALTH_SECONDS=1 KAIJU_HEALTH_INTERVAL=0.2 KAIJU_HEALTH_URL=http://fake/api/health
  P=1111111111111111111111111111111111111111; N=2222222222222222222222222222222222222222
  echo $P >"$FAKE/head"; echo $P >"$FAKE/remote"; : >"$FAKE/calls"; : >"$FAKE/migrates"; : >"$FAKE/unhealthy"; : >"$FAKE/nobuild"; : >"$FAKE/broken_if_migrated"
  echo yes >"$FAKE/up"
  "$NODE" --disable-warning=ExperimentalWarning -e '
    const { DatabaseSync } = require("node:sqlite"); const db = new DatabaseSync(process.argv[1]);
    db.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('"'"'original'"'"')")' "$T/data/kaiju.db"

  cat >"$FAKE/bin/git" <<'GIT'
#!/usr/bin/env bash
[[ "$1" == -C ]] && shift 2
echo "git $*" >>"$FAKE/calls"
case "$1" in
  rev-parse) case "$2" in HEAD) cat "$FAKE/head" ;; FETCH_HEAD) cat "$FAKE/remote" ;; esac ;;
  fetch) [[ -f "$FAKE/fetch_fails" ]] && exit 128; exit 0 ;;
  reset) echo "$3" >"$FAKE/head" ;;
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
[[ "$(cat "$FAKE/up")" == yes ]] && { echo '{"ok":true,"version":"0","commit":"x"}'; exit 0; }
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
  chmod +x "$FAKE/bin/"*
  export NODE
}
run() { bash "$SCRIPT" check; }
calls() { cat "$FAKE/calls"; }
state() { echo "$T/data/autoupdate"; }

echo "1. nothing new: does nothing"
new_env; run
hasnt "no stop when up to date" "$(calls)" "systemctl stop"
expect "last-good recorded" "$(cat "$(state)/last-good")" "$P"

echo "2. new healthy commit: copy first, update, ok result"
new_env; echo $N >"$FAKE/remote"; run
c="$(calls)"
has "stopped" "$c" "systemctl stop kaiju-planner"
has "reset to new" "$c" "reset --hard $N"
has "build ran" "$c" "npm run build"
expect "now running new" "$(cat "$FAKE/head")" "$N"
expect "one db copy" "$(ls "$T/data/pre-update-copies" | wc -l | tr -d ' ')" "1"
expect "copy holds the old data only" "$(sql "$T/data/pre-update-copies/"*.db 'SELECT v FROM t')" "original"
expect "last good" "$(cat "$(state)/last-good")" "$N"
has "result ok" "$(cat "$(state)/last-result.json")" '"result":"ok"'
has "result has commit" "$(cat "$(state)/last-result.json")" "$N"
[[ -x "$T/bin/kaiju-autoupdate" && -f "$T/units/kaiju-autoupdate.timer" ]] && ok || bad "script and units installed after update"

echo "3. new commit unhealthy, database layout untouched: roll back code, keep database"
new_env; echo $N >"$FAKE/remote"; echo $N >"$FAKE/unhealthy"; run
expect "back on previous" "$(cat "$FAKE/head")" "$P"
expect "failure recorded" "$(cat "$(state)/failed-commits")" "$N"
has "result failed" "$(cat "$(state)/last-result.json")" '"result":"failed"'
has "result names both" "$(cat "$(state)/last-result.json")" "\"previous\":\"$P\""
expect "database kept (not restored)" "$(sql "$T/data/kaiju.db" 'SELECT v FROM t ORDER BY rowid')" "$(printf 'original\nwritten-by-2222\nwritten-by-1111')"
expect "app up again" "$(cat "$FAKE/up")" "yes"
c1="$(calls | grep -c 'reset --hard')"
run   # same failed commit must not be tried again
expect "failed commit not retried" "$(calls | grep -c 'reset --hard')" "$c1"

echo "4. new commit migrates the database then fails; old version still runs: keep database, nothing lost"
new_env; echo $N >"$FAKE/remote"; echo $N >"$FAKE/migrates"; echo $N >"$FAKE/unhealthy"; run
expect "back on previous" "$(cat "$FAKE/head")" "$P"
has "data written by the failed version is still there" "$(sql "$T/data/kaiju.db" 'SELECT v FROM t')" "written-by-2222"
has "log says database kept" "$(cat "$(state)/autoupdate.log")" "database was kept"
expect "app up again" "$(cat "$FAKE/up")" "yes"

echo "5. migrated and old version cannot read it: restore the copy, keep newer data in its own file"
new_env; echo $N >"$FAKE/remote"; echo $N >"$FAKE/migrates"; echo $N >"$FAKE/unhealthy"; echo $P >"$FAKE/broken_if_migrated"; run
expect "back on previous" "$(cat "$FAKE/head")" "$P"
expect "live database is the pre-update copy (plus what the old version wrote on start)" "$(sql "$T/data/kaiju.db" 'SELECT v FROM t ORDER BY rowid')" "$(printf 'original\nwritten-by-1111')"
kept="$(ls "$T/data/pre-update-copies/"kaiju-written-after-failed-update-*.db 2>/dev/null | head -1)"
[[ -n "$kept" ]] && ok || bad "newer data saved aside"
has "newer data preserved aside" "$(sql "$kept" 'SELECT v FROM t')" "written-by-2222"
has "last-failure names the file" "$(cat "$(state)/last-failure")" "kaiju-written-after-failed-update"
expect "app up again" "$(cat "$FAKE/up")" "yes"

echo "6. new version does not build: rolled back, never started"
new_env; echo $N >"$FAKE/remote"; echo $N >"$FAKE/nobuild"; run
expect "back on previous" "$(cat "$FAKE/head")" "$P"
has "recorded as failed" "$(cat "$(state)/last-result.json")" '"result":"failed"'
expect "database untouched but for restart" "$(sql "$T/data/kaiju.db" 'SELECT v FROM t ORDER BY rowid')" "$(printf 'original\nwritten-by-1111')"

echo "7. cannot reach GitHub: nothing happens"
new_env; echo $N >"$FAKE/remote"; touch "$FAKE/fetch_fails"; run
hasnt "no stop" "$(calls)" "systemctl stop"
[[ ! -e "$(state)/last-result.json" ]] && ok || bad "no result written"

echo "8. a later, different commit is deployed after a failed one"
new_env; echo $N >"$FAKE/remote"; echo $N >"$FAKE/unhealthy"; run
N2=3333333333333333333333333333333333333333; echo $N2 >"$FAKE/remote"; run
expect "running the newer one" "$(cat "$FAKE/head")" "$N2"
has "result ok" "$(cat "$(state)/last-result.json")" '"result":"ok"'

echo "9. enable, disable and status speak plainly"
new_env
out="$(bash "$SCRIPT" status)"; has "status off" "$out" "OFF"
out="$(bash "$SCRIPT" enable)"; has "enable says ON" "$out" "ON"; has "mentions disable" "$out" "kaiju-autoupdate disable"
out="$(bash "$SCRIPT" status)"; has "status on" "$out" "Automatic updates: ON"
out="$(bash "$SCRIPT" disable)"; has "disable says OFF" "$out" "OFF"
[[ ! -f "$FAKE/timer_on" ]] && ok || bad "timer disabled"

echo "passed: $PASS  failed: $FAIL"
[[ $FAIL -eq 0 ]]

#!/bin/sh
# Runs once while the image is built: creates the demo / demo account and scans the library into /data. A deploy has no
# volume, so every deploy starts from exactly this, and nothing has to reach the tailnet-only host afterwards.
set -eu

api=http://127.0.0.1:4533
auth="u=demo&p=demo&v=1.16.1&c=lodesong-demo-image&f=json"

wait_for() {
  i=0
  until "$@"; do
    i=$((i + 1))
    [ "$i" -lt 600 ] || { echo "bake: timed out on $*" >&2; exit 1; }
    sleep 0.5
  done
}
up() { curl -fs "$api/rest/ping" >/dev/null; }
scanned() { curl -fs "$api/rest/getScanStatus?$auth" | grep -q '"scanning":false,"count":[1-9]'; }
playlists() { curl -fs "$api/rest/getPlaylists?$auth" | grep -q '"playlist":\[{'; }

navidrome &
pid=$!
wait_for up
curl -fsS -X POST -H "content-type: application/json" -d '{"username":"demo","password":"demo"}' "$api/auth/createAdmin" >/dev/null
# Playlists are only imported once an admin exists, and the startup scan began before there was one: scan everything again.
wait_for scanned
curl -fsS "$api/rest/startScan?$auth&fullScan=true" >/dev/null
wait_for playlists
wait_for scanned
kill -TERM "$pid"
wait "$pid" || true
echo "bake: demo account and library ready"

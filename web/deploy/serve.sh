#!/bin/sh
# The container's start on the server: the game's door (8080) and the friends' (8081), both behind the proxy.
set -eu
: "${CTR_SITE:?set CTR_HOST in .env}"
[ -f /made/boot/boot.wasm ] || { echo "nothing made from the game in made/: run web/deploy/ship.py on your computer" >&2; exit 1; }
[ -d /mods/files ] && set -- --mods /mods/files
exec python web/play.py /game --out /made --host 0.0.0.0 --port 8080 --online --guests-url "https://$CTR_SITE/friends" --no-browser "$@"

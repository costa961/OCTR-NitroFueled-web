#!/bin/sh
# The game trusts only logins signed with a key it knows: this server makes one of its own at its first start, and
# web/play.py gives the browser its public half (/data/public/ctr_ps4.pub).
set -eu
umask 077
if [ ! -s ctr_ps4.key ]; then
    openssl genrsa -out new.key 2048 2>/dev/null
    mv new.key ctr_ps4.key
fi
mkdir -p public sessions pubfiles
openssl rsa -in ctr_ps4.key -pubout -out public/ctr_ps4.pub 2>/dev/null
chmod 755 public; chmod 644 public/ctr_ps4.pub
export DEMONWARE_HTTP_PORT=8080 PS4_MODE=1 CTR_AUTH_SIGNING_KEY=ctr_ps4.key RYUNET_DUMPS=off RYUNET_REQUIRE_ACCOUNT=0
# only people who have a login reach this server: a nickname needs no key of its own
export RYUNET_NICK_CLAIMS="${RYUNET_NICK_CLAIMS:-0}" RYUNET_LOG_LEVEL="${RYUNET_LOG_LEVEL:-info}"
exec ctr-online

# The game in the browser on your own private server

> **Private servers only.** The server holds and sends **your** copy of the game and the program recompiled from it.
> Keep the login on, give it only to people who own the game, never make the site public, and never push what is in
> `game/` or `made/` anywhere. The image (`ctr-server:local`) holds nothing of the game.

Three containers (`compose.yml`): the page's server, Caddy in front of it for HTTPS and the login, and the server of the
game's own online mode, which only the first one can reach. The game runs in
the player's browser, on the player's graphics card: the server only sends files, so a small one is enough.

**What the server needs**
- Linux on x86-64 or 64-bit ARM, Docker with compose, and a user who may run `docker`, reached with SSH (a key saves typing
  the password at each step).
- About 26 GB of disk, and traffic to match: a player who downloads everything takes 24 GB, once.
- A name (DNS record) that points at it: the page works only over HTTPS. Ports 80 and 443 open.

## Steps

1. On your computer, once: `python web/build.py <folder with your game>` ([README](../README.md)).
2. On the server, once, if your user cannot write in `/srv`: `sudo install -d -o $USER /srv/ctr`.
3. On your computer: `python web/deploy/ship.py user@server <folder with your game>`. It sends the images, what was made and
   your game (24 GB) over SSH. If it stops, run it again: only what is missing goes. `--dry-run` only counts.
4. On the server, in `/srv/ctr`: `cp .env.example .env && chmod 600 .env`, then fill in the name, the players and the secret.
5. `docker compose up -d && docker compose logs -f`, then `https://<your name>/` in Chrome or Edge.

**An update:** step 3 again, then `docker compose up -d` (and `docker compose restart` if only what was made changed).

## Playing from it

- What the game reads is kept in the browser (its private storage), so a track comes over the network only once. The menu
  tells how much is there, downloads the rest at once, and deletes it.
- Saves stay in each player's browser, under this address: those made at `127.0.0.1` are brought over with *Export* and
  *Import saves*.
- The game's own online mode (the Pit Stop, races, invitations) is there for the players who have a login: they choose a
  nickname in the menu. Coins and purchases are in the volume `ctr-server_online`; `CTR_START_COINS` in `.env` is what a new nickname
  starts with (10000).
- *Play streaming with friends* gives a link under `/friends/`. It needs no login and has nothing of the game: friends get the
  picture from your browser. When both networks refuse direct connections it takes a TURN relay (coturn, for example), named in
  `.env` as `CTR_TURN` and `CTR_TURN_SECRET` (its `use-auth-secret`), or as `CTR_ICE_SERVERS`.
- Mods are put in on your computer (`web/build.py --mods`, see [the game in the browser](../README.md#mods)) and go with what was
  made: step 3, then `docker compose restart game`. Single files that stand in for the game's go to `/srv/ctr/mods/files/`,
  laid out as the game is; then the same restart.
- Nobody can write on the server. A new password, or a new secret, logs that player (or everyone) out at the next
  `docker compose up -d`.

## A server that already has a proxy

If another proxy has ports 80 and 443 (another game's Caddy, say), start the game's server alone,
`docker compose -f compose.shared.yml up -d`: it listens on 127.0.0.1, on 8086 (the game) and 8087 (friends). Then add
`caddy-site.example` to that Caddy, with your name and a password's hash. If that Caddy is in a container it does not see
127.0.0.1 of the server: join it to this one's network (`docker network connect ctr-server_default <its container>`; to
survive an update, name the network in its compose file) and write `game:8080` and `game:8081` in place of the two addresses,
or the container's own name, `ctr-server-game-1`, if it has a `game` of its own.

# The game in the browser

Runs your own copy of Crash Team Racing Nitro-Fueled in Chrome or Edge, on your computer. The console's program is
translated ahead of time to WebAssembly and its graphics go through WebGPU. Nothing of the game is included here: you
bring it, and what is made from it (`web/out`) is for you only. Do not publish it or pass it on.

## What you need

- A decrypted dump of your own game: folders, not `.pkg` files, of the base game and its update 1.21 (CUSA14876 is the
  one tried so far). Add-ons (DLC) are optional and may stay `.pkg`: only their open header is read.
- Python 3 with `python -m pip install capstone ziglang`, and `git submodule update --init third_party/LibAtrac9`.
- Chrome or Edge, up to date, on a 64-bit computer with 16 GB of memory and a graphics card that WebGPU can use.

## Once: make it from your game

    python web/build.py <folder>

`<folder>` holds the game, its update and your add-ons, in any folders inside it.

`--mods <folder>` and `--with <name>` put mods in: see [Mods](#mods).

## Play

    python web/play.py

The page shows a menu, asks for the same folder and starts. `python web/play.py <folder>` skips the question. The server
answers this computer only.

- **Language**, volume, full screen, a frame rate counter, and the logo videos at the start (off: the game begins sooner).
- **Controls**: a key and a controller's button for each thing.
- **Graphics**: the resolution of the scene; the shape of the picture (your screen's own unless you choose one, from 5:4 to 32:9: a
  squarer screen sees more above and below, a wider one more at the sides, and menus and panels are never stretched); 30 or 60
  frames a second, or *Unlocked*, as many as the computer can draw; motion blur.
- **Extras**, from the native port: everything unlocked (also what the Pit Stop sells: then its shelves are empty) and the
  season events.
- **Export / import saves**: they are kept in the browser, under this address, and clearing the site's data deletes them.

A controller works as it is; more controllers are players 2 to 4 (with one only, K makes the keyboard a player of its own).
Keyboard: X accelerate and confirm, arrows steer, Q and E jump and drift, C use item and back, Z brake, Esc pause; double click or F
full screen, F9 (or F2) options, H the keys again, L messages. *Download logs*, in the menu and in F9, saves what the game said the last time and
this time, to report a problem.

## Mods

    python web/build.py <folder> --mods <folder with your mods>
    python web/play.py <folder>

That folder takes what the native port's `mods` folder does ([its guide](../docs/mod-packaging.html)): packages with a
`mod.json` (`.zip` or a folder), plain `.pak` files (in a `.zip` or a folder too) and patches of the program (`.xml`). All that
is in it is on: to turn one off, take it out and build again. Your game's files are not changed. Mods that do not go together,
or were made for another copy of the game, are refused with the reason.

- `--with cnk` and `--with loadouts` add the packages that come with the native port: Crash Nitro Kart Restored and the 50
  saved racers and karts.
- `--only-mods` takes seconds instead of minutes, for mods that change no code of the program; it says when that is not enough.
- A mod's own choices go in `options.json` in that folder: `{"the-mod's-id": {"the-choice": true}}`.
- A mod its author marked as offline-only turns the game's online mode off. For races, everyone gets the same mods from the
  same server.
- Not used: a mod's settings for the native port's graphics, and mods that change its shaders.

Single files that stand in for the game's need no build: `python web/play.py <folder> --mods <files>`, where `<files>` is laid
out as the game is (`sound_streams/...`, say).

## Play streaming with friends

    python web/play.py <folder> --online

One game, yours: *Play streaming with friends* in the menu (or F9 while you play) gives a link, and up to three friends who open
it see and hear your game and are players 2 to 4 of its split screen. They need a browser, a controller or a keyboard, and
nothing of the game. Picture, sound and controllers go from browser to browser (WebRTC); this server only introduces them.

`--online` opens a second door, port 8081, on every network of this computer. It has the page friends join with and nothing
of the game; port 8080 stays closed to others. Friends outside your network need port 8081 forwarded to this computer, or a
name of yours with HTTPS (below), and `--guests-url <address>` for the link. To find each other the browsers ask Google's public STUN
server; `CTR_ICE_SERVERS` names others, or a TURN relay for networks that let nothing in directly.

## Adventure for two

*Extras*, *Adventure for two* (also F9, from the next race on), with a second controller or a friend of a streaming session, in the
European 1.21 version only:

- Trophy races, CTR challenges, relic races, crystal challenges, races with a boss and cups are for two, in split screen: the second player has a copy of your
  character, in a green kart (red if yours is green), in the place of one of the computer's, or next to the boss. The better placed
  of the two counts, and the letters C, T and R are for both, whoever takes them. A race with a boss is over as soon as the boss or
  one of you arrives. In a crystal challenge you start apart, and what either takes counts for both.
  So do the crates of a relic race, which has one clock and is over, with that time, as soon as one of you arrives.
- All the rest is for one, and you take turns: hold triangle (V on the keyboard) for half a second to take the wheel. With
  *Where only one can play, take turns* off, player 1 always drives.
- What is won is player 1's, in player 1's saved game.
- If the second player leaves during a race, their kart waits for them, and the race is over when player 1 arrives.
- A cup stays for as many as started it: who leaves takes no points until they are back, and who comes later plays from the next
  event on.

In a streaming session *For two: each sees only their own picture* gives each their half as a whole 16:9 picture, in local races, cups and battles for two as well. The game then
draws one twice as wide, which asks more of the host's graphics card.

## The game's own online mode

The Pit Stop, Wumpa challenges, leaderboards and races where each player has their own screen work with a game server of your
own ([online/](online/Dockerfile), [demonware-ctr-server](https://github.com/leomoon/demonware-ctr-server) at a fixed commit). In a container and on your own
server (both below) it is there by itself. In the menu turn on *The game's online mode* and choose a nickname: coins and what
was bought belong to it, on that server, and a nickname that is in use can be taken by its own browser only.

All who come to the same server are each other's friends in the game: *Online*, *Friends*, then join or invite. Who is invited
sees it over the game, and takes it with J. Every player needs the page and its game's files, so this is for people who own the
game; for others there are the sessions above.

The browser reaches nothing but the server the page came from, by one WebSocket (`/online/ws`), and that server lets it talk to
the game server and to the other players' browsers, nothing else. No server of Activision, Sony or the RyuNET community is
contacted.

## In a container

    copy web/docker/.env.example to web/docker/.env and say in it where your game is
    docker compose -f web/docker/compose.yml up -d --build

then http://127.0.0.1:8080/ in Chrome or Edge on the same computer. The first start makes the web version from your game, which
takes some minutes (`docker compose -f web/docker/compose.yml logs -f`); it is kept in the volume `ctr-web_made`. The image
holds nothing of the game, the volume does: it is for you only. `.env.example` tells how to let friends in, also with HTTPS
under a name of yours (`--profile https`), and how to add mods. If Docker on Windows refuses with "additional privileges
requested", the terminal's folder is written `c:\...`: `cd C:\...` first.

## On a server of your own

[deploy/](deploy/README.md) puts it on a private server, behind HTTPS and a login: `python web/deploy/ship.py user@server <folder>`.

## Not there yet

- Adventure for two: of the cups only the red and the green one have been tried in the game, of the arenas with
  crystals only Skull Rock, of the relic races only Crash Cove's.
- In the game's online mode: voices, and the native port's own playlists and ranking.
- What the native port itself adds to the game while it runs (more race modes, replays, the free camera).
- Something new on the screen may appear a moment late, or cause a short pause, the first time, while the browser prepares it.
- The game keeps one processor core busy just to watch the time: on Windows the browser's own short waits last up to 15 ms.

## How it is made

- `recomp/`: `translate.py` turns the x86-64 program into C, `boot.c` and its headers are the console's system functions,
  `coop.c` is the adventure for two, `options.py` finds what the menu can change in the program, `gfx.h` records each draw, `lzma.h` unpacks the archives. `spike.py` compares the translated functions with the original ones on this CPU (Docker).
- `shaders/`: the console's shaders to HLSL (the port's translator), then to WGSL.
- `page/`: the page (`menu.mjs`, `main.mjs`), with one worker per thread of the game, one for its files and one that draws
  (`gpu.mjs`); `net.mjs` is the game's network, `stream.mjs`, `session.mjs` and `guest.html` are the sessions with friends,
  `coop.mjs` the turns at the wheel, `halves.mjs` each player's own picture.
- `play.py`, `tools/sessions.py`: the server and its two doors. `tools/online.py`: the way from the browser to the game server
  (`online/`), and the console's web services (friends, sessions, invitations). `docker/`: the container.
- `tests/`: `test_feasibility.py`, `test_recomp.py`, `test_lzma.py`, `test_sessions.py`, `test_online.py`, `net_test.mjs`, `saves_test.mjs`, `settings_test.mjs`, `coop_test.mjs`, `halves_test.mjs`, `find_test.mjs`, `files_test.mjs` (the threads' file requests under
  load).

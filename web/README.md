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

## Play

    python web/play.py

The page asks for the same folder and starts. `python web/play.py <folder>` skips the question. The server answers this
computer only. Saves are kept in the browser, under this address: clearing the site's data deletes them.

A controller works as it is; more controllers are players 2 to 4 (with one only, K makes the keyboard a player of its own). Keyboard: X accelerate and confirm, arrows steer, Q and E jump and drift, C use item and
back, Z brake, V triangle, Esc pause; F full screen, H the keys again, L messages.

## Not there yet

Online play, text entry, the native port's mods and extra content. Something new on the screen may cause a short pause
the first time, while the browser prepares it.

## How it is made

- `recomp/`: `translate.py` turns the x86-64 program into C, `boot.c` and its headers are the console's system functions,
  `gfx.h` records each draw, `lzma.h` unpacks the archives. `spike.py` compares the translated functions with the original ones on this CPU (Docker).
- `shaders/`: the console's shaders to HLSL (the port's translator), then to WGSL.
- `page/`: the page, with one worker per thread of the game, one for its files and one that draws (`gpu.mjs`).
- `tests/`: `test_feasibility.py`, `test_recomp.py`, `test_lzma.py`, `find_test.mjs`, `files_test.mjs` (the threads' file requests under
  load).

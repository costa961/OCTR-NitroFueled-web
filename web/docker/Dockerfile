# The game in the browser, in a container: the first start makes it from your game (some minutes), then it serves it.
#
# Nothing of the game is in this image: your game comes from a folder mounted read-only at /game, and what is made from
# it goes to the volume at /made. That volume holds code and shaders of the game: it is for you only.
#   docker compose -f web/docker/compose.yml up        (see compose.yml)
FROM python:3.13-slim
RUN pip install --no-cache-dir --disable-pip-version-check capstone==5.0.9 ziglang==0.17.1 \
 && useradd --create-home player && mkdir /made /names && chown player /made /names
WORKDIR /app
# the sound decoder, at the version of the repository's submodule
ADD https://github.com/Thealexbarney/LibAtrac9.git#efca2e3af35562a09a9bb6deed90e45b4b824dc4 third_party/LibAtrac9
COPY third_party/gcn2hlsl third_party/gcn2hlsl
COPY src src
COPY gpu/shadps4 gpu/shadps4
COPY gpu/shim gpu/shim
COPY patches patches
COPY tools tools
COPY scripts scripts
COPY web web
USER player
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 HOME=/tmp ZIG_GLOBAL_CACHE_DIR=/tmp/zig ZIG_LOCAL_CACHE_DIR=/tmp/zig
VOLUME /made
EXPOSE 8080 8081
HEALTHCHECK --interval=10s --timeout=3s --start-period=20m CMD ["python", "-c", "import urllib.request as u; u.urlopen('http://127.0.0.1:8080/')"]
ENTRYPOINT ["python", "web/docker/start.py"]

# The server's image: web/play.py and the page. Nothing of the game is in it: your game and what was made from it are
# folders of the server (compose.yml), sent by ship.py.
FROM python:3.13-alpine
RUN adduser -D player && mkdir /names && chown player /names
WORKDIR /app
COPY scripts/content_profile.py scripts/prepare.py scripts/game_check.py scripts/patches.py scripts/
COPY web/play.py web/
COPY web/tools/find_game.py web/tools/online.py web/tools/sessions.py web/tools/
COPY web/page web/page
COPY web/deploy/serve.sh web/deploy/
USER player
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
EXPOSE 8080 8081
HEALTHCHECK --interval=10s --timeout=3s --start-period=1m CMD ["wget", "-qO", "/dev/null", "http://127.0.0.1:8080/"]
ENTRYPOINT ["sh", "web/deploy/serve.sh"]

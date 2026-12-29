# The server of the game's own online mode (the Pit Stop, races): demonware-ctr-server by RyuNET and contributors, built
# from its source at one fixed commit. PolyForm Shield 1.0.0: its licence and notices stay beside it, in /licence.
# https://github.com/leomoon/demonware-ctr-server
FROM golang:1.23-alpine AS build
ADD https://github.com/leomoon/demonware-ctr-server.git#f14536f09eb6b9630eb03f13359051581a72cac7 /src
WORKDIR /src
RUN CGO_ENABLED=0 go build -trimpath -ldflags=-s -o /server ./server

FROM alpine:3.21
RUN apk add --no-cache openssl && adduser -D -u 1000 ctr && mkdir -p /data/public && chown -R ctr /data
COPY --from=build /server /usr/local/bin/ctr-online
COPY --from=build /src/LICENSE.md /src/README.md /licence/
COPY start.sh /start.sh
USER ctr
WORKDIR /data
VOLUME /data
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s CMD ["wget", "-qO", "/dev/null", "http://127.0.0.1:8080/ryunet/announce"]
ENTRYPOINT ["sh", "/start.sh"]

"""The way from a player's page to the server of the game's own online mode (web/online), and the console's services that
stand around it: friends, profiles, sessions. One WebSocket for each player; from it the program's sockets reach that
server's ports and the other players' sockets here, and nothing else. Messages: page/net.mjs.

The players of this server are each other's friends: all who came in since it started, or whose name is in the file kept.
"""
import base64, hashlib, json, pathlib, re, selectors, socket, struct, threading, time, urllib.parse

HTTP, NAT, TCP = 8080, 3074, {8080, *range(3074, 3081)}  # the game server's ports
HELLO, CONNECTED, DATA, ENDED, BOUND, DATAGRAM, ANSWER, NEWS = range(8)
TO_CONNECT, TO_SEND, TO_CLOSE, TO_BIND, TO_DATAGRAM, TO_ASK = range(1, 7)
SOCKETS, BIGGEST, PLAYERS = 64, 1 << 20, 32
AVATAR = 'https://image.api.playstation.com/trophy/np/default_avatar.png'  # never fetched
WHEN = '2026-10-14T00:00:00.000Z'


def account(name):
    """The number a name has: the native port's and the game server's rule (runtime_np_calculate_account_id)."""
    low, h = name.lower().encode(), 14695981039346656037
    for c in low:
        h = (h ^ c) * 1099511628211 % 2**64
    return 1810000000 + (int.from_bytes(hashlib.sha256(low).digest()[:8], 'little') ^ h) % 80000000


def unmask(data, mask):
    n = len(data)
    return (int.from_bytes(data, 'little') ^ int.from_bytes((mask * (n // 4 + 1))[:n], 'little')).to_bytes(n, 'little')


class WebSocket:
    """The server's end of RFC 6455, binary messages only."""

    def __init__(self, sock):
        self.sock, self.buffer, self.parts, self.lock = sock, bytearray(), [], threading.Lock()

    def send(self, data, kind=2):
        n = len(data)
        head = bytes([128 | kind, n]) if n < 126 else struct.pack('>BBH', 128 | kind, 126, n) if n < 65536 else struct.pack('>BBQ', 128 | kind, 127, n)
        with self.lock:
            self.sock.sendall(head + data)

    def read(self):
        """The messages that are complete after what has come now; raises ConnectionError at the end."""
        got = self.sock.recv(1 << 18)
        if not got:
            raise ConnectionError
        b, out = self.buffer, []
        b += got
        while len(b) >= 6:
            n, at = b[1] & 127, 2
            if not b[1] & 128:
                raise ConnectionError  # a browser always masks
            if n == 126:
                n, at = struct.unpack_from('>H', b, 2)[0], 4
            elif n == 127:
                if len(b) < 14:
                    break
                n, at = struct.unpack_from('>Q', b, 2)[0], 10
            if n > BIGGEST:
                raise ConnectionError
            if len(b) < at + 4 + n:
                break
            kind, last, data = b[0] & 15, b[0] & 128, unmask(bytes(b[at + 4:at + 4 + n]), bytes(b[at:at + 4]))
            del b[:at + 4 + n]
            if kind == 8:
                raise ConnectionError
            if kind == 9:
                self.send(data, 10)
            elif kind < 3:
                self.parts.append(data)
                if sum(map(len, self.parts)) > BIGGEST:
                    raise ConnectionError
                if last:
                    out.append(b''.join(self.parts))
                    self.parts = []
        return out


class Online:
    def __init__(self, server, key, names=None, log=lambda text: None):
        """server: the game server's name; key: the file with the public half of its signing key; names: a file for the players' names."""
        self.server, self.key, self.log, self.lock = server, pathlib.Path(key), log, threading.RLock()
        self.players, self.ports, self.sessions, self.file = {}, set(), {}, names and pathlib.Path(names)
        try:
            self.names = [n for n in json.loads(self.file.read_text()) if self.good(n)] if self.file else []
        except (OSError, ValueError, TypeError):
            self.names = []

    @staticmethod
    def good(name):
        return bool(re.fullmatch(r'[A-Za-z0-9_-]{3,16}', str(name)))

    def about(self):
        """What the page needs before it starts, or None while the game server is not there."""
        try:
            text = self.key.read_text()
            der = base64.b64decode(''.join(line for line in text.splitlines() if '-' not in line), validate=True)
            at = der.index(bytes.fromhex('3082010a0282010100'))
            return {'key': der[at + 9:at + 265].hex(), 'players': sorted(self.players)}
        except (OSError, ValueError):
            return None

    # ---- the WebSocket ----
    def serve(self, door):
        """door: the HTTP request that asks for the WebSocket. Returns when the player has gone."""
        q = urllib.parse.parse_qs(urllib.parse.urlsplit(door.path).query)
        name, key, word = q.get('name', [''])[0], q.get('key', [''])[0], door.headers.get('Sec-WebSocket-Key', '')
        accept = base64.b64encode(hashlib.sha1((word + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
        door.send_response(101)
        for k, v in (('Upgrade', 'websocket'), ('Connection', 'Upgrade'), ('Sec-WebSocket-Accept', accept)):
            door.send_header(k, v)
        door.end_headers()
        door.close_connection = True
        sock = door.connection
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        sock.settimeout(20)
        web = WebSocket(sock)
        me = {'name': name, 'key': key, 'sock': sock, 'web': web}
        try:
            known = name.lower() in (n.lower() for n in self.names)
            refused = self.enter(me)
            hello = {'refused': refused} if refused else self.hello(name)
            web.send(bytes(5) + json.dumps(hello).encode())
            if 'refused' not in hello:
                self.log(f'online: {name} is here')
                self.news(2 if known else 1, name)
                self.carry(web, me)
        except OSError:
            pass
        finally:
            with self.lock:
                gone = self.players.get(name.lower()) is me
                if gone:
                    del self.players[name.lower()]
                    self.leave_all(name)
                    self.log(f'online: {name} left')
            if gone:
                self.news(2, name)

    def news(self, what, name, but=()):
        """Tells the others about a player: 1 new here, 2 came or left, 3 invites them."""
        data = struct.pack('<BI', NEWS, what) + json.dumps({'name': name, 'account': str(account(name))}).encode()
        but = {n.lower() for n in (name, *but)}
        with self.lock:
            others = [p['web'] for n, p in self.players.items() if n not in but]

        def send(web):
            try:
                web.send(data)
            except OSError:
                pass  # they are leaving
        for web in others:  # a line that is slow holds up nobody else
            threading.Thread(target=send, args=(web,), daemon=True).start()
        return len(others)

    def enter(self, me):
        name = me['name']
        if not self.good(name):
            return 'A nickname for the online mode has 3 to 16 letters, digits, _ or -.'
        with self.lock:
            old = self.players.get(name.lower())
            if old and old['key'] != me['key']:
                return f'Somebody is already online as {name}. Choose another nickname.'
            if not old and len(self.players) >= PLAYERS:
                return 'Too many players on this server.'
            if old:  # the same browser again: its page was loaded anew
                try:
                    old['sock'].shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
            self.players[name.lower()] = me
            if name.lower() not in (n.lower() for n in self.names):
                self.names = [*self.names, name][-200:]
                if self.file:
                    try:
                        self.file.write_text(json.dumps(self.names))
                    except OSError as e:
                        self.log(f'online: the names are not kept: {e}')

    def hello(self, name):
        try:
            server = socket.gethostbyname(self.server)
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.connect((server, NAT))  # sends nothing: it only tells our address on the way there
                mine = s.getsockname()[0]
        except OSError:
            return {'refused': 'The game server is not running.'}
        return {'name': name, 'account': str(account(name)), 'server': [*socket.inet_aton(server)], 'ip': [*socket.inet_aton(mine)]}

    def carry(self, web, me):
        server = socket.gethostbyname(self.server)
        pick, socks = selectors.DefaultSelector(), {}  # socks: id -> socket
        tell = lambda what, i, data=b'': web.send(struct.pack('<BI', what, i) + data)
        pick.register(web.sock, selectors.EVENT_READ, None)

        def drop(i):
            s = socks.pop(i, None)
            if s:
                pick.unregister(s)
                if s.type == socket.SOCK_DGRAM:
                    with self.lock:
                        self.ports.discard(s.getsockname())
                s.close()

        def ask(what, i, data):
            if what == TO_ASK and len(data) >= 8:
                method, round_ = struct.unpack_from('<II', data)
                code, body = self.answer(me['name'], method, data[8:].decode('utf-8', 'replace'))
                return tell(ANSWER, i, struct.pack('<IH', round_, code) + json.dumps(body, separators=(',', ':')).encode())
            if what == TO_CLOSE:
                return drop(i)
            if what in (TO_CONNECT, TO_BIND):
                drop(i)
                if len(socks) >= SOCKETS:
                    return tell(CONNECTED, i, b'\0')
            if what == TO_CONNECT:
                ip, port = socket.inet_ntoa(data[:4]), int.from_bytes(data[4:6], 'big')
                try:
                    if ip != server or port not in TCP:
                        raise OSError('not the game server')
                    s = socket.create_connection((server, port), 5)
                except OSError as e:
                    self.log(f"online: {me['name']}: no way to {ip}:{port}: {e}")
                    return tell(CONNECTED, i, b'\0')
                s.settimeout(20)
                s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                socks[i] = s
                pick.register(s, selectors.EVENT_READ, i)
                return tell(CONNECTED, i, b'\1')
            if what == TO_BIND:
                s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as way:
                    way.connect((server, NAT))
                    s.bind((way.getsockname()[0], 0))
                s.setblocking(False)
                socks[i] = s
                with self.lock:
                    self.ports.add(s.getsockname())
                pick.register(s, selectors.EVENT_READ, i)
                ip, port = s.getsockname()
                return tell(BOUND, i, socket.inet_aton(ip) + port.to_bytes(2, 'big'))
            s = socks.get(i)
            if not s:
                return
            if what == TO_SEND and s.type == socket.SOCK_STREAM:
                try:
                    s.sendall(data)
                except OSError:
                    drop(i)
                    tell(ENDED, i)
            if what == TO_DATAGRAM and s.type == socket.SOCK_DGRAM:
                to = socket.inet_ntoa(data[:4]), int.from_bytes(data[4:6], 'big')
                if to == (server, NAT) or to in self.ports:  # not the router (UPnP), nor anything else
                    try:
                        s.sendto(data[8:], to)
                    except OSError:
                        pass  # lost, as a datagram may be

        try:
            seen = time.monotonic()
            while True:
                ready = pick.select(20)
                if time.monotonic() - seen > 20:
                    seen = time.monotonic()
                    web.send(b'', 9)  # a line that is gone says so at last
                for k, _ in ready:
                    if k.data is None:
                        for m in web.read():
                            if len(m) >= 5:
                                ask(m[0], int.from_bytes(m[1:5], 'little'), m[5:])
                    elif socks.get(k.data) is k.fileobj:
                        self.bring(k.fileobj, k.data, tell, drop)
        finally:
            for i in list(socks):
                drop(i)
            pick.close()

    @staticmethod
    def bring(s, i, tell, drop):
        if s.type == socket.SOCK_DGRAM:
            for _ in range(64):
                try:
                    data, (ip, port) = s.recvfrom(4096)
                except OSError:  # no more, or a peer that is gone
                    return
                tell(DATAGRAM, i, socket.inet_aton(ip) + port.to_bytes(2, 'big') + data)
            return
        try:
            data = s.recv(65536)
        except OSError:
            data = b''
        if data:
            return tell(DATA, i, data)
        drop(i)
        tell(ENDED, i)

    # ---- the console's web services, as the native port answers them (src/runtime_services.c) ----
    def leave_all(self, name):
        for sid, s in list(self.sessions.items()):
            if s['host'].lower() == name.lower():
                del self.sessions[sid]
            else:
                s['members'] = [m for m in s['members'] if m.lower() != name.lower()]

    def friends(self, me):
        """The others: those who are here first."""
        with self.lock:
            here = [p['name'] for p in self.players.values()]
            names = here + [n for n in self.names if n.lower() not in self.players]
        return [n for n in names if n.lower() != me.lower()][:50]

    def answer(self, me, method, path):
        """method: 0 GET, 1 POST, 2 PUT, 3 DELETE. -> (status, value)"""
        user = lambda n: {'accountId': str(account(n)), 'onlineId': n}
        on = lambda n: n.lower() in self.players
        detail = lambda n: {'displayName': n, 'firstName': n, 'middleName': '', 'lastName': '', 'profilePictureUrl': AVATAR}
        after = lambda mark: re.split(r'[/?]', path.split(mark, 1)[1], maxsplit=1)[0] if mark in path else ''
        sid = after('/v1/sessions/')
        with self.lock:
            brief = lambda i: {'sessionId': i, 'sessionName': 'CTR Private Match', 'availablePlatforms': ['PS4'], 'sessionLockFlag': False}
            invitation = lambda n, i: {'invitationId': f'inv-{n}', 'sessionId': i, 'receivedDate': WHEN, 'updateDate': WHEN, 'expired': False, 'usedFlag': False,
                                       'fromUser': user(n), 'session': {'sessionId': i, 'sessionName': 'CTR Private Match', 'sessionLockFlag': False}}
            theirs = [(i, s) for i, s in self.sessions.items() if s['host'].lower() != me.lower()]
            if '/invitations/inv-' in path and method == 0:
                host = after('/invitations/inv-')
                return 200, invitation(host, f'cusa13795-session-{host}')
            if '/invitations/' in path and method == 2:
                return 200, {}
            if sid and '/members' in path and method == 1:
                s = self.sessions.get(sid)
                if not s:
                    return 404, {'error': {'code': 2113540, 'message': 'Not Found'}}
                if me not in s['members']:
                    s['members'].append(me)
                self.log(f"online: {me} joins {s['host']}")
                return 200, {'sessionId': sid}
            if 'friendList' in path:
                return 200, self.friend_list(me, user, detail, on)
            if 'friendOnlineIdLists' in path:
                return 200, {'friendOnlineIdLists': [{'user': user(me), 'friendOnlineIdList': self.friends(me)}]}
            if 'profile' in path:
                people = [{**user(n), 'region': 'US', 'isOfficiallyVerified': False, 'user': user(n), 'relation': 'me' if n == me else 'friend',
                           'aboutMe': 'Crash Team Racing Nitro-Fueled', 'languagesUsed': ['en'], 'avatarUrl': AVATAR, 'profilePictureUrl': AVATAR,
                           'personalDetail': detail(n)} for n in [me, *self.friends(me)]]
                return 200, {'profiles': people, 'size': len(people), 'totalResults': len(people)}
            if '@users/sessions' in path:
                return 200, {'users': [{'accountId': str(account(s['host'])), 'sessions': [{**brief(i), 'memberCount': len(s['members']), 'priority': 0, 'index': 0}]} for i, s in theirs]}
            if 'entitlements' in path:
                return 200, {'entitlements': [], 'totalResults': 0, 'start': 0, 'size': 0}
            if 'invitations' in path:
                if method == 1:
                    s = self.sessions.get(f'cusa13795-session-{me}') or next((s for s in self.sessions.values() if me in s['members']), None)
                    if s:
                        self.log(f"online: {me} invites {self.news(3, s['host'], [me, *s['members']])} to the session of {s['host']}")
                    return 200, {'invitationId': 'inv-sent'}
                some = [invitation(s['host'], i) for i, s in theirs]
                return 200, {'invitations': some, 'size': len(some), 'totalResults': len(some)}
            if method == 1 and '/v1/sessions' in path:
                sid = f'cusa13795-session-{me}'
                self.sessions[sid] = {'host': me, 'members': [me]}
                self.log(f'online: {me} opens a session')
                return 200, {'sessionId': sid}
            if method == 3 and sid:
                s = self.sessions.get(sid)
                if s and s['host'].lower() == me.lower():
                    del self.sessions[sid]
                elif s:
                    s['members'] = [m for m in s['members'] if m.lower() != me.lower()]
                return 200, {}
            if sid and not path.split('/v1/sessions/')[0].endswith('friends'):
                s = self.sessions.get(sid) or {'host': sid.removeprefix('cusa13795-session-'), 'members': []}
                members = [s['host'], *(m for m in s['members'] if m != s['host'])]
                of = lambda n: {**user(n), 'platform': 'PS4'}
                return 200, {**brief(sid), 'sessionPrivacy': 'public', 'sessionType': 'owner-bind', 'sessionMaxUser': 8, 'sessionStatus': 'in_lobby',
                             'sessionCreator': of(s['host']), 'members': [of(m) for m in members]}
            if 'sessions' in path:
                some = [{**brief(i), 'sessionCreateTimestamp': WHEN, 'memberCount': len(s['members']), 'friends': [{**user(s['host']), 'platform': 'PS4'}]} for i, s in theirs]
                return 200, {'sessions': some, 'start': 0, 'size': len(some), 'totalResults': len(some)}
            if 'friends' in path:
                return 200, self.friend_list(me, user, detail, on)
        return 200, {}

    def friend_list(self, me, user, detail, on):
        state = lambda n: 'online' if on(n) else 'offline'
        title = {'npTitleId': 'CUSA13795_00', 'titleName': 'Crash Team Racing Nitro-Fueled'}
        some = [{'avatarUrl': AVATAR, 'profilePictureUrl': AVATAR, 'region': 'US', 'isOfficiallyVerified': False, **user(n), 'user': user(n), 'personalDetail': detail(n),
                 'presence': {'onlineStatus': state(n), 'platform': 'PS4', 'incontextInfoList': [
                     {'platform': 'PS4', 'onlineStatus': state(n), 'gameStatus': 'In Game', 'gameData': '', 'gameTitleInfo': title}] if on(n) else []}} for n in self.friends(me)]
        return {'friendList': some, 'totalResults': len(some), 'size': len(some), 'offset': 0, 'limit': 500, 'start': 0}

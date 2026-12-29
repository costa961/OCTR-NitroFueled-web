"""Introduces the browsers of an online session: one hosts (it runs the game), up to three join it, each with a code.
Only WebRTC's offers, answers and addresses pass here; the picture, the sound and the controllers go from browser to
browser. Plain requests: a page sends with POST and waits for its messages with GET /stream/next, answered when there
is one or after WAIT seconds; a page that stops asking is gone.

    POST /stream/host  {name}               -> {key, code}          only at the owner's door
    POST /stream/join  {code, name}         -> {key, host, player}  or {refused}
    POST /stream/send  {key, to, data}      to the host, or from it to one of its guests
    POST /stream/leave {key}
    GET  /stream/next?key=                  -> [{t: 'guest', id, name} | {t: 'signal', from, data} | {t: 'left', id}]
The first two also answer iceServers, the WebRTC servers to use: a relay's password is only for who has a session.
"""
import base64, collections, hashlib, hmac, json, os, re, secrets, threading, time

WAIT, GONE, GUESTS, PEERS, WAITING, BODY = 20, 45, 3, 64, 400, 64 << 10
LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'  # none that looks like another
STUN = [{'urls': 'stun:stun.l.google.com:19302'}]


def ice_servers(who='ctr'):
    """CTR_ICE_SERVERS: a JSON list of WebRTC servers, for a TURN server of one's own; [] for none at all. Or CTR_TURN
    (host:port) and CTR_TURN_SECRET, for coturn's use-auth-secret: a name and a password good for half a day."""
    relay, secret = os.environ.get('CTR_TURN'), os.environ.get('CTR_TURN_SECRET')
    if relay and secret:
        name = f'{int(time.time()) + 43200}:{who}'
        word = base64.b64encode(hmac.new(secret.encode(), name.encode(), hashlib.sha1).digest()).decode()
        return [{'urls': f'stun:{relay}'}, {'urls': [f'turn:{relay}?transport=udp', f'turn:{relay}?transport=tcp'], 'username': name, 'credential': word}]
    try:
        value = json.loads(os.environ.get('CTR_ICE_SERVERS') or 'null')
    except ValueError:
        value = None
    return value if isinstance(value, list) else STUN


def named(text):
    return ' '.join(re.sub(r'[^\w .-]', '', str(text or '')).split())[:16] or 'Player'


class Sessions:
    def __init__(self, log=lambda text: None):
        self.peers, self.lock, self.log, self.ids = {}, threading.Condition(), log, 0

    def _add(self, **more):
        self.ids += 1
        key = secrets.token_urlsafe(24)
        self.peers[key] = {'id': self.ids, 'mail': collections.deque(maxlen=WAITING), 'seen': time.monotonic(), **more}
        return key, self.peers[key]

    def _tell(self, peer, message):
        peer['mail'].append(message)
        self.lock.notify_all()

    def _tidy(self):
        for key, p in list(self.peers.items()):
            if key in self.peers and time.monotonic() - p['seen'] > GONE:
                self._leave(key)

    def _leave(self, key):
        peer = self.peers.pop(key, None)
        if not peer:
            return
        others = [(k, p) for k, p in self.peers.items() if p.get('host') == peer['id'] or p['id'] == peer.get('host')]
        for k, p in others:
            self._tell(p, {'t': 'left', 'id': peer['id']})
            if 'code' in peer:
                p['host'] = None  # its session is over; it still reads that
        self.lock.notify_all()
        self.log(f"session: {peer['name']} left")

    def post(self, what, body, owner):
        """-> (status, answer)"""
        with self.lock:
            self._tidy()
            if what == 'host':
                if not owner:
                    return 404, {}
                if len(self.peers) >= PEERS:
                    return 503, {'refused': 'Too many sessions on this server.'}
                code = ''.join(secrets.choice(LETTERS) for _ in range(8))
                key, peer = self._add(name=named(body.get('name')), code=code)
                self.log(f"session: {peer['name']} hosts")
                return 200, {'key': key, 'code': code, 'iceServers': ice_servers(f"ctr{peer['id']}")}
            if what == 'join':
                code = re.sub(r'[^A-Z0-9]', '', str(body.get('code') or '').upper())
                host = next((p for p in self.peers.values() if code and secrets.compare_digest(p.get('code') or '', code)), None)
                if not host:
                    return 200, {'refused': 'There is no session with this code. Ask your friend for a new link.'}
                if len(self.peers) >= PEERS or sum(p.get('host') == host['id'] for p in self.peers.values()) >= GUESTS:
                    return 200, {'refused': 'This session is full.'}
                key, peer = self._add(name=named(body.get('name')), host=host['id'])
                self._tell(host, {'t': 'guest', 'id': peer['id'], 'name': peer['name']})
                self.log(f"session: {peer['name']} joins {host['name']}")
                return 200, {'key': key, 'host': host['name'], 'iceServers': ice_servers(f"ctr{peer['id']}")}
            peer = self.peers.get(str(body.get('key')))
            if not peer:
                return 410, {'refused': 'gone'}
            peer['seen'] = time.monotonic()
            if what == 'leave':
                self._leave(str(body.get('key')))
                return 200, {}
            if what == 'send':
                if 'code' in peer:
                    to = next((p for p in self.peers.values() if p['id'] == body.get('to') and p.get('host') == peer['id']), None)
                else:
                    to = next((p for p in self.peers.values() if p['id'] == peer.get('host')), None)
                if to:
                    self._tell(to, {'t': 'signal', 'from': peer['id'], 'data': body.get('data')})
                return 200, {}
        return 404, {}

    def next(self, key):
        """What waits for this page, or [] after a while; None when it is not known (any more)."""
        end = time.monotonic() + WAIT
        with self.lock:
            while True:
                peer = self.peers.get(key)
                if not peer:
                    return None
                peer['seen'] = time.monotonic()
                self._tidy()
                if peer['mail'] or time.monotonic() >= end:
                    mail = list(peer['mail'])
                    peer['mail'].clear()
                    return mail
                self.lock.wait(min(5, max(0.01, end - time.monotonic())))

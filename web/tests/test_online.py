"""python web/tests/test_online.py: the way to the game's online server (web/tools/online.py), against a made-up game server."""
import base64, http.server, json, os, pathlib, socket, struct, sys, tempfile, threading, time, unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / 'tools'))
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import online, play


class Page:
    """A browser's end of the WebSocket."""

    def __init__(self, port, name, key='k', origin=None):
        self.s = socket.create_connection(('127.0.0.1', port), 5)
        host = f'127.0.0.1:{port}'
        self.s.sendall(f'GET /online/ws?name={name}&key={key} HTTP/1.1\r\nHost: {host}\r\nOrigin: {origin or "http://" + host}\r\nUpgrade: websocket\r\n'
                       'Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n'.encode())
        self.head, self.news = b'', []
        while not self.head.endswith(b'\r\n\r\n'):
            self.head += self.s.recv(1)
        self.hello = json.loads(self.read()[2]) if b' 101 ' in self.head else None

    def tell(self, what, i, data=b'', cut=False):
        m, mask = struct.pack('<BI', what, i) + data, os.urandom(4)
        n = len(m)
        head = struct.pack('>BB', 130, 128 | n) if n < 126 else struct.pack('>BBH', 130, 254, n) if n < 65536 else struct.pack('>BBQ', 130, 255, n)
        frame = head + mask + bytes(b ^ mask[k % 4] for k, b in enumerate(m))
        for k in range(0, len(frame), 7 if cut else len(frame)):
            self.s.sendall(frame[k:k + (7 if cut else len(frame))])

    def exact(self, n):
        b = b''
        while len(b) < n:
            got = self.s.recv(n - len(b))
            if not got:
                raise ConnectionError
            b += got
        return b

    def read(self, news=False):
        while True:
            kind, n = self.exact(2)
            n = struct.unpack('>H', self.exact(2))[0] if n == 126 else struct.unpack('>Q', self.exact(8))[0] if n == 127 else n
            m = self.exact(n)
            if kind == 130 and m[0] == online.NEWS and not news:
                self.news.append((m[1], json.loads(m[5:])['name']))
            elif kind == 130:
                return m[0], struct.unpack_from('<I', m, 1)[0], m[5:]


def address(ip, port):
    return socket.inet_aton(ip) + port.to_bytes(2, 'big') + b'\0\0'


class Test(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        class Echo(http.server.BaseHTTPRequestHandler):
            def handle(self):
                while d := self.request.recv(1 << 16):
                    self.request.sendall(d[::-1])
        cls.tcp = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Echo)
        cls.udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        cls.udp.bind(('127.0.0.1', 0))
        online.NAT, online.TCP = cls.udp.getsockname()[1], {cls.tcp.server_address[1]}
        threading.Thread(target=cls.tcp.serve_forever, daemon=True).start()
        folder = pathlib.Path(tempfile.mkdtemp())
        cls.modulus = os.urandom(256)
        der = bytes.fromhex('30820122300d06092a864886f70d01010105000382010f003082010a0282010100') + cls.modulus + bytes.fromhex('0203010001')
        (folder / 'k.pub').write_text('-----BEGIN PUBLIC KEY-----\n' + base64.encodebytes(der).decode() + '-----END PUBLIC KEY-----\n')
        cls.names = folder / 'names.json'
        play.Handler.players = online.Online('127.0.0.1', folder / 'k.pub', cls.names)
        cls.web = play.Server(('127.0.0.1', 0), play.Handler)
        cls.port = cls.web.server_address[1]
        threading.Thread(target=cls.web.serve_forever, daemon=True).start()

    def test_key(self):
        self.assertEqual(play.Handler.players.about()['key'], self.modulus.hex())

    def test_account(self):  # the game server's rule for the same names
        self.assertTrue(1810000000 <= online.account('Crash') < 1890000000)
        self.assertEqual(online.account('Crash'), online.account('cRASH'))

    def test_who_may(self):
        self.assertIsNone(Page(self.port, 'Coco', origin='http://elsewhere.example').hello)
        self.assertIn('refused', Page(self.port, 'x').hello)
        a = Page(self.port, 'Twice')
        self.assertIn('refused', Page(self.port, 'twice', 'other').hello)
        again = Page(self.port, 'Twice')  # the same browser, loaded anew
        self.assertNotIn('refused', again.hello)
        with self.assertRaises((ConnectionError, OSError)):
            a.read()

    def test_stream(self):
        p, port = Page(self.port, 'Stream'), self.tcp.server_address[1]
        p.tell(1, 256, address('127.0.0.1', port), cut=True)
        self.assertEqual(p.read(), (1, 256, b'\1'))
        for size in (5, 60000, 70000, 300000):
            sent, got = os.urandom(size), b''
            for k in range(0, size, 65536):
                p.tell(2, 256, sent[k:k + 65536])
            while len(got) < size:
                what, i, d = p.read()
                self.assertEqual((what, i), (2, 256))
                got += d
            self.assertEqual(len(got), size)
            if size == 5:
                self.assertEqual(got, sent[::-1])
        for ip, other in (('127.0.0.1', self.port), ('192.0.2.1', port)):  # nowhere else
            p.tell(1, 513, address(ip, other))
            self.assertEqual(p.read(), (1, 513, b'\0'))

    def test_datagrams(self):
        a, b = Page(self.port, 'PeerA'), Page(self.port, 'PeerB')
        at = {}
        for p in (a, b):
            p.tell(4, 257)
            what, i, d = p.read()
            self.assertEqual((what, i), (4, 257))
            at[p] = d
        a.tell(5, 257, at[b] + b'\0\0' + b'kart')
        self.assertEqual(b.read(), (5, 257, at[a] + b'kart'))
        a.tell(5, 257, address('127.0.0.1', online.NAT) + b'\x1e\3\0')
        self.udp.settimeout(5)
        data, who = self.udp.recvfrom(100)
        self.assertEqual((data, who[1]), (b'\x1e\3\0', int.from_bytes(at[a][4:], 'big')))
        stranger = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        stranger.bind(('127.0.0.1', 0))
        stranger.settimeout(.5)
        a.tell(5, 257, address('127.0.0.1', stranger.getsockname()[1]) + b'no')
        with self.assertRaises(TimeoutError):
            stranger.recvfrom(10)
        stranger.close()

    def ask(self, p, method, path):
        p.tell(6, 3, struct.pack('<II', method, 77) + path.encode())
        what, i, d = p.read()
        self.assertEqual((what, i, struct.unpack_from('<I', d)[0]), (6, 3, 77))
        return struct.unpack_from('<H', d, 4)[0], json.loads(d[6:])

    def test_services(self):
        a, b = Page(self.port, 'Host_1'), Page(self.port, 'Guest-2')
        names = [f['onlineId'] for f in self.ask(a, 0, '/v1/users/me/friendList?offset=0')[1]['friendList']]
        self.assertIn('Guest-2', names)
        self.assertNotIn('Host_1', names)
        sid = self.ask(a, 1, '/v1/sessions')[1]['sessionId']
        self.assertEqual([s['sessionId'] for s in self.ask(b, 0, '/v1/users/me/friends/sessions')[1]['sessions']], [sid])
        self.assertEqual(self.ask(b, 1, f'/v1/sessions/{sid}/members'), (200, {'sessionId': sid}))
        self.assertEqual([m['onlineId'] for m in self.ask(a, 0, f'/v1/sessions/{sid}')[1]['members']], ['Host_1', 'Guest-2'])
        self.assertEqual(self.ask(b, 1, '/v1/sessions/none/members')[0], 404)
        self.ask(b, 3, f'/v1/sessions/{sid}/members/me')
        self.assertEqual([m['onlineId'] for m in self.ask(a, 0, f'/v1/sessions/{sid}')[1]['members']], ['Host_1'])
        a.s.close()
        for _ in range(50):
            if not self.ask(b, 0, '/v1/users/me/friends/sessions')[1]['sessions']:
                break
            time.sleep(.05)
        self.assertEqual(self.ask(b, 0, '/v1/users/me/friends/sessions')[1]['sessions'], [])
        self.assertIn('Host_1', json.loads(self.names.read_text()))

    def test_news(self):
        a = Page(self.port, 'Inviter')
        b = Page(self.port, 'Friend')
        self.assertEqual(a.read(True)[:2], (online.NEWS, 1))  # never seen before
        sid = self.ask(a, 1, '/v1/sessions')[1]['sessionId']
        self.ask(a, 1, f'/v1/sessions/{sid}/invitations')
        what, kind, d = b.read(True)
        self.assertEqual((what, kind, json.loads(d)), (online.NEWS, 3, {'name': 'Inviter', 'account': str(online.account('Inviter'))}))
        self.ask(b, 1, f'/v1/sessions/{sid}/members')
        self.ask(b, 1, f'/v1/sessions/{sid}/invitations')  # nobody left to invite: the host is there
        b.s.close()
        self.assertEqual(a.read(True)[:2], (online.NEWS, 2))
        again = Page(self.port, 'Friend')
        self.assertEqual(a.read(True)[:2], (online.NEWS, 2))
        a.s.close()
        again.s.close()


if __name__ == '__main__':
    unittest.main(warnings='ignore')

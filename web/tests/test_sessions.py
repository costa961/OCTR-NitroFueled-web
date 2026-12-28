"""The online sessions' introductions and the two doors (web/play.py, web/tools/sessions.py), over real connections.

python web/tests/test_sessions.py
"""
import http.client, json, pathlib, sys, tempfile, threading, time

WEB = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WEB))
import play

sys.path.insert(0, str(WEB / 'tools'))
import sessions


def ask(port, method, path, body=None, **headers):
    c = http.client.HTTPConnection('127.0.0.1', port, timeout=40)
    c.request(method, path, json.dumps(body) if body is not None else None, {k.replace('_', '-'): v for k, v in headers.items()})
    r = c.getresponse()
    data = r.read()
    return r.status, json.loads(data) if data and 'json' in r.getheader('Content-Type', '') else data


def main():
    made = pathlib.Path(tempfile.mkdtemp())
    (made / 'secret.bin').write_bytes(b'0123456789')
    play.Handler.out, play.Handler.roots, play.Handler.guests = made, [made], ['http://x:1']
    doors = [play.Server(('127.0.0.1', 0), kind) for kind in (play.Handler, play.Door)]
    for d in doors:
        threading.Thread(target=d.serve_forever, daemon=True).start()
    owner, guest = (d.server_address[1] for d in doors)
    good = 0

    def check(what, is_):
        nonlocal good
        if not is_:
            sys.exit(f'WRONG: {what}')
        good += 1
    # what each door has
    check('the owner reads', ask(owner, 'GET', '/game/secret.bin') == (200, b'0123456789'))
    check('a part', ask(owner, 'GET', '/out/secret.bin', Range='bytes=2-4') == (206, b'234'))
    check('the list', ask(owner, 'GET', '/list')[1] == {'secret.bin': 10})
    check('no way out of the folder', ask(owner, 'GET', '/out/%2e%2e/%2e%2e/play.py')[0] == 404)
    check('another name for this host', ask(owner, 'GET', '/list', Host='evil.example')[0] == 403)
    check('another site', ask(owner, 'POST', '/stream/host', {}, Origin='http://evil.example')[0] == 403)
    for path in ('/game/secret.bin', '/out/secret.bin', '/list', '/addons', '/guests', '/index.html', '/main.mjs', '/../play.py', '/save?name=x'):
        check(f'friends get no {path}', ask(guest, 'GET', path)[0] == 404)
    check('friends save nothing', ask(guest, 'POST', '/save?name=x', {})[0] == 400 and ask(owner, 'POST', '/save?name=x', {})[0] == 400)
    for path in play.GUEST_FILES:
        check(f'friends get {path}', ask(guest, 'GET', path, Host='anything.example')[0] == 200)
    check('friends do not host', ask(guest, 'POST', '/stream/host', {'name': 'x'})[0] == 404)
    # a session
    _, host = ask(owner, 'POST', '/stream/host', {'name': '  An<b>a \u00e8 '})
    check('a code', len(host['code']) == 8)
    check('a wrong code', 'refused' in ask(guest, 'POST', '/stream/join', {'code': 'AAAAAAAA', 'name': 'x'})[1])
    check('no code', 'refused' in ask(guest, 'POST', '/stream/join', {'name': 'x'})[1])
    found = []
    waiting = threading.Thread(target=lambda: found.append(ask(owner, 'GET', f"/stream/next?key={host['key']}")))
    waiting.start()
    time.sleep(.3)
    start = time.time()
    _, one = ask(guest, 'POST', '/stream/join', {'code': host['code'][:4].lower() + '-' + host['code'][4:], 'name': 'Bo'})
    waiting.join()
    check('the host hears at once', time.time() - start < 1 and found[0][1][0]['t'] == 'guest' and found[0][1][0]['name'] == 'Bo')
    check('the host\'s name', one['host'] == 'Anba \u00e8')
    more = [ask(guest, 'POST', '/stream/join', {'code': host['code'], 'name': n})[1] for n in 'abc']
    check('three friends and no more', [('key' in m) for m in more] == [True, True, False])
    first = found[0][1][0]['id']
    ask(owner, 'POST', '/stream/send', {'key': host['key'], 'to': first, 'data': {'sdp': 1}})
    got = ask(guest, 'GET', f"/stream/next?key={one['key']}")[1]
    check('to one friend', [m['data'] for m in got] == [{'sdp': 1}])
    ask(guest, 'POST', '/stream/send', {'key': one['key'], 'data': {'sdp': 2}})
    got = ask(owner, 'GET', f"/stream/next?key={host['key']}")[1]
    check('back to the host', [m for m in got if m['t'] == 'signal'] == [{'t': 'signal', 'from': first, 'data': {'sdp': 2}}])
    ask(guest, 'POST', '/stream/leave', {'key': one['key']})
    check('the host hears who leaves', ask(owner, 'GET', f"/stream/next?key={host['key']}")[1] == [{'t': 'left', 'id': first}])
    check('who left is unknown', ask(guest, 'GET', f"/stream/next?key={one['key']}")[0] == 410)
    sessions.GONE = -1  # nobody has asked for that long
    play.Door.sessions.post('none', {}, False)
    check('who stops asking is gone', not play.Door.sessions.peers)
    check('too much', ask(guest, 'POST', '/stream/join', {'name': 'x' * sessions.BODY})[0] == 403)
    print(f'{good} checks, all good')


if __name__ == '__main__':
    main()

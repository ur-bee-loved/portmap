import http.client
import json
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

APP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP / "auth"))
import hubauth as ha

CONF = APP / "deploy" / "nginx" / "hub.conf"
PASSWORD = "correct horse"


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def test_password_round_trip():
    stored = ha.hash_password(PASSWORD)
    assert stored.startswith("scrypt$16384$8$1$")
    assert ha.verify_password(PASSWORD, stored)
    assert not ha.verify_password("wrong password", stored)
    assert ha.hash_password(PASSWORD) != stored


@pytest.mark.parametrize("stored", ["", "plain", "scrypt$1$2$3", "scrypt$x$8$1$AAAA$AAAA", "md5$1$2$3$4$5",
                                    "scrypt$16384$8$1$not base64!$AAAA"])
def test_malformed_hashes_never_match(stored):
    assert not ha.verify_password(PASSWORD, stored)


def test_credentials_skip_comments_and_reject_plain_passwords():
    stored = ha.hash_password(PASSWORD)
    assert ha.parse_credentials(f"# note\n\nadmin:{stored}\n") == {"admin": stored}
    with pytest.raises(ValueError, match="line 2"):
        ha.parse_credentials(f"admin:{stored}\nother:hunter22\n")
    with pytest.raises(ValueError):
        ha.parse_credentials(f"bad name:{stored}\n")


def test_set_password_adds_replaces_and_keeps_other_lines(tmp_path):
    path = tmp_path / "hubauth" / "credentials.txt"
    ha.set_password(path, "admin", "first password")
    ha.set_password(path, "backup", "second password")
    assert path.stat().st_mode & 0o777 == 0o600
    with path.open("a", encoding="utf-8") as fh:
        fh.write("# kept\n")
    ha.set_password(path, "admin", "third password")
    text = path.read_text(encoding="utf-8")
    users = ha.parse_credentials(text)
    assert set(users) == {"admin", "backup"}
    assert ha.verify_password("third password", users["admin"])
    assert ha.verify_password("second password", users["backup"])
    assert "# kept" in text and text.count("admin:") == 1


@pytest.mark.parametrize(("value", "expected"), [
    ("/portmap/sprawl.html", "/portmap/sprawl.html"),
    ("/assetscan/?q=a b", "/assetscan/?q=a%20b"),
    ("", "/"),
    (None, "/"),
    ("portmap/", "/"),
    ("//evil.example/", "/"),
    ("/\\evil.example/", "/"),
    ("https://evil.example/", "/"),
    ("/a\r\nSet-Cookie: x=1", "/"),
])
def test_next_stays_on_this_site(value, expected):
    assert ha.safe_next(value) == expected


def test_sessions_expire():
    clock = Clock()
    sessions = ha.Sessions(ttl=60, clock=clock)
    token = sessions.create("admin")
    assert sessions.user(token) == "admin"
    assert sessions.user("other") is None and sessions.user(None) is None
    clock.now += 61
    assert sessions.user(token) is None
    token = sessions.create("admin")
    sessions.drop(token)
    assert sessions.user(token) is None


def test_throttle_blocks_after_the_limit_and_forgets_later():
    clock = Clock()
    throttle = ha.Throttle(limit=3, window=60, clock=clock)
    for _ in range(3):
        assert not throttle.blocked("10.0.0.5")
        throttle.fail("10.0.0.5")
    assert throttle.blocked("10.0.0.5")
    assert not throttle.blocked("10.0.0.6")
    clock.now += 61
    assert not throttle.blocked("10.0.0.5")


def serve(handler):
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def request(port, method, path, body=None, headers=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    conn.request(method, path, body=body, headers=headers or {})
    res = conn.getresponse()
    data = res.read()
    conn.close()
    return res, data


def form(**fields):
    return urllib.parse.urlencode(fields), {"Content-Type": "application/x-www-form-urlencoded"}


@pytest.fixture
def auth_server():
    users = {"admin": ha.hash_password(PASSWORD)}
    server = serve(ha.make_handler(users, ha.Sessions(), ha.Throttle(limit=3), quiet=True))
    yield server.server_address[1]
    server.shutdown()
    server.server_close()


def login(port, password=PASSWORD, nxt="/", extra=None):
    body, headers = form(user="admin", password=password, next=nxt)
    return request(port, "POST", "/login", body, {**headers, **(extra or {})})


def cookie_of(res):
    return res.getheader("Set-Cookie").split(";")[0]


def test_login_check_and_logout(auth_server):
    assert request(auth_server, "GET", "/check")[0].status == 401
    res, _ = login(auth_server, nxt="/assetscan/")
    assert res.status == 303 and res.getheader("Location") == "/assetscan/"
    flags = res.getheader("Set-Cookie")
    assert "HttpOnly" in flags and "SameSite=Lax" in flags and "Path=/" in flags
    cookie = {"Cookie": f"other=1; {cookie_of(res)}"}
    assert request(auth_server, "GET", "/check", headers=cookie)[0].status == 204
    assert json.loads(request(auth_server, "GET", "/me", headers=cookie)[1]) == {"user": "admin"}
    res, _ = request(auth_server, "POST", "/logout", headers=cookie)
    assert res.status == 303 and "Max-Age=0" in res.getheader("Set-Cookie")
    assert request(auth_server, "GET", "/check", headers=cookie)[0].status == 401
    assert json.loads(request(auth_server, "GET", "/me")[1]) == {"user": None}


def test_wrong_password_goes_back_to_the_form_then_locks(auth_server):
    res, _ = login(auth_server, password="wrong password", nxt="/portmap/")
    assert res.status == 303
    assert res.getheader("Location") == "/login.html?next=%2Fportmap%2F&error=failed"
    assert res.getheader("Set-Cookie") is None
    login(auth_server, password="wrong password")
    login(auth_server, password="wrong password")
    res, _ = login(auth_server)
    assert res.getheader("Location").endswith("&error=locked")
    assert res.getheader("Set-Cookie") is None


def test_the_throttle_counts_the_address_nginx_names(auth_server):
    for _ in range(3):
        login(auth_server, password="wrong password", extra={"X-Real-IP": "10.0.0.5"})
    assert login(auth_server, extra={"X-Real-IP": "10.0.0.5"})[0].getheader("Location").endswith("error=locked")
    assert login(auth_server, extra={"X-Real-IP": "10.0.0.6"})[0].getheader("Set-Cookie")


def test_unknown_user_fails_like_a_wrong_password(auth_server):
    body, headers = form(user="nobody", password=PASSWORD)
    res, _ = request(auth_server, "POST", "/login", body, headers)
    assert res.getheader("Location").endswith("&error=failed")


def test_cross_site_posts_are_refused(auth_server):
    body, headers = form(user="admin", password=PASSWORD)
    headers.update({"Origin": "http://evil.example", "Host": "hub.lan"})
    assert request(auth_server, "POST", "/login", body, headers)[0].status == 403
    headers["Origin"] = "http://hub.lan"
    assert request(auth_server, "POST", "/login", body, headers)[0].status == 303


def test_only_small_forms_are_read(auth_server):
    body = urllib.parse.urlencode({"user": "admin", "password": "x" * ha.MAX_BODY})
    headers = {"Content-Type": "application/x-www-form-urlencoded"}
    assert request(auth_server, "POST", "/login", body, headers)[0].status == 400
    assert request(auth_server, "POST", "/login", "{}", {"Content-Type": "application/json"})[0].status == 400
    assert request(auth_server, "PUT", "/login")[0].status == 405


def test_serve_refuses_a_missing_or_empty_credentials_file(tmp_path):
    for content in (None, "# nobody yet\n"):
        path = tmp_path / "credentials.txt"
        if content is not None:
            path.write_text(content, encoding="utf-8")
        result = subprocess.run([sys.executable, str(APP / "auth" / "hubauth.py"), "serve", "-c", str(path), "-p", "0"],
                                capture_output=True, text=True, timeout=20, check=False)
        assert result.returncode == 1 and "passwd admin" in result.stderr


# nginx in front of the real hubauth and stand-ins for the three projects, with
# hub.conf as it is except for the ports, the hub folder and IPv6.

SEEN = []


class Recorder(BaseHTTPRequestHandler):

    def log_message(self, *args):
        pass

    def answer(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        SEEN.append((self.server.name, self.command, self.path, len(body)))
        data = json.dumps({"app": self.server.name, "path": self.path}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_PUT = do_POST = answer


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.fixture
def hub(tmp_path):
    if shutil.which("nginx") is None:
        pytest.skip("nginx is not installed")
    SEEN.clear()
    apps = {}
    for name, port in (("portmap", 8765), ("netaudit", 8766), ("assetscan", 8767)):
        server = serve(Recorder)
        server.name = name
        apps[port] = server
    users = {"admin": ha.hash_password(PASSWORD)}
    auth = serve(ha.make_handler(users, ha.Sessions(), ha.Throttle(), quiet=True))
    site = CONF.read_text(encoding="utf-8")
    for port, server in apps.items():
        site = site.replace(f"127.0.0.1:{port}", f"127.0.0.1:{server.server_address[1]}")
    site = site.replace("127.0.0.1:8799", f"127.0.0.1:{auth.server_address[1]}")
    listen = free_port()
    site = site.replace("listen 80 default_server;", f"listen 127.0.0.1:{listen} default_server;")
    site = site.replace("root /var/www/hub;", f"root {APP / 'hub'};")
    site = "\n".join(line for line in site.splitlines() if "[::]" not in line)
    (tmp_path / "site.conf").write_text(site, encoding="utf-8")
    (tmp_path / "nginx.conf").write_text(
        f"daemon off;\npid {tmp_path}/nginx.pid;\nerror_log {tmp_path}/error.log;\nevents {{}}\n"
        f"http {{\n access_log off;\n client_body_temp_path {tmp_path}/body;\n proxy_temp_path {tmp_path}/proxy;\n"
        f" include {tmp_path}/site.conf;\n}}\n", encoding="utf-8")
    proc = subprocess.Popen(["nginx", "-p", str(tmp_path), "-c", str(tmp_path / "nginx.conf")],
                            stderr=subprocess.PIPE, text=True)
    for _ in range(100):
        try:
            socket.create_connection(("127.0.0.1", listen), timeout=0.2).close()
            break
        except OSError:
            if proc.poll() is not None:
                pytest.fail(proc.stderr.read())
            time.sleep(0.05)
    yield listen
    proc.terminate()
    proc.wait(timeout=10)
    for server in [*apps.values(), auth]:
        server.shutdown()
        server.server_close()


def nginx_login(port):
    body, headers = form(user="admin", password=PASSWORD, next="/portmap/")
    res, _ = request(port, "POST", "/auth/login", body, headers)
    assert res.status == 303 and res.getheader("Location") == "/portmap/"
    return {"Cookie": cookie_of(res)}


def test_reading_portmap_and_netaudit_needs_no_login(hub):
    for path, app, upstream in (("/portmap/api/network", "portmap", "/api/network"),
                                ("/netaudit/api/board?x=1", "netaudit", "/api/board?x=1")):
        res, data = request(hub, "GET", path)
        assert res.status == 200 and json.loads(data) == {"app": app, "path": upstream}


def test_changes_need_the_login(hub):
    for method, path in (("PUT", "/portmap/api/network"), ("POST", "/netaudit/api/targets"),
                         ("POST", "/netaudit/api/monitor"), ("DELETE", "/portmap/api/network")):
        res, data = request(hub, method, path, b"{}", {"Content-Type": "application/json", "Sec-Fetch-Mode": "cors"})
        assert res.status == 401, (method, path)
        assert "admin login needed" in json.loads(data)["error"]
        assert res.getheader("WWW-Authenticate") is None
    assert SEEN == []


def test_assetscan_needs_the_login_even_to_read(hub):
    res, data = request(hub, "GET", "/assetscan/api/machines", headers={"Sec-Fetch-Mode": "cors"})
    assert res.status == 401 and "admin login needed" in json.loads(data)["error"]
    res, _ = request(hub, "GET", "/assetscan/", headers={"Sec-Fetch-Mode": "navigate"})
    assert res.status == 303 and res.getheader("Location").endswith("/login.html?next=/assetscan/")
    assert SEEN == []


def test_after_login_changes_reach_the_project_with_their_body(hub):
    cookie = nginx_login(hub)
    body = json.dumps({"devices": ["x" * 5000]})
    res, data = request(hub, "PUT", "/portmap/api/network", body, {**cookie, "Content-Type": "application/json"})
    assert res.status == 200 and json.loads(data) == {"app": "portmap", "path": "/api/network"}
    res, _ = request(hub, "POST", "/netaudit/api/monitor", b'{"action": "stop"}', {**cookie, "Content-Type": "application/json"})
    assert res.status == 200
    res, data = request(hub, "GET", "/assetscan/api/machines", headers=cookie)
    assert res.status == 200 and json.loads(data)["path"] == "/api/machines"
    assert SEEN == [("portmap", "PUT", "/api/network", len(body)),
                             ("netaudit", "POST", "/api/monitor", 18),
                             ("assetscan", "GET", "/api/machines", 0)]
    assert json.loads(request(hub, "GET", "/auth/me", headers=cookie)[1]) == {"user": "admin"}
    request(hub, "POST", "/auth/logout", headers=cookie)
    assert request(hub, "PUT", "/portmap/api/network", body, {**cookie, "Content-Type": "application/json"})[0].status == 401


def test_the_check_is_not_reachable_from_outside(hub):
    assert request(hub, "GET", "/auth/check")[0].status == 404


def test_the_hub_and_its_login_page_are_open(hub):
    for path in ("/", "/login.html", "/projects.json"):
        assert request(hub, "GET", path)[0].status == 200, path

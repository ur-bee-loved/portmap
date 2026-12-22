#!/usr/bin/env python3
"""hubauth: one admin login for the projects behind the hub's nginx.

nginx asks GET /check before each protected request (auth_request): 204 when
the request carries a valid session cookie, 401 when it does not. The login
form is the hub's login.html; it posts to /login. Standard library only.

  hubauth.py passwd [USER]   set a password in the credentials file
  hubauth.py serve           run the service (127.0.0.1:8799)

The credentials file has one "user:scrypt$..." line per user, written by
passwd. The service reads it when it starts, so restart it after a change;
sessions live in memory, so a restart also logs everyone out.
"""

import argparse
import base64
import binascii
import getpass
import hashlib
import hmac
import json
import os
import re
import secrets
import signal
import socket
import sys
import tempfile
import threading
import time
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PROG = "hubauth"
VERSION = "1.0.0"
DEFAULT_FILE = Path("/etc/hubauth/credentials.txt")
COOKIE = "hub_session"
SESSION_TTL = 12 * 3600
MAX_FAILURES = 5
FAILURE_WINDOW = 15 * 60
MAX_BODY = 4096
MIN_PASSWORD = 8
SCRYPT_N, SCRYPT_R, SCRYPT_P = 2**14, 8, 1
SCRYPT_MAXMEM = 128 * 1024 * 1024
USER_RE = re.compile(r"[A-Za-z0-9._-]{1,64}")


def die(msg, code=1):
    print(f"{PROG}: error: {msg}", file=sys.stderr)
    sys.exit(code)


def hash_password(password, salt=None):
    salt = salt if salt is not None else secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P, dklen=32)
    b64 = lambda raw: base64.b64encode(raw).decode("ascii")
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${b64(salt)}${b64(digest)}"


def verify_password(password, stored):
    try:
        scheme, n, r, p, salt, digest = stored.split("$")
        if scheme != "scrypt":
            return False
        salt = base64.b64decode(salt, validate=True)
        digest = base64.b64decode(digest, validate=True)
        got = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=int(n), r=int(r), p=int(p),
                             dklen=len(digest), maxmem=SCRYPT_MAXMEM)
    except (ValueError, binascii.Error):
        return False
    return hmac.compare_digest(got, digest)


# Checked when the user name is unknown, so a wrong name takes as long as a wrong password.
DUMMY_HASH = hash_password(secrets.token_urlsafe(16))


def parse_credentials(text, source="credentials"):
    users = {}
    for number, raw in enumerate(text.splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        user, sep, stored = line.partition(":")
        if not sep or not USER_RE.fullmatch(user) or not stored.startswith("scrypt$"):
            raise ValueError(f"{source}, line {number}: expected user:scrypt$..., as '{PROG}.py passwd' writes it")
        users[user] = stored
    return users


def set_password(path, user, password):
    """Add the user or replace their line, keeping every other line as it is."""
    path = Path(path)
    lines = path.read_text(encoding="utf-8").splitlines() if path.exists() else [
        f"# Admin logins for the hub. Change one with: sudo {PROG}.py passwd USER",
        "# Delete a line to remove that user. Restart the service after a change.",
    ]
    entry = f"{user}:{hash_password(password)}"
    for i, line in enumerate(lines):
        if line.strip().partition(":")[0] == user and not line.lstrip().startswith("#"):
            lines[i] = entry
            break
    else:
        lines.append(entry)
    parse_credentials("\n".join(lines), str(path))
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write("\n".join(lines) + "\n")
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


class Sessions:
    def __init__(self, ttl=SESSION_TTL, clock=time.monotonic):
        self.ttl, self.clock = ttl, clock
        self.lock = threading.Lock()
        self.items = {}

    def create(self, user):
        token = secrets.token_urlsafe(32)
        with self.lock:
            now = self.clock()
            self.items = {k: v for k, v in self.items.items() if v[1] > now}
            self.items[token] = (user, now + self.ttl)
        return token

    def user(self, token):
        if not token:
            return None
        with self.lock:
            entry = self.items.get(token)
            if entry is None:
                return None
            if entry[1] <= self.clock():
                del self.items[token]
                return None
            return entry[0]

    def drop(self, token):
        with self.lock:
            self.items.pop(token, None)


class Throttle:
    """At most MAX_FAILURES wrong logins per address in FAILURE_WINDOW seconds."""

    def __init__(self, limit=MAX_FAILURES, window=FAILURE_WINDOW, clock=time.monotonic):
        self.limit, self.window, self.clock = limit, window, clock
        self.lock = threading.Lock()
        self.failures = {}

    def _recent(self, addr):
        cutoff = self.clock() - self.window
        recent = [t for t in self.failures.get(addr, ()) if t > cutoff]
        if recent:
            self.failures[addr] = recent
        else:
            self.failures.pop(addr, None)
        return recent

    def blocked(self, addr):
        with self.lock:
            return len(self._recent(addr)) >= self.limit

    def fail(self, addr):
        with self.lock:
            self._recent(addr)
            self.failures.setdefault(addr, []).append(self.clock())

    def clear(self, addr):
        with self.lock:
            self.failures.pop(addr, None)


def safe_next(value):
    """A path on this site to go to after logging in; anything else becomes /."""
    value = str(value or "")
    if (not value.startswith("/") or value.startswith("//") or "\\" in value or len(value) > 2048
            or any(ord(c) < 32 or ord(c) == 127 for c in value)):
        return "/"
    return urllib.parse.quote(value, safe="/?#&=%:+,;@!$'()*~-._")


def session_cookie(headers):
    for part in (headers.get("Cookie") or "").split(";"):
        name, _, value = part.strip().partition("=")
        if name == COOKIE:
            return value
    return None


def same_origin(headers):
    origin = headers.get("Origin")
    if origin is None:
        return True
    return urllib.parse.urlsplit(origin).netloc == (headers.get("Host") or "")


def make_handler(users, sessions, throttle, login_page="/login.html", quiet=False):
    class Handler(BaseHTTPRequestHandler):
        server_version = PROG
        sys_version = ""
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            if not quiet:
                sys.stderr.write(f"{self.client()} - {fmt % args}\n")

        def note(self, msg):
            sys.stderr.write(f"{self.client()} - {msg}\n")

        def client(self):
            # Behind nginx every request comes from 127.0.0.1; nginx names the real one.
            headers = getattr(self, "headers", None)
            return (headers.get("X-Real-IP") if headers else None) or self.client_address[0]

        def finish_headers(self, length=0):
            self.send_header("Content-Length", str(length))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()

        def send_json(self, status, payload, head=False):
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.finish_headers(len(body))
            if not head:
                self.wfile.write(body)

        def redirect(self, location, cookie=None):
            self.send_response(HTTPStatus.SEE_OTHER)
            self.send_header("Location", location)
            if cookie is not None:
                self.send_header("Set-Cookie", cookie)
            self.finish_headers()

        def current_user(self):
            return sessions.user(session_cookie(self.headers))

        def do_GET(self, head=False):
            path = urllib.parse.urlsplit(self.path).path
            if path == "/check":
                self.send_response(HTTPStatus.NO_CONTENT if self.current_user() else HTTPStatus.UNAUTHORIZED)
                return self.finish_headers()
            if path == "/me":
                return self.send_json(HTTPStatus.OK, {"user": self.current_user()}, head)
            self.send_json(HTTPStatus.NOT_FOUND, {"error": "not found"}, head)

        def do_HEAD(self):
            self.do_GET(head=True)

        def read_form(self):
            if not same_origin(self.headers):
                self.send_json(HTTPStatus.FORBIDDEN, {"error": "cross-site request refused"})
                return None
            ctype = (self.headers.get("Content-Type") or "").split(";")[0].strip()
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                length = -1
            if not 0 <= length <= MAX_BODY or (length and ctype != "application/x-www-form-urlencoded"):
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": f"send a form of at most {MAX_BODY} bytes"})
                return None
            raw = self.rfile.read(length).decode("utf-8", "replace")
            return {k: v[-1] for k, v in urllib.parse.parse_qs(raw, keep_blank_values=True).items()}

        def do_POST(self):
            path = urllib.parse.urlsplit(self.path).path
            if path not in ("/login", "/logout"):
                return self.send_json(HTTPStatus.NOT_FOUND, {"error": "not found"})
            form = self.read_form()
            if form is None:
                return None
            if path == "/logout":
                sessions.drop(session_cookie(self.headers))
                return self.redirect("/", f"{COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0")
            return self.login(form)

        def login(self, form):
            addr, user, nxt = self.client(), form.get("user", "").strip(), safe_next(form.get("next"))
            back = f"{login_page}?next={urllib.parse.quote(nxt, safe='')}"
            if throttle.blocked(addr):
                self.note(f"login refused for {user!r}: too many failures")
                return self.redirect(f"{back}&error=locked")
            stored = users.get(user)
            ok = verify_password(form.get("password", ""), stored or DUMMY_HASH) and stored is not None
            if not ok:
                throttle.fail(addr)
                self.note(f"login failed for {user!r}")
                return self.redirect(f"{back}&error=failed")
            throttle.clear(addr)
            token = sessions.create(user)
            self.note(f"login ok for {user!r}")
            self.redirect(nxt, f"{COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={sessions.ttl}")

        def refuse(self):
            self.send_response(HTTPStatus.METHOD_NOT_ALLOWED)
            self.send_header("Allow", "GET, HEAD, POST")
            self.finish_headers()

        do_PUT = do_PATCH = do_DELETE = refuse

    return Handler


def sd_notify(state):
    """Send state lines to systemd when it started us with Type=notify."""
    addr = os.environ.get("NOTIFY_SOCKET", "")
    if not addr.startswith(("/", "@")):
        return
    if addr[0] == "@":
        addr = "\0" + addr[1:]
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as sock:
            sock.connect(addr)
            sock.sendall(state.encode("utf-8"))
    except OSError as exc:
        print(f"{PROG}: warning: cannot notify systemd: {exc}", file=sys.stderr)


class Terminated(Exception):
    pass


def raise_terminated(signum, frame):
    raise Terminated


def default_credentials():
    # Under systemd, LoadCredential= puts a private copy of the file here.
    if os.environ.get("HUBAUTH_CREDENTIALS"):
        return Path(os.environ["HUBAUTH_CREDENTIALS"])
    if os.environ.get("CREDENTIALS_DIRECTORY"):
        return Path(os.environ["CREDENTIALS_DIRECTORY"]) / "credentials"
    return DEFAULT_FILE


def cmd_passwd(args):
    if not USER_RE.fullmatch(args.user):
        die("a user name is 1 to 64 letters, digits, dots, dashes or underscores")
    if not sys.stdin.isatty():
        die("run it in a terminal: it asks for the password")
    password = getpass.getpass(f"New password for {args.user}: ")
    if len(password) < MIN_PASSWORD:
        die(f"use at least {MIN_PASSWORD} characters")
    if getpass.getpass("Again: ") != password:
        die("the two passwords differ")
    try:
        set_password(args.credentials, args.user, password)
    except PermissionError:
        die(f"cannot write {args.credentials}: run it with sudo")
    except ValueError as exc:
        die(f"{exc}; fix that line by hand first")
    print(f"{PROG}: saved {args.user} in {args.credentials}; apply it with: sudo systemctl restart {PROG}")
    return 0


def cmd_serve(args):
    try:
        users = parse_credentials(args.credentials.read_text(encoding="utf-8"), str(args.credentials))
    except FileNotFoundError:
        die(f"no credentials file at {args.credentials}; create it with: sudo {PROG}.py passwd admin")
    except (OSError, ValueError) as exc:
        die(str(exc))
    if not users:
        die(f"{args.credentials} has no users; add one with: sudo {PROG}.py passwd admin")
    handler = make_handler(users, Sessions(), Throttle(), args.login_page, args.quiet)
    try:
        server = ThreadingHTTPServer((args.host, args.port), handler)
    except OSError as exc:
        die(f"cannot listen on {args.host}:{args.port}: {exc.strerror or exc}")
    port = server.server_address[1]
    print(f"{PROG} {VERSION}: http://{args.host}:{port}/  users: {', '.join(sorted(users))}", file=sys.stderr)
    try:
        signal.signal(signal.SIGTERM, raise_terminated)
        sd_notify(f"READY=1\nSTATUS=listening on {args.host}:{port}, {len(users)} user(s)")
        server.serve_forever()
    except KeyboardInterrupt:
        return 130
    except Terminated:
        return 0
    finally:
        sd_notify("STOPPING=1")
        server.server_close()
    return 0


def build_parser():
    p = argparse.ArgumentParser(prog=PROG, description="One admin login for the projects behind the hub's nginx.")
    p.add_argument("-V", "--version", action="version", version=f"{PROG} {VERSION}")
    sub = p.add_subparsers(dest="command", required=True)
    pw = sub.add_parser("passwd", help="set a user's password in the credentials file")
    pw.add_argument("user", nargs="?", default="admin", help="default admin")
    sv = sub.add_parser("serve", help="answer nginx's checks and the login form")
    sv.add_argument("--host", default=os.environ.get("HUBAUTH_HOST", "127.0.0.1"), help="default 127.0.0.1")
    sv.add_argument("-p", "--port", type=int, default=int(os.environ.get("HUBAUTH_PORT", "8799")), help="default 8799")
    sv.add_argument("--login-page", default="/login.html", help="where a failed login goes back to")
    sv.add_argument("-q", "--quiet", action="store_true", help="log logins only, not every request")
    for cmd in (pw, sv):
        cmd.add_argument("-c", "--credentials", type=Path, default=default_credentials(),
                         help=f"default {DEFAULT_FILE}")
    return p


def main(argv=None):
    args = build_parser().parse_args(argv)
    return cmd_passwd(args) if args.command == "passwd" else cmd_serve(args)


if __name__ == "__main__":
    sys.exit(main())

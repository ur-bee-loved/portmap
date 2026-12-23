#!/usr/bin/env python3
"""vitals: the Pi's health for the hub, as JSON at GET /api.

Uptime, CPU usage and load, memory, CPU temperature, disk usage, the
firmware's power and throttling flags, and the network interfaces with their
addresses. Everything is read from /proc and /sys, plus "ip -j" for the
addresses; nothing is stored. Standard library only.

  vitals.py serve   run the service (127.0.0.1:8798)
  vitals.py once    print one reading and exit, to check what it sees
"""

import argparse
import glob
import json
import os
import re
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PROG = "vitals"
VERSION = "1.0.0"
INTERFACE_TTL = 10

# Bits of the firmware's get_throttled value: 0-3 are "now", 16-19 "since boot".
THROTTLE_FLAGS = {0: "under_voltage", 1: "freq_capped", 2: "throttled", 3: "soft_temp_limit"}
THROTTLE_FILES = (
    "sys/devices/platform/soc/soc:firmware/get_throttled",
    "sys/devices/platform/*firmware*/get_throttled",
    "sys/devices/platform/*/*firmware*/get_throttled",
)


def die(msg, code=1):
    print(f"{PROG}: error: {msg}", file=sys.stderr)
    sys.exit(code)


def parse_cpu_times(text):
    """{"cpu": (total, idle), "cpu0": ...} from /proc/stat. Idle includes iowait;
    guest time is already counted in user time, so only the first 8 fields add up."""
    times = {}
    for line in text.splitlines():
        name, *fields = line.split()
        if not name.startswith("cpu"):
            continue
        values = [int(v) for v in fields[:8]]
        times[name] = (sum(values), values[3] + (values[4] if len(values) > 4 else 0))
    return times


def cpu_usage(before, after):
    usage = {}
    for name, (total, idle) in after.items():
        if name not in before:
            continue
        spent, rested = total - before[name][0], idle - before[name][1]
        usage[name] = round(100 * (spent - rested) / spent, 1) if spent > 0 else 0.0
    return usage


def parse_meminfo(text):
    info = {}
    for line in text.splitlines():
        match = re.match(r"(\w+):\s+(\d+)", line)
        if match:
            info[match.group(1)] = int(match.group(2)) * 1024
    return info


def memory_of(info):
    total = info["MemTotal"]
    available = info.get("MemAvailable", info.get("MemFree", 0))
    swap_total = info.get("SwapTotal", 0)
    return {
        "total": total,
        "used": total - available,
        "available": available,
        "percent": round(100 * (total - available) / total, 1) if total else 0.0,
        "swap_total": swap_total,
        "swap_used": swap_total - info.get("SwapFree", 0),
    }


def decode_throttled(value):
    return {
        "raw": hex(value),
        "now": [name for bit, name in THROTTLE_FLAGS.items() if value >> bit & 1],
        "since_boot": [name for bit, name in THROTTLE_FLAGS.items() if value >> (bit + 16) & 1],
    }


def parse_interfaces(addresses, routes):
    """The interfaces from "ip -j address show" and "ip -j route show default",
    loopback left out."""
    gateways = {r.get("dev"): r.get("gateway") for r in routes if r.get("dst") == "default"}
    result = []
    for link in addresses:
        if link.get("link_type") == "loopback":
            continue
        name = link.get("ifname", "?")
        result.append({
            "name": name,
            "state": str(link.get("operstate", "unknown")).lower(),
            "mac": link.get("address") if link.get("link_type") == "ether" else None,
            "addresses": [{
                "family": "ipv4" if a.get("family") == "inet" else "ipv6",
                "address": a.get("local"),
                "prefix": a.get("prefixlen"),
                "scope": a.get("scope"),
            } for a in link.get("addr_info", []) if a.get("family") in ("inet", "inet6") and a.get("local")],
            "default_gateway": gateways.get(name),
        })
    return result


class Probe:
    """Reads under root, normally /; tests point it at a folder laid out like it."""

    def __init__(self, root="/", run=subprocess.run):
        self.root = Path(root)
        self.run = run
        self.lock = threading.Lock()
        self.cached = (0.0, None)
        self.power_problem = None

    def read(self, rel):
        return (self.root / rel).read_text(encoding="utf-8", errors="replace")

    def cpu_times(self):
        return parse_cpu_times(self.read("proc/stat"))

    def uptime(self):
        return round(float(self.read("proc/uptime").split()[0]))

    def load(self):
        return [float(v) for v in self.read("proc/loadavg").split()[:3]]

    def memory(self):
        return memory_of(parse_meminfo(self.read("proc/meminfo")))

    def temperature(self):
        zones = sorted((self.root / "sys/class/thermal").glob("thermal_zone*"))
        preferred = [z for z in zones if (z / "type").exists() and "cpu" in (z / "type").read_text().lower()]
        for zone in preferred + zones:
            try:
                return round(int((zone / "temp").read_text().strip()) / 1000, 1)
            except (OSError, ValueError):
                continue
        return None

    def disk(self):
        st = os.statvfs(self.root)
        total, free = st.f_blocks * st.f_frsize, st.f_bavail * st.f_frsize
        used = (st.f_blocks - st.f_bfree) * st.f_frsize
        return {"path": "/", "total": total, "used": used, "free": free,
                "percent": round(100 * used / (used + free), 1) if used + free else 0.0}

    def power(self):
        for pattern in THROTTLE_FILES:
            for path in sorted(glob.glob(str(self.root / pattern))):
                try:
                    # Hex without "0x", as vcgencmd prints it after "throttled=0x".
                    return {**decode_throttled(int(Path(path).read_text().strip(), 16)), "source": "sysfs"}
                except (OSError, ValueError):
                    continue
        try:
            out = self.run(["vcgencmd", "get_throttled"], capture_output=True, text=True, timeout=3, check=False)
            match = re.search(r"throttled=(0x[0-9a-fA-F]+)", out.stdout or "")
            problem = None if match else ((getattr(out, "stderr", "") or out.stdout or "").strip()
                                          or f"exit status {getattr(out, 'returncode', '?')}")
        except (OSError, subprocess.SubprocessError) as exc:
            match, problem = None, str(exc)
        if problem and problem != self.power_problem:
            print(f"{PROG}: cannot read the power flags with vcgencmd: {problem}", file=sys.stderr)
        self.power_problem = problem
        return {**decode_throttled(int(match.group(1), 16)), "source": "vcgencmd"} if match else None

    def interfaces(self):
        with self.lock:
            stamp, value = self.cached
            if value is not None and time.monotonic() - stamp < INTERFACE_TTL:
                return value
            value = self._interfaces()
            self.cached = (time.monotonic(), value)
            return value

    def _interfaces(self):
        try:
            show = lambda *args: json.loads(self.run(["ip", "-j", *args], capture_output=True, text=True,
                                                     timeout=3, check=True).stdout or "[]")
            return parse_interfaces(show("address", "show"), show("route", "show", "default"))
        except (OSError, subprocess.SubprocessError, ValueError):
            pass
        # Without ip (or without netlink): names, states and MACs only.
        result = []
        for link in sorted((self.root / "sys/class/net").glob("*")):
            if link.name == "lo":
                continue
            read = lambda name, link=link: (link / name).read_text().strip() if (link / name).exists() else None
            result.append({"name": link.name, "state": read("operstate") or "unknown", "mac": read("address"),
                           "addresses": [], "default_gateway": None})
        return result

    def host(self):
        model = None
        try:
            model = self.read("proc/device-tree/model").strip("\x00\n ")
        except OSError:
            pass
        pretty = None
        try:
            pretty = re.search(r'^PRETTY_NAME="?([^"\n]*)"?', self.read("etc/os-release"), re.MULTILINE).group(1)
        except (OSError, AttributeError):
            pass
        return {"name": socket.gethostname(), "model": model, "os": pretty, "kernel": os.uname().release}


class Sampler:
    """CPU usage needs two readings: this takes one every interval seconds."""

    def __init__(self, probe, interval=2.0):
        self.probe, self.interval = probe, interval
        self.usage = {}
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self.loop, daemon=True)

    def start(self):
        self.thread.start()
        return self

    def loop(self):
        before = self.probe.cpu_times()
        while not self.stop.wait(self.interval):
            after = self.probe.cpu_times()
            self.usage = cpu_usage(before, after)
            before = after


def reading(probe, usage):
    def safe(fn):
        try:
            return fn()
        except (OSError, ValueError, KeyError, IndexError):
            return None

    cores = sorted((k for k in usage if k != "cpu"), key=lambda k: int(k[3:]))
    return {
        "time": round(time.time()),
        "host": safe(probe.host),
        "uptime": safe(probe.uptime),
        "cpu": {"percent": usage.get("cpu"), "cores": [usage[k] for k in cores], "load": safe(probe.load)},
        "memory": safe(probe.memory),
        "temperature": safe(probe.temperature),
        "disk": safe(probe.disk),
        "power": safe(probe.power),
        "interfaces": safe(probe.interfaces),
    }


def make_handler(probe, sampler, quiet=False):
    class Handler(BaseHTTPRequestHandler):
        server_version = PROG
        sys_version = ""
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):
            if not quiet:
                sys.stderr.write(f"{self.client_address[0]} - {fmt % args}\n")

        def send_json(self, status, payload, head=False):
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            if not head:
                self.wfile.write(body)

        def do_GET(self, head=False):
            if urllib.parse.urlsplit(self.path).path == "/api":
                return self.send_json(HTTPStatus.OK, reading(probe, sampler.usage), head)
            self.send_json(HTTPStatus.NOT_FOUND, {"error": "not found"}, head)

        def do_HEAD(self):
            self.do_GET(head=True)

        def refuse(self):
            self.send_response(HTTPStatus.METHOD_NOT_ALLOWED)
            self.send_header("Allow", "GET, HEAD")
            self.send_header("Content-Length", "0")
            self.end_headers()

        do_POST = do_PUT = do_PATCH = do_DELETE = refuse

    return Handler


def sd_notify(state):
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


def cmd_once(args):
    probe = Probe()
    before = probe.cpu_times()
    time.sleep(1)
    print(json.dumps(reading(probe, cpu_usage(before, probe.cpu_times())), indent=2))
    return 0


def cmd_serve(args):
    probe = Probe()
    sampler = Sampler(probe, args.interval).start()
    try:
        server = ThreadingHTTPServer((args.host, args.port), make_handler(probe, sampler, args.quiet))
    except OSError as exc:
        die(f"cannot listen on {args.host}:{args.port}: {exc.strerror or exc}")
    port = server.server_address[1]
    print(f"{PROG} {VERSION}: http://{args.host}:{port}/api", file=sys.stderr)
    try:
        signal.signal(signal.SIGTERM, raise_terminated)
        sd_notify(f"READY=1\nSTATUS=listening on {args.host}:{port}")
        server.serve_forever()
    except KeyboardInterrupt:
        return 130
    except Terminated:
        return 0
    finally:
        sd_notify("STOPPING=1")
        sampler.stop.set()
        server.server_close()
    return 0


def build_parser():
    p = argparse.ArgumentParser(prog=PROG, description="The Pi's vitals as JSON, for the hub.")
    p.add_argument("-V", "--version", action="version", version=f"{PROG} {VERSION}")
    sub = p.add_subparsers(dest="command", required=True)
    sub.add_parser("once", help="print one reading and exit")
    sv = sub.add_parser("serve", help="answer GET /api")
    sv.add_argument("--host", default=os.environ.get("VITALS_HOST", "127.0.0.1"), help="default 127.0.0.1")
    sv.add_argument("-p", "--port", type=int, default=int(os.environ.get("VITALS_PORT", "8798")), help="default 8798")
    sv.add_argument("--interval", type=float, default=2.0, help="seconds between CPU readings (default 2)")
    sv.add_argument("-q", "--quiet", action="store_true", help="do not log requests")
    return p


def main(argv=None):
    args = build_parser().parse_args(argv)
    return cmd_once(args) if args.command == "once" else cmd_serve(args)


if __name__ == "__main__":
    sys.exit(main())

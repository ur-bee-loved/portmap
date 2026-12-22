import http.client
import json
import re
import subprocess
import sys
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

import pytest

APP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP / "vitals"))
import vitals as vt

CONF_TEXT = (APP / "deploy" / "nginx" / "hub.conf").read_text(encoding="utf-8")

STAT_BEFORE = """cpu  100 0 100 700 100 0 0 0 0 0
cpu0 50 0 50 350 50 0 0 0 0 0
cpu1 50 0 50 350 50 0 0 0 0 0
intr 12345
"""
STAT_AFTER = """cpu  200 0 200 1300 300 0 0 0 0 0
cpu0 150 0 150 400 100 0 0 0 0 0
cpu1 50 0 50 900 200 0 0 0 0 0
"""

ADDRESSES = [
    {"ifname": "lo", "link_type": "loopback", "operstate": "UNKNOWN",
     "addr_info": [{"family": "inet", "local": "127.0.0.1", "prefixlen": 8, "scope": "host"}]},
    {"ifname": "eth0", "link_type": "ether", "operstate": "UP", "address": "dc:a6:32:00:00:01",
     "addr_info": [{"family": "inet", "local": "192.168.1.20", "prefixlen": 24, "scope": "global"},
                   {"family": "inet6", "local": "fe80::1", "prefixlen": 64, "scope": "link"}]},
    {"ifname": "wlan0", "link_type": "ether", "operstate": "DOWN", "address": "dc:a6:32:00:00:02", "addr_info": []},
    {"ifname": "tailscale0", "link_type": "none", "operstate": "UNKNOWN",
     "addr_info": [{"family": "inet", "local": "100.101.102.103", "prefixlen": 32, "scope": "global"}]},
]
ROUTES = [{"dst": "default", "gateway": "192.168.1.1", "dev": "eth0"}]


def test_cpu_usage_counts_iowait_as_idle():
    usage = vt.cpu_usage(vt.parse_cpu_times(STAT_BEFORE), vt.parse_cpu_times(STAT_AFTER))
    # cpu: 1000 more jiffies, of which 800 idle (600 idle + 200 iowait); cpu0: 300, 100 idle.
    assert usage == {"cpu": 20.0, "cpu0": 66.7, "cpu1": 0.0}


def test_cpu_usage_without_time_passing_is_zero():
    times = vt.parse_cpu_times(STAT_BEFORE)
    assert vt.cpu_usage(times, times)["cpu"] == 0.0


def test_memory_uses_available_not_free():
    info = vt.parse_meminfo("MemTotal: 4000 kB\nMemFree: 500 kB\nMemAvailable: 3000 kB\nSwapTotal: 100 kB\nSwapFree: 40 kB\n")
    assert vt.memory_of(info) == {"total": 4096000, "used": 1024000, "available": 3072000, "percent": 25.0,
                                  "swap_total": 102400, "swap_used": 61440}


@pytest.mark.parametrize(("value", "now", "since"), [
    (0x0, [], []),
    (0x50000, [], ["under_voltage", "throttled"]),
    (0x50005, ["under_voltage", "throttled"], ["under_voltage", "throttled"]),
    (0x80008, ["soft_temp_limit"], ["soft_temp_limit"]),
])
def test_throttled_bits(value, now, since):
    assert vt.decode_throttled(value) == {"raw": hex(value), "now": now, "since_boot": since}


def test_interfaces_leave_out_loopback_and_name_the_default_route():
    result = {i["name"]: i for i in vt.parse_interfaces(ADDRESSES, ROUTES)}
    assert list(result) == ["eth0", "wlan0", "tailscale0"]
    assert result["eth0"]["default_gateway"] == "192.168.1.1"
    assert result["eth0"]["addresses"][0] == {"family": "ipv4", "address": "192.168.1.20", "prefix": 24, "scope": "global"}
    assert result["eth0"]["addresses"][1]["family"] == "ipv6"
    assert result["wlan0"]["state"] == "down" and result["wlan0"]["addresses"] == []
    assert result["tailscale0"]["mac"] is None and result["tailscale0"]["state"] == "unknown"


def fake_pi(root):
    files = {
        "proc/stat": STAT_AFTER,
        "proc/uptime": "273845.12 1000000.00\n",
        "proc/loadavg": "0.52 0.40 0.31 1/234 5678\n",
        "proc/meminfo": "MemTotal: 4000 kB\nMemAvailable: 3000 kB\n",
        "proc/device-tree/model": "Raspberry Pi 4 Model B Rev 1.5\x00",
        "etc/os-release": 'PRETTY_NAME="Debian GNU/Linux 13 (trixie)"\nID=debian\n',
        "sys/class/thermal/thermal_zone0/type": "cpu-thermal\n",
        "sys/class/thermal/thermal_zone0/temp": "52582\n",
        "sys/devices/platform/soc/soc:firmware/get_throttled": "50000\n",
        "sys/class/net/eth0/operstate": "up\n",
        "sys/class/net/eth0/address": "dc:a6:32:00:00:01\n",
        "sys/class/net/lo/operstate": "unknown\n",
    }
    for rel, text in files.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(text, encoding="utf-8")
    return root


def ip_runner(calls=None):
    def run(cmd, **kwargs):
        if calls is not None:
            calls.append(cmd)
        if cmd[:2] != ["ip", "-j"]:
            raise FileNotFoundError(cmd[0])
        out = ADDRESSES if cmd[2] == "address" else ROUTES
        return SimpleNamespace(stdout=json.dumps(out), returncode=0)
    return run


def no_commands(cmd, **kwargs):
    raise FileNotFoundError(cmd[0])


def test_a_reading_of_a_pi(tmp_path):
    probe = vt.Probe(fake_pi(tmp_path), run=ip_runner())
    data = vt.reading(probe, {"cpu": 12.5, "cpu1": 3.0, "cpu0": 22.0})
    assert data["host"]["model"] == "Raspberry Pi 4 Model B Rev 1.5"
    assert data["host"]["os"] == "Debian GNU/Linux 13 (trixie)"
    assert data["uptime"] == 273845
    assert data["cpu"] == {"percent": 12.5, "cores": [22.0, 3.0], "load": [0.52, 0.40, 0.31]}
    assert data["memory"]["percent"] == 25.0
    assert data["temperature"] == 52.6
    assert data["power"] == {"raw": "0x50000", "now": [], "since_boot": ["under_voltage", "throttled"], "source": "sysfs"}
    assert data["disk"]["total"] > 0 and 0 <= data["disk"]["percent"] <= 100
    assert [i["name"] for i in data["interfaces"]] == ["eth0", "wlan0", "tailscale0"]


def test_power_falls_back_to_vcgencmd(tmp_path):
    def run(cmd, **kwargs):
        assert cmd == ["vcgencmd", "get_throttled"]
        return SimpleNamespace(stdout="throttled=0x0\n", returncode=0)
    assert vt.Probe(tmp_path, run=run).power() == {"raw": "0x0", "now": [], "since_boot": [], "source": "vcgencmd"}
    assert vt.Probe(tmp_path, run=no_commands).power() is None


def test_a_vcgencmd_failure_is_logged_once(tmp_path, capsys):
    def run(cmd, **kwargs):
        return SimpleNamespace(stdout="", stderr="VCHI initialization failed\n", returncode=255)
    probe = vt.Probe(tmp_path, run=run)
    assert probe.power() is None and probe.power() is None
    assert capsys.readouterr().err.count("VCHI initialization failed") == 1


def test_the_unit_lets_vcgencmd_reach_the_firmware_only():
    unit = (APP / "deploy" / "vitals.service").read_text(encoding="utf-8")
    assert "PrivateDevices=no" in unit and "SupplementaryGroups=video" in unit
    assert re.findall(r"^DeviceAllow=(\S+) rw$", unit, re.MULTILINE) == ["/dev/vchiq", "/dev/vcio"]


def test_interfaces_without_ip_come_from_sysfs(tmp_path):
    result = vt.Probe(fake_pi(tmp_path), run=no_commands).interfaces()
    assert result == [{"name": "eth0", "state": "up", "mac": "dc:a6:32:00:00:01", "addresses": [], "default_gateway": None}]


def test_interfaces_are_cached_between_readings(tmp_path):
    calls = []
    probe = vt.Probe(tmp_path, run=ip_runner(calls))
    probe.interfaces()
    probe.interfaces()
    assert len(calls) == 2  # one "ip -j address" and one "ip -j route", once


def test_missing_sources_give_none_not_an_error(tmp_path):
    data = vt.reading(vt.Probe(tmp_path, run=no_commands), {})
    for key in ("uptime", "memory", "temperature", "power"):
        assert data[key] is None, key
    assert data["cpu"] == {"percent": None, "cores": [], "load": None}
    assert data["interfaces"] == []


def test_the_service_answers_get_api_only(tmp_path):
    probe = vt.Probe(fake_pi(tmp_path), run=ip_runner())
    sampler = SimpleNamespace(usage={"cpu": 5.0})
    server = ThreadingHTTPServer(("127.0.0.1", 0), vt.make_handler(probe, sampler, quiet=True))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]

    def ask(method, path):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
        conn.request(method, path)
        res = conn.getresponse()
        body = res.read()
        conn.close()
        return res, body

    try:
        res, body = ask("GET", "/api")
        assert res.status == 200 and res.getheader("Cache-Control") == "no-store"
        assert json.loads(body)["cpu"]["percent"] == 5.0
        assert ask("GET", "/other")[0].status == 404
        assert ask("POST", "/api")[0].status == 405
    finally:
        server.shutdown()
        server.server_close()


def test_once_prints_a_reading():
    result = subprocess.run([sys.executable, str(APP / "vitals" / "vitals.py"), "once"],
                            capture_output=True, text=True, timeout=30, check=False)
    assert result.returncode == 0, result.stderr
    assert {"host", "uptime", "cpu", "memory", "disk", "interfaces"} <= set(json.loads(result.stdout))


def test_nginx_serves_vitals_to_everyone_read_only():
    block = re.search(r"location /vitals/ \{(.*?)\n    \}", CONF_TEXT, re.DOTALL).group(1)
    assert "proxy_pass http://127.0.0.1:8798/;" in block
    assert re.search(r"limit_except GET HEAD \{\s*deny all;\s*\}", block)
    assert "auth_request" not in block

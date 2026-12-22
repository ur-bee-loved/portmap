import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

APP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP))
import server as srv

HUB = APP / "hub"
CONF = APP / "deploy" / "nginx" / "hub.conf"
PROJECTS = json.loads((HUB / "projects.json").read_text(encoding="utf-8"))["projects"]
CONF_TEXT = CONF.read_text(encoding="utf-8")


def test_projects_file_has_the_fields_the_page_reads():
    data = json.loads((HUB / "projects.json").read_text(encoding="utf-8"))
    assert data["title"] and PROJECTS
    ids = [p["id"] for p in PROJECTS]
    assert len(ids) == len(set(ids))
    for project in PROJECTS:
        assert project["name"] and project["links"]
        assert project.get("status_url")
        assert all(link["label"] and link["href"] for link in project["links"])


def hrefs():
    for project in PROJECTS:
        yield project["status_url"]
        for link in project["links"]:
            yield link["href"]


@pytest.mark.parametrize("href", sorted(set(hrefs())))
def test_links_are_relative_or_use_the_host_placeholder(href):
    # A leading slash would ignore the path the page is served under.
    assert not href.startswith("/")
    assert "://" not in href or "{host}" in href


def test_landing_page_files_exist_and_are_linked():
    html = (HUB / "index.html").read_text(encoding="utf-8")
    local = [r for r in re.findall(r'(?:href|src)="([^"#]+)"', html) if "://" not in r and not r.startswith("data:")]
    assert {"hub.css", "hub.js"} <= set(local)
    for ref in local:
        if ref.endswith("/"):
            continue
        assert (HUB / ref).is_file(), ref
    assert "projects.json" in (HUB / "hub.js").read_text(encoding="utf-8")


def test_nginx_strips_the_prefix_and_redirects_the_bare_path():
    # The trailing slashes are what make /portmap/api/network reach portmap as /api/network.
    assert "location /portmap/ {" in CONF_TEXT
    assert "proxy_pass http://127.0.0.1:8765/;" in CONF_TEXT
    assert "location = /portmap {" in CONF_TEXT and "return 301 /portmap/;" in CONF_TEXT


def test_nginx_body_limit_is_above_the_one_portmap_enforces():
    limit = re.search(r"client_max_body_size\s+(\d+)m;", CONF_TEXT)
    assert limit and int(limit.group(1)) * 1024 * 1024 > srv.MAX_BODY


def test_every_path_project_has_a_location_block():
    for project in PROJECTS:
        for link in project["links"]:
            if "://" in link["href"]:
                continue
            prefix = link["href"].split("/", 1)[0]
            assert f"location /{prefix}/ {{" in CONF_TEXT, prefix


def path_prefixes():
    return sorted({p["status_url"].split("/", 1)[0] for p in PROJECTS if "://" not in p["status_url"]})


@pytest.mark.parametrize("prefix", path_prefixes())
def test_every_path_project_redirects_its_bare_path(prefix):
    # Without the redirect, /<prefix> would resolve the page's relative links against /.
    assert f"location = /{prefix} {{" in CONF_TEXT
    assert f"return 301 /{prefix}/;" in CONF_TEXT


def test_each_project_has_its_own_local_port():
    blocks = dict(re.findall(r"location /([\w-]+)/ \{[^}]*?proxy_pass http://127\.0\.0\.1:(\d+)/;", CONF_TEXT))
    assert set(blocks) == set(path_prefixes())
    assert len(set(blocks.values())) == len(blocks)
    assert blocks["portmap"] == "8765"
    # The convention for the projects after portmap: 8766 to 8799, on 127.0.0.1 only.
    assert all(8766 <= int(port) <= 8799 for name, port in blocks.items() if name != "portmap")


def test_netaudit_points_at_the_port_its_service_uses():
    # netaudit's deploy/netaudit.service sets NW_WEB_PORT=8766.
    assert re.search(r"location /netaudit/ \{[^}]*proxy_pass http://127\.0\.0\.1:8766/;", CONF_TEXT)


def test_assetscan_points_at_its_service_and_takes_a_run_upload():
    # assetscan's viewer/deploy/assetscan-viewer.service sets AS_WEB_PORT=8767, and its
    # server accepts an upload of up to 2 * 8 MiB + 64 KiB (MAX_POST in viewer/server.py).
    block = re.search(r"location /assetscan/ \{([^}]*)\}", CONF_TEXT)
    assert block and "proxy_pass http://127.0.0.1:8767/;" in block.group(1)
    limit = re.search(r"client_max_body_size\s+(\d+)m;", block.group(1))
    assert limit and int(limit.group(1)) * 1024 * 1024 > 2 * 8 * 1024 * 1024 + 64 * 1024


@pytest.mark.skipif(shutil.which("nginx") is None, reason="nginx is not installed")
def test_nginx_accepts_the_configuration(tmp_path):
    # A high port and no IPv6, so the check also passes without root and without IPv6.
    site = CONF_TEXT.replace("listen 80 default_server;", "listen 18080 default_server;")
    site = "\n".join(line for line in site.splitlines() if "[::]" not in line)
    (tmp_path / "site.conf").write_text(site, encoding="utf-8")
    main = (
        f"pid {tmp_path}/nginx.pid;\nerror_log {tmp_path}/error.log;\nevents {{}}\n"
        f"http {{\n access_log off;\n client_body_temp_path {tmp_path}/body;\n proxy_temp_path {tmp_path}/proxy;\n"
        f" include {tmp_path}/site.conf;\n}}\n"
    )
    (tmp_path / "nginx.conf").write_text(main, encoding="utf-8")
    result = subprocess.run(["nginx", "-t", "-p", str(tmp_path), "-c", str(tmp_path / "nginx.conf")],
                            capture_output=True, text=True, check=False)
    assert result.returncode == 0, result.stderr

import re
import sys
import threading
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

APP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP))
import schema
import server as srv

WEB = APP / "web"
PAGE = WEB / "sprawl.html"
CSS = (WEB / "css" / "sprawl.css").read_text(encoding="utf-8")
TOKENS = (WEB / "css" / "sprawl-tokens.css").read_text(encoding="utf-8")

# Custom properties that the page's own markup or script sets, not the token file.
SET_ELSEWHERE = {"state", "glyph", "cols", "ports"}


def test_local_files_linked_by_the_page_exist():
    html = PAGE.read_text(encoding="utf-8")
    refs = re.findall(r'(?:href|src)="([^"#:]+)"', html)
    assert "css/sprawl.css" in refs and "js/sprawl.js" in refs
    for ref in refs:
        assert (WEB / ref).is_file(), ref


@pytest.mark.parametrize("state", [s["id"] for s in schema.STATES])
def test_every_state_has_a_signal_and_a_glyph(state):
    rule = re.search(rf'\[data-state="{re.escape(state)}"\]\s*\{{([^}}]*)\}}', CSS)
    assert rule, f"no SPRAWL mapping for state {state!r} in sprawl.css"
    assert "--state:" in rule.group(1) and "--glyph:" in rule.group(1)


def test_glyphs_are_distinct():
    glyphs = re.findall(r'\[data-state="[a-z_]+"\][^{]*\{[^}]*--glyph:\s*"(.)"', CSS)
    assert len(glyphs) == len(set(glyphs)) == len(schema.STATES)


@pytest.mark.parametrize("status", schema.CABLING_IDS)
def test_every_cabling_status_has_a_signal(status):
    assert f'[data-cabling="{status}"]' in CSS


def test_stylesheet_only_uses_defined_tokens():
    used = set(re.findall(r"var\(--([a-z0-9-]+)", CSS))
    defined = set(re.findall(r"--([a-z0-9-]+)\s*:", TOKENS)) | SET_ELSEWHERE
    assert used - defined == set()


def test_page_is_served():
    store = srv.Store(APP / "data" / "none.json", APP / "data" / "network.example.json")
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), srv.make_handler(store, srv.WEB_DIR, quiet=True))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        url = f"http://127.0.0.1:{httpd.server_address[1]}"
        with urllib.request.urlopen(url + "/sprawl.html") as res:
            assert res.status == 200 and b"Portmap // SPRAWL" in res.read()
        with urllib.request.urlopen(url + "/css/sprawl.css") as res:
            assert res.headers["Content-Type"].startswith("text/css")
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_each_interface_links_to_the_other():
    classic = (WEB / "index.html").read_text(encoding="utf-8")
    sprawl = PAGE.read_text(encoding="utf-8")
    assert 'href="sprawl.html"' in classic and "SPRAWL UI" in classic
    assert 'href="index.html"' in sprawl and "Classic UI" in sprawl


def test_both_interfaces_have_a_hub_link_that_starts_hidden():
    # main.js gives it href="../" and shows it only under a prefix such as /portmap/.
    for page in (WEB / "index.html", PAGE):
        tag = re.search(r'<a [^>]*id="hub-link"[^>]*>', page.read_text(encoding="utf-8")).group(0)
        assert " hidden" in tag and "href=" not in tag, page.name

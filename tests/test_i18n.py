import json
import re
from pathlib import Path

import pytest

APP = Path(__file__).resolve().parents[1]
WEB = APP / "web"
HUB = APP / "hub"
EN = (WEB / "js" / "i18n" / "en.js").read_text(encoding="utf-8")
KEYS = set(re.findall(r"^\s{2}'([a-z0-9_.]+)':", EN, flags=re.MULTILINE))

CODE = {p: p.read_text(encoding="utf-8") for p in sorted((WEB / "js").rglob("*.js")) if "i18n" not in p.parts and p.name != "i18n.js"}
PAGES = {p: p.read_text(encoding="utf-8") for p in (WEB / "index.html", WEB / "sprawl.html")}

# Keys built at run time: status.${saveStatus}.
DYNAMIC_PREFIXES = ("status.",)


def used_in_code():
    found = set()
    for text in CODE.values():
        found |= set(re.findall(r"\b(?:t|tn|tl)\('([a-z0-9_.]+)'", text))
        found |= set(re.findall(r"labelKey: '([a-z0-9_.]+)'", text))
    for text in PAGES.values():
        found |= set(re.findall(r'data-i18n="([a-z0-9_.]+)"', text))
        for attrs in re.findall(r'data-i18n-attr="([^"]+)"', text):
            found |= {pair.split(":")[1].strip() for pair in attrs.split(";") if ":" in pair}
    return found


def test_the_dictionary_was_read():
    assert len(KEYS) > 100


def test_every_key_used_in_the_code_or_pages_is_defined():
    missing = sorted(used_in_code() - KEYS)
    assert missing == [], f"used but not in en.js: {missing}"


def test_every_defined_key_is_used_somewhere():
    used = used_in_code()
    unused = sorted(k for k in KEYS if k not in used and not k.startswith(DYNAMIC_PREFIXES))
    assert unused == [], f"in en.js but never used: {unused}"


def test_status_words_exist_for_every_save_status():
    for status in ("saved", "pending", "saving", "error", "conflict"):
        assert f"status.{status}" in KEYS


@pytest.mark.parametrize("page", sorted(PAGES, key=lambda p: p.name))
def test_each_page_has_a_language_button(page):
    assert 'id="lang"' in PAGES[page]
    assert "js/i18n" not in PAGES[page]  # the module is imported by main.js, not by the page


def test_every_project_on_the_landing_page_has_english_and_portuguese_text():
    projects = json.loads((HUB / "projects.json").read_text(encoding="utf-8"))["projects"]
    for project in projects:
        texts = [project["name"], project["description"], *(link["label"] for link in project["links"])]
        for value in texts:
            if isinstance(value, dict):
                assert {"en", "pt"} <= set(value), (project["id"], value)
            else:
                # A proper noun or a product name, such as "Portmap" or "SPRAWL", may stay plain.
                assert value[:1].isupper() and (value.isupper() or " " not in value), (project["id"], value)
        assert isinstance(project["description"], dict), (project["id"], "description needs both languages")

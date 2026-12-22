# portmap

Interactive map of switch ports, patch panels and desks. Each device port has
its own box showing what is connected, its IP, MAC, reference name, patch-panel
position and the desk at the other end of the cable, colored by state.

The page is plain HTML, CSS and JavaScript modules (no framework, no build
step). `server.py` serves it and saves every edit to one JSON file. Python
3.10+, standard library only; `import_xlsx.py` also needs `openpyxl`.

```sh
pip install openpyxl                        # only for the import
./import_xlsx.py "Readequação Infra.xlsx"   # creates data/network.json
./server.py --open                          # http://localhost:8765/
```

Without `data/network.json` the page shows `data/network.example.json` (made-up
data) and the first edit creates the real file.

`data/network.json` and `data/backups/` are git-ignored: they hold device
names, IPs and MACs, and the repository is public.

## Two interfaces

The same data and the same logic have two looks, and you choose:

| address | interface |
|---|---|
| `/` (also `/index.html`) | the original, cyberpunk look |
| `/sprawl.html` | the SPRAWL design system look ([SPRAWL.md](SPRAWL.md)) |

Each has a button in its header that opens the other (**SPRAWL UI** and
**Classic UI**). Both read and save the same data file, so you can switch
at any time. Behind the hub (at `/portmap/`), both headers also have a
**◀ Hub** link back to the landing page; served on its own at `/`, there is
no hub to go back to and the link stays hidden.

## Languages

Both interfaces and the landing page come in English and Portuguese (Brazil).

- **Which one opens:** the first visit follows the browser's language
  (Portuguese for `pt`, English for anything else). The button in the header
  (**Português** / **English**) switches, and the choice is remembered in that
  browser. `?lang=pt` or `?lang=en` in the address forces one and remembers it.
- **Shared choice:** the landing page and portmap use the same setting, so when
  both are served from one address (the nginx setup), switching in one switches
  the other.
- **What is translated:** every label, button, message and tooltip of the
  interface. IT terms people say in English (switch, patch panel, rack, uplink,
  IP, MAC) stay in English; labels the spreadsheet already uses (Setor, Mesa,
  Baia, Letra, Status infra cabeada, Infraestrutura coletiva) are Portuguese in
  both languages, as are the state names stored in the data file.
- **What is not:** your data (device names, notes, the example data), the
  detail text of errors that come from the server, and the values saved in
  "Connected device" (the field only *suggests* translated kinds).
- **Adding a language:** copy `web/js/i18n/en.js` to `web/js/i18n/<code>.js`,
  translate the values, add it to `dictionaries` and `LANGUAGES` in
  `web/js/i18n.js`, and add a block to `hub/strings.js`. The tests fail until
  every key exists in every language with the same `{placeholders}`.
- **Changing a text:** edit it in `web/js/i18n/en.js` and `pt.js` (a key looked
  up with `t('key')`, or `tn('key', n)` for plurals). Text written in the HTML
  files carries `data-i18n="key"`.

## Using it

- **Devices** view: one panel per switch, router or modem. Click a panel's
  header to fold it to one line (name, port counts and a state bar), or use
  **Expand all / Collapse all**. The browser remembers which panels you left
  open; the first panel starts open the very first time.
- **Reordering:** drag a device by the grip at the left of its header and drop
  it above or below another one (the panels shrink while you drag). With the
  grip focused, ↑ and ↓ move it one place. The order is saved in the data
  file. Touch screens cannot drag; use the keyboard there.
- Inside a panel, the front-panel drawing shows every port (odd on top, even
  below; a yellow corner marks a port flagged *Infraestrutura coletiva*). Hover a port, or reach it
  with Tab, to see a summary card: name, connected device, IP, MAC, patch
  position, desk and note. Click it to edit.
- **Show port list** under the drawing opens the full boxes for that device,
  with every field visible at once.
- **Racks** view: the same folding panels, each rack drawn as patch panels
  (`PP1`…) by ports (`T01`…). A yellow dot marks a position with a desk
  recorded; a cyan top edge marks a position that a device port points to.
  Hovering a position shows its desk and wired ports.
- **Desk** (in a rack position's editor): every position has exactly one
  physical place, a fixed form with **Setor, Mesa, Baia, Letra** and a
  **Status infra cabeada** dropdown (*Íntegra*, *Parcialmente danificada*,
  *Sem soquete*, *Não instalada*, *Não identificada*). An empty status counts
  as *Não identificada* and is shown flagged with a warning mark. *Mesa* also
  holds the sheet's special cases (`Sala 1`, `Impressora`, `Ponto Wifi`…).
- The legend chips filter by state; `/` focuses the search box, which matches
  names, IPs, MACs, patch references and desk fields. While searching, panels
  with matches open by themselves and the others are dimmed.
- In the port editor, **Patch panel** takes the spreadsheet's notation
  (`R1 PP8 T05`) and the connection chain under it shows the patch state and
  the desk. **Linked to device** connects two of your own devices (uplinks)
  and updates both ends. Links in the chain jump to the other end and unfold
  its panel.
- The panel header counts **IDENTIFIED** ports: those not in the default
  state *Não identificado*.
- IPv4 and MAC addresses are validated; MACs are stored as `AA:BB:CC:DD:EE:FF`.
  A port whose IP or MAC is used by another port shows a warning in its box.
- **Audit in netaudit** (in the port editor, under the IP, in both
  interfaces) opens [netaudit](https://github.com/ur-bee-loved/netaudit) on
  that IP: its ping and port history, and every port portmap has it on. It
  follows the IP as you type it, opens in one tab named `netaudit` that later
  clicks reuse, and only appears behind the hub with netaudit answering
  (`../netaudit/api/status`); served on its own, portmap shows no such button.
- **Export** downloads the current data as JSON; **Import** replaces it with a
  JSON file (the server keeps a backup).

Which panels are open is kept in the browser (`localStorage`), not in the
data file, so each person viewing the page keeps their own layout.

## States

| label | meaning in the sheet |
|---|---|
| Em uso | was "Link E atividade" |
| Habilitada | was "Apenas link" |
| Disponível | was "Cadeia completa funcional" |
| Vital | was "Infra vital" |
| Danificado | unchanged |
| Link Gateway | unchanged |
| Não identificado | the default for every port and position; was both "Disponível" and the cyan "Não identificado". Drawn hatched and muted. |

The states live in the data file (`states`), so a label or color can be
changed there. A port or position in the default state is not stored.

## Server

```sh
./server.py [--host 127.0.0.1] [-p 8765] [-d data/network.json] [--open] [-q]
```

- `--host 0.0.0.0` shares the page on the LAN. There is no login, so anyone who
  can reach the port can change the data.
- Every save writes the file atomically and keeps the previous version in
  `data/backups/` (last 30).
- Each save carries the revision it was based on. If the file changed in the
  meantime (another tab, a new import) the save is refused and the page asks
  you to reload, so nothing is overwritten silently.
- `-h`/`--h`/`--help`, `-V`/`--version`. Environment: `PORTMAP_HOST`,
  `PORTMAP_PORT`, `PORTMAP_DATA`.
- Under systemd (`Type=notify`) it tells systemd once it is listening and
  stops cleanly on `systemctl stop`, letting a save in progress finish.

## Raspberry Pi (systemd service)

To keep it running on a Pi (or any Linux machine with systemd) and open it
from other devices on the network:

```sh
git clone <this repository> ~/portmap       # on the Pi, as your normal user
scp data/network.json pi@raspberrypi.local:portmap/data/   # optional: bring your data
cd ~/portmap && sudo deploy/install.sh      # [--port 8765]
```

`install.sh` installs `deploy/portmap.service` with your user, the
checkout's folder and the port filled in, enables it and starts it. The
service listens on all interfaces (`0.0.0.0`), starts on boot and restarts if
it crashes. If `ufw` or `firewalld` is active, the port is opened there. At
the end the script prints the addresses to open, e.g.
`http://raspberrypi.local:8765/`. Re-running it is safe and keeps the
installed port unless `--port` is given.

- **Who can connect:** only the Pi itself and private LAN addresses
  (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), enforced by systemd
  (`IPAddressAllow`) whatever the firewall says, since the page has no login.
  For a VPN range (Tailscale is `100.64.0.0/10`), run
  `sudo systemctl edit portmap` and add `[Service]` / `IPAddressAllow=100.64.0.0/10`.
- **Sandbox:** it runs as your user, straight from the checkout, but can
  write only to `data/`; the files it creates there are readable by you only.
  Moving the data elsewhere with `PORTMAP_DATA` needs a matching
  `ReadWritePaths=` in the unit.
- **Port:** 1024 or above (the service has no root rights).

| task | command |
|---|---|
| status, address and data file | `systemctl status portmap` |
| follow the log | `journalctl -u portmap -f` |
| update after `git pull` | `sudo systemctl restart portmap` |
| change the port | `sudo deploy/install.sh --port 8080` |
| remove the service (keeps `data/`) | `sudo deploy/install.sh --uninstall` |

## Landing page and port 80 (nginx)

`hub/` is a small landing page that lists the projects on the Pi and links to
each one; `deploy/nginx/` has the nginx configuration that serves it at `/`
and portmap at `/portmap/`, so the address needs no port. The step-by-step
guide, with the reasoning behind every setting, is
[deploy/nginx/README.md](deploy/nginx/README.md). Adding a project is one
entry in `hub/projects.json` and one `location` block.

Behind the hub, saving needs the admin login (`auth/hubauth.py`, a small
service nginx asks before each change; reading stays open). Its setup and the
password file are in the same guide, under "Admin login". Run on its own, on
port 8765 without nginx, portmap has no login.

The landing page also shows the Pi's uptime, CPU, RAM, temperature, disk,
power flags and network interfaces, from `vitals/vitals.py`; its setup is in
the same guide, under "Pi vitals on the landing page".

## Spreadsheet import

```sh
./import_xlsx.py FILE.xlsx [-o data/network.json] [--force] [--site NAME]
                 [--switch-sheet NAME] [--desk-sheet NAME]
```

| sheet (default) | what is read |
|---|---|
| `Relação Rack - Switch nova` | `SWITCH n (N ports)` blocks: port numbers and their fill color; the `NOME / RACK / SWITCH (nº, porta)` table; `RACK n` grids with `PP`/`T` headers and their fill colors |
| `referência pré-mudança` | every table with `Endpoint` columns: Setor, Referência (or Local), Baia, Letra, the jacks' patch positions and "Status infra cabeada" |

Tables are found by their header text, so moving them inside the sheet is fine.
`--force` replaces an existing data file (after a backup). Anything that
could not be read is printed as a warning.

Choices the import makes, all at the top of `import_xlsx.py`:

- **Colors to states** (`FILL_TO_STATE`), from the legend in the rack sheet.
  Two colors are not in the legend and were confirmed separately: pale yellow
  `FFD966` is "Habilitada", bright red `FF0000` is "Danificado". White, no
  fill and the cyan of the sheet's "Não identificado" are all "Não
  identificado". Any other color is too, with a warning.
- **Connected device** (`KIND_RULES`) is guessed from keywords in the name
  (`WIFI` → Access point, `Impressora` → Printer, `Switch`, `Gateway`,
  `Sala` → Room outlet). Names without a keyword (GUI, PESA, MUNIFE) are left
  blank.
- Every entry of the `CRÍTICOS` table is marked *Infraestrutura coletiva*.
- `OVERRIDES` holds facts that are not in the sheet: Switch 1 port 2 is the
  uplink between the switches, with a note that the Switch 2 end is unknown.
- **Desks:** one record per patch position (Setor, Referência as *Mesa*,
  Baia, Letra, status). The sheet's "Endpoint 1/2" is not kept. If a position
  appears twice the first record wins and a warning is printed. Statuses are
  matched by text (`CABLING_TEXT` in `schema.py`); an unknown text becomes
  *Não identificada* with a warning, and "Inexistente" becomes *Não instalada*.
- IP and MAC are not in the spreadsheet; they are typed in the page.

## Data file

```jsonc
{
  "version": 2, "revision": 7, "site": "Infra",
  "states":   [{ "id": "enabled", "label": "Habilitada", "color": "#ffb000", "pattern": "solid" }],
  "devices":  [{ "id": "sw1", "type": "switch", "name": "Switch 1", "ports": 24,
                 "port_data": { "5": { "state": "in_use", "name": "Relacionamentos WIFI",
                                       "connected": "Access point", "ip": "", "mac": "",
                                       "patch": "R1 PP8 T05", "collective": true,
                                       "link": { "device": "sw2", "port": 1 }, "note": "" } } }],
  "racks":    [{ "id": "R1", "name": "Rack 1", "panels": 13, "ports_per_panel": 24,
                 "cells": { "PP8 T05": { "state": "vital", "note": "" } } }],
  "desks":    { "R1 PP8 T05": { "setor": "Relacionamentos", "referencia": "Ponto Wifi",
                               "baia": "", "letra": "", "cabling": "ok" } }
}
```

Ports and patch positions with only default values are not stored. `desks` is
keyed by patch position, so a position cannot have two. `cabling` is one of
`ok`, `partial`, `no_socket`, `not_installed`, `unidentified`. The order of
`devices` is the order on the page. The server checks the structure on every
save (`validate()` in `schema.py`).

**Older files are upgraded automatically.** A version 1 file (from before the
state renames and the single desk) is converted when the server loads it, and
written in the new format on the next save, with the old file kept in
`data/backups/`. The conversion maps the old states (the old "Disponível" and
"Não identificado" become one), renames `critical` to `collective`, and turns
the list of endpoints into one desk per position; anything it cannot map (an
unknown status, a second record for the same position) is copied into that
position's note. Importing an old JSON export goes through the same upgrade.

## Extending

| to add | change |
|---|---|
| a device (another switch, a router) | **Add device** in the page; no code |
| a rack | **Add rack** in the Racks view |
| a kind of device (firewall, NVR…) | one entry in `DEVICE_TYPES`, `web/js/deviceTypes.js` |
| a state or a different color | the `states` list in the data file (and `STATES` in `schema.py` for new files) |
| a port field (VLAN, speed…) | one entry in `PORT_FIELDS`, `web/js/model.js`; the editor and the boxes are built from it |
| a view (floor plan, VLAN table…) | a module exporting `{ id, label, icon, render(root) }`, listed in `VIEWS` in `web/js/main.js` |
| an API (ping, ARP lookup) | a new path in `make_handler()` in `server.py`, called from `web/js/api.js` |

## Layout

```
server.py            HTTP server, atomic save + backups
schema.py            data model: states, validation, upgrade of older files
import_xlsx.py       spreadsheet -> data/network.json
data/                network.example.json (committed), network.json + backups/ (ignored)
deploy/              portmap.service (systemd unit) and install.sh; hubauth.service, vitals.service
deploy/nginx/        hub.conf (nginx site) and its guide
auth/hubauth.py      the admin login nginx asks before changes (standard library only)
vitals/vitals.py     the Pi's health as JSON for the landing page (standard library only)
hub/                 landing page: index.html, hub.js, hub.css, strings.js, projects.json,
                     lang.js (language, shared), dom.js, login.html, login.js, vitals.js
SPRAWL.md            notes on the SPRAWL interface
web/index.html       original interface
web/sprawl.html      SPRAWL interface
web/css/theme.css    colors, fonts, sizes (tokens)
web/css/app.css      layout and components
web/css/sprawl-tokens.css, web/css/sprawl.css   the SPRAWL skin
web/js/main.js       views, routing, header, keyboard shortcuts
web/js/model.js      data functions without DOM access (tested with node --test)
web/js/store.js      current document, change notifications, autosave
web/js/prefs.js      per-browser view preferences (open panels)
web/js/api.js        load/save requests
web/js/i18n.js       language choice and lookup; dictionaries in web/js/i18n/
web/js/sprawl.js     header readouts and footer telemetry of the SPRAWL page
web/js/deviceTypes.js
web/js/views/        devicesView.js, racksView.js
web/js/components/   folding panel, faceplate, hover card, port box, legend, editors,
                     dialogs, drawer/toasts
tests/               pytest for server.py, schema.py and import_xlsx.py
web/tests/           node --test for model.js
```

## Tests

```sh
pip install pytest openpyxl
python -m pytest -q tests
node --test web/tests/*.test.mjs
```

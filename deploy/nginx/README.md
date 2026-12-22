# Landing page and portmap on port 80, with nginx

The goal: type a name with no port, get a page that lists the projects on the
Pi, and open each one from there.

```
http://pi.lan/                      the landing page (hub/)
http://pi.lan/portmap/              portmap, classic interface
http://pi.lan/portmap/sprawl.html   portmap, SPRAWL interface
http://pi.lan/netaudit/             netaudit, network audits
http://pi.lan/assetscan/            assetscan viewer, the USB-stick inventory
http://pi.lan/login.html            the admin login (see "Admin login")
http://pi.lan/vitals/api            the Pi's vitals as JSON, shown on the landing page
http://pi.lan/<next project>/       later
```

## Why a path, and why nginx

A URL is `http://NAME:PORT/PATH`. Three different things resolve each part:

| part | decided by |
|---|---|
| `NAME` | DNS (your gateway): it only maps a name to the Pi's IP address |
| `PORT` | the browser: 80 for `http://` unless the URL says otherwise |
| `PATH` | the web server that answers on that port |

DNS cannot carry a port, and a path cannot change the port. So the only way to
have clean URLs is for one program to answer on port 80 and **hand each path to
the right project**. That is a reverse proxy, and nginx is the usual one. Port
80 is the single door; the path says which room you want.

```
browser --> :80 nginx --+--> /            files in /var/www/hub      (landing page)
                        +--> /portmap/*   --> 127.0.0.1:8765         (portmap, unchanged)
                        +--> /netaudit/*  --> 127.0.0.1:8766         (netaudit viewer)
                        +--> /assetscan/* --> 127.0.0.1:8767         (assetscan viewer)
                        +--> /auth/*      --> 127.0.0.1:8799         (hubauth, the admin login)
                        '--> /vitals/*    --> 127.0.0.1:8798         (vitals, the Pi's health)
```

Portmap keeps running exactly as before, on 8765. nginx sits in front of it.

## Setup, step by step

Run these on the Pi. This was written for Raspberry Pi OS on Debian 12 (bookworm), with
nginx from its package repository. Do it once.

### 0. Get these files

After the pull request with this folder is merged:

```sh
cd ~/portmap && git pull
```

### 1. Remove the old port-80 redirect (only if you installed it)

If you set up the `nft` redirect from 80 to 8765 earlier, remove it first. It
captures port 80 inside the kernel, before nginx would ever see a connection,
so nginx would start but never receive anything.

```sh
sudo systemctl disable --now portmap-redirect
```
```sh
sudo rm /etc/systemd/system/portmap-redirect.service /etc/portmap-redirect.nft
```
```sh
sudo systemctl daemon-reload
```

Check that it is gone (this should print nothing):

```sh
sudo nft list ruleset | grep portmap_redirect
```

### 2. Install nginx

```sh
sudo apt install nginx
```

The package starts nginx at once and enables it at boot. It also ships a
default welcome site, which step 4 removes.

### 3. Publish the landing page

nginx's worker runs as the `www-data` user and must be able to read the files.
Your home folder is often closed to other users, so the landing page is copied
to `/var/www/hub` instead of being served from the checkout:

```sh
sudo mkdir -p /var/www/hub
```
```sh
sudo cp -r ~/portmap/hub/. /var/www/hub/
```

Run the second command again whenever `hub/` changes (a `git pull` brings
changes; the copy publishes them). It is plain files: no restart is needed.

### 4. Install the site configuration

```sh
sudo cp ~/portmap/deploy/nginx/hub.conf /etc/nginx/sites-available/hub
```
```sh
sudo ln -s /etc/nginx/sites-available/hub /etc/nginx/sites-enabled/hub
```
```sh
sudo rm /etc/nginx/sites-enabled/default
```

On Debian, a site is a file in `sites-available/` that is switched on by a
symbolic link in `sites-enabled/`. The last command removes the link to the
default site. That site also claims port 80 as the default, and two sites
claiming it makes nginx refuse to start.

### 5. Test the configuration, then load it

```sh
sudo nginx -t
```

It must print `syntax is ok` and `test is successful`. Only then:

```sh
sudo systemctl reload nginx
```

`reload` applies the new configuration without dropping connections. If
`nginx -t` prints an error, nothing has changed yet; fix the file and test
again.

### 6. Check it

On the Pi:

```sh
curl -sI http://localhost/ | head -1
```
```sh
curl -sI http://localhost/portmap/ | head -1
```

Both should say `200 OK`. Then open `http://<the Pi's IP>/` from your computer.
The Portmap card should say `[ ● ONLINE ]`.

### 7. Let only nginx reach portmap (required for the admin login)

The portmap service listens on all interfaces, so `http://<pi>:8765/` still
works and bypasses anything put in front of it, such as the admin login.
To make portmap answer only to the Pi itself, so the only way in is through
nginx:

```sh
sudo systemctl edit portmap
```

In the editor that opens, write these two lines and save:

```ini
[Service]
Environment=PORTMAP_HOST=127.0.0.1
```
```sh
sudo systemctl restart portmap
```

This is an override file in `/etc/systemd/system/portmap.service.d/`, so
re-running `deploy/install.sh` does not undo it. The service's
`IPAddressAllow` line already permits `localhost`, which is where nginx
connects from. To undo it, run `sudo systemctl revert portmap`.

### 8. DNS

In the gateway, give the Pi a fixed address (a DHCP reservation), and point
the name you want at that address. Browsers then reach `http://thatname/`.

## Admin login

One login for the three projects, checked by nginx before the request reaches
the project. The projects themselves have no login code and did not change.

| project | open to anyone who reaches the Pi | needs the admin login |
|---|---|---|
| portmap | reading (every `GET`) | saving: `PUT /api/network`, which every edit and import uses |
| netaudit | reading | editing the hosts and starting or stopping audits (its `POST`s) |
| assetscan | nothing | everything, reading included |

### How it works

```
browser --> nginx --+-- GET  /portmap/...     ----------------------------------> portmap
                    +-- PUT  /portmap/api/... --> ask hubauth: is this admin? --+-> portmap        (204: yes)
                    |                                                           '-> 401 + message  (401: no)
                    +-- any  /assetscan/...   --> ask hubauth first, every request
                    '-- POST /auth/login      --> hubauth checks the password and sets a cookie
```

nginx's `auth_request` module makes a small internal request to hubauth
(`auth/hubauth.py`, on `127.0.0.1:8799`) for each protected request, with the
same headers, so with the browser's cookie. hubauth answers only `204` (logged
in) or `401` (not); it never sees the data being saved.

- The login lasts 12 hours, in a cookie named `hub_session` (`HttpOnly`: page
  scripts cannot read it; `SameSite=Lax`: other sites cannot make your browser
  send it with a change).
- Five wrong passwords from one address lock that address out for 15 minutes.
- Log in and out from the hub's header. In portmap, an edit made while logged
  out shows `LOGIN NEEDED` and a toast with a **Log in** button. The login
  opens in another tab so the edits stay in the first one, and they are saved
  as soon as you come back to it.
- Netaudit shows nginx's message: `admin login needed: log in at /login.html,
  then try again`.
- Sessions live in hubauth's memory: restarting it logs everyone out.

### Setup, step by step

**1. Bind portmap to 127.0.0.1.** That is step 7 above. Without it,
`http://<pi>:8765/` saves without asking anyone. Netaudit and assetscan already
listen on `127.0.0.1` only. Check all four (every line must show `127.0.0.1`):

```sh
sudo ss -ltnp | grep -E ':(8765|8766|8767|8799) '
```

(8799 appears after step 4.)

**2. Check that nginx has the `auth_request` module.** It is compiled in, not
loaded from a file, so ask the binary:

```sh
nginx -V 2>&1 | grep -o http_auth_request_module
```

It must print `http_auth_request_module`. Debian's `nginx` package is built
with it, but if this prints nothing, `nginx -t` in step 5 will stop at
`unknown directive "auth_request"`.

**3. Set the password.** This creates the credentials file. Run it in a
terminal; it asks for the password twice and shows nothing while you type:

```sh
sudo python3 ~/portmap/auth/hubauth.py passwd admin
```

It writes `/etc/hubauth/credentials.txt`, readable by root only (folder 0700,
file 0600), one line per user:

```
admin:scrypt$16384$8$1$<salt>$<hash>
```

The file is a plain text file you can read with `sudo cat` and edit with
`sudo nano`. It holds a hash of the password, not the password: scrypt with a
random salt, so the same password gives a different line each time and the
password cannot be read back. To add another user, run the command with
another name; to remove one, delete its line.

**4. Install the service** with your user name and the checkout's path filled
in, then start it:

```sh
sed -e "s|^User=.*|User=$USER|" -e "s|/home/pi/portmap|$HOME/portmap|g" ~/portmap/deploy/hubauth.service | sudo tee /etc/systemd/system/hubauth.service >/dev/null
```
```sh
sudo systemctl daemon-reload
```
```sh
sudo systemctl enable --now hubauth
```
```sh
systemctl status hubauth
```

The last command must show `active (running)` and the line
`hubauth 1.0.0: http://127.0.0.1:8799/  users: admin`. The service reads the
credentials file through `LoadCredential=`: systemd copies it, at start, to a
private folder only this service can read. So the file stays root-only, and
**after any change to it, restart the service**:

```sh
sudo systemctl restart hubauth
```

**5. Publish the hub and the configuration**, test, and load:

```sh
sudo cp -r ~/portmap/hub/. /var/www/hub/ && sudo cp ~/portmap/deploy/nginx/hub.conf /etc/nginx/sites-available/hub && sudo nginx -t && sudo systemctl reload nginx
```

**6. Check it.** Reading portmap is open, saving and assetscan are not:

```sh
curl -s -o /dev/null -w '%{http_code}\n' http://localhost/portmap/api/network
```
```sh
curl -s -o /dev/null -w '%{http_code}\n' -X PUT http://localhost/portmap/api/network
```
```sh
curl -s -o /dev/null -w '%{http_code}\n' http://localhost/assetscan/
```

They must print `200`, `401` and `401`. In the browser, the hub shows
**Admin login** in its header and the Assetscan card says `LOGIN REQUIRED`.
After logging in, the header shows `● admin` and **Log out**, and the card shows
the real status.

### The new lines in hub.conf

`auth_request` cannot go inside `limit_except` (nginx allows it only in `http`,
`server` and `location`). So "only for changes" is done in two hops: deny
changes, then send the denial to a location that asks hubauth.

| line | what it does |
|---|---|
| `limit_except GET HEAD { deny all; }` | In `/portmap/`: every method except `GET` and `HEAD` is refused with 403. Reading is untouched. |
| `error_page 403 = @portmap_admin;` | That 403 is not sent. nginx hands the same request, method and body included, to the named location `@portmap_admin`. Only nginx's own 403 does this; a 403 from portmap itself passes through unchanged. |
| `recursive_error_pages on;` | Allows a second hop (the 401 below to `@login_needed`). Without it the request is still refused, but with nginx's HTML error page instead of the JSON message the pages show. |
| `location @portmap_admin { auth_request /auth/check; ... }` | A named location, reachable only from inside nginx. `auth_request` asks hubauth; `204` lets the request through, `401` refuses it. |
| `rewrite ^/portmap(/.*)$ $1 break;` and `proxy_pass http://127.0.0.1:8765;` | A named location cannot have a path in `proxy_pass`, so the `/portmap` prefix is removed by this rewrite instead of by the trailing slash. |
| `location /assetscan/ { auth_request ...; error_page 401 = @login_needed; }` | assetscan asks on every request, reading included. |
| `location /auth/ { ... }` | The login form, logout and `auth/me` (who is logged in). `Host $http_host` keeps the port, so hubauth's same-origin check matches the browser's `Origin` header; `client_max_body_size 4k` is plenty for a login form. |
| `location = /auth/check { internal; ... }` | The question nginx asks. `internal`: a browser gets 404 here. `proxy_pass_request_body off` and an empty `Content-Length`: hubauth needs the headers only, not an 8 MiB save. |
| `location @login_needed { ... }` | What a refused request gets. Opening a page (`Sec-Fetch-Mode: navigate`) is sent with `303` to `/login.html?next=...`, which comes back to it after login. A script's request gets `401` with `{"error": "admin login needed: ..."}`. There is no `WWW-Authenticate` header, so the browser shows no password popup of its own. |

### What it protects, and what it does not

- **The password and the cookie travel unencrypted** (plain `http://`). The VPN
  encrypts the way from your device to the VPN's end; from there to the Pi,
  anyone who can capture traffic on that network can read them. The fix is
  HTTPS on nginx; then add `Secure` to the cookie in `hubauth.py`.
- **If hubauth is down**, reading portmap and netaudit still works. Saving and
  everything in assetscan answer `500`, because nginx cannot ask.
- **Anyone with a shell on the Pi** can talk to `127.0.0.1:8765`, `:8766` and
  `:8767` directly. The login guards the network door, not the machine.
- **One role**: every user in the file can do everything that is protected.

### Protecting a project added later

- To protect everything in it, like assetscan, add these two lines to its
  `location`:

  ```nginx
  auth_request /auth/check;
  error_page 401 = @login_needed;
  ```

- To protect only its changes, copy portmap's pattern: `limit_except`,
  `error_page 403`, `recursive_error_pages`, and a `@<name>_admin` location with
  its own port, its rewrite and its `client_max_body_size`.

`tests/test_hub.py` checks both patterns, and `tests/test_hubauth.py` runs this
`hub.conf` in a real nginx against hubauth and three stand-in projects.

## Pi vitals on the landing page

Above the project cards, the landing page shows the Pi's state, read again
every 5 seconds while the page is open:

| readout | where it comes from |
|---|---|
| uptime | `/proc/uptime` |
| CPU usage, per core too, and the 1/5/15-minute load | two readings of `/proc/stat` 2 s apart; `/proc/loadavg` |
| RAM | `/proc/meminfo`: used means total minus *available*, which counts the disk cache as free, as `free -h` does |
| CPU temperature | `/sys/class/thermal/thermal_zone*/temp` (the `cpu-thermal` zone) |
| disk | the root filesystem, the SD card (`statvfs`, as `df /` reports it) |
| power | the firmware's under-voltage and throttling flags, now and since boot |
| network interfaces | `ip -j address` and `ip -j route`: each interface, up or down, its addresses and MAC, which one has the default route, and the hub's address on each of them |

Colours: yellow from 75% CPU, 80% RAM, 80% disk or 70 °C; orange from 90%,
90%, 90% or 80 °C. A Pi slows itself down at about 80–85 °C. Power is orange
while a flag is set now, yellow if one was set since boot (a weak power supply
or cable usually shows as under-voltage), green if none was.

Everyone who opens the landing page sees this. It needs no login.

### Setup

The numbers come from a small service, `vitals/vitals.py` (standard library
only, `127.0.0.1:8798`). Run these on the Pi:

**1. Check what it reads.** This prints one reading and exits; nothing is
installed yet:

```sh
python3 ~/portmap/vitals/vitals.py once
```

`temperature` should be a number, and `power` an object with `"source": "sysfs"`
or `"vcgencmd"`. If `power` is `null`, see the note below; everything else
still works.

**2. Install the service**, with your user name and path filled in:

```sh
sed -e "s|^User=.*|User=$USER|" -e "s|/home/pi/portmap|$HOME/portmap|g" ~/portmap/deploy/vitals.service | sudo tee /etc/systemd/system/vitals.service >/dev/null
```
```sh
sudo systemctl daemon-reload
```
```sh
sudo systemctl enable --now vitals
```
```sh
systemctl status vitals
```

**3. Publish the hub and the configuration:**

```sh
sudo cp -r ~/portmap/hub/. /var/www/hub/ && sudo cp ~/portmap/deploy/nginx/hub.conf /etc/nginx/sites-available/hub && sudo nginx -t && sudo systemctl reload nginx
```

**4. Check:**

```sh
curl -s http://localhost/vitals/api | head -c 300; echo
```

Then reload the landing page.

| line in hub.conf | what it does |
|---|---|
| `location /vitals/ { proxy_pass http://127.0.0.1:8798/; ... }` | The same prefix pattern as the projects: `/vitals/api` reaches the service as `/api`. |
| `limit_except GET HEAD { deny all; }` | It only reads; anything else gets 403. No `error_page` here, so there is nothing to log in for. |
| `proxy_read_timeout 10s;` | The service answers from memory and `/proc`; this is only a ceiling. |

**The power flags** come from the file
`/sys/devices/platform/soc/soc:firmware/get_throttled` (hex, `50005` means
0x50005) where the kernel has it, else from `vcgencmd get_throttled`. On the
Pi 3 this was set up on (Raspberry Pi OS bookworm, kernel 6.12) the file does
not exist and `vcgencmd` answers, so that is the path used. `vcgencmd` talks to
the firmware through `/dev/vchiq` (group `video`), which a sandboxed service
would not see; the unit therefore keeps `/dev` visible but lets the service
open only that device and `/dev/vcio` (`DeviceAllow=`), and adds the `video`
group. Check it once the service runs:

```sh
curl -s http://localhost/vitals/api | python3 -c 'import json, sys; print(json.load(sys.stdin)["power"])'
```

It must print the flags with `'source': 'vcgencmd'`, not `None`. If it prints
`None`, `journalctl -u vitals -n 20` has a line starting `vitals: cannot read
the power flags` that says why.

What the flags mean: `under_voltage` is the supply dropping below about 4.63 V,
which on a Pi is almost always the power supply or its cable; `throttled` and
`freq_capped` are the Pi slowing itself down, for voltage or heat;
`soft_temp_limit` is a gentler slow-down that some models (the Pi 3 B+)
apply before the hard limit.

**VPN interfaces** such as `tailscale0` or `wg0` report their state as
`unknown`; with an address the page shows them as up.

## The configuration, line by line

`hub.conf` has one `server` block: one website that nginx serves.

| line | what it does |
|---|---|
| `listen 80 default_server;` and `listen [::]:80 ...` | Answer on port 80 for IPv4 and IPv6. `default_server` means: answer whatever name the browser used, so any DNS name pointed at the Pi works. |
| `server_name _;` | A placeholder; the name does not matter because of `default_server`. |
| `server_tokens off;` | Keep the nginx version number out of response headers and error pages. |
| `root /var/www/hub;` `index index.html;` | The folder of the landing page files, and the file shown for `/`. |
| `location / { ... }` | Everything not matched by a more specific rule below. |
| `try_files $uri $uri/ =404;` | Serve the file with that name, else the folder's index, else a plain 404. It never falls through to other files. |
| `add_header Cache-Control "no-cache" always;` | The browser must ask nginx whether a file changed before reusing it. Cheap, and edits to `projects.json` show up at once. |
| `location = /portmap { return 301 /portmap/; }` | An exact match for the URL **without** the final slash: redirect to the one with it. See the next section. |
| `location /portmap/ { ... }` | Every URL that starts with `/portmap/` is handed to portmap. |
| `proxy_pass http://127.0.0.1:8765/;` | Forward to the portmap service on this machine. **The slash at the end matters.** |
| `proxy_set_header Host ...;` `X-Real-IP` `X-Forwarded-For` | Pass the original host name and the real client address along. Portmap does not use them today; they are the standard headers, ready for a log or a login. |
| `client_max_body_size 9m;` | Portmap accepts saved data up to 8 MiB. nginx's own default is 1 MiB and would answer 413 to a larger save or import, so this raises it a little above portmap's own limit, which stays the real one. |
| `proxy_read_timeout 30s;` | How long nginx waits for portmap to answer before giving up. Portmap answers in milliseconds. |
| `location /netaudit/ { ... }` | The same pattern for netaudit's viewer on 8766. Its only request bodies are the host lists and start/stop, so `client_max_body_size 16k;` is only a ceiling; reports stop themselves after 15 s, well inside the 30 s timeout. Its service and installer are in the netaudit repository (`deploy/`). |
| `location /assetscan/ { ... }` | The assetscan viewer on 8767. Its page uploads one USB run folder per request, at most 8 MiB of files, which grows to about 16 MiB as JSON; `client_max_body_size 17m;` lets that through and the viewer's own limit stays the real one. `proxy_read_timeout 60s;` leaves room for a slow upload of a large run. Its service and installer are in the assetscan repository (`viewer/deploy/`). |

### Two things about the path that are easy to get wrong

**The trailing slash on `proxy_pass`.** When the address has a path part (here
the final `/`), nginx replaces the part of the URL that matched the `location`
with it: `/portmap/api/network` becomes `/api/network` on its way to portmap.
Without the slash, nginx would send `/portmap/api/network` unchanged, and
portmap, which knows nothing about a prefix, would answer 404. Portmap itself
needs no change for this.

**Why `/portmap` is redirected to `/portmap/`.** The pages use relative links,
such as `css/app.css` and `api/network`. A browser resolves those against the
"folder" of the current URL. At `/portmap/` that folder is `/portmap/`, so
`api/network` becomes `/portmap/api/network`: correct. At `/portmap`, with no
slash, the folder is `/`, so it becomes `/api/network`, which nginx does not
know. The redirect makes the second case impossible. This is also the rule for
any future project: it must use relative links to live under a path.

## Adding a project later

1. Run the project on its own local port, for example 9000.
2. Add a block next to the portmap one in `hub.conf`, with its own prefix and
   port:

   ```nginx
   location = /other { return 301 /other/; }
   location /other/ {
       proxy_pass http://127.0.0.1:9000/;
       proxy_set_header Host $host;
   }
   ```
3. Add an entry to `hub/projects.json`:

   ```json
   {
     "id": "other",
     "name": "Other",
     "description": { "en": "What it is, in one line.", "pt": "O que é, em uma linha." },
     "status_url": "other/",
     "links": [ { "label": { "en": "Open", "pt": "Abrir" }, "href": "other/" } ]
   }
   ```

   The description and the link labels need both languages (a test checks it);
   the name may stay a plain string, and a link label written in capitals, such
   as a product name (`"SPRAWL"`), may too.
4. Publish and load:

   ```sh
   sudo cp -r ~/portmap/hub/. /var/www/hub/ && sudo cp ~/portmap/deploy/nginx/hub.conf /etc/nginx/sites-available/hub && sudo nginx -t && sudo systemctl reload nginx
   ```

The landing page shows the text for its current language, falling back to
English when a language is missing.

A project that cannot work under a path (it uses links that start with `/`)
can keep its own port instead. Skip step 2 and write the entry with
`{host}`, which the page replaces with the name it was opened by:

```json
"status_url": "http://{host}:9000/",
"links": [ { "label": "Open", "href": "http://{host}:9000/" } ]
```

For such a project the page cannot read the answer (the browser hides it), so
its status means only "something answered on that port", not "it is healthy".

## When something goes wrong

| what you see | likely cause | what to do |
|---|---|---|
| nginx does not start: `duplicate default server` | the default site is still enabled | `sudo rm /etc/nginx/sites-enabled/default`, then `sudo nginx -t` |
| the landing page loads but the card says `NO ANSWER` | portmap is not running, or it listens on another port | `systemctl status portmap`, and `ss -ltn \| grep 8765` |
| `502 Bad Gateway` on `/portmap/` | nginx cannot reach portmap | the same two checks; after step 7 portmap must listen on `127.0.0.1` |
| `404` on `/` | the landing files are not in `/var/www/hub` | repeat step 3 |
| `403 Forbidden` | `www-data` cannot read the files | `ls -l /var/www/hub`; files copied with `sudo cp` are readable |
| `/portmap/` loads but the page is empty or unstyled | the URL lost its slash or a proxy rewrote it | open `/portmap/` exactly; check `proxy_pass` ends in `/` |
| `413` when importing or saving data | larger than `client_max_body_size` | raise it (portmap's own limit is 8 MiB) |
| `nginx -t`: `unknown directive "auth_request"` | this nginx was built without the module | `nginx -V 2>&1 \| grep -o http_auth_request_module` prints nothing: install Debian's `nginx` package |
| `500` when saving, or on `/assetscan/` | hubauth is not running | `systemctl status hubauth`; `journalctl -u hubauth -n 20` says why (often: no credentials file yet) |
| the right password is refused | the file changed but the service still has the old copy | `sudo systemctl restart hubauth` |
| `Too many failed attempts` | five wrong passwords from your address in 15 minutes | wait, or `sudo systemctl restart hubauth` |
| the landing page shows no vitals | the vitals service is not running | `systemctl status vitals`; `curl -s http://localhost/vitals/api` |
| vitals say `NO ANSWER SINCE ...` | the service stopped after the page loaded | `systemctl status vitals`; `journalctl -u vitals -n 20` |
| saving works without logging in | portmap still listens on all interfaces and you used `:8765` | step 7 |
| nothing answers on port 80 from other computers | the old `nft` redirect is still active, or a firewall blocks 80 | `sudo nft list ruleset \| grep portmap_redirect`; if `ufw` is active, `sudo ufw allow 80/tcp` |

The nginx logs are `/var/log/nginx/access.log` and `/var/log/nginx/error.log`.

## Undo

```sh
sudo rm /etc/nginx/sites-enabled/hub
```
```sh
sudo systemctl reload nginx
```

Portmap is untouched, and `http://<pi>:8765/` works again unless you applied
step 7 (`sudo systemctl revert portmap` undoes that one).

To remove only the admin login, install the `hub.conf` from before it, then:

```sh
sudo systemctl disable --now hubauth
```
```sh
sudo rm /etc/systemd/system/hubauth.service
```

The credentials file stays in `/etc/hubauth/` until you delete it.

## What was tested, and what was not

The configuration was checked with `nginx -t` and run for real against a live
portmap server on nginx 1.24: the landing page and its file types, the
redirect, every proxied path, a 3 MB save (accepted) and a 10 MB save
(refused), and the whole click path in a browser (landing page, classic,
SPRAWL, back). It was not run on a Raspberry Pi; Debian 12 ships nginx 1.22,
which has every directive used here.

The admin login was run the same way, on nginx 1.24 with hubauth, the real
portmap and stand-ins for netaudit and assetscan: reading without a login,
refused changes (401 with the JSON message, nothing reaching the project),
the redirect of a page load to the login page, a login, changes with their
bodies intact after it, logout, and the browser flow in both languages. The
systemd unit was not started: the test machine has no systemd. Its first
real start is on the Pi, so check `systemctl status hubauth` in step 4.

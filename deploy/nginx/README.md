# Landing page and portmap on port 80, with nginx

The goal: type a name with no port, get a page that lists the projects on the
Pi, and open each one from there.

```
http://pi.lan/                      the landing page (hub/)
http://pi.lan/portmap/              portmap, classic interface
http://pi.lan/portmap/sprawl.html   portmap, SPRAWL interface
http://pi.lan/netaudit/             netaudit, read-only network audits
http://pi.lan/assetscan/            assetscan viewer, the USB-stick inventory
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
                        '--> /assetscan/* --> 127.0.0.1:8767         (assetscan viewer)
```

Portmap keeps running exactly as before, on 8765. nginx sits in front of it.

## Setup, step by step

Run these on the Pi. This was written for Raspberry Pi OS on Debian 13, with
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

### 7. Recommended: let only nginx reach portmap

The portmap service listens on all interfaces, so `http://<pi>:8765/` still
works and bypasses anything you later put in front (a password, for example).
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
| `location /netaudit/ { ... }` | The same pattern for netaudit's read-only viewer on 8766. It accepts no request bodies, so `client_max_body_size 16k;` is only a ceiling; reports stop themselves after 15 s, well inside the 30 s timeout. Its service and installer are in the netaudit repository (`deploy/`). |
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

## What was tested, and what was not

The configuration was checked with `nginx -t` and run for real against a live
portmap server on nginx 1.24: the landing page and its file types, the
redirect, every proxied path, a 3 MB save (accepted) and a 10 MB save
(refused), and the whole click path in a browser (landing page, classic,
SPRAWL, back). It was not run on a Raspberry Pi; Debian 13 ships a newer nginx
whose directives used here are the same.

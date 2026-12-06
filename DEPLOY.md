# Publishing pce_MAC

pce_MAC is a static site: HTML, JavaScript and a WASM file. It has **no ROM and no system
software**: they are Apple's copyright, and each visitor loads their own ROM in the page
(it stays in their browser). Sections 1-4 cover your own Apache server; section 5 covers
GitHub Pages, built and published by GitHub Actions. The web server only has to serve
files. The one real problem is **remote sync**, because the browser talks to your WebDAV
server (Nextcloud) directly, so CORS matters (section 3, for both cases).

## 1. Build the site

On the machine where the core is built (see README, "Getting started"; on Windows,
inside WSL). The only requirement is emsdk: PCE's source is in the repository
(`third_party/pce/`).

```bash
scripts/build-core.sh      # once, or after changing core/ or third_party/pce/ (~30 s)
scripts/make-dist.sh       # assembles dist/ (about 1.5 MB)
```

`dist/` and `build/` are not versioned (`.gitignore`); GitHub Pages builds its own
(section 5). `make-dist.sh` copies nothing from `roms/`, and it stops with an error if
`dist/` would hold a file that looks like a ROM or a disk image.

`dist/` keeps the layout the page expects (`web/`, `build/out/`, `core/`); **do not
rearrange it**: the page reaches the WASM core with relative paths such as
`../build/out/`.

Copy the **contents** of `dist/` (including the hidden `.htaccess`) to the server:

```bash
rsync -av --delete dist/ user@server:/var/www/pce-mac/
```

Then open `https://your.server/pce-mac/` (or its own host name).

## 2. Apache configuration

Modules: `mod_mime`, `mod_deflate`, `mod_headers` (all standard).

```bash
sudo a2enmod mime deflate headers
```

`dist/.htaccess` already sets the file types, compression and caching. If you prefer
not to allow `.htaccess` files, put the same settings in the site's configuration:

```apache
Alias /pce-mac /var/www/pce-mac
<Directory /var/www/pce-mac>
    Require all granted
    Options -Indexes
    AddType application/wasm .wasm
    AddType text/javascript .js
    Header set Cache-Control "no-cache"
    <IfModule mod_deflate.c>
        AddOutputFilterByType DEFLATE text/html text/css text/javascript application/wasm application/json image/svg+xml
    </IfModule>
</Directory>
```

Things that matter:

- **`.wasm` must be served as `application/wasm`**, or the core will not load.
- **HTTPS is recommended.** Audio, fullscreen, pointer lock and storage work best in a
  secure context (`localhost` also counts), and the integrity hashes of the library
  packages use `crypto.subtle`, which browsers only provide on secure origins.
- Nothing else is needed: no COOP/COEP headers (the development server sends them, but
  nothing uses them yet), no PHP, no database. All user data (the ROM, the floppy and
  hard-disk libraries, snapshots, preferences) lives in the visitor's browser.
- Updating is a new `rsync`. Files are revalidated on every load (`no-cache`), so
  visitors get the new version on their next reload. Do **not** add long `Expires`
  headers for `.wasm` or `.js`: the page checks that the core's version matches and
  shows an error if a cached old `pce_mac_core.wasm` sits next to newer scripts.

## 3. Remote sync (WebDAV) without CORS problems

CORS is enforced by the browser. A page may only call a WebDAV server freely if it has
the **same origin** (same scheme, host and port). Choose one of the two setups.

### Option A (recommended): same origin, no CORS at all

Serve pce_MAC from the **same Apache virtual host** that serves Nextcloud (or proxies to
it). Then the WebDAV URL is a path on the page's own origin and the browser applies no
CORS rules.

```apache
# in the Nextcloud virtual host (https://cloud.example.org)
Alias /pce-mac /var/www/pce-mac
<Directory /var/www/pce-mac>
    Require all granted
    Options -Indexes
    AddType application/wasm .wasm
</Directory>
```

pce_MAC is then at `https://cloud.example.org/pce-mac/` and the WebDAV folder URL to enter
in the dialog is:

```text
https://cloud.example.org/remote.php/dav/files/<user>/pce_MAC/
```

Nextcloud on another machine behind Apache (reverse proxy): publish pce_MAC on the
proxy's host and proxy the DAV path to Nextcloud, so the browser only ever sees one
origin:

```apache
# modules: a2enmod proxy proxy_http
ProxyPreserveHost Off
ProxyPass        /dav/ https://nextcloud.internal/remote.php/dav/
ProxyPassReverse /dav/ https://nextcloud.internal/remote.php/dav/
```

and use `https://your.server/dav/files/<user>/pce_MAC/` as the URL. Do not proxy anything
but the DAV path.

### Option B: pce_MAC on a different origin (add CORS headers)

Only if pce_MAC must live on another host name than the WebDAV server (GitHub Pages, for
example). Add this to the **WebDAV server's** virtual host (the one that answers
`remote.php/dav`), replacing the origin with the exact origin of the page:

```apache
# modules: a2enmod headers rewrite
<Location "/remote.php/dav/">
    Header always set Access-Control-Allow-Origin  "https://pce.example.org"
    Header always set Access-Control-Allow-Methods "GET, HEAD, PUT, MKCOL, DELETE, PROPFIND, OPTIONS"
    Header always set Access-Control-Allow-Headers "Authorization, If-Match, If-None-Match, Content-Type, Depth"
    Header always set Access-Control-Expose-Headers "ETag, Last-Modified"
    Header always set Access-Control-Max-Age "600"
    Header always set Vary "Origin"

    # The browser's preflight (OPTIONS) carries no credentials: answer it here,
    # before Nextcloud asks for authentication.
    RewriteEngine On
    RewriteCond %{REQUEST_METHOD} OPTIONS
    RewriteRule ^ - [R=204,L]
</Location>
```

Points that commonly go wrong:

- The origin is exact: scheme, host and port, no trailing slash (`https://pce.example.org`).
  `*` also works here because the page sends no cookies, but a fixed origin is safer.
- `MKCOL` and `DELETE` must be in the allowed methods (the library creates `blobs/` and
  cleans up with them); `ETag` must be in `Expose-Headers`, or sync stops with "no ETag".
- `PROPFIND` (and the `Depth` header) is only used by the hard-disk panel's **From
  server** button, which lists the `harddisks/` folder. Without it, floppy sync and **To
  server** still work.
- Nextcloud may add its own `Access-Control-*` headers on some routes: duplicates break
  the check. Test with the command below.
- If a reverse proxy sits in front of Apache, the `Header` lines must be in the component
  that actually answers `OPTIONS`.

Check the preflight from a terminal (expect `204` and the `Access-Control-*` lines):

```bash
curl -si -X OPTIONS https://cloud.example.org/remote.php/dav/files/USER/pce_MAC/ \
  -H "Origin: https://pce.example.org" \
  -H "Access-Control-Request-Method: PUT" \
  -H "Access-Control-Request-Headers: authorization,if-match,content-type" | head -20
```

### Connecting

In pce_MAC: Work layout, floppy library panel, **Configure** (title bar).

- **WebDAV folder URL**: the folder inside your account, for example
  `https://cloud.example.org/remote.php/dav/files/<user>/pce_MAC/` (create the folder
  first, or let pce_MAC create it).
- **User** and an **application password** (Nextcloud: Settings, Security, "Create new
  app password"): revocable, unlike your real password. Tick "remember" only on a device
  you own: it is stored unencrypted in that browser.
- Scope: "Whole library" (incremental, keeps revisions and deletions in sync) or "Mounted
  disks only" (one `workspace.pcemac` file). Hard disks go to the server's `harddisks/`
  folder by hand, from the hard-disk panel.

Error messages and what they mean: a generic network error is usually CORS (check the
preflight above); 401 is the user/password; 404/405/409 on upload means the folder does
not exist or `MKCOL` is not allowed; "no ETag" means `Expose-Headers` lacks `ETag`.

## 4. Checklist

1. `https://your.server/pce-mac/` loads and shows the notice "Macintosh ROM required"
   (the site has no ROM).
2. Browser developer tools, Network: `pce_mac_core.wasm` answers `200` with
   `content-type: application/wasm`.
3. Load your Mac Plus ROM: the machine starts and shows the floppy with the question mark.
4. Library panel, Configure, Connect: the LED turns green and `library.json` appears in the
   remote folder after the first sync.

## 5. GitHub Pages

The workflow `.github/workflows/publish-web.yml` publishes the site at
`https://<user>.github.io/<repository>/` (for example `https://octocat.github.io/pce_MAC/`
for the GitHub user `octocat`; a fork publishes under its own user). Nothing compiled is
committed: GitHub builds it.

**When it runs:** on every push to the `web_publish` branch, or by hand (Actions tab,
"Publish web site", "Run workflow"). Publishing is a deliberate step: bring `web_publish`
up to date with `master` when you want a new version online:

```bash
# 1. Locally, on master: the browser suite (GitHub does not run it).
#    In WSL: CHROME=/usr/bin/google-chrome node tests/browser/browser.test.js
node tests/browser/browser.test.js

# 2. Bring web_publish up to master and push both
git checkout web_publish
git merge --ff-only master      # fails if web_publish has its own commits: then git merge master
git push origin master web_publish
git checkout master
```

Keep `web_publish` without commits of its own, so `--ff-only` always works and the site is
exactly a commit of `master`.

**What it does:** installs emsdk 7.0.0 (cached between runs), builds the core from the
vendored PCE (`scripts/build-core.sh`), runs the core, machine wrapper, library,
automation and MCP test suites, assembles `dist/` (`scripts/make-dist.sh`) and deploys it.
If a test fails, nothing is published and the site keeps the previous version. GitHub has
no Apple ROM or system software, so the tests that need them print `NOT RUN` there: run
them locally with your files in `roms/user/` before publishing. The browser suite does not
run there either (it needs Chrome and takes a few minutes); run it locally, as above.

**Time:** the first run downloads emsdk (about 300 MB) and takes several minutes; later
runs restore it from the cache (`emsdk-7.0.0-Linux`) and take a few minutes (build under
a minute, tests about a minute). When `EMSDK_VERSION` changes in the workflow, the cache
key changes and emsdk is downloaded again.

**One-time setup** (repository Settings):

1. Pages, "Build and deployment", Source: **GitHub Actions**. If it is still "Deploy from a
   branch", the deploy step fails (or Pages serves `web_publish` as it is, without
   `build/out/`, and the core answers 404).
2. Environments, `github-pages` (created by step 1), "Deployment branches and tags": add
   `web_publish`. By default only the default branch (`master`) may deploy, and the first
   run would end with "Branch web_publish is not allowed to deploy to github-pages".

**Following a run:** Actions tab, "Publish web site". The `build` job shows each step
(build, every suite, `dist/`); `deploy` gives the site's URL. To publish again without new
commits (for example after fixing the Pages setting): "Run workflow" on `web_publish`.

**If it fails:**

| Step | Likely cause |
|---|---|
| Install emsdk | GitHub or Google storage unreachable: rerun the job. |
| Build the core | Compiler error from a change in `core/` or `third_party/pce/`: reproduce with `scripts/build-core.sh` locally; the step prints the first errors. |
| A test suite | A real failure on `master`: fix it there, then publish again. For a suspected flaky test, rerun the job once; if it passes, record it as flaky (see `CLAUDE.md`). |
| Assemble dist/ | A file that looks like a ROM or a disk image is in `web/`: remove it (Apple's files are never published). |
| Deploy | One of the two one-time settings above is missing ("not allowed to deploy" means the environment's branch rule). |

**Checking the published site:** the checklist of section 4 applies with the site's URL.
After a new deployment, a hard reload (Ctrl+Shift+R) avoids the cached previous version.

**Differences from Apache:**

- `.htaccess` is ignored. GitHub Pages already serves `.wasm` as `application/wasm` and
  compresses responses; only the cache rules are lost (Pages caches for about 10 minutes,
  so a new version can take that long to show up, or use a hard reload).
- The site lives under a subpath (`/pce_MAC/`). That works because every path in the page
  is relative (a browser test serves `dist/` under `/pce_MAC/` and starts the machine).
- **Remote sync:** the page and your Nextcloud are on different origins, so option A of
  section 3 (same origin) is not possible; use **option B** with the origin
  `https://<user>.github.io` (no `/pce_MAC`: an origin has no path).
- The ROM, the libraries, snapshots and preferences are stored in the browser per origin:
  what you keep on `https://<user>.github.io` is separate from a local
  `http://127.0.0.1:8080` or your Apache site. Each origin asks for the ROM once. Remote
  sync is the way to share a floppy library between them.

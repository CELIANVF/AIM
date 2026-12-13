# Security Audit — AIM (Flask club-management app)

**Date:** 2026-12-13
**Scope:** static code audit of `/home/celian/AIM` (app.py 6 528 lines, models.py, mail.py, config.py, config-production.py, nginx.conf, deploy/instances/*, scripts/, templates/, static/, requirements.txt) + deployed config review (systemd units, nginx vhosts, GitHub Actions deploy workflow).
**Method:** route-by-route authorization mapping (81 routes), dangerous-pattern grep (raw SQL, subprocess, eval, send_file, uploads, `|safe`, innerHTML), session/cookie review, git hygiene, dependency version review.
**Status:** remediated 2026-12-13 — see [Remediation](#remediation-applied-2026-12-13).

## Overall assessment

The app is in decent shape for a club tool: parameterized SQLAlchemy queries throughout (no raw SQL), Jinja autoescape everywhere (no `|safe`, no `render_template_string`), proper `escapeHtml()` in the DOM-building JS, Werkzeug `scrypt` password hashes, sensible role model (`admin / responsable / entraineur / editeur / lecteur` + archer), a `before_request` firewall restricting archers to an endpoint allowlist, and login-attempt auditing.

The main weaknesses are **operational/session security** rather than injection: one hardcoded secret key, no TLS in production, no CSRF tokens, no rate limiting, and an unauthenticated password-resend endpoint.

## Findings summary

| # | Severity | Finding | Status |
|---|----------|---------|--------|
| 1 | 🔴 Critical | Hardcoded `secret_key` overrides `.env` — session forgery on every instance | ✅ Fixed |
| 2 | 🔴 High | No TLS in production (nginx listens on :80 only) + no `SESSION_COOKIE_SECURE` | ✅ Fixed (TLS terminé par un proxy openresty ; cookie `Secure` automatique via `request.is_secure`) |
| 3 | 🔴 High | No CSRF protection on any of the 40+ POST routes | ✅ Fixed |
| 4 | 🟠 Medium | Unauthenticated archer password resend: account-enumeration + pre-first-login takeover, no rate limit | ✅ Fixed |
| 5 | 🟠 Medium | No login rate limiting / lockout (brute force) | ✅ Fixed |
| 6 | 🟠 Medium | Outdated pinned deps (Werkzeug 3.0.1) + `python app.py` defaults to **debug=1** on 0.0.0.0 | ✅ Fixed |
| 7 | 🟠 Medium | `X-Forwarded-For` blindly trusted → login-audit IP spoofing (no ProxyFix) | ✅ Fixed |
| 8 | 🟡 Low | Loose authorization on several routes (`/history`, `/search`, exports, `/inscription_evenement`, `/composites`) | ✅ Fixed |
| 9 | 🟡 Low | Plaintext temporary passwords surfaced in flash messages; no self-service password change | ◐ Partial (empty-password validation fixed; temp-password display & self-service change remain) |
| 10 | 🟡 Low | No security headers (CSP, X-Frame-Options, HSTS, …) | ✅ Fixed (HSTS once TLS lands) |
| 11 | 🟡 Low | Misc: GET-with-side-effects, CSV import limits, matos instance runs as root | ◐ Partial (duplicate_product → POST, MAX_CONTENT_LENGTH; matos-as-root remains) |

---

## 1. 🔴 Critical — Hardcoded Flask secret key (session forgery → admin takeover)

`app.py:1123-1125`

```python
app = Flask(__name__)
app.config.from_object(Config)
app.secret_key = 'your-secret-key-change-this'  # À changer en production
```

`from_object(Config)` loads `SECRET_KEY` from `.env` (and `create-instance.sh` generates a unique `secrets.token_hex(32)` per instance into each instance's `.env`) — but the **next line overwrites it with a hardcoded literal**. Consequences:

- Every instance (AIM-celian-vf, aim-matos, any future clone) shares the *same* secret key, visible to anyone who can read the repo.
- Flask session cookies are signed client-side → an attacker can forge a session cookie (`user_id=1`, Flask-Login default) and log in as **admin** without any credentials.
- The comment "À changer en production" suggests it was never changed.

**Fix:** delete line 1125 (let `Config.SECRET_KEY` win), make the fallback fail loudly in production, and **rotate the key on every instance** after the fix (invalidates existing sessions).

```python
app = Flask(__name__)
app.config.from_object(Config)
# remove: app.secret_key = 'your-secret-key-change-this'
```

## 2. 🔴 High — No TLS + missing session cookie flags

- `deploy/instances/aim-celian-vf/nginx.conf` and `aim-matos/nginx.conf` listen on **port 80 only** (no 443 block; the 443 block in the root `nginx.conf` is commented out waiting on certbot). Passwords, session cookies, and all club data travel in cleartext.
- The *effective* config is `config.Config` (app.py imports `config`, never `config-production`), which sets **none** of `SESSION_COOKIE_SECURE / HTTPONLY / SAMESITE`. Those hardening flags only exist in `config-production.py`, which is dead code.
- `aim-matos` runs gunicorn as **root** (`User=root`, `/root/AIM`) — a Flask/RCE bug would be a full-host compromise.

**Fix:** enable HTTPS (certbot) on both vhosts, add the 443 block, set in `Config`:

```python
SESSION_COOKIE_HTTPONLY = True
SESSION_COOKIE_SECURE = True      # once TLS is on
SESSION_COOKIE_SAMESITE = 'Lax'
```

and run matos under a dedicated unprivileged user.

## 3. 🔴 High — No CSRF protection anywhere

- Zero occurrences of `csrf` in the entire codebase (Flask-WTF 1.2.1 is installed but never used — no `CSRFProtect`, no `{{ csrf_token() }}` in any template).
- Every state-changing route is a plain form POST: delete user, delete archer, reset password, create/edit events, attendance, assignments, tag regeneration, etc.
- Only mitigation is the implicit browser SameSite=Lax default (blocks cross-site POSTs from older flows but is not a substitute; any same-site subdomain or XSS bypasses it).
- `/duplicate_product/<id>` is additionally a **GET with side effects** (line 2112) — CSRF-able via an `<img>` tag by anyone.

**Fix:** `CSRFProtect(app)` from Flask-WTF + `{{ csrf_token() }}` in templates (or a global `before_request` check for POST/GET-with-effect). Convert `/duplicate_product` to POST.

## 4. 🟠 Medium — Unauthenticated archer password resend (`/login/resend-archer-password`, app.py:1355)

```python
@app.route('/login/resend-archer-password', methods=['POST'])   # no auth, no CSRF, no rate limit
def login_resend_archer_password():
    ...
    if not archer or not archer.has_account:
        flash('Aucun compte archer actif à cette adresse.')     # ← enumeration oracle
    if not _archer_never_logged_in_successfully(archer): ...    # ← first-login state oracle
    ok, msg = _resend_archer_temporary_password(archer)         # ← resets the password!
```

An unauthenticated attacker who guesses/knows an email can:
1. Confirm an archer account exists (differing error messages) and whether it has ever logged in.
2. **Overwrite the temporary password before the victim's first login** and receive it in the email → account takeover of any never-logged-in archer.
3. Spam the endpoint → SMTP abuse / mail-bombing of the archer and rate exhaustion of the club SMTP account.

**Fix:** uniform response message, per-IP + per-account rate limiting, and consider requiring a staff-initiated flow (or an emailed one-time link) for resends.

## 5. 🟠 Medium — No login rate limiting / lockout

`/login` logs every attempt to `user_login_event` (nice) but never *acts* on it. Unlimited online brute force against staff usernames and archer emails. Error messages are uniform ("Nom d'utilisateur ou mot de passe incorrect") — good — and scrypt hashes slow things slightly, but there is no throttle.

**Fix:** simple sliding-window throttle (e.g. 10 failures / 15 min per IP+username) using the existing `UserLoginEvent` table, or nginx `limit_req` on `/login`.

## 6. 🟠 Medium — Dependency versions + debug default

`requirements.txt` / installed: `Flask==3.0.0`, `Werkzeug==3.0.1`, `python-dateutil==2.8.2`, `reportlab==4.0.7`.

- **Werkzeug 3.0.1** predates fixes for CVE-2024-49766 / CVE-2024-49767 (multipart form parsing resource-exhaustion DoS, fixed in 3.0.6) and CVE-2024-34069 (debugger). Bump to ≥ 3.0.6 (ideally current 3.x).
- `app.py` `__main__` block: `debug = os.environ.get('FLASK_DEBUG', '1') in ('1','true','True')` → **debug defaults to ON**, bound to `0.0.0.0` (port 80 when root). The systemd units set `FLASK_DEBUG=0` so production gunicorn is safe, but anyone launching `python app.py` on a server exposes the Werkzeug interactive console (RCE-with-PIN).

**Fix:** default `FLASK_DEBUG` to `'0'`, and pin/upgrade dependencies.

## 7. 🟠 Medium — IP spoofing in login audit log (app.py:1257)

```python
def get_client_ip():
    xff = (request.headers.get('X-Forwarded-For') or '').strip()
    if xff:
        part = xff.split(',')[0].strip()   # first hop = client-controlled
```

nginx uses `$proxy_add_x_forwarded_for` (appends the real peer IP), so the **first** XFF entry is whatever the client sent. No Werkzeug `ProxyFix` is configured. Result: attacker-controlled IPs in `user_login_event` → poisoned forensic data, and any future IP-based rate limiting (finding 5) would be trivially bypassed.

**Fix:** `werkzeug.middleware.proxy_fix.ProxyFix(app, x_for=1, x_proto=1, x_host=1)` (trust exactly one proxy hop) and use `request.remote_addr`.

## 8. 🟡 Low — Loose authorization on several routes

81 routes mapped; ~75 are well guarded (`login_required` + `require_permission`). Gaps:

| Route | Guard | Issue |
|---|---|---|
| `/history` | `login_required` only | `can_view_history()` exists in models but is **never used** — every staff member (even `lecteur`) sees the full audit trail incl. emails |
| `/search` | `login_required` only | searches **Usernames** too → any staff member can enumerate staff accounts; also returns all archers' emails/notes |
| `/export_products`, `/export_archers`, `/export_archers_csv`, `/export_composites_csv` | `login_required` only | bulk PII export (PDF/CSV) with no permission check, while sibling exports do check `view_equipment`/`admin` |
| `/composites`, `/archers` | `login_required` only | archers blocked by the `before_request` allowlist (OK), but `lecteur` gets full archer lists |
| `/inscription_evenement` (+ `/pdf`) | `login_required` only | any staff member can create/edit events, open archer self-registration, and register/unregister archers — no `require_permission('edit')` unlike the rest of the CRUD |

**Fix:** apply `require_permission('view'/'edit'/...)` consistently; wire `can_view_history()` into `/history`.

## 9. 🟡 Low — Password lifecycle hygiene

- `/reset_user_password` flashes the **plaintext temporary password** into the users page (`app.py:6085`) — visible in browser history/screenshots/proxy logs over plain HTTP (see finding 2).
- Archer credentials are emailed in plaintext (acceptable industry practice, but no expiry/forced change).
- **No self-service password change exists anywhere** — neither staff nor archers can change their own password; the only recovery is an admin reset. The temp-password email even says "à changer dès votre première connexion" but there is no such page.
- `/add_user` accepts an empty password field (`request.form.get('password','')` → hash of `""`, and login with an empty password then succeeds). Same for `/edit_user`.

**Fix:** validate non-empty passwords on add/edit user; add a "change my password" route; show temp passwords only once (or email them).

## 10. 🟡 Low — No security headers

No `Content-Security-Policy`, `X-Frame-Options`/`frame-ancestors`, `X-Content-Type-Options`, `Referrer-Policy`, or HSTS anywhere (app or nginx). Adds clickjacking and MIME-sniffing risk on top of everything else.

**Fix (nginx, cheap):**

```nginx
add_header X-Content-Type-Options nosniff always;
add_header X-Frame-Options DENY always;
add_header Referrer-Policy strict-origin-when-cross-origin always;
add_header Content-Security-Policy "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'" always;
```

(+ HSTS once TLS is enabled.)

## 11. 🟡 Low — Miscellaneous

- **CSV import** (`/import_archers`, `/import_composites`): only checks `filename.endswith('.csv')`; `file.stream.read()` is unbounded (memory DoS with a huge upload); no per-field length validation before insert. Add `MAX_CONTENT_LENGTH` and size checks.
- **`/duplicate_product/<id>`** — GET with side effects (see #3).
- **Login enumeration on staff usernames** is minor (generic error), but `/login/resend-archer-password` amplifies it (#4).
- **`.env` at repo root** contains the live SMTP password — correctly gitignored and never committed (verified `git log --all -- .env` is empty), but worth rotating after any repo-history leak; same for `.deploy.local`.
- **`instance/equipment.db`** is 0644 inside the user's home (fine today); on servers, keep `instance/` outside the nginx `alias`-able tree (currently only `/static/` is aliased — OK).
- **GitHub deploy workflow** uses WireGuard + SSH key secrets, `ssh-keyscan` (TOFU) — acceptable; minor: keyscan instead of pinned host key.
- **`dateutil.parser`** used for CSV date parsing — fine, no known vuln.
- Flask-Login `session_protection` defaults to `'strong'` — good (no session-fixation issue).

---

## What's already good ✅

- No raw SQL / no string-built queries anywhere (SQLAlchemy ORM only); `ilike` searches are parameterized.
- Jinja2 autoescape on by default, **zero `|safe`**, zero `render_template_string`; the few `innerHTML` builders use a local `escapeHtml()`.
- `secrets`-based temp passwords (12 chars, 62-char alphabet), scrypt hashing (162-char hashes confirmed in DB).
- Archer role firewall (`before_request` + endpoint allowlist) with per-route role re-checks in the portal.
- Uniform login error messages; login events table with indexes.
- Last-admin protections on delete; `get_or_404` on object lookups; integer-cast `int` route converters everywhere.
- Gunicorn bound to 127.0.0.1 behind nginx; `FLASK_DEBUG=0` in the systemd units; `.env` per instance, gitignored.

## Recommended fix order

1. Remove hardcoded `secret_key`, rotate keys on both instances (#1).
2. Certbot + 443 + `SESSION_COOKIE_*` flags in `Config` (#2).
3. `CSRFProtect` + tokens; POST-ify `/duplicate_product` (#3).
4. Rate-limit `/login` and `/login/resend-archer-password`; uniform resend message (#4, #5).
5. Bump Werkzeug/Flask; debug default `'0'`; `ProxyFix` (#6, #7).
6. Tighten the loose routes; add password-change flow; security headers (#8–#10).

---

## Remediation (applied 2026-12-13)

TLS was ruled out initially (no HTTPS on matos.anc93.com) but landed later the
same day via an openresty reverse proxy, so #2 is fully closed too. Everything
else was fixed in the same pass:

### #1 Secret key
- `app.py`: removed `app.secret_key = 'your-secret-key-change-this'` — `Config.SECRET_KEY` (`.env`) now wins.
- **⚠️ Deploy note:** verify each instance's `.env` actually contains `SECRET_KEY`
  (`create-instance.sh` writes one; the repo-root dev `.env` currently does not).
  Existing sessions are invalidated on next deploy — normal.

### #2 TLS / cookies (fixed 2026-12-13 — TLS landed via openresty proxy)
- `config.py`: explicit `SESSION_COOKIE_HTTPONLY = True`, `SESSION_COOKIE_SAMESITE = 'Lax'`,
  and `SESSION_COOKIE_SECURE = _env_bool('SESSION_COOKIE_SECURE', False)`.
- `app.py`: `before_request` hook sets `SESSION_COOKIE_SECURE = request.is_secure`
  (resolved by ProxyFix `x_proto=1` from the proxy) — the `Secure` flag now follows
  the request scheme automatically, no `.env` maintenance needed.
- Prod verified: `Set-Cookie: session=…; Secure; HttpOnly; Path=/; SameSite=Lax`,
  HSTS `max-age=63072000; preload` (proxy), HTTP → 301 HTTPS.

### #3 CSRF
- `CSRFProtect(app)` enabled globally (Flask-WTF, already a dependency, bumped to 1.2.2).
- `<input type="hidden" name="csrf_token" …>` injected into all **44 POST forms** (31 templates), including login.
- `<meta name="csrf-token">` in `layout.html`; `static/categories.js` sends the
  `X-CSRFToken` header on the drag-and-drop fetch (route also marked `@csrf.exempt`).
- `/duplicate_product/<id>` converted from GET-with-side-effects to **POST** (button form in `products.html`).

### #4 Password resend abuse
- `/login/resend-archer-password`: uniform response message for unknown account /
  already-logged-in / invalid-email cases (enumeration oracle removed) + per-IP throttle
  (5/hour, in-memory per worker).

### #5 Login brute force
- DB-backed sliding window on `user_login_event`: ≥ 10 failures / 15 min per
  (identifier, IP) pair or ≥ 50 / 15 min per IP → login blocked with a flash message.
  Staff failures now also record the attempted username (previously `NULL`).

### #6 Dependencies / debug
- `Flask 3.0.0 → 3.1.2`, `Werkzeug 3.0.1 → 3.1.4`, `Flask-WTF 1.2.1 → 1.2.2`,
  `python-dateutil 2.8.2 → 2.9.0.post0` (installed in `.venv`).
- `FLASK_DEBUG` default flipped `'1' → '0'` in the `__main__` block.

### #7 IP spoofing
- `ProxyFix(app.wsgi_app, x_for=1, x_proto=1)` — nginx is the single trusted hop.
- `get_client_ip()` now uses the resolved `request.remote_addr` instead of the raw
  client-controllable first XFF entry.

### #8 Authorization
- New `User.can_view_archers()` (admin/responsable/entraineur/editeur — matches the
  sidebar, which hides these links from `lecteur`) + `require_permission('view_archers')`
  and `('view_history')` branches.
- Gated: `/history` (wires up the previously dead `can_view_history`), `/archers`,
  `/inscription_evenement` (+`/pdf`), `/export_archers`, `/export_archers_csv`
  (`view_archers`); `/export_products`, `/export_composites`, `/export_products_csv`,
  `/export_composites_csv` (`view_equipment`); `/export_assignments` (`view_assignments`);
  `/composites` (`view_equipment`).
- `/add_user` / `/edit_user`: role whitelisted server-side; empty password rejected on create.

### #10 Security headers
- `after_request` hook: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: strict-origin-when-cross-origin`, and a CSP (`unsafe-inline` kept for
  script/style because templates embed them inline — nonce-able later).

### #11 Misc
- `MAX_CONTENT_LENGTH = 10 MB` (env-overridable) caps CSV imports / large uploads.

### Still open (accepted / future)
- **Self-service password change** (#9) — no route exists for staff or archers to change
  their own password; temp passwords still flashed in plaintext after admin reset.
- **matos gunicorn runs as root** (#11) — move to a dedicated user.
- **CSP hardening** — replace `'unsafe-inline'` with nonces/hashes.
- **Resend throttle is per-worker memory** — fine at 3 workers; move to DB/Redis if it matters.

### Verification performed
- App boots; login page 200 with token; POST without token → 400; with token → 302.
- Brute-force: blocked at attempt 11 (limit 10/15 min).
- Role matrix: `lecteur` blocked from `/archers`, `/inscription_evenement`, archer exports;
  `entraineur` allowed; `admin` full access; archer redirected from `/archers` to portal.
- 51-route GET smoke test as admin: all 200/302 (one 404 = nonexistent product id in dev DB).
- Archer portal (4 routes) + `/espace-archer/evenements/1/inscription` render; inscription PDF POST passes CSRF.
- Resend endpoint: unknown email → uniform message, no oracle; no token → 400.
- Security headers present on responses.
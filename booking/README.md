# FrameAI booking collector

Python 3.10+ standard library; SQLite on the local Linux disk. This is a manual
service booking request, with no payment, account, password or web administration.
Only `127.0.0.1:18761` is bound. Nginx supplies TLS and traffic limits; do not
expose the Python listener through a public port or tunnel. No deployment has
been performed by adding these examples.

## Public contract

`POST /api/bookings`, `Origin: https://ai.thelinkfx.com`,
`Content-Type: application/json` (optional `; charset=utf-8`). Body at most 1024
bytes, exactly these fields:

```json
{"service":"install","email":"person@example.com","requestId":"76c858ac-a4fb-4a0b-905a-a5943074d714","consent":true}
```

`service` is `install` (FrameAI 安装指导, **29 CNY**) or `setup`
(FrameAI 配置指导, **59 CNY**). Prices are selected by the server. Email is
validated conservatively as an ASCII address (254 characters maximum); it is
stored exactly as submitted, never verified or automatically contacted. No
details, password, notes, unknown or duplicate keys are accepted. `requestId`
is a UUID v4 generated once by the client and retained for retries.

Created: HTTP 201 `{"orderId":"<uuid>","price":29,"status":"pending"}`.
An identical request ID and payload returns HTTP 200 with the original receipt,
even after an admin changes status. Reusing the ID with a different email or
service gives 409. Validation errors give 400, missing/wrong Origin 403,
oversize body 413, unsupported content type 415, database unavailable 503.
Errors contain only a stable `error` code. Nginx limits may also return 429 or
an HTML error: clients must handle non-JSON responses. Consent must be literal
`true`. Origin is a browser request check, not authentication or spam prevention.
There is no CORS/preflight support and no public status lookup. The only read
route is loopback `GET /healthz` → `{"ok":true}`; Nginx keeps it private.

## Linux installation example

Review the existing site configuration before installing. From a staged copy of
this directory on the server, run these commands as an authorized SSH admin;
they assume a new service user and Python 3.10+ at `/usr/bin/python3`:

```sh
sudo useradd --system --user-group --home-dir /var/lib/frameai-booking --no-create-home --shell /usr/sbin/nologin frameai-booking
sudo install -d -o root -g root -m 0755 /opt/frameai-booking
sudo install -o root -g root -m 0644 booking.py /opt/frameai-booking/booking.py
sudo install -d -o frameai-booking -g frameai-booking -m 0700 /var/lib/frameai-booking
sudo install -o root -g root -m 0644 frameai-booking.service frameai-booking-prune.service frameai-booking-prune.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now frameai-booking.service frameai-booking-prune.timer
curl --fail http://127.0.0.1:18761/healthz
sudo systemctl status frameai-booking.service frameai-booking-prune.timer --no-pager
```

Default `FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3` is set explicitly in
both service units. The database is mode 0600 in a mode 0700 directory; SQLite
journals inherit umask 0077. Do not set the database to a shared directory: the
application enforces mode 0700 on its direct parent. Code is root-owned and the
service user cannot edit it. Schema is created automatically; no existing data
migration is needed. Keep SQLite files off NFS/network shares.

Merge `nginx.example.conf` into the existing Nginx configuration: zone directives
belong in `http {}`, locations in the existing HTTPS server for
`ai.thelinkfx.com` (current site is `zz-frameai-site.conf`). This example is
**not** a complete file to install as a vhost. Preserve the site's existing TLS,
static/download routes and neighboring hosts. Then `sudo nginx -t` and
`sudo systemctl reload nginx`. Check existing static/download routes and other
hosts, HTTPS rejection without Origin, and one approved synthetic booking only
when live testing is authorized. Never test using a customer's email.

## Admin over SSH only

Run on the server as root via sudo, or as the dedicated service user. No web
endpoint can list, show or update orders. Output includes customer emails and
must stay in the authorized SSH terminal; do not paste into tickets, CI logs,
public commits or deployment logs. No emails are sent automatically.

```sh
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py list --limit 50
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py show ORDER_UUID
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py update ORDER_UUID confirmed
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py update ORDER_UUID done
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py update ORDER_UUID cancelled
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py prune
sudo systemctl list-timers frameai-booking-prune.timer
```

Admin updates select `confirmed`, `done` or `cancelled`, including correcting a
prior status. This records no payment and sends no confirmation. `created_at`
and `updated_at` are Unix UTC seconds; records store service code, server price,
email, consent, request/order IDs and status only.

The persistent daily timer deletes **all** orders aged 30 days from creation,
including active orders. Daily scheduling means deletion can occur up to about
31 days after creation. Idempotency ends after deletion. SQLite secure-delete
is enabled; backups, filesystem snapshots and physical storage can retain older
copies. Do not enable automatic database backups without an equivalent expiry
policy; keep customer exports under the same retention. No body/header/PII
access logging is enabled by this service or the booking Nginx example. Avoid
upstream request tracing, packet captures or external analytics on this route.

## Isolated checks and rollback

```sh
python -m unittest discover -s booking -p 'test_*.py' -v
```

Tests use synthetic `example.com` addresses, a temporary database and loopback
with an ephemeral port. They never use the configured production database.
Linux/systemd/Nginx hardening must additionally be verified on the deployment
host. To disable intake, remove only the booking proxy location, return 503 for
`/api/bookings`, validate/reload Nginx, and stop/disable `frameai-booking.service`.
Keep the prune timer active while retained data exists. Preserve the database
and previous code for a reviewed rollback; never remove customer data as part
of a code rollback.

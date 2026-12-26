# FrameAI booking collector

Python 3.10+ standard library; SQLite on the local Linux disk. This collects contact-only membership quote/order requests and installation/configuration
guidance requests for manual offline confirmation. It accepts no third-party account
access, secrets, birth dates, transaction details, payments, delivery data, sessions,
CDKs or external fulfilment instructions. There is no web administration.
Only `127.0.0.1:18761` is bound. Nginx supplies TLS and traffic limits; do not
expose the Python listener through a public port or tunnel. No deployment has
been performed by adding these examples.

The same endpoint records a fixed-price order or a quote request. A successful receipt remains unpaid. See [the isolated checkout smoke tests](SANDBOX.md) for simulated payment and fulfilment coverage. No sandbox routes are registered on the production server.

## Public contract

`GET /api/catalog` is public and returns only server-controlled whole-CNY prices:
`{"items":[{"id":"chatgpt-plus","price":null}, ...]}`. It is uncached (`no-store`),
requires no Origin or authentication, and never exposes orders, contacts or status.
A null price means an inquiry requiring an admin quote. Integer prices are inclusive
1–100000 CNY; decimals and booleans are rejected. The immutable order of IDs is:

```
chatgpt-plus, chatgpt-pro-100, chatgpt-pro-200, chatgpt-pro-500, chatgpt-go,
claude-pro, claude-max, claude-ultra, google-plus, google-pro,
google-ultra-5x, google-ultra-20x, codex-credits, install, setup
```

For a fresh database, new membership items initially have null prices. Existing guidance defaults remain
`install` 29 CNY and `setup` 59 CNY for compatibility; admins can change any item to
an integer or `ask`. These are FrameAI request catalog labels, not proof of a vendor
subscription, reseller authorization or an automated purchasing connection.

`POST /api/bookings`, `Origin: https://ai.thelinkfx.com`,
`Content-Type: application/json` (optional `; charset=utf-8`). Body at most 1024
bytes, exactly these five fields for membership requests:

```json
{"service":"chatgpt-plus","email":"person@example.com","requestId":"76c858ac-a4fb-4a0b-905a-a5943074d714","consent":true,"expectedPrice":null}
```

`expectedPrice` must exactly match the fetched catalog price, including null.
A new request with a stale price returns 409 `{"error":"price_changed"}` without
creating an order. Refresh the catalog and obtain user confirmation before
submitting the new price. Legacy `install`/`setup` requests may omit
`expectedPrice`; their original four-field API remains supported, with current
server pricing. When present it is checked for guidance requests too.

Email is validated conservatively as an ASCII address (254 characters maximum),
stored exactly as submitted, never verified or automatically contacted. No extra,
unknown or duplicate keys are accepted. `requestId` is a UUID v4 generated once
by the client and retained for retries. Consent must be literal `true`.

Created: HTTP 201 `{"orderId":"<uuid>","price":null,"status":"pending"}`
(or the selected integer price). A repeated request ID with the same email and
service returns HTTP 200 with the **original** receipt price and `pending`
status, even after catalog changes, quotes or status changes. A valid changed
`expectedPrice` does not alter that replay. Reusing an ID with another email or
service gives 409 `request_conflict`. Validation errors give 400, missing/wrong
Origin 403, oversize body 413, unsupported content type 415, database unavailable
503. Errors contain only a stable `error` code. Nginx limits may return 429 or an
HTML error; clients must handle non-JSON responses. Origin is a browser request
check, not authentication or spam prevention. No CORS/preflight or public order
lookup exists. Loopback `GET /healthz` → `{"ok":true}` stays private in Nginx.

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
service user cannot edit it. Schema creation and the v2 migration run automatically at startup; review the
migration and rollback section before upgrading a database with retained orders. Keep SQLite files off NFS/network shares.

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
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py prices
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py price chatgpt-plus 99
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py price chatgpt-plus ask
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py quote ORDER_UUID 99
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py list --limit 50
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py show ORDER_UUID
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py update ORDER_UUID confirmed
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py update ORDER_UUID done
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py update ORDER_UUID cancelled
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 /opt/frameai-booking/booking.py prune
sudo systemctl list-timers frameai-booking-prune.timer
```

`prices` returns the same ordered catalog as the public endpoint. `price SERVICE
INTEGER|ask` changes future orders only. `quote ORDER_UUID INTEGER` sets the current
price only for a pending inquiry without an existing quote; it rejects missing,
already quoted, fixed-price and non-pending orders. Quoting does not confirm an
order, send email, change the catalog or overwrite the original receipt. Confirm
offline with the user separately before recording status. All commands except
`serve`, including pricing commands, retain the Linux root/service-user gate.

Admin updates select `confirmed`, `done` or `cancelled`, including correcting a
prior status. This records no payment and sends no confirmation. `created_at`
and `updated_at` are Unix UTC seconds; records store service code, server price,
email, consent, request/order IDs and status, plus an immutable original
`receipt_price` (null for inquiries). No additional contact data is collected.

The persistent daily timer deletes **all** orders aged 30 days from creation,
including active orders. Daily scheduling means deletion can occur up to about
31 days after creation. Idempotency ends after deletion. SQLite secure-delete
is enabled; backups, filesystem snapshots and physical storage can retain older
copies. Do not enable automatic database backups without an equivalent expiry
policy; keep customer exports under the same retention. No body/header/PII
access logging is enabled by this service or the booking Nginx example. Avoid
upstream request tracing, packet captures or external analytics on this route.

## Database migration and rollback

Schema v2 uses SQLite `PRAGMA user_version=2`. Startup takes `BEGIN IMMEDIATE`,
creates the expanded checked orders table, copies all original rows/statuses/
timestamps and original prices into `receipt_price`, swaps the table, creates
the price catalog and marks the version in one transaction. Errors roll back
all schema/data changes. Concurrent startups serialize on SQLite's write lock
(5-second timeout); a timed-out process fails closed and can be retried. Repeated
startup preserves administrator prices and orders. Unsupported future versions
are rejected. Catalog edits and order creation serialize as SQLite writes;
price checking and insertion occur in the same transaction.

Before an authorized upgrade, pause intake and stop the service and prune timer,
then make a consistent SQLite backup using SQLite's backup API or `.backup`
while no writers run. Keep it outside source/site/download directories, mode
0600 in a 0700 directory, with the same retention expiry as the source records.
Record a backup checksum privately. Stage the new code, run the synthetic tests,
start the service, check private health and public catalog, then reopen intake
and re-enable the prune timer. Do not use customer orders as tests.

Do not run the old binary against v2: it cannot create membership/null-price
orders and its positional INSERT is incompatible with the new column. The safe
code rollback keeps the v2 database and uses this v2-capable service with the
previous static frontend if needed. Reverting to a pre-upgrade database is only
safe before reopening intake or if no writes occurred afterward; otherwise it
would lose orders, quotes, price changes or status updates. Preserve the current
database and arrange a reviewed compatibility repair instead. There is no
automatic downgrade and no order deletion as part of rollback.

## Isolated checks and intake shutdown

```sh
python -m unittest discover -s booking -p 'test_*.py' -v
```

Tests use synthetic `example.com` addresses, a temporary database and loopback
with an ephemeral port. They never use the configured production database.
Linux/systemd/Nginx hardening must additionally be verified on the deployment
host. To disable intake, return 503 for `/api/bookings` and optionally disable only the catalog proxy, validate/reload Nginx, and stop/disable `frameai-booking.service`.
Keep the prune timer active while retained data exists. Preserve the database
and previous code for a reviewed rollback; never remove customer data as part
of a code rollback.

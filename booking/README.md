# FrameAI orders · v12

For an authenticated account without a saved contact address, the purchase endpoint accepts `contactEmail` with the usual order consent. The initial address and order commit together. Checkout cannot overwrite an existing address. Replaying the original request with the same address and request ID returns the original receipt. Login, ownership and legacy lookup rules are unchanged.

Python 3.10+ with local SQLite, bound to 127.0.0.1:18761 behind Nginx. Customers can submit an order, look up its progress, request support or report a payment. Manual payment remains the default. Either the optional [Alipay adapter](ALIPAY.md) or [ZPAY adapter](ZPAY.md) creates an order-specific QR, verifies settlement and reports work to staff. There is no provider sign-in, automatic email or third-party fulfilment. Keep the database, contacts, order links, receipts and credentials out of source and logs.

## Website accounts and workbench

The v12 recharge desk only lists gateway-confirmed memberships with a completed handoff. Claiming an order checks its stage and requires any associated payment intent to be paid. Unresolved payments and legacy manual orders stay in Orders and Support. A verified membership can be claimed with `confirmed` after customer submission or automatic handoff. Only the assigned operator can advance that order. The operator checks eligibility and locks the target with `prepare`, `verified=true` and `channel=manual` or `partner`. The assigned operator performs the external work. The staff queue's `execution` object includes revision, state, channel, receipt, reason and last update.

Newly prepared website memberships with a paid handoff have a separate `redemption` state. Use the current execution revision for every staff action on `/api/portal/manage`. Refresh after each change. Stale requests fail without overwriting later corrections.

1. Initiate the provider's customer-operated flow once outside FrameAI. Use `reserve` with the public `supplyRef` of the source transaction. When no public number exists until redemption, explicitly send `supplyRef=null` and `verified=true`. Never enter an activation secret. This changes the phase from `reserve` to `reserved`.
2. Manually send the customer instructions through the provider and contact the buyer, then record `sent`. FrameAI sends no provider request or email. If the issuer has no customer-operated route or traceable record, put the order on hold.
3. After acting on the provider site, the authenticated order owner posts `orderId`, `action=redeem_report`, `reference` and the current `redemption.revision` to `/api/portal/status`. The report is an unverified lookup hint. Corrections are accepted during `reported` until verification. Active staff see a refresh notification. Only the assigned operator can see full channel references while processing. Customer status includes a masked hint.
4. Look up the original source and the resulting business reference independently. Verify account, plan, acceptance and their relationship, then send `submitted` with a matching `receipt` and `verified=true`. The phase becomes `verified`. Customer input cannot reserve a unique receipt or confirm delivery. Source IDs and accepted receipts are unique in their respective retained records. Old locked work without a redemption row keeps the previous staff-only receipt path.
5. Pause with `hold` and `reason` of `unknown`, `balance`, `rejected`, `account` or `region`. Resolve the original transaction before using `resume` for interrupted handoffs, or revalidate a recorded acceptance with `submitted`. An administrator can use `takeover` with `expectedOperator` (null if unassigned) and the current revision. Do not create a second charge.

For legacy manual orders, the authenticated order owner can choose `target_same` or `target_contact` on `/api/portal/status` before any recorded channel operation. The first choice is final and exact repeats are harmless. Only the selection is recorded. Choosing contact raises the support flag. This is a statement of intent and gives staff no access to customer accounts.

For a settled automatic membership order bound to a website owner, the status response includes `handoffRequired`, `handoffEditable` and `deliveryState`. On the original order page, the customer confirms the target account, current subscription and the order specifications. POST to `/api/portal/status` with exactly `orderId`, `action: "handoff"`, `targetEmail` (the literal `same` for the order email or an email address), `subscription` (`inactive`, `active`, `unknown`), `confirmed: true` and integer `revision` (zero initially, then the current handoff revision). The plan, purpose and region come only from the paid order. The customer can correct the details until the operator locks the job. A changed handoff invalidates a pending operator check. Only the assigned processing operator sees the full target email in the staff response. Customer summaries and other staff see a masked target. The original contact email is still a separate contact field.

A claim may precede a customer submission. Preparation requires a handoff and a staff eligibility check. The ChatGPT partner path is unavailable for an active or unknown subscription. For orders with a handoff, `done` requires an existing acceptance reference, the current execution revision and `verified: true` after independent confirmation of the benefit. Receipt entry alone cannot complete an order. Never collect account login material. Customer confirmation and the operator's check do not create a provider authorization.

Only the staff queue includes `operator` and `workState` for processing and completed orders. Neither internal notes nor operator identity are sent to the customer. A channel submission or exception keeps the customer order in processing. Channel actions do not purchase, sign in, forward customer information or call an external API.

Serve the new storefront and `/admin` on the same HTTPS origin. Use the exact proxy rules in nginx.example.conf, including rate limits per client, and retain Origin and Cookie headers. Every portal request is POST with an application/json body, under `/api/portal/`. The session cookie is secure, host-only and HTTP-only. A session lasts 12 hours. Usernames are 4–32 ASCII letters, digits, hyphens or underscores. Use a unique password of 10–96 characters. No password or identity recovery by unverified email.

- `session`, `login`, `register`, `logout` expose the current user and public business contacts. Registration is customer-only unless a valid one-use invite is supplied. A system operator runs `sudo python3 -I /opt/frameai-booking/booking.py invite admin` in a private terminal. Never log, publish or send an invite link in a URL. Use it within one hour on the workbench registration tab. Administrators can issue staff invites there. Root can revoke access with `disable USERNAME`, invalidating all sessions.
- `purchase`, `orders`, `status` scope orders to the session owner. Legacy orders remain anonymous and cannot be linked by reusing an email address. The anonymous APIs below cannot access account orders. Unknown prices require a one-time quote. `consult` creates one pending presale request per account, independent of any payment.
- Staff or administrators use `queue`, `manage` and `resolve`. Only administrators can use `offer`, `price`, `contact` or `invite`. A global public business contact is used unless a per-order override exists. Merchant payment links remain order-specific. Manual orders require merchant verification. Automatic orders are verified server-side and support staff-triggered queries, never a manual override.
- Accounts are retained separately. Orders, consultations and operation records are pruned after 30 days. The active queue includes open work and up to 1,000 completed records. Test account isolation and both interfaces with `node website/portal.integration.cjs` before deployment.

## Membership checkout

The website requests the catalog with `X-FrameAI-Offers: 1`. Eligible membership entries include estimated processing minutes and a list of explicitly priced regions. Only the admin workbench with a verified administrator session and `X-FrameAI-Admin: 1` sees the internal fee allocation. Responses are not cached. Only the five ChatGPT subscriptions support regional prices. Claude and Google AI always expose an empty regions array and reject new named selections. Historic order rows and identical request replays retain the selected terms. Older clients retain their original catalog. The default price and each regional price are independent whole-CNY totals. A blank default is an inquiry. The fee must be below every active total. Administrators replace the region list with `POST /api/portal/offer` and fields service, fee, minutes, regions (array of region and price). To disable a region, omit its row. Use the separate price route for the default total.

New priced website membership requests include region, purpose, minutes and `autoSubmit: true` in the selection. The server resolves the included fee in the order transaction. Earlier requests with an explicit fee must still match. Customer checkout and payment modes identify the payment method, while gateway bindings remain on the server. Once any ChatGPT region has a price, a new priced website purchase requires an explicit enabled region even on legacy selection payloads. Anonymous desktop orders retain their separate manual checkout at the default price. Without regional prices the website uses the default or requests a quote. A write transaction checks the current terms and saves the selection and inclusive total. Stale selections require review.

Verified settlement atomically issues the internal code and records submission once for new automatic handoffs. Neither the buyer nor the operator sees this code. Payment and manual delivery remain separate events. Only staff can start work and confirm actual completion. Estimates are internal and never advance a stage. No third-party passwords or SMS codes are accepted.

Without the flag, an existing selection still needs its original owner to submit the code with `POST /api/portal/claim` using orderId and cdk. A code alone cannot identify a user or prove payment. Replays preserve the original submission. Orders without a selection retain their previous workflow.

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
check, not authentication or spam prevention. No CORS or public order list. The loopback health check remains private.

## Legacy and desktop customer progress

`POST /api/order-status` requires the same Origin, JSON and size controls as order creation. The only fields are `orderId` (UUIDv4), `email` (the original address) and `action` (`read`, `support`, `reported`). The order number and email permit limited access to one order. This does not establish ownership of the email address. Do not put them in URLs or telemetry. Expired, missing and nonmatching orders return 404. A conflict returns 409. The response contains only orderId, service, price, stage, paymentUrl, contact and supportRequested. The last two actions record a support request or a claim to be reviewed. Neither verifies payments.

Only awaiting_payment returns a merchant URL. The app renders the QR code locally and opens the link only on a user click. The order panel polls visible outstanding orders every 45 seconds. Verify the merchant and amount separately in Alipay. The link format alone is not evidence of the merchant, amount, settlement or delivery.

## Linux installation example

Review the existing site configuration before installing. From a staged copy of
this directory on the server, run these commands as an authorized SSH admin;
they assume a new service user and Python 3.10+ at `/usr/bin/python3`:

```sh
sudo useradd --system --user-group --home-dir /var/lib/frameai-booking --no-create-home --shell /usr/sbin/nologin frameai-booking
sudo install -d -o root -g root -m 0755 /opt/frameai-booking
sudo install -o root -g root -m 0644 booking.py alipay_gateway.py zpay_gateway.py /opt/frameai-booking/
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
service user cannot edit it. Schema creation and the v12 migration run automatically at startup. Review the
migration and rollback section before upgrading a database with retained orders. Keep SQLite files off NFS/network shares.

Merge `nginx.example.conf` into the existing Nginx configuration: zone directives
belong in `http {}`, locations in the existing HTTPS server for
`ai.thelinkfx.com` (current site is `zz-frameai-site.conf`). This example is
**not** a complete file to install as a vhost. Preserve the site's existing TLS,
static/download routes and neighboring hosts. Then `sudo nginx -t` and
`sudo systemctl reload nginx`. Check existing static/download routes and other
hosts, HTTPS rejection without Origin, and one approved synthetic booking only
when live testing is authorized. Never test using a customer's email.

## Administrative workflow over SSH

Run the installed CLI as root or the dedicated service user. Mask contacts in staff lists. Restrict the private wrapper to administrators and avoid persisting sensitive terminal output. Example command prefix on Linux:

```sh
sudo -u frameai-booking env FRAMEAI_DB=/var/lib/frameai-booking/orders.sqlite3 /usr/bin/python3 -I /opt/frameai-booking/booking.py queue --limit 50
```

| Arguments after booking.py | Effect |
| --- | --- |
| `prices`, `price SERVICE AMOUNT` | Read or set future whole CNY prices, or use ask. |
| `quote ID AMOUNT` | Assign a price once to a pending inquiry. |
| `list --limit N`, `queue --limit N`, `show ID` | Inspect recent orders, prioritized work or one receipt. |
| `contact ID wechat VALUE`, `contact ID email VALUE` | Set a customer-facing business contact for this order and clear its support request. |
| `paylink ID AMOUNT URL` | Attach one verified order-specific merchant link. Use only an approved HTTPS qr.alipay.com link with one 6–160 character alphanumeric, underscore or hyphen path segment. Verify the payee and order amount before submitting. Links are immutable and cannot be shared between retained orders. |
| `paid ID AMOUNT` | Only after matching actual merchant settlement and order amount. Transitions awaiting_payment or reported to paid. The same manual verification is available for legacy_confirmed without issuing a new link. |
| `reopen ID AMOUNT` | After checking that no funds arrived and no settlement is pending, correct a mistaken report using its original link. Never reopen a paid order. |
| `update ID confirmed`, `update ID done` | Ordinary services only. For memberships use the authenticated operator desk for assignment and delivery. |
| `update ID cancelled` | Only for pending orders without a payment link. This does not void an external transaction or process a refund. |

A merchant must handle expired links, disputes, transaction closure and refunds through its own business processes. Do not use these flags to infer settlement. Keep required accounting records separately. The daily prune timer removes orders at 30 days from creation, including linked progress, irrespective of stage. Do not rely on this database as a long-term payment ledger.

## Migration and rollback

Stop writers and the prune timer. Back up SQLite consistently outside the site in a 0700 directory with 0600 files. Preserve the same retention boundary. Upgrade the CLI and service together. Run the synthetic tests and check the restricted Nginx POST route and rate limits. The migration uses a write transaction and sets user_version=7. Pre-v2 databases first migrate to the ten-column order layout. Existing order values and catalog prices are preserved. The progress table has a cascading foreign key to orders. Older confirmed and done rows become legacy_confirmed or legacy_done without assuming payment. Verify both directions of the original order and price comparisons, foreign keys, health and the prune timer.

Upgrading v3 to v4 adds account, session, invitation, ownership, consultation, audit and global contact tables within a write transaction. No old order is assigned to a new user. Check all existing orders, catalog rows and order_progress rows in both directions before reopening intake. Test anonymous desktop compatibility and the separate authenticated routes.

A pre-upgrade backup may only be restored before intake resumes and when no newer writes would be lost. Once v7 accepts orders, keep a compatible backend and a frontend that supports both automatic handoff and legacy claims. Do not downgrade the live database.

### v6 to v7

Pause intake and the cleanup timer, take a consistent backup and apply the additive transaction. The new `fulfillments.auto_submit` column defaults to zero for every previous row. Compare all pre-existing columns in both directions, run integrity and foreign-key checks, and confirm no old code or submission changed. Configure regional totals separately via the workbench. Review the enabled choices and confirm that existing default totals, payment configuration and timer are unchanged. No new proxy routes are needed.

### v5 to v6

Migrate in a write transaction. Keep existing intent bindings, mark old intents as Alipay and preserve all previous columns. Create membership_offers, regional_prices and fulfillments. Default to zero included fee, 30 estimated minutes and no extra regions on a fresh installation. Configure fees separately from the catalog. Verify no new intents, claims or codes are backfilled. Publish both offer and claim routes and the [ZPAY](ZPAY.md) callback. Both provider settings must be absent for manual mode.

### v4 to v5

Keep the existing v4 tables and data, add payment_intents with one row per automatic order. No intents are created during migration. Compare every historical table in both directions and verify integrity before restoring traffic. Install alipay_gateway.py next to booking.py. Make sure the dedicated POST location for /api/alipay/notify is installed. Without its configuration the Alipay callback is disabled. See [payment configuration and offline tests](ALIPAY.md).

## Isolated checks

From the complete project root, run `python -m unittest discover -s booking -p "test_*.py"` under the appropriate test identity and `node website/checkout.integration.cjs`. The latter exercises fifteen product flows with a temporary database, loopback HTTP and intercepted payment navigation. [Sandbox notes](SANDBOX.md) cover the separate synthetic balances. No test confirms actual payment or fulfilment.


### v10 or v11 to v12 · manual provider handoff

Pause order writes and pruning, take a private consistent SQLite backup and stage matching code and assets. Upgrade as the service user. Starting from v10 adds `order_handoff` and `order_redemption`. Starting from v11 adds only the latter. Both cascade with order deletion. No inferred authorization or synthetic records are backfilled. Verify version 12, 20 application tables, foreign keys, integrity and retained indexes and triggers. Compare all original tables (18 or 19) in both directions against the backup. Check legacy and new workflows in isolation. Reopen only with the matching service and website. Once intake resumes, keep v12 and fix forward.

The loopback test `node website/zpay.integration.cjs` from the repository root uses a synthetic payment service and a separate test-only channel. The latter requires independent simulated approval, matches order, plan, purpose and region, and simulates insufficient funds and lost acknowledgement. Only the explicit fixture grant makes benefits active. Neither the fixture nor the test is a deployable provider adapter.

### v9 to v10 · operator desk (historical)

Stop writes and the pruning timer. Back up the SQLite database outside the website in a private directory and check integrity. Stage matching admin assets and service code. Run the new store constructor as the service user before restoring intake. In one transaction it adds `order_execution` with a cascading order key and a case-insensitive unique reference. Existing in-flight memberships keep their known submission or hold state. Those with unknown external activity move to reconciliation. Completed orders stay completed. No receipt or channel is invented.

Verify version 10, all 18 tables, integrity and foreign keys. Compare the original 17 tables in both directions against the backup, check old indexes and triggers, then switch the website and restart the service and timer. Recheck both catalogs, health and protected routes. Refresh all open workbenches. Only restore the snapshot together with the old code while writes are still stopped. After reopening, keep a v10-compatible service and fix forward. Do not replace the live database with an older backup.

### v8 to v9 · registration guidance

Stop the service and pruning timer, take a consistent SQLite backup and keep writes paused. Install the matching booking service and gateways. Construct the store once as the service user before reopening intake. The migration expands the service checks on orders and catalog in one transaction and adds one registration-help row, initially CNY 10. It preserves existing prices, customers, orders, fulfillment, audit records and cost snapshots. Verify all 17 previous tables against the backup in both directions excluding only the new catalog entry. Check indexes, triggers, SQLite integrity and foreign keys.

Verify that GET /api/catalog returns the 15 desktop items and the same request with X-FrameAI-Offers set to 1 returns 16 website items. Confirm the checkout mode, then switch the storefront and restart pruning. Only restore the pre-migration backup before reopening writes. Once writes resume, keep a v9-compatible service and UI to avoid losing orders.

The guidance SKU has an adjustable price and can use gateway checkout. It has no membership fields, regional fee, redemption code or third-party credentials. A paid order enters the staff queue for manual instruction. See [ZPAY](ZPAY.md) for the isolated checkout test and production configuration.

### v7 to v8 · private pricing

Pause intake and pruning, back up the database and apply the v8 migration. It adds private settings, per-service purchase costs and commissions, and per-order snapshots. Verify the old rows and foreign keys before resuming intake. Keep a compatible v8 service once intake reopens. Only the exact `/api/portal/price` endpoint permits JSON up to 8192 bytes. Update the reverse proxy with the corresponding location in `nginx.example.conf`.

Administrators POST `{"action":"pricing"}` to that endpoint and submit the returned revision, settings and complete set of rows with `action` set to `savePricing`. A conflict returns HTTP 409 and requires reloading. The legacy price and offer forms also accept a revision. Each enabled regional price has one row. Other priced services have one default row. Disabled regions are excluded. Existing default desktop prices remain separate where regional pricing is active.

Rates are percentage points. The exchange rate is CNY per USD. Costs and commissions are rounded together once to cents, then subtracted from the inclusive total. The customer-facing service fee is already part of that total. Inputs default to unknown exchange rate and purchase costs, with zero allowances. Configure them in the administrator workbench. Do not commit real values or publish private calculation outputs. Only the administrator queue can include an estimated contribution. Orders without complete inputs at creation have no snapshot. Deleting an order deletes its snapshot.

# Optional ZPAY Alipay checkout

The default remains manual payment. This adapter is server-only, optional, and requires explicit production enablement. It has no documented provider sandbox. Offline fixtures are not proof of merchant activation, website/category eligibility, live QR compatibility, settlement, or successful payment. Do not enable real payment until an authorized merchant has confirmed these conditions; this work did not register an account, pay an activation fee, configure credentials, or contact payment gateways.

## API evidence

The [public ZPAY documentation](https://z-pay.cn/doc.html) specifies `POST https://zpayz.cn/mapi.php` using multipart form data, Alipay type `alipay`, client IP, MD5 signatures, and GET notifications. The order query is `GET https://zpayz.cn/api.php` with `act=order`, merchant ID, secret key and merchant order number. Its response is not documented as signed: the adapter authenticates the connection with TLS and compares the signed notification against the independently queried merchant, order, trade, amount and paid status. Provider errors cannot credit an order.

The primary documentation's mapi field table explicitly lists optional `cid` (channel ID; verified at line 67). FrameAI accepts one channel ID as a string of 1–20 ASCII decimal digits and includes it in the signed multipart request when configured. FrameAI uses the server-side mapi QR flow; it does not implement the hosted `submit.php` browser redirect flow. Shared provider field semantics do not share configuration: FrameAI keeps its own merchant credentials, enablement, config file, callback and order records.

## Server installation

Leave FRAMEAI_ZPAY_CONFIG and FRAMEAI_ALIPAY_CONFIG unset for manual checkout. For an approved deployment, install zpay_gateway.py and alipay_gateway.py alongside booking.py and set FRAMEAI_ZPAY_CONFIG only to an absolute, service-readable local file path. Dual configuration fails at startup. Review [published pricing](https://api.z-pay.cn/fee.html) against the actual signed agreement. The workbench calculation is illustrative and does not configure or recover provider fees.

Use nginx.example.conf for the dedicated callback and overwrite X-FrameAI-Client-IP with the real client address at the trusted Internet-facing proxy. Bind the application to loopback. Do not forward arbitrary client-supplied addresses or log notification query strings. Price-at-order website purchases require a buyer IP in this mode. Quotes created later by staff stay manual. Customer IP is passed to the gateway in memory only. Verify network topology and actual QR destinations before any real transaction. A hidden expired code is not a cancellation at the provider. Keep the same payment provider and merchant active until outstanding transactions have been reconciled. Switching configuration does not migrate or cancel pending transactions.

For verification use `node website/zpay.integration.cjs` from the project root. It runs an ephemeral local server, generates synthetic signing material, blocks outbound gateway connections and drives both the user interface and the workbench in memory. Do not deploy isolated_zpay.py or any test module.

## Configuration and contract

Keep configuration outside the repository and website. Use an owner-only 0400/0600 service file; on Windows restrict its ACL to the service identity and administrators. `from_file` rejects symlinks, duplicate JSON fields, oversized files, and group/world permissions on POSIX. No real configuration example belongs in source or chat.

| Field | Required value |
| --- | --- |
| environment | `production` |
| enable_production | Boolean `true`; explicit production authorization required |
| pid | Actual ZPAY merchant ID, 1–64 alphanumeric characters |
| key | Merchant API secret, 16–128 alphanumeric characters |
| cid | Optional channel ID string, 1–20 ASCII decimal digits; one ID only |

`ZpayGateway(config, *, transport=None)` and `.from_file(path, *, transport=None)` bind `mode='zpay'`, `app_id=seller_id=pid` and a fixed creation gateway. Other configuration fields, custom origins and custom callbacks are rejected. The fixed notification URL is `https://ai.thelinkfx.com/api/zpay/notify` (GET query bytes).

Existing four-field configurations remain valid and omit `cid` from requests. A supplied `cid` must be a string, including for numeric-looking IDs; empty values, numbers, lists and comma-separated IDs fail configuration validation. This does not select or enable any channel in production by itself.

`precreate(out_trade_no, amount_fen, subject, client_ip)` requires exactly 32 decimal digits with a nonzero first digit, integer fen, a concrete product name up to 100 characters and a validated IP address. It returns only an HTTPS `qr.alipay.com` QR token or `zpayz.cn/pay/` link in the strict allowlist. Image links, redirects and arbitrary payment hosts are rejected.

`query(order)` and `parse_notify(raw_query_bytes)` return `None` for unpaid/refund states or `{out_trade_no, trade_no, amount_fen}` for accepted payments. Invalid signatures, duplicate fields, identity mismatches and query disagreement fail closed. Booking must additionally compare this result with its persisted order snapshot and process it idempotently; adapter success does not deliver a product.

Creation and query responses require `code` to be exactly integer `1` or string `"1"`. Query `status` accepts only integers `0`/`1` or strings `"0"`/`"1"`; booleans, floats and other spellings are rejected. A query response may be an object or one JSON string containing that object. Only queries unwrap a single string layer; nested wrappers and string-wrapped creation responses fail. Duplicate JSON fields are rejected at every parsed level, including nested objects and the unwrapped query object. Merchant, order, channel/type, amount, trade, refund and QR URL checks continue to apply.

The injected mock contract is `transport(url, body, *, timeout, max_bytes) -> bytes`. A multipart bytes body denotes creation; `None` denotes the GET query. Query URLs contain secrets: never log request URLs, traces, transport arguments or response bodies. Production transport uses verified TLS, no proxies/redirects, 4-second total response deadline and 64-KiB response limit; network errors are sanitized. The notification handler should return only the required acknowledgement after durable processing.

## Offline verification

From the repository root: `python -m unittest discover -s booking -p test_zpay_gateway.py -v`. Tests inject synthetic transports and mock HTTPS connections; they make no gateway requests. POSIX permission rejection is exercised only on POSIX. This adapter does not implement refunds or merchant onboarding.

Run `node website/zpay.integration.cjs` from the repository root with Python on PATH. Set `FRAMEAI_QR_DECODE=1` with Pillow and zxingcpp installed to decode the generated QR in memory and match it against the synthetic checkout URL. The offline test exercises customer, admin and staff accounts, invalid and repeated notifications, settlement, the paid work queue, missed-notification reconciliation and separate manual completion. It also verifies a standalone paid guidance session. No live configuration is required.

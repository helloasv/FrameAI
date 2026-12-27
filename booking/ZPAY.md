# Optional ZPAY Alipay checkout

The default remains manual payment. This adapter is server-only, optional, and requires explicit production enablement. It has no documented provider sandbox. Offline fixtures are not proof of merchant activation, website/category eligibility, live QR compatibility, settlement, or successful payment. Do not enable real payment until an authorized merchant has confirmed these conditions; this work did not register an account, pay an activation fee, configure credentials, or contact payment gateways.

## API evidence

The [public ZPAY documentation](https://z-pay.cn/doc.html) specifies `POST https://zpayz.cn/mapi.php` using multipart form data, Alipay type `alipay`, client IP, MD5 signatures, and GET notifications. The order query is `GET https://zpayz.cn/api.php` with `act=order`, merchant ID, secret key and merchant order number. Its response is not documented as signed: the adapter authenticates the connection with TLS and compares the signed notification against the independently queried merchant, order, trade, amount and paid status. Provider errors cannot credit an order.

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

`ZpayGateway(config, *, transport=None)` and `.from_file(path, *, transport=None)` bind `mode='zpay'`, `app_id=seller_id=pid` and a fixed creation gateway. Other configuration fields, custom origins and custom callbacks are rejected. The fixed notification URL is `https://ai.thelinkfx.com/api/zpay/notify` (GET query bytes).

`precreate(out_trade_no, amount_fen, subject, client_ip)` requires exactly 32 decimal digits with a nonzero first digit, integer fen, a concrete product name up to 100 characters and a validated IP address. It returns only an HTTPS `qr.alipay.com` QR token or `zpayz.cn/pay/` link in the strict allowlist. Image links, redirects and arbitrary payment hosts are rejected.

`query(order)` and `parse_notify(raw_query_bytes)` return `None` for unpaid/refund states or `{out_trade_no, trade_no, amount_fen}` for accepted payments. Invalid signatures, duplicate fields, identity mismatches and query disagreement fail closed. Booking must additionally compare this result with its persisted order snapshot and process it idempotently; adapter success does not deliver a product.

The injected mock contract is `transport(url, body, *, timeout, max_bytes) -> bytes`. A multipart bytes body denotes creation; `None` denotes the GET query. Query URLs contain secrets: never log request URLs, traces, transport arguments or response bodies. Production transport uses verified TLS, no proxies/redirects, 4-second total response deadline and 64-KiB response limit; network errors are sanitized. The notification handler should return only the required acknowledgement after durable processing.

## Offline verification

From the repository root: `python -m unittest discover -s booking -p test_zpay_gateway.py -v`. Tests inject synthetic transports and mock HTTPS connections; they make no gateway requests. POSIX permission rejection is exercised only on POSIX. This adapter does not implement refunds or merchant onboarding.

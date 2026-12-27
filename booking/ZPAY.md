# Optional ZPAY Alipay checkout

The default remains manual payment. This adapter is server-only, optional, and requires explicit production enablement. It has no documented provider sandbox. Offline fixtures are not proof of merchant activation, website/category eligibility, live QR compatibility, settlement, or successful payment. Do not enable real payment until an authorized merchant has confirmed these conditions; this work did not register an account, pay an activation fee, configure credentials, or contact payment gateways.

## API evidence

The [public ZPAY documentation](https://z-pay.cn/doc.html) specifies `POST https://zpayz.cn/mapi.php` using multipart form data, Alipay type `alipay`, client IP, MD5 signatures, and GET notifications. The order query is `GET https://zpayz.cn/api.php` with `act=order`, merchant ID, secret key and merchant order number. Its response is not documented as signed: the adapter authenticates the connection with TLS and compares the signed notification against the independently queried merchant, order, trade, amount and paid status. Provider errors cannot credit an order.

The primary documentation's mapi field table explicitly lists optional `cid` (channel ID; verified at line 67). FrameAI accepts one channel ID as a string of 1–20 ASCII decimal digits and includes it in the signed multipart request when configured. FrameAI also supports the documented hosted GET flow at `https://zpayz.cn/submit.php`. Shared provider field semantics do not share configuration: FrameAI keeps its own merchant credentials, enablement, config file, callback and order records.

## Direct payment codes

Configure `FRAMEAI_ZPAY_CHECKOUT=mapi` for merchant-issued codes. Install the updated Nginx routes for `purchase` and `payment-code` and the trusted client IP header. Check the configuration before reloading. Deploy both Python modules and the matching versioned storefront, then restart the booking service. Existing hosted links remain usable when switching new orders to mapi.

A QR must encode the provider's validated `qrcode` value. A `payurl` alone or an existing hosted link produces only a checkout button. A merchant fee balance refusal is visible to staff. The customer can request a code again on the same order after the merchant has funded its own account. The authenticated owner-only POST to `/api/portal/payment-code` accepts only `orderId`. The server requires a recorded explicit refusal and a fresh confirmed absence, rechecks ownership, state, event, amount and merchant number in the transaction, then reserves one issuance. Replaying the purchase cannot issue another code. An unknown outcome (including a timeout after sending) remains query-only.

The create budget is 25 seconds. The purchase proxy and browser budgets are 32 and 40 seconds. The explicit retry includes a lookup and uses 55 and 65 seconds respectively. Address rotation can retry verified TLS connection setup before sending the POST. No request is replayed after sending begins. Test with `node website/zpay.integration.cjs --balance --legacy-owner` and `python -m unittest discover -s booking -p test_native_checkout.py`. Only the provider and an actual payer can confirm scanner compatibility and settlement.

## Hosted checkout

Set `FRAMEAI_ZPAY_CHECKOUT=hosted` alongside the server's ZPAY configuration. The default for configured ZPAY is `mapi`. Keep the existing merchant binding and notification URL. Deploy the new GET locations in [nginx.example.conf](nginx.example.conf) with logging disabled, check Nginx, reload it and publish the versioned storefront and QR helper before accepting hosted orders. Use a single backend release with both Python modules. Restart the booking service and check the active checkout mode and callback routing. Keep this handler available while hosted payments are outstanding.

The customer sees a checkout button for the opaque HTTPS link. It must first be opened within two hours. Opening `/api/zpay/pay/<token>` checks the stored provider, merchant binding, amount, expiry and unpaid state before a non-cacheable 303 to the signed cashier. Repeat clicks use the original merchant order number. Access closes within 15 minutes of first use and immediately on settlement. Never log the token or redirect. The browser return at `/api/zpay/return` ignores all parameters and redirects to the user's orders. A browser return cannot settle the order. Only verified notifications or merchant reconciliation can do so.

For an isolated old mapi failure, an operator can call `Store.restore_unissued(order_id)` on the configured hosted store after checking the exact order. There is no public recovery endpoint. The order must be pending, with no issued link, no recorded trade, an unchanged merchant binding and amount, and a review intent. A fresh authenticated merchant query must return exactly the recognized absent-order response. Timeout, ambiguity, refund, an existing provider order or a concurrent payment blocks restoration. The transaction retains the customer's order, original merchant number, quote and ownership. Never reissue a payment by editing the database or retrying mapi.

Run `node website/zpay.integration.cjs --hosted --legacy-owner` in the repository root. The loopback test intercepts the redirect before it can reach an external site. Use `python -m unittest discover -s booking -p test_hosted_checkout.py` for expiry, concurrent settlement and recovery.

## Server installation

Leave FRAMEAI_ZPAY_CONFIG and FRAMEAI_ALIPAY_CONFIG unset for manual checkout. For an approved deployment, install zpay_gateway.py and alipay_gateway.py alongside booking.py and set FRAMEAI_ZPAY_CONFIG only to an absolute, service-readable local file path. Dual configuration fails at startup. Review [published pricing](https://api.z-pay.cn/fee.html) against the actual signed agreement. The workbench calculation is illustrative and does not configure or recover provider fees.

Use nginx.example.conf for the dedicated callback and overwrite X-FrameAI-Client-IP with the real client address at the trusted Internet-facing proxy. Bind the application to loopback. Do not forward arbitrary client-supplied addresses or log notification query strings. Price-at-order website purchases require a buyer IP in this mode. Quotes created later by staff stay manual. Only mapi passes the customer IP in the server's request. Verify network topology and actual QR destinations before any real transaction. A hidden expired code is not a cancellation at the provider. Keep the same payment provider and merchant active until outstanding transactions have been reconciled. Switching configuration does not migrate or cancel pending transactions.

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

`ZpayGateway(config, *, transport=None, hosted=False)` and `.from_file(path, *, transport=None, hosted=False)` bind `mode='zpay'`, `app_id=seller_id=pid` and a fixed creation gateway. Other configuration fields, custom origins and custom callbacks are rejected. The fixed notification URL is `https://ai.thelinkfx.com/api/zpay/notify` (GET query bytes).

Existing four-field configurations remain valid and omit `cid` from requests. A supplied `cid` must be a string, including for numeric-looking IDs; empty values, numbers, lists and comma-separated IDs fail configuration validation. This does not select or enable any channel in production by itself.

`precreate(out_trade_no, amount_fen, subject, client_ip)` requires exactly 32 decimal digits with a nonzero first digit, integer fen, a concrete product name up to 100 characters and a validated IP address. It returns only an HTTPS `qr.alipay.com` QR token or `zpayz.cn/pay/` link in the strict allowlist. Image links, redirects and arbitrary payment hosts are rejected.

`query(order)` and `parse_notify(raw_query_bytes)` return `None` for unpaid/refund states or `{out_trade_no, trade_no, amount_fen}` for accepted payments. Invalid signatures, duplicate fields, identity mismatches and query disagreement fail closed. Booking must additionally compare this result with its persisted order snapshot and process it idempotently; adapter success does not deliver a product.

Creation and query responses require `code` to be exactly integer `1` or string `"1"`. Query `status` accepts only integers `0`/`1` or strings `"0"`/`"1"`; booleans, floats and other spellings are rejected. Create and query responses may be objects or a single JSON string containing an object. Additional wrappers fail. Duplicate JSON fields are rejected at every parsed level, including nested objects and the unwrapped query object. Merchant, order, channel/type, amount, trade, refund and QR URL checks continue to apply.

The injected mock contract is `transport(url, body, *, timeout, max_bytes) -> bytes`. A multipart bytes body denotes creation; `None` denotes the GET query. Query URLs contain secrets: never log request URLs, traces, transport arguments or response bodies. Production transport uses verified TLS, no proxies/redirects, a 4-second default query budget (16 seconds for background reconciliation and absence checks, 25 seconds for creation) and 64-KiB response limit; network errors are sanitized. The notification handler should return only the required acknowledgement after durable processing.

## Offline verification

From the repository root: `python -m unittest discover -s booking -p test_zpay_gateway.py -v`. Tests inject synthetic transports and mock HTTPS connections; they make no gateway requests. POSIX permission rejection is exercised only on POSIX. This adapter does not implement refunds or merchant onboarding.

Run `node website/zpay.integration.cjs` from the repository root with Python on PATH. Set `FRAMEAI_QR_DECODE=1` with Pillow and zxingcpp installed to decode the generated QR in memory and match it against the synthetic checkout URL. The offline test exercises customer, admin and staff accounts, invalid and repeated notifications, settlement, the paid work queue, missed-notification reconciliation and separate manual completion. It also verifies a standalone paid guidance session. No live configuration is required.

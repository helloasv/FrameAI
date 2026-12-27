"""Offline CLI fixture for website/alipay.integration.cjs. Never serve this module."""
import base64
import json
import secrets
import socket
import sys
import tempfile
import threading
import urllib.parse
import uuid
from pathlib import Path

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

if __name__ != "__main__":
    raise RuntimeError("Run only from the offline integration test")


def isolate(event, args):
    # The stub never dials a payment service, even if the adapter is changed.
    if event in ("socket.getaddrinfo", "socket.connect"):
        raise RuntimeError("Outbound traffic disabled in this synthetic merchant")


sys.addaudithook(isolate)
sys.path.insert(0, str(Path(__file__).resolve().parent))
import booking
from alipay_gateway import AlipayGateway

merchant = rsa.generate_private_key(public_exponent=65537, key_size=2048)
provider = rsa.generate_private_key(public_exponent=65537, key_size=2048)
app = "0000000000000000"
seller = "0000000000000001"
transactions = {}


def sign(raw):
    return base64.b64encode(provider.sign(raw, padding.PKCS1v15(), hashes.SHA256())).decode("ascii")


def encoded(fields):
    return "&".join(k + "=" + v for k, v in sorted(fields.items()) if k not in ("sign", "sign_type")).encode()


def synthetic_transport(url, body, *, timeout, max_bytes):
    assert url.startswith("https://openapi-sandbox.") and timeout > 0 and max_bytes > 0
    params = dict(urllib.parse.parse_qsl(body.decode("ascii"), strict_parsing=True))
    signature = base64.b64decode(params.pop("sign"), validate=True)
    merchant.public_key().verify(signature, "&".join(k+"="+v for k,v in sorted(params.items())).encode(),
                                 padding.PKCS1v15(), hashes.SHA256())
    assert params["app_id"] == app and params["sign_type"] == "RSA2"
    business = json.loads(params["biz_content"])
    number = business["out_trade_no"]
    pay = {"code": "10000", "msg": "Success", "out_trade_no": number}
    if params["method"] == "alipay.trade.precreate":
        assert number not in transactions
        assert params["notify_url"] == "https://ai.thelinkfx.com/api/alipay/notify"
        assert business["seller_id"] == seller and business["timeout_express"] == "15m"
        assert business["total_amount"].endswith(".00")
        transactions[number] = {"amount": business["total_amount"], "trade": "000" + str(uuid.uuid4().int)[:22],
                                "settled": False, "queries": 0}
        # This synthetic payload is never displayed or opened by an actual browser.
        pay["qr_code"] = "https://qr.alipay.com/LOCAL_TEST_" + number
    else:
        assert params["method"] == "alipay.trade.query"
        txn = transactions[number]
        txn["queries"] += 1
        pay.update(trade_status="TRADE_SUCCESS" if txn["settled"] else "WAIT_BUYER_PAY",
                   total_amount=txn["amount"], trade_no=txn["trade"])
    payload = json.dumps(pay, ensure_ascii=False).encode()
    key = params["method"].replace(".", "_") + "_response"
    return b'{"' + key.encode() + b'":' + payload + b',"sign":"' + sign(payload).encode() + b'"}'


def event(number, case):
    txn = transactions[number]
    values = {"app_id": app, "seller_id": seller, "trade_no": txn["trade"], "out_trade_no": number,
              "total_amount": txn["amount"], "trade_status": "TRADE_SUCCESS", "sign_type": "RSA2",
              "notify_id": secrets.token_hex(16)}
    if case == "amount":
        values["total_amount"] = "0.01"
    if case == "merchant":
        values["seller_id"] = "0000000000000002"
    if case == "refund":
        values["refund_fee"] = txn["amount"]
    if case == "valid":
        txn["settled"] = True
    values["sign"] = sign(encoded(values))
    if case == "changed":
        values["trade_no"] = "999999999999990"
    return urllib.parse.urlencode(values)


def emit(data):
    print(json.dumps(data), flush=True)


with tempfile.TemporaryDirectory(prefix="frameai-isolated-pay-") as tmp:
    gateway = AlipayGateway(dict(
        environment="sandbox", app_id=app, seller_id=seller,
        merchant_private_key_pem=merchant.private_bytes(serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode(),
        alipay_public_key_pem=provider.public_key().public_bytes(serialization.Encoding.PEM,
            serialization.PublicFormat.SubjectPublicKeyInfo).decode()), transport=synthetic_transport)
    store = booking.Store(Path(tmp, "db", "orders.sqlite3"), gateway=gateway)
    for i, service in enumerate(booking.SERVICE_IDS):
        store.set_price(service, 150 + i)
    with booking.BookingServer(store, 0) as service:
        worker = threading.Thread(target=service.serve_forever, daemon=True)
        worker.start()
        emit({"port": service.server_port, "origin": booking.ORIGIN, "invite": store.invite("staff")["invite"]})
        try:
            for line in sys.stdin:
                req = json.loads(line)
                op = req["op"]
                if op == "stop":
                    break
                number = req["id"].replace("-", "")
                txn = transactions[number]
                if op == "event":
                    emit({"body": event(number, req["case"])})
                elif op == "reconcile":
                    txn["settled"] = True
                    with store.connection() as db:
                        db.execute("UPDATE payment_intents SET next_query_at=0 WHERE out_trade_no=?", (number,))
                    store.reconcile_once()
                    emit({"queries": txn["queries"]})
                elif op == "counts":
                    with store.connection() as db:
                        count = db.execute("SELECT count(*) FROM portal_audit WHERE order_id=? AND action='payment_verified'",
                                           (req["id"],)).fetchone()[0]
                    emit({"verified": count, "orders": len(transactions), "amount": txn["amount"]})
                else:
                    raise ValueError("Unknown fixture operation")
        finally:
            service.shutdown()
            worker.join()

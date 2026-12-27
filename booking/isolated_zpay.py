"""CLI-only mock merchant for the website integration test. Never install on a server."""
import hashlib
import json
import os
import secrets
import sys
import tempfile
import threading
import urllib.parse
from pathlib import Path

if __name__ != "__main__":
    raise RuntimeError("Only use as an isolated child process")


def isolate(event, _args):
    if event in ("socket.getaddrinfo", "socket.connect"):
        raise RuntimeError("No outbound traffic in mock merchant")


sys.addaudithook(isolate)
sys.path.insert(0, str(Path(__file__).resolve().parent))
import booking
from zpay_gateway import (ZpayGateway, BOUNDARY, NOTIFY_URL, RETURN_URL, GATEWAY,
                          HOSTED_GATEWAY, QUERY_GATEWAY)

pid = "9999900001"
key = secrets.token_hex(24)
transactions = {}
hosted = "--hosted" in sys.argv
balance = "--balance" in sys.argv
failed_order = None
balance_query = False


def sign(fields):
    pairs = "&".join(name + "=" + fields[name] for name in sorted(fields)
                     if name not in ("sign_type", "sign") and fields[name])
    return hashlib.md5((pairs + key).encode()).hexdigest()


def fake_transport(url, body, *, timeout, max_bytes):
    global failed_order, balance_query
    if body is not None:
        assert not hosted, "Hosted checkout must not issue a mapi payment request"
        assert url == GATEWAY
        fields = {}
        for part in body.split(("--" + BOUNDARY).encode())[1:-1]:
            header, value = part.decode().split("\r\n\r\n", 1)
            fields[header.split('name="')[1].split('"')[0]] = value[:-2]
        assert fields["cid"] == "1234" and fields["pid"] == pid and fields["sign"] == sign(fields)
        assert fields["type"] == "alipay" and fields["notify_url"] == NOTIFY_URL
        assert fields["clientip"] == "192.0.2.32"
        subject = fields["name"].split(" ")
        assert len(subject) == 3 and subject[0] == "FrameAI" and subject[1] in {"chatgpt-plus", "registration-help"}
        assert len(subject[2]) == 8
        assert fields["money"] == {"chatgpt-plus": "180.00", "registration-help": "10.00"}[subject[1]]
        assert "@" not in fields["name"]
        no = fields["out_trade_no"]
        assert no not in transactions
        if balance and failed_order is None:
            failed_order = (no, fields["money"])
            return json.dumps(json.dumps({"code": 0, "msg": "ZPAY账户余额不足，无法发起支付，请提前充值余额，抵扣手续费使用。"})).encode()
        if failed_order and not transactions:
            assert balance_query and no == failed_order[0] and fields["money"] == failed_order[1]
        transactions[no] = dict(trade_no=secrets.token_hex(12), out_trade_no=no, money=fields["money"],
                                pid=pid, type="alipay", status=0)
        return json.dumps(json.dumps({"code": 1, "qrcode": "https://qr.alipay.com/fixture_" + no,
                                     "payurl": "https://zpayz.cn/pay/alipay/fixture_" + no + "/"})).encode()
    assert url.partition("?")[0] == QUERY_GATEWAY
    params = dict(urllib.parse.parse_qsl(url.partition("?")[2]))
    assert params["pid"] == pid and params["key"] == key and params["act"] == "order"
    if failed_order and params["out_trade_no"] == failed_order[0] and params["out_trade_no"] not in transactions:
        assert not balance_query, "Balance recovery queries absence exactly once"
        balance_query = True
        return json.dumps(json.dumps({"code": 0, "msg": "订单编号不存在"})).encode()
    # Also exercise the wrapped response and string statuses returned by some channels.
    data = dict(transactions[params["out_trade_no"]], code="1")
    data["status"] = str(data["status"])
    return json.dumps(json.dumps(data)).encode()


def simulate(store, req):
    with store.connection() as db:
        if req["op"] == "legacy_owner":
            # Only in this disposable fixture. Older provisioned admins may lack email.
            changed = db.execute("UPDATE portal_users SET email='' WHERE role='admin' AND username='offline_owner'")
            assert changed.rowcount == 1
            return {"ok": True}
        row = db.execute("""SELECT i.out_trade_no,p.payment_url,i.amount_fen,o.service
            FROM payment_intents i JOIN order_progress p USING(order_id)
            JOIN orders o USING(order_id) WHERE i.order_id=?""", (req["id"],)).fetchone()
        no = row["out_trade_no"]
        if req["op"] == "hosted":
            assert hosted
            parts = urllib.parse.urlsplit(req["location"])
            assert parts.scheme == "https" and parts.netloc == "zpayz.cn" and parts.path == "/submit.php"
            assert not parts.fragment and req["location"].startswith(HOSTED_GATEWAY + "?")
            pairs = urllib.parse.parse_qsl(parts.query, strict_parsing=True)
            fields = dict(pairs)
            assert len(pairs) == len(fields)
            expected = dict(pid=pid, cid="1234", type="alipay", out_trade_no=no,
                            name="FrameAI " + row["service"], notify_url=NOTIFY_URL,
                            return_url=RETURN_URL, sign_type="MD5",
                            money=f"{row['amount_fen'] // 100}.{row['amount_fen'] % 100:02d}")
            expected["sign"] = sign(expected)
            assert fields == expected and key not in req["location"]
            # Model the provider accepting the inspected hosted GET; no request is made.
            if no not in transactions:
                transactions[no] = dict(trade_no=secrets.token_hex(12), out_trade_no=no,
                                        money=fields["money"], pid=pid, type="alipay", status=0)
            return dict(ok=True)
        txn = transactions[no]
        if req["op"] == "decode":
            # Optional existing local decoder; no downloads, image files or network.
            if os.environ.get("FRAMEAI_QR_READER"):
                sys.path.insert(0, os.environ["FRAMEAI_QR_READER"])
            from PIL import Image, ImageDraw
            import zxingcpp
            size, scale = req["size"], 8
            assert isinstance(size, int) and 21 <= size <= 185
            image = Image.new("L", (size * scale, size * scale), 255)
            draw = ImageDraw.Draw(image)
            for x, y in req["modules"]:
                assert 0 <= x < size and 0 <= y < size
                draw.rectangle((x * scale, y * scale, (x + 1) * scale - 1, (y + 1) * scale - 1), fill=0)
            result = zxingcpp.read_barcode(image)
            assert result is not None, "Rendered payment QR could not be decoded"
            return dict(data=result.text, expected=row["payment_url"])
        if req["op"] == "counts":
            return dict(orders=len(transactions), amount=txn["money"], events=dict(db.execute(
                "SELECT action,count(*) FROM portal_audit WHERE order_id=? GROUP BY action", (req["id"],))))
        if req["op"] == "reconcile":
            txn["status"] = 1
            db.execute("UPDATE payment_intents SET next_query_at=0 WHERE out_trade_no=?", (no,))
    if req["op"] == "reconcile":
        return dict(count=store.reconcile_once())
    case = req["case"]
    if case in ("valid", "wrong_amount"):
        txn["status"] = 1
    fields = {k: v for k, v in txn.items() if k != "status"}
    fields.update(trade_status="TRADE_SUCCESS", sign_type="MD5")
    if case == "wrong_amount":
        fields["money"] = "0.01"
    fields["sign"] = sign(fields)
    if case == "bad_signature":
        fields["sign"] = "0" * 32
    return dict(query=urllib.parse.urlencode(fields))


with tempfile.TemporaryDirectory(prefix="frameai-zpay-offline-") as tmp:
    gateway = ZpayGateway(dict(environment="production", enable_production=True, pid=pid, key=key, cid="1234"),
                          transport=fake_transport, hosted=hosted)
    store = booking.Store(Path(tmp, "db", "orders.sqlite3"), gateway)
    store.set_price("chatgpt-plus", 150)
    with booking.BookingServer(store, 0) as server:
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        print(json.dumps(dict(port=server.server_port, origin=booking.ORIGIN, invite=store.invite("admin")["invite"])), flush=True)
        try:
            for line in sys.stdin:
                req = json.loads(line)
                if req["op"] == "stop":
                    break
                print(json.dumps(simulate(store, req)), flush=True)
        finally:
            server.shutdown()
            worker.join()

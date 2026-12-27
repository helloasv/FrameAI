"""CLI-only mock merchant for the website integration test. Never install on a server."""
import hashlib
import json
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
from zpay_gateway import ZpayGateway, BOUNDARY, NOTIFY_URL, GATEWAY, QUERY_GATEWAY

pid = "9999900001"
key = secrets.token_hex(24)
transactions = {}


def sign(fields):
    pairs = "&".join(name + "=" + fields[name] for name in sorted(fields)
                     if name not in ("sign_type", "sign") and fields[name])
    return hashlib.md5((pairs + key).encode()).hexdigest()


def fake_transport(url, body, *, timeout, max_bytes):
    if body is not None:
        assert url == GATEWAY
        fields = {}
        for part in body.split(("--" + BOUNDARY).encode())[1:-1]:
            header, value = part.decode().split("\r\n\r\n", 1)
            fields[header.split('name="')[1].split('"')[0]] = value[:-2]
        assert fields["pid"] == pid and fields["sign"] == sign(fields)
        assert fields["type"] == "alipay" and fields["notify_url"] == NOTIFY_URL
        assert fields["clientip"] == "192.0.2.32"
        assert "chatgpt-plus" in fields["name"] and "@" not in fields["name"]
        no = fields["out_trade_no"]
        assert no not in transactions
        transactions[no] = dict(trade_no=secrets.token_hex(12), out_trade_no=no, money=fields["money"],
                                pid=pid, type="alipay", status=0)
        return json.dumps({"code": 1, "payurl": "https://zpayz.cn/pay/alipay/fixture_" + no + "/"}).encode()
    assert url.partition("?")[0] == QUERY_GATEWAY
    params = dict(urllib.parse.parse_qsl(url.partition("?")[2]))
    assert params["pid"] == pid and params["key"] == key and params["act"] == "order"
    return json.dumps(dict(transactions[params["out_trade_no"]], code=1)).encode()


def simulate(store, req):
    with store.connection() as db:
        no = db.execute("SELECT out_trade_no FROM payment_intents WHERE order_id=?", (req["id"],)).fetchone()[0]
        txn = transactions[no]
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
    gateway = ZpayGateway(dict(environment="production", enable_production=True, pid=pid, key=key),
                          transport=fake_transport)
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

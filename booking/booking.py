#!/usr/bin/env python3
"""Loopback-only booking collector and SSH-only administration (Python 3.10+)."""
import argparse
import contextlib
import http.server
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import time
import uuid

ORIGIN = "https://ai.thelinkfx.com"
DEFAULT_DB = "/var/lib/frameai-booking/orders.sqlite3"
SERVICE_IDS = (
    "chatgpt-plus", "chatgpt-pro-100", "chatgpt-pro-200", "chatgpt-pro-500",
    "chatgpt-go", "claude-pro", "claude-max", "claude-ultra", "google-plus",
    "google-pro", "google-ultra-5x", "google-ultra-20x", "codex-credits", "install", "setup",
)
GUIDANCE_IDS = {"install", "setup"}
SERVICES = {service: (service, {"install": 29, "setup": 59}.get(service)) for service in SERVICE_IDS}
SCHEMA_VERSION = 3
MAX_BODY = 1024
RETENTION_SECONDS = 30 * 86400


def valid_price(value):
    return value is None or (type(value) is int and 1 <= value <= 100000)


def cli_price(value):
    if value == "ask":
        return None
    if not re.fullmatch(r"[0-9]+", value) or not valid_price(int(value)):
        raise argparse.ArgumentTypeError("price must be a whole CNY amount from 1 to 100000, or ask")
    return int(value)


class InvalidBooking(ValueError):
    pass


class Conflict(ValueError):
    pass


class PriceChanged(Conflict):
    pass


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise InvalidBooking("duplicate key")
        result[key] = value
    return result


class OrderNotFound(ValueError):
    pass


def validate_email(email):
    if not isinstance(email, str) or len(email) > 254 or email.count("@") != 1:
        raise InvalidBooking("invalid email")
    local, domain = email.split("@")
    if (not 1 <= len(local) <= 64 or not re.fullmatch(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+", local)
            or local.startswith(".") or local.endswith(".") or ".." in local
            or len(domain) > 253 or "." not in domain
            or any(not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", part)
                   for part in domain.split("."))):
        raise InvalidBooking("invalid email")


def validate_progress(raw):
    try:
        value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)
    except (UnicodeDecodeError, ValueError, RecursionError) as exc:
        raise InvalidBooking("invalid JSON") from exc
    if not isinstance(value, dict) or set(value) != {"orderId", "email", "action"}:
        raise InvalidBooking("invalid fields")
    try:
        parsed = uuid.UUID(value["orderId"]) if isinstance(value["orderId"], str) else None
        if parsed is None or parsed.version != 4 or str(parsed) != value["orderId"].lower():
            raise ValueError()
        validate_email(value["email"])
    except ValueError as exc:
        raise OrderNotFound() from exc
    if not isinstance(value["action"], str) or value["action"] not in ("read", "support", "reported"):
        raise InvalidBooking("invalid action")
    value["orderId"] = str(parsed)
    return value


def validate(raw):
    try:
        value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object)
    except (UnicodeDecodeError, ValueError, RecursionError) as exc:
        raise InvalidBooking("invalid JSON") from exc
    fields = {"service", "email", "requestId", "consent"}
    if not isinstance(value, dict) or set(value) not in (fields, fields | {"expectedPrice"}):
        raise InvalidBooking("invalid fields")
    if not isinstance(value["service"], str) or value["service"] not in SERVICES or value["consent"] is not True:
        raise InvalidBooking("invalid service or consent")
    if value["service"] not in GUIDANCE_IDS and "expectedPrice" not in value:
        raise InvalidBooking("expectedPrice required")
    if "expectedPrice" in value and not valid_price(value["expectedPrice"]):
        raise InvalidBooking("invalid expectedPrice")
    validate_email(value["email"])
    request_id = value["requestId"]
    try:
        parsed = uuid.UUID(request_id) if isinstance(request_id, str) else None
        if parsed is None or parsed.version != 4 or str(parsed) != request_id.lower():
            raise ValueError()
    except ValueError as exc:
        raise InvalidBooking("invalid requestId") from exc
    value["requestId"] = str(parsed)
    return value


class Store:
    def __init__(self, path):
        self.path = Path(path).absolute()
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        if self.path.is_symlink() or self.path.parent.is_symlink():
            raise ValueError("database and directory must not be symlinks")
        if os.name == "posix":
            os.chmod(self.path.parent, 0o700)
        fd = os.open(self.path, os.O_CREAT | os.O_RDWR, 0o600)
        os.close(fd)
        if os.name == "posix":
            os.chmod(self.path, 0o600)
        self.migrate()

    def migrate(self):
        # DDL, legacy copy and version marker commit together. Concurrent startup
        # waits for this write lock, then observes the completed version.
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version > SCHEMA_VERSION:
                raise ValueError("unsupported database schema")
            if version == SCHEMA_VERSION:
                return
            if version < 2:
                exists = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='orders'").fetchone()
                ids = ",".join("'" + service + "'" for service in SERVICE_IDS)
                db.execute(f"""CREATE TABLE orders_v2 (
                    order_id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE,
                    service TEXT NOT NULL CHECK(service IN ({ids})),
                    email TEXT NOT NULL, consent INTEGER NOT NULL CHECK(consent=1),
                    price INTEGER CHECK(price IS NULL OR (typeof(price)='integer' AND price BETWEEN 1 AND 100000)),
                    status TEXT NOT NULL CHECK(status IN ('pending','confirmed','done','cancelled')),
                    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
                    receipt_price INTEGER CHECK(receipt_price IS NULL OR (typeof(receipt_price)='integer' AND receipt_price BETWEEN 1 AND 100000)))""")
                if exists:
                    db.execute("""INSERT INTO orders_v2 SELECT order_id,request_id,service,email,consent,
                                  price,status,created_at,updated_at,price FROM orders""")
                    db.execute("DROP TABLE orders")
                db.execute("ALTER TABLE orders_v2 RENAME TO orders")
                db.execute(f"""CREATE TABLE catalog (
                    service TEXT PRIMARY KEY CHECK(service IN ({ids})),
                    price INTEGER CHECK(price IS NULL OR (typeof(price)='integer' AND price BETWEEN 1 AND 100000)))""")
                db.executemany("INSERT INTO catalog VALUES (?,?)", [(service, SERVICES[service][1]) for service in SERVICE_IDS])
                version = 2
            db.execute("""CREATE TABLE order_progress (
                order_id TEXT PRIMARY KEY REFERENCES orders(order_id) ON DELETE CASCADE,
                stage TEXT NOT NULL CHECK(stage IN ('pending','awaiting_payment','reported','paid','processing','done','cancelled','legacy_confirmed','legacy_done')),
                payment_url TEXT UNIQUE,
                contact_kind TEXT CHECK(contact_kind IN ('wechat','email')),
                contact_value TEXT,
                support_requested INTEGER NOT NULL DEFAULT 0 CHECK(support_requested IN (0,1)),
                CHECK((contact_kind IS NULL) = (contact_value IS NULL)))""")
            db.execute("""INSERT INTO order_progress(order_id,stage)
                SELECT order_id, CASE status WHEN 'confirmed' THEN 'legacy_confirmed'
                WHEN 'done' THEN 'legacy_done' ELSE status END FROM orders""")
            db.execute(f"PRAGMA user_version={SCHEMA_VERSION}")

    def catalog(self):
        with self.connection() as db:
            prices = dict(db.execute("SELECT service,price FROM catalog"))
        return {"items": [{"id": service, "price": prices[service]} for service in SERVICE_IDS]}

    def set_price(self, service, price):
        if service not in SERVICES or not valid_price(price):
            raise ValueError("invalid price")
        with self.connection() as db:
            db.execute("UPDATE catalog SET price=? WHERE service=?", (price, service))
        return {"id": service, "price": price}

    def quote(self, order_id, price):
        if price is None or not valid_price(price):
            raise ValueError("invalid quote")
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = self._order(db, order_id)
            if row["stage"] != "pending" or row["price"] is not None:
                raise ValueError("quote requires a pending inquiry without a quote")
            db.execute("UPDATE orders SET price=?,updated_at=? WHERE order_id=?", (price, int(time.time()), order_id))
            return self._admin(self._order(db, order_id))

    @contextlib.contextmanager
    def connection(self):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA secure_delete=ON")
        db.execute("PRAGMA foreign_keys=ON")
        try:
            with db:
                yield db
        finally:
            db.close()

    def create(self, value):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            old = db.execute("SELECT * FROM orders WHERE request_id=?", (value["requestId"],)).fetchone()
            if old:
                if old["service"] != value["service"] or old["email"] != value["email"]:
                    raise Conflict()
                # Idempotent response is the original receipt, even after admin updates.
                return {"orderId": old["order_id"], "price": old["receipt_price"], "status": "pending"}, False
            order_id, now = str(uuid.uuid4()), int(time.time())
            price = db.execute("SELECT price FROM catalog WHERE service=?", (value["service"],)).fetchone()[0]
            if "expectedPrice" in value and value["expectedPrice"] != price:
                raise PriceChanged()
            db.execute("INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?,?)",
                       (order_id, value["requestId"], value["service"], value["email"], 1, price, "pending", now, now, price))
            db.execute("INSERT INTO order_progress(order_id,stage) VALUES (?,'pending')", (order_id,))
            return {"orderId": order_id, "price": price, "status": "pending"}, True

    def _order(self, db, order_id):
        row = db.execute("""SELECT o.*,p.stage,p.payment_url,p.contact_kind,p.contact_value,p.support_requested
            FROM orders o JOIN order_progress p USING(order_id)
            WHERE o.order_id=? AND o.created_at>?""",
            (order_id, int(time.time()) - RETENTION_SECONDS)).fetchone()
        if row is None:
            raise OrderNotFound()
        return row

    @staticmethod
    def _admin(row):
        result = dict(row)
        result["supportRequested"] = bool(result.pop("support_requested"))
        return result

    def show(self, order_id):
        with self.connection() as db:
            return self._admin(self._order(db, order_id))

    def orders(self, limit, queue=False):
        filters = " AND (p.support_requested=1 OR p.stage IN ('pending','awaiting_payment','reported','paid','processing','legacy_confirmed'))" if queue else ""
        priority = "p.support_requested DESC,CASE WHEN p.stage='reported' THEN 0 WHEN p.stage='paid' THEN 1 ELSE 2 END," if queue else ""
        with self.connection() as db:
            rows = db.execute("""SELECT o.*,p.stage,p.payment_url,p.contact_kind,p.contact_value,p.support_requested
                FROM orders o JOIN order_progress p USING(order_id) WHERE o.created_at>?""" + filters +
                " ORDER BY " + priority + "o.created_at DESC,o.order_id LIMIT ?",
                (int(time.time()) - RETENTION_SECONDS, max(1, min(limit, 1000)))).fetchall()
            return [self._admin(row) for row in rows]

    def progress(self, value):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = self._order(db, value["orderId"])
            if row["email"] != value["email"]:
                raise OrderNotFound()
            if value["action"] == "support":
                db.execute("UPDATE order_progress SET support_requested=1 WHERE order_id=?", (row["order_id"],))
            elif value["action"] == "reported":
                if row["stage"] == "awaiting_payment":
                    db.execute("UPDATE order_progress SET stage='reported' WHERE order_id=?", (row["order_id"],))
                elif row["stage"] != "reported":
                    raise Conflict()
            row = self._order(db, value["orderId"])
            return {"orderId": row["order_id"], "service": row["service"], "price": row["price"],
                "stage": row["stage"],
                "paymentUrl": row["payment_url"] if row["stage"] == "awaiting_payment" else None,
                "contact": {"kind": row["contact_kind"], "value": row["contact_value"]} if row["contact_kind"] else None,
                "supportRequested": bool(row["support_requested"])}

    def mutate(self, order_id, action, amount=None, value=None):
        if action in ("paylink", "paid", "reopen") and (amount is None or not valid_price(amount)):
            raise ValueError("positive whole price required")
        if action == "paylink" and (not isinstance(value, str) or not re.fullmatch(r"https://qr\.alipay\.com/[A-Za-z0-9_-]{6,160}", value)):
            raise ValueError("invalid payment link")
        if action == "contact":
            kind, contact = value
            if kind == "email":
                validate_email(contact)
            elif kind != "wechat" or not isinstance(contact, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{5,19}", contact):
                raise ValueError("invalid contact")
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = self._order(db, order_id)
            stage = row["stage"]
            target, status = stage, row["status"]
            if action in ("paylink", "paid", "reopen") and row["price"] != amount:
                raise ValueError("price mismatch")
            if action == "paylink":
                if stage in ("legacy_confirmed", "legacy_done"):
                    raise ValueError("legacy orders must not be asked to pay again")
                if row["payment_url"] is not None:
                    if row["payment_url"] != value:
                        raise ValueError("payment link cannot change")
                elif stage != "pending":
                    raise ValueError("payment link requires pending order")
                else:
                    db.execute("UPDATE order_progress SET payment_url=? WHERE order_id=?", (value, order_id))
                    target = "awaiting_payment"
            elif action == "paid":
                # Legacy confirmation is not evidence of receipt. This admin-only
                # operation explicitly records a fresh manual verification.
                if stage not in ("legacy_confirmed", "paid") and not (
                        stage in ("awaiting_payment", "reported") and row["payment_url"] is not None):
                    raise ValueError("payment requires an issued link or verified legacy order")
                target = "paid"
            elif action == "reopen":
                # Same original link only, after an administrator checked nonreceipt.
                # An awaiting-payment retry is a no-op; never reopen a paid order.
                if row["payment_url"] is None or stage not in ("reported", "awaiting_payment"):
                    raise ValueError("reopen requires a reported order with its original link")
                target = "awaiting_payment"
            elif action == "contact":
                db.execute("UPDATE order_progress SET contact_kind=?,contact_value=?,support_requested=0 WHERE order_id=?",
                    (kind, contact, order_id))
            elif action == "confirmed":
                if stage not in ("paid", "processing"):
                    raise ValueError("processing requires verified payment")
                target, status = "processing", "confirmed"
            elif action == "done":
                if stage not in ("processing", "done"):
                    raise ValueError("completion requires processing")
                target, status = "done", "done"
            elif action == "cancelled":
                if stage not in ("pending", "cancelled") or row["payment_url"] is not None:
                    raise ValueError("cancel only unlinked pending orders; cancellation is not a refund")
                target, status = "cancelled", "cancelled"
            else:
                raise ValueError("invalid action")
            db.execute("UPDATE order_progress SET stage=? WHERE order_id=?", (target, order_id))
            db.execute("UPDATE orders SET status=?,updated_at=? WHERE order_id=?", (status, int(time.time()), order_id))
            return self._admin(self._order(db, order_id))

    def prune(self, now=None):
        with self.connection() as db:
            return db.execute("DELETE FROM orders WHERE created_at <= ?",
                              (int(time.time() if now is None else now) - RETENTION_SECONDS,)).rowcount


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "FrameAIBooking"
    sys_version = ""

    def setup(self):
        super().setup()
        self.connection.settimeout(5)

    def log_message(self, *_args):
        # Paths, headers, bodies, email and request IDs never enter access logs.
        pass

    def send_json(self, code, value):
        body = json.dumps(value, separators=(",", ":")).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/api/catalog":
            try:
                return self.send_json(200, self.server.store.catalog())
            except sqlite3.Error:
                return self.send_json(503, {"error": "temporarily_unavailable"})
        if self.path != "/healthz":
            return self.send_json(404, {"error": "not_found"})
        try:
            with self.server.store.connection() as db:
                db.execute("SELECT 1 FROM orders LIMIT 1").fetchone()
            self.send_json(200, {"ok": True})
        except sqlite3.Error:
            self.send_json(503, {"ok": False})

    def do_POST(self):
        if self.path not in ("/api/bookings", "/api/order-status"):
            return self.send_json(404, {"error": "not_found"})
        if self.headers.get_all("Origin") != [ORIGIN]:
            return self.send_json(403, {"error": "invalid_origin"})
        if self.headers.get_all("Content-Type") not in (["application/json"], ["application/json; charset=utf-8"]):
            return self.send_json(415, {"error": "json_required"})
        lengths = self.headers.get_all("Content-Length", [])
        if "Transfer-Encoding" in self.headers or len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,6}", lengths[0]):
            return self.send_json(400, {"error": "invalid_length"})
        length = int(lengths[0])
        if length > MAX_BODY:
            return self.send_json(413, {"error": "body_too_large"})
        try:
            raw = self.rfile.read(length)
            if len(raw) != length:
                raise InvalidBooking()
            if self.path == "/api/order-status":
                return self.send_json(200, self.server.store.progress(validate_progress(raw)))
            result, created = self.server.store.create(validate(raw))
            self.send_json(201 if created else 200, result)
        except OrderNotFound:
            self.send_json(404, {"error": "not_found"})
        except (InvalidBooking, TimeoutError):
            self.send_json(400, {"error": "invalid_booking"})
        except PriceChanged:
            self.send_json(409, {"error": "price_changed"})
        except Conflict:
            self.send_json(409, {"error": "invalid_transition" if self.path == "/api/order-status" else "request_conflict"})
        except sqlite3.Error:
            self.send_json(503, {"error": "temporarily_unavailable"})


class BookingServer(http.server.ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 32

    def __init__(self, store, port=18761):
        self.store = store
        super().__init__(("127.0.0.1", port), Handler)

    def handle_error(self, request, client_address):
        # Do not emit request context or exception data containing client input.
        print("booking request failed", file=sys.stderr)


def require_admin():
    if os.name != "posix":
        raise PermissionError("admin commands require Linux root or frameai-booking user")
    import pwd
    if os.geteuid() != 0 and pwd.getpwuid(os.geteuid()).pw_name != "frameai-booking":
        raise PermissionError("admin commands require root or frameai-booking user")


def main(argv=None):
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    serve = commands.add_parser("serve")
    serve.add_argument("--port", type=int, default=18761)
    for name in ("list", "queue"):
        commands.add_parser(name).add_argument("--limit", type=int, default=50)
    commands.add_parser("show").add_argument("order_id")
    update = commands.add_parser("update", help="Cancellation only closes unlinked pending orders; it is not a refund")
    update.add_argument("order_id")
    update.add_argument("status", choices=("confirmed", "done", "cancelled"))
    commands.add_parser("prices")
    price = commands.add_parser("price")
    price.add_argument("service", choices=SERVICE_IDS)
    price.add_argument("amount", type=cli_price)
    quote = commands.add_parser("quote")
    quote.add_argument("order_id")
    quote.add_argument("amount", type=cli_price)
    for name in ("paylink", "paid", "reopen"):
        help_text = "After manually verifying nonreceipt, restore the original payment link" if name == "reopen" else None
        command = commands.add_parser(name, help=help_text)
        command.add_argument("order_id")
        command.add_argument("amount", type=cli_price)
        if name == "paylink":
            command.add_argument("url")
    contact = commands.add_parser("contact")
    contact.add_argument("order_id")
    contact.add_argument("kind", choices=("wechat", "email"))
    contact.add_argument("value")
    commands.add_parser("prune")
    args = parser.parse_args(argv)
    if args.command != "serve":
        require_admin()
    store = Store(os.environ.get("FRAMEAI_DB", DEFAULT_DB))
    if args.command == "serve":
        with BookingServer(store, args.port) as server:
            server.serve_forever()
        return
    if args.command == "prices":
        print(json.dumps(store.catalog(), ensure_ascii=False))
        return
    if args.command == "price":
        print(json.dumps(store.set_price(args.service, args.amount), ensure_ascii=False))
        return
    if args.command == "quote":
        print(json.dumps(store.quote(args.order_id, args.amount), ensure_ascii=False))
        return
    if args.command == "prune":
        print(json.dumps({"deleted": store.prune()}))
        return
    if args.command in ("list", "queue"):
        result = store.orders(args.limit, queue=args.command == "queue")
    elif args.command == "show":
        result = store.show(args.order_id)
    elif args.command == "contact":
        result = store.mutate(args.order_id, "contact", value=(args.kind, args.value))
    elif args.command in ("paylink", "paid", "reopen"):
        result = store.mutate(args.order_id, args.command, args.amount, getattr(args, "url", None))
    else:
        result = store.mutate(args.order_id, args.status)
    print(json.dumps(result, ensure_ascii=False))



if __name__ == "__main__":
    try:
        main()
    except (PermissionError, OSError, sqlite3.Error, ValueError):
        print("booking command failed; check permissions, database and configuration", file=sys.stderr)
        sys.exit(1)

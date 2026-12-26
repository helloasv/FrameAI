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
SCHEMA_VERSION = 2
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
    email = value["email"]
    if not isinstance(email, str) or len(email) > 254 or email.count("@") != 1:
        raise InvalidBooking("invalid email")
    local, domain = email.split("@")
    if (not 1 <= len(local) <= 64 or not re.fullmatch(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+", local)
            or local.startswith(".") or local.endswith(".") or ".." in local
            or len(domain) > 253 or "." not in domain
            or any(not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", part)
                   for part in domain.split("."))):
        raise InvalidBooking("invalid email")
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
            row = db.execute("SELECT * FROM orders WHERE order_id=?", (order_id,)).fetchone()
            if row is None or row["status"] != "pending" or row["price"] is not None:
                raise ValueError("quote requires a pending inquiry without a quote")
            db.execute("UPDATE orders SET price=?,updated_at=? WHERE order_id=?", (price, int(time.time()), order_id))
            return dict(db.execute("SELECT * FROM orders WHERE order_id=?", (order_id,)).fetchone())

    @contextlib.contextmanager
    def connection(self):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA secure_delete=ON")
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
            return {"orderId": order_id, "price": price, "status": "pending"}, True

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
        if self.path != "/api/bookings":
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
            result, created = self.server.store.create(validate(raw))
            self.send_json(201 if created else 200, result)
        except (InvalidBooking, TimeoutError):
            self.send_json(400, {"error": "invalid_booking"})
        except PriceChanged:
            self.send_json(409, {"error": "price_changed"})
        except Conflict:
            self.send_json(409, {"error": "request_conflict"})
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
    commands.add_parser("list").add_argument("--limit", type=int, default=50)
    commands.add_parser("show").add_argument("order_id")
    update = commands.add_parser("update")
    update.add_argument("order_id")
    update.add_argument("status", choices=("confirmed", "done", "cancelled"))
    commands.add_parser("prices")
    price = commands.add_parser("price")
    price.add_argument("service", choices=SERVICE_IDS)
    price.add_argument("amount", type=cli_price)
    quote = commands.add_parser("quote")
    quote.add_argument("order_id")
    quote.add_argument("amount", type=cli_price)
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
    with store.connection() as db:
        if args.command == "list":
            rows = db.execute("SELECT * FROM orders ORDER BY created_at DESC, order_id LIMIT ?", (max(1, min(args.limit, 1000)),)).fetchall()
            print(json.dumps([dict(row) for row in rows], ensure_ascii=False))
        else:
            if args.command == "update":
                db.execute("UPDATE orders SET status=?, updated_at=? WHERE order_id=?", (args.status, int(time.time()), args.order_id))
            row = db.execute("SELECT * FROM orders WHERE order_id=?", (args.order_id,)).fetchone()
            if row is None:
                parser.error("order not found")
            print(json.dumps(dict(row), ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (PermissionError, OSError, sqlite3.Error, ValueError):
        print("booking command failed; check permissions, database and configuration", file=sys.stderr)
        sys.exit(1)

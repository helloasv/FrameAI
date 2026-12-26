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
SERVICES = {"install": ("FrameAI 安装指导", 29), "setup": ("FrameAI 配置指导", 59)}
MAX_BODY = 1024
RETENTION_SECONDS = 30 * 86400


class InvalidBooking(ValueError):
    pass


class Conflict(ValueError):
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
    if not isinstance(value, dict) or set(value) != {"service", "email", "requestId", "consent"}:
        raise InvalidBooking("invalid fields")
    if not isinstance(value["service"], str) or value["service"] not in SERVICES or value["consent"] is not True:
        raise InvalidBooking("invalid service or consent")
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
        with self.connection() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS orders (
                order_id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE,
                service TEXT NOT NULL CHECK(service IN ('install','setup')),
                email TEXT NOT NULL, consent INTEGER NOT NULL CHECK(consent=1),
                price INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','confirmed','done','cancelled')),
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)""")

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
                return {"orderId": old["order_id"], "price": old["price"], "status": "pending"}, False
            order_id, now = str(uuid.uuid4()), int(time.time())
            price = SERVICES[value["service"]][1]
            db.execute("INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?)",
                       (order_id, value["requestId"], value["service"], value["email"], 1, price, "pending", now, now))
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
    commands.add_parser("prune")
    args = parser.parse_args(argv)
    if args.command != "serve":
        require_admin()
    store = Store(os.environ.get("FRAMEAI_DB", DEFAULT_DB))
    if args.command == "serve":
        with BookingServer(store, args.port) as server:
            server.serve_forever()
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

#!/usr/bin/env python3
"""Loopback booking service, authenticated portal and restricted CLI (Python 3.10+)."""
import argparse
import contextlib
import hashlib
import hmac
import http.server
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import sys
import time
import threading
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
SCHEMA_VERSION = 4
MAX_BODY = 1024
RETENTION_SECONDS = 30 * 86400
SESSION_SECONDS = 12 * 3600
INVITE_SECONDS = 3600
PASSWORD_ITERATIONS = 600000
COOKIE_NAME = "__Host-frameai_session"


class PortalError(ValueError):
    def __init__(self, status, code):
        self.status, self.code = status, code


def token_digest(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def password_digest(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt), PASSWORD_ITERATIONS).hex()


def credentials(username, password):
    if not isinstance(username, str) or not re.fullmatch(r"[A-Za-z0-9_-]{4,32}", username):
        raise PortalError(400, "invalid_credentials")
    if not isinstance(password, str) or not 10 <= len(password) <= 96:
        raise PortalError(400, "invalid_credentials")


def fields(value, required, optional=()):
    if not isinstance(value, dict) or not set(required) <= set(value) or set(value) - set(required) - set(optional):
        raise PortalError(400, "invalid_fields")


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
        self.consult_activity = {}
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
            if version < 3:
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
            db.execute("""CREATE TABLE portal_users (
                user_id INTEGER PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE,
                email TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('customer','staff','admin')),
                password_hash TEXT NOT NULL, salt TEXT NOT NULL,
                disabled INTEGER NOT NULL DEFAULT 0 CHECK(disabled IN (0,1)))""")
            db.execute("""CREATE TABLE portal_sessions (
                digest TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES portal_users(user_id) ON DELETE CASCADE,
                expires_at INTEGER NOT NULL)""")
            db.execute("""CREATE TABLE portal_invites (
                digest TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('staff','admin')),
                expires_at INTEGER NOT NULL)""")
            db.execute("""CREATE TABLE portal_order_owners (
                order_id TEXT PRIMARY KEY REFERENCES orders(order_id) ON DELETE CASCADE,
                user_id INTEGER NOT NULL REFERENCES portal_users(user_id))""")
            db.execute("CREATE INDEX portal_owner_user ON portal_order_owners(user_id)")
            db.execute("CREATE TABLE portal_contact (id INTEGER PRIMARY KEY CHECK(id=1), wechat TEXT NOT NULL, email TEXT NOT NULL)")
            db.execute("INSERT INTO portal_contact VALUES (1,'','')")
            db.execute("""CREATE TABLE portal_audit (
                audit_id INTEGER PRIMARY KEY, action TEXT NOT NULL, created_at INTEGER NOT NULL,
                order_id TEXT, actor TEXT NOT NULL)""")
            db.execute("""CREATE TABLE portal_consultations (
                id TEXT PRIMARY KEY, user_id INTEGER NOT NULL UNIQUE REFERENCES portal_users(user_id),
                service TEXT NOT NULL REFERENCES catalog(service), created_at INTEGER NOT NULL,
                resolved INTEGER NOT NULL DEFAULT 0 CHECK(resolved IN (0,1)))""")
            db.execute(f"PRAGMA user_version={SCHEMA_VERSION}")

    def catalog(self):
        with self.connection() as db:
            prices = dict(db.execute("SELECT service,price FROM catalog"))
        return {"items": [{"id": service, "price": prices[service]} for service in SERVICE_IDS]}

    def set_price(self, service, price, actor=None):
        if service not in SERVICES or not valid_price(price):
            raise ValueError("invalid price")
        with self.connection() as db:
            db.execute("UPDATE catalog SET price=? WHERE service=?", (price, service))
            self.audit(db, actor, "price")
        return {"id": service, "price": price}

    def quote(self, order_id, price, actor=None):
        if price is None or not valid_price(price):
            raise ValueError("invalid quote")
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = self._order(db, order_id)
            if row["stage"] != "pending" or row["price"] is not None:
                raise ValueError("quote requires a pending inquiry without a quote")
            db.execute("UPDATE orders SET price=?,updated_at=? WHERE order_id=?", (price, int(time.time()), order_id))
            self.audit(db, actor, "quote", order_id)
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

    def create(self, value, owner=None):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            old = db.execute("SELECT * FROM orders WHERE request_id=?", (value["requestId"],)).fetchone()
            if old:
                binding = db.execute("SELECT user_id FROM portal_order_owners WHERE order_id=?", (old["order_id"],)).fetchone()
                if (binding[0] if binding else None) != owner:
                    raise Conflict()
                if old["service"] != value["service"] or old["email"] != value["email"]:
                    raise Conflict()
                # Idempotent response is the original receipt, even after admin updates.
                return {"orderId": old["order_id"], "price": old["receipt_price"], "status": "pending"}, False
            order_id, now = str(uuid.uuid4()), int(time.time())
            price = db.execute("SELECT price FROM catalog WHERE service=?", (value["service"],)).fetchone()[0]
            if "expectedPrice" in value and value["expectedPrice"] != price:
                raise PriceChanged()
            if owner is not None:
                recent = db.execute("""SELECT count(*) FROM portal_order_owners x JOIN orders o USING(order_id)
                    WHERE x.user_id=? AND o.created_at>?""", (owner, now - 60)).fetchone()[0]
                if recent >= 5:
                    raise PortalError(429, "rate_limited")
            db.execute("INSERT INTO orders VALUES (?,?,?,?,?,?,?,?,?,?)",
                       (order_id, value["requestId"], value["service"], value["email"], 1, price, "pending", now, now, price))
            db.execute("INSERT INTO order_progress(order_id,stage) VALUES (?,'pending')", (order_id,))
            if owner is not None:
                db.execute("INSERT INTO portal_order_owners VALUES (?,?)", (order_id, owner))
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

    def progress(self, value, owner=None):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = self._order(db, value["orderId"])
            binding = db.execute("SELECT user_id FROM portal_order_owners WHERE order_id=?", (row["order_id"],)).fetchone()
            if ((binding[0] if binding else None) != owner
                    or (owner is None and row["email"] != value["email"])):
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
                "contact": self.order_contact(db, row),
                "supportRequested": bool(row["support_requested"])}

    def mutate(self, order_id, action, amount=None, value=None, actor=None):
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
            elif action == "resolve":
                db.execute("UPDATE order_progress SET support_requested=0 WHERE order_id=?", (order_id,))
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
            self.audit(db, actor, action, order_id)
            return self._admin(self._order(db, order_id))

    @staticmethod
    def audit(db, actor, action, order_id=None):
        if actor is not None:
            db.execute("INSERT INTO portal_audit(action,created_at,order_id,actor) VALUES (?,?,?,?)",
                       (action, int(time.time()), order_id, actor))

    def contact(self):
        with self.connection() as db:
            return dict(db.execute("SELECT wechat,email FROM portal_contact WHERE id=1").fetchone())

    @staticmethod
    def order_contact(db, row):
        if row["contact_kind"]:
            return {"kind": row["contact_kind"], "value": row["contact_value"]}
        contact = db.execute("SELECT wechat,email FROM portal_contact WHERE id=1").fetchone()
        for kind in ("wechat", "email"):
            if contact[kind]:
                return {"kind": kind, "value": contact[kind]}
        return None

    def set_contact(self, wechat, email, actor):
        if not isinstance(wechat, str) or not isinstance(email, str):
            raise PortalError(400, "invalid_contact")
        if wechat and not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{5,19}", wechat):
            raise PortalError(400, "invalid_contact")
        if email:
            validate_email(email)
        with self.connection() as db:
            db.execute("UPDATE portal_contact SET wechat=?,email=? WHERE id=1", (wechat, email))
            self.audit(db, actor, "contact")

    def invite(self, role, actor="root"):
        if role not in ("staff", "admin"):
            raise ValueError("invalid role")
        invite, expires = secrets.token_urlsafe(32), int(time.time()) + INVITE_SECONDS
        with self.connection() as db:
            db.execute("DELETE FROM portal_invites WHERE expires_at<=?", (int(time.time()),))
            db.execute("INSERT INTO portal_invites VALUES (?,?,?)", (token_digest(invite), role, expires))
            self.audit(db, actor, "invite_" + role)
        return {"invite": invite, "expiresAt": expires}

    def disable(self, username):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT user_id FROM portal_users WHERE username=?", (username,)).fetchone()
            if row is None:
                raise ValueError("unknown user")
            db.execute("UPDATE portal_users SET disabled=1 WHERE user_id=?", (row[0],))
            db.execute("DELETE FROM portal_sessions WHERE user_id=?", (row[0],))
            self.audit(db, "root", "disable")
        return {"ok": True}

    @staticmethod
    def _session(db, user_id):
        now, token = int(time.time()), secrets.token_urlsafe(32)
        db.execute("DELETE FROM portal_sessions WHERE expires_at<=?", (now,))
        # Bound retained sessions per account, including repeated successful login.
        db.execute("""DELETE FROM portal_sessions WHERE user_id=? AND digest NOT IN
            (SELECT digest FROM portal_sessions WHERE user_id=? ORDER BY expires_at DESC LIMIT 9)""", (user_id, user_id))
        db.execute("INSERT INTO portal_sessions VALUES (?,?,?)", (token_digest(token), user_id, now + SESSION_SECONDS))
        return token

    def register(self, value):
        fields(value, ("username", "password", "email"), ("invite",))
        credentials(value["username"], value["password"])
        validate_email(value["email"])
        if "invite" in value and (not isinstance(value["invite"], str) or len(value["invite"]) > 128):
            raise PortalError(400, "invalid_invite")
        salt = secrets.token_hex(16)
        hashed = password_digest(value["password"], salt)
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            role = "customer"
            if "invite" in value:
                invite = db.execute("SELECT role FROM portal_invites WHERE digest=? AND expires_at>?",
                                    (token_digest(value["invite"]), int(time.time()))).fetchone()
                if invite is None:
                    raise PortalError(400, "invalid_invite")
                role = invite[0]
            if db.execute("SELECT 1 FROM portal_users WHERE username=?", (value["username"],)).fetchone():
                raise PortalError(409, "username_taken")
            user_id = db.execute("""INSERT INTO portal_users(username,email,role,password_hash,salt)
                VALUES (?,?,?,?,?)""", (value["username"], value["email"], role, hashed, salt)).lastrowid
            if "invite" in value:
                db.execute("DELETE FROM portal_invites WHERE digest=?", (token_digest(value["invite"]),))
            return self._session(db, user_id)

    def login(self, value):
        fields(value, ("username", "password"))
        credentials(value["username"], value["password"])
        with self.connection() as db:
            row = db.execute("SELECT * FROM portal_users WHERE username=?", (value["username"],)).fetchone()
        # Missing users incur the same KDF cost and return the same error.
        hashed = password_digest(value["password"], row["salt"] if row else "00" * 16)
        if row is None or not hmac.compare_digest(row["password_hash"], hashed) or row["disabled"]:
            raise PortalError(401, "invalid_login")
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT disabled FROM portal_users WHERE user_id=?", (row["user_id"],)).fetchone()[0]:
                raise PortalError(401, "invalid_login")
            return self._session(db, row["user_id"])

    def user(self, token):
        if not token:
            return None
        with self.connection() as db:
            row = db.execute("""SELECT u.user_id,u.username,u.email,u.role FROM portal_users u
                JOIN portal_sessions s USING(user_id) WHERE s.digest=? AND s.expires_at>? AND u.disabled=0""",
                (token_digest(token), int(time.time()))).fetchone()
            return dict(row) if row else None

    def logout(self, token):
        if token:
            with self.connection() as db:
                db.execute("DELETE FROM portal_sessions WHERE digest=?", (token_digest(token),))

    def portal_orders(self, user_id=None):
        with self.connection() as db:
            selection = "JOIN portal_order_owners x USING(order_id) WHERE x.user_id=? AND" if user_id is not None else "WHERE"
            params = (user_id, int(time.time()) - RETENTION_SECONDS) if user_id is not None else (int(time.time()) - RETENTION_SECONDS,)
            rows = db.execute("""SELECT o.order_id AS orderId,o.service,o.price,p.stage,o.created_at AS createdAt,
                p.support_requested AS supportRequested,o.email FROM orders o JOIN order_progress p USING(order_id) """
                + selection + " o.created_at>? ORDER BY o.created_at DESC,o.order_id DESC"
                + (" LIMIT 1000" if user_id is not None else ""), params).fetchall()
            items = []
            history_count = 0
            for row in rows:
                item = dict(row)
                if user_id is None and not item["supportRequested"] and item["stage"] in ("done", "cancelled", "legacy_done"):
                    history_count += 1
                    if history_count > 1000:
                        continue
                item["supportRequested"] = bool(item["supportRequested"])
                if user_id is not None:
                    del item["email"]
                items.append(item)
        return items

    def consultation(self, user_id):
        with self.connection() as db:
            row = db.execute("""SELECT service,created_at AS createdAt FROM portal_consultations
                WHERE user_id=? AND resolved=0 AND created_at>?""", (user_id, int(time.time()) - RETENTION_SECONDS)).fetchone()
            return dict(row) if row else None

    def consult(self, user_id, service):
        if not isinstance(service, str) or service not in SERVICES:
            raise PortalError(400, "invalid_service")
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            now = int(time.time())
            row = db.execute("SELECT * FROM portal_consultations WHERE user_id=?", (user_id,)).fetchone()
            pending = row and not row["resolved"] and row["created_at"] > now - RETENTION_SECONDS
            if pending and row["service"] == service:
                return {"ok": True}
            # Only changes/new requests consume this process-local throttle.
            # BEGIN IMMEDIATE serializes updates to this bounded recent cache.
            self.consult_activity = {key: [stamp for stamp in stamps if stamp > now - 60]
                                     for key, stamps in self.consult_activity.items() if stamps and stamps[-1] > now - 60}
            activity = self.consult_activity.setdefault(user_id, [])
            if len(activity) >= 5:
                raise PortalError(429, "rate_limited")
            if row and not row["resolved"] and row["created_at"] > now - RETENTION_SECONDS:
                if row["service"] != service:
                    db.execute("UPDATE portal_consultations SET service=? WHERE user_id=?", (service, user_id))
            else:
                db.execute("DELETE FROM portal_consultations WHERE user_id=?", (user_id,))
                db.execute("INSERT INTO portal_consultations VALUES (?,?,?,?,0)", (str(uuid.uuid4()), user_id, service, now))
            activity.append(now)
        return {"ok": True}

    def consultations(self):
        with self.connection() as db:
            return [dict(row) for row in db.execute("""SELECT c.id,u.email,c.service,c.created_at AS createdAt
                FROM portal_consultations c JOIN portal_users u USING(user_id)
                WHERE c.resolved=0 AND c.created_at>? ORDER BY c.created_at DESC,c.id DESC""",
                (int(time.time()) - RETENTION_SECONDS,))]

    def resolve_consultation(self, consultation_id, actor):
        if not isinstance(consultation_id, str):
            raise PortalError(400, "invalid_request")
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT 1 FROM portal_consultations WHERE id=? AND created_at>?",
                             (consultation_id, int(time.time()) - RETENTION_SECONDS)).fetchone()
            if row is None:
                raise OrderNotFound()
            db.execute("UPDATE portal_consultations SET resolved=1 WHERE id=?", (consultation_id,))
            self.audit(db, actor, "resolve_consultation")

    def prune(self, now=None):
        with self.connection() as db:
            cutoff = int(time.time() if now is None else now) - RETENTION_SECONDS
            db.execute("DELETE FROM portal_consultations WHERE created_at<=?", (cutoff,))
            db.execute("DELETE FROM portal_audit WHERE created_at<=?", (cutoff,))
            db.execute("DELETE FROM portal_sessions WHERE expires_at<=?", (int(time.time() if now is None else now),))
            db.execute("DELETE FROM portal_invites WHERE expires_at<=?", (int(time.time() if now is None else now),))
            return db.execute("DELETE FROM orders WHERE created_at <= ?",
                              (cutoff,)).rowcount


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "FrameAIBooking"
    sys_version = ""

    def setup(self):
        super().setup()
        self.connection.settimeout(5)

    def log_message(self, *_args):
        # Paths, headers, bodies, email and request IDs never enter access logs.
        pass

    def send_json(self, code, value, cookie=None):
        body = json.dumps(value, separators=(",", ":")).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if cookie is not None:
            self.send_header("Set-Cookie", f"{COOKIE_NAME}={cookie}; Path=/; Max-Age={SESSION_SECONDS if cookie else 0}; HttpOnly; Secure; SameSite=Strict")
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
        portal = self.path.startswith("/api/portal/")
        if not portal and self.path not in ("/api/bookings", "/api/order-status"):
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
            if portal:
                value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_object,
                                   parse_constant=lambda _: (_ for _ in ()).throw(InvalidBooking()))
                return self.portal(value)
            if self.path == "/api/order-status":
                return self.send_json(200, self.server.store.progress(validate_progress(raw)))
            result, created = self.server.store.create(validate(raw))
            self.send_json(201 if created else 200, result)
        except OrderNotFound:
            self.send_json(404, {"error": "not_found"})
        except PortalError as exc:
            self.send_json(exc.status, {"error": exc.code})
        except (InvalidBooking, TimeoutError, UnicodeDecodeError, json.JSONDecodeError, RecursionError):
            self.send_json(400, {"error": "invalid_request" if portal else "invalid_booking"})
        except PriceChanged:
            self.send_json(409, {"error": "price_changed"})
        except Conflict:
            self.send_json(409, {"error": "invalid_transition" if self.path in ("/api/order-status", "/api/portal/status") else "request_conflict"})
        except ValueError:
            self.send_json(409 if self.path == "/api/portal/manage" else 400,
                           {"error": "invalid_transition" if self.path == "/api/portal/manage" else "invalid_request"})
        except sqlite3.Error:
            self.send_json(503, {"error": "temporarily_unavailable"})

    def portal_token(self):
        cookies = self.headers.get_all("Cookie", [])
        values = []
        for header in cookies:
            for part in header.split(";"):
                key, sep, value = part.strip().partition("=")
                if key == COOKIE_NAME and sep:
                    values.append(value)
        if len(values) == 1 and re.fullmatch(r"[A-Za-z0-9_-]{43}", values[0]):
            return values[0]
        return None

    def portal(self, value):
        route = self.path.removeprefix("/api/portal/")
        if route not in ("session", "register", "login", "logout", "purchase", "orders", "status",
                         "queue", "manage", "invite", "price", "contact", "consult", "resolve"):
            raise PortalError(404, "not_found")
        if not isinstance(value, dict):
            raise PortalError(400, "invalid_fields")
        store, token = self.server.store, self.portal_token()
        user = store.user(token)
        # The reverse proxy is the socket peer for every public visitor. Never
        # trust forwarded IP headers here; Nginx handles per-client IP limits.
        self.server.rate_limit("session:" + token_digest(token) if user else "anonymous", 120 if user else 600, 60)
        if route in ("register", "login"):
            if route == "register":
                self.server.rate_limit("registration", 30, 60)
            username = value.get("username")
            if isinstance(username, str):
                self.server.rate_limit("user:" + token_digest(username.lower()), 10, 600)
        if route in ("register", "login"):
            if not self.server.password_slots.acquire(blocking=False):
                raise PortalError(429, "rate_limited")
            try:
                new_token = store.register(value) if route == "register" else store.login(value)
            finally:
                self.server.password_slots.release()
            # Rotate this browser's previous session on authentication.
            store.logout(token)
            user = store.user(new_token)
            consultation = store.consultation(user["user_id"])
            del user["user_id"]
            return self.send_json(200, {"user": user, "contact": store.contact(), "consultation": consultation}, new_token)
        if route in ("session", "logout"):
            fields(value, ())
            if route == "logout":
                store.logout(token)
                user = None
            consultation = store.consultation(user["user_id"]) if user else None
            if user:
                del user["user_id"]
            return self.send_json(200, {"user": user, "contact": store.contact(), "consultation": consultation}, "" if route == "logout" else None)
        if user is None:
            raise PortalError(401, "authentication_required")
        if route in ("queue", "manage", "invite", "price", "contact", "resolve"):
            if user["role"] not in ("staff", "admin"):
                raise PortalError(403, "forbidden")
            if route in ("invite", "price", "contact") and user["role"] != "admin":
                raise PortalError(403, "forbidden")
        if route == "purchase":
            fields(value, ("requestId", "service", "expectedPrice", "consent"))
            purchase = validate(json.dumps(dict(value, email=user["email"])).encode("utf-8"))
            result, created = store.create(purchase, user["user_id"])
            return self.send_json(201 if created else 200, result)
        if route == "orders":
            fields(value, ())
            return self.send_json(200, {"items": store.portal_orders(user["user_id"])})
        if route == "consult":
            fields(value, ("service",))
            return self.send_json(200, store.consult(user["user_id"], value["service"]))
        if route == "resolve":
            fields(value, ("id",))
            store.resolve_consultation(value["id"], user["username"])
            return self.send_json(200, {"ok": True})
        if route == "status":
            fields(value, ("orderId", "action"))
            progress = validate_progress(json.dumps(dict(value, email=user["email"])).encode("utf-8"))
            return self.send_json(200, store.progress(progress, user["user_id"]))
        if route == "queue":
            fields(value, ())
            return self.send_json(200, {"items": store.portal_orders(), "contact": store.contact(), "consultations": store.consultations()})
        if route == "invite":
            fields(value, ())
            return self.send_json(200, store.invite("staff", user["username"]))
        if route == "price":
            fields(value, ("service", "price"))
            if not isinstance(value["service"], str):
                raise PortalError(400, "invalid_request")
            store.set_price(value["service"], value["price"], user["username"])
        elif route == "contact":
            fields(value, ("wechat", "email"))
            store.set_contact(value["wechat"], value["email"], user["username"])
        elif route == "manage":
            fields(value, ("orderId", "action"), ("amount", "value"))
            action = value["action"]
            if not isinstance(action, str) or action not in ("quote", "paylink", "paid", "reopen", "confirmed", "done", "cancelled", "resolve"):
                raise PortalError(400, "invalid_action")
            if not isinstance(value["orderId"], str):
                raise PortalError(400, "invalid_request")
            allowed = {"orderId", "action"} | ({"amount", "value"} if action == "paylink" else {"amount"} if action in ("quote", "paid", "reopen") else set())
            if set(value) != allowed:
                raise PortalError(400, "invalid_fields")
            try:
                if action == "quote":
                    store.quote(value["orderId"], value["amount"], user["username"])
                else:
                    store.mutate(value["orderId"], action, value.get("amount"), value.get("value"), user["username"])
            except sqlite3.IntegrityError:
                raise PortalError(409, "request_conflict") from None
        return self.send_json(200, {"ok": True})


class BookingServer(http.server.ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 32

    def __init__(self, store, port=18761):
        self.store = store
        self.rate_lock = threading.Lock()
        self.password_slots = threading.BoundedSemaphore(4)
        self.rate_buckets = {}
        super().__init__(("127.0.0.1", port), Handler)

    def rate_limit(self, key, limit, window):
        now = time.monotonic()
        with self.rate_lock:
            self.rate_buckets = {k: v for k, v in self.rate_buckets.items() if v[0] > now}
            if key not in self.rate_buckets:
                if len(self.rate_buckets) >= 10000:
                    raise PortalError(429, "rate_limited")
                self.rate_buckets[key] = (now + window, 0)
            end, count = self.rate_buckets[key]
            if count >= limit:
                raise PortalError(429, "rate_limited")
            self.rate_buckets[key] = (end, count + 1)

    def handle_error(self, request, client_address):
        # Do not emit request context or exception data containing client input.
        print("booking request failed", file=sys.stderr)


def require_admin():
    if os.name != "posix":
        raise PermissionError("admin commands require Linux root or frameai-booking user")
    import pwd
    if os.geteuid() != 0 and pwd.getpwuid(os.geteuid()).pw_name != "frameai-booking":
        raise PermissionError("admin commands require root or frameai-booking user")


def require_root():
    if os.name != "posix" or os.geteuid() != 0:
        raise PermissionError("account administration requires Linux root")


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
    commands.add_parser("invite").add_argument("role", choices=("admin", "staff"))
    commands.add_parser("disable").add_argument("username")
    args = parser.parse_args(argv)
    if args.command in ("invite", "disable"):
        require_root()
    elif args.command != "serve":
        require_admin()
    cli_actor = "cli:" + str(os.geteuid()) if os.name == "posix" else "cli"
    store = Store(os.environ.get("FRAMEAI_DB", DEFAULT_DB))
    if args.command == "serve":
        with BookingServer(store, args.port) as server:
            server.serve_forever()
        return
    if args.command == "prices":
        print(json.dumps(store.catalog(), ensure_ascii=False))
        return
    if args.command in ("invite", "disable"):
        result = store.invite(args.role) if args.command == "invite" else store.disable(args.username)
        print(json.dumps(result, ensure_ascii=False))
        return
    if args.command == "price":
        print(json.dumps(store.set_price(args.service, args.amount, cli_actor), ensure_ascii=False))
        return
    if args.command == "quote":
        print(json.dumps(store.quote(args.order_id, args.amount, cli_actor), ensure_ascii=False))
        return
    if args.command == "prune":
        print(json.dumps({"deleted": store.prune()}))
        return
    if args.command in ("list", "queue"):
        result = store.orders(args.limit, queue=args.command == "queue")
    elif args.command == "show":
        result = store.show(args.order_id)
    elif args.command == "contact":
        result = store.mutate(args.order_id, "contact", value=(args.kind, args.value), actor=cli_actor)
    elif args.command in ("paylink", "paid", "reopen"):
        result = store.mutate(args.order_id, args.command, args.amount, getattr(args, "url", None), actor=cli_actor)
    else:
        result = store.mutate(args.order_id, args.status, actor=cli_actor)
    print(json.dumps(result, ensure_ascii=False))



if __name__ == "__main__":
    try:
        main()
    except (PermissionError, OSError, sqlite3.Error, ValueError):
        print("booking command failed; check permissions, database and configuration", file=sys.stderr)
        sys.exit(1)

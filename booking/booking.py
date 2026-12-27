#!/usr/bin/env python3
"""Loopback booking service, authenticated portal and restricted CLI (Python 3.10+)."""
import argparse
import contextlib
from decimal import Decimal, ROUND_HALF_UP
import hashlib
import hmac
import http.server
import ipaddress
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
DESKTOP_SERVICE_IDS = SERVICE_IDS
SERVICE_IDS = (*DESKTOP_SERVICE_IDS, "registration-help")
GUIDANCE_IDS = {"install", "setup", "registration-help"}
SERVICES = {service: (service, {"install": 29, "setup": 59, "registration-help": 10}.get(service)) for service in SERVICE_IDS}
SCHEMA_VERSION = 12
MEMBERSHIPS = set(SERVICE_IDS) - GUIDANCE_IDS - {"codex-credits"}
CHATGPT_MEMBERSHIPS = {"chatgpt-plus", "chatgpt-pro-100", "chatgpt-pro-200", "chatgpt-pro-500", "chatgpt-go"}
REGIONS = ("US", "PH", "CL", "JP", "EG", "DE", "MX", "SE")
PURPOSES = ("open", "upgrade", "renew")
PAYMENT_RETRY_SECONDS = 60
PAYMENT_LIFETIME_SECONDS = 900
PAYMENT_RECONCILE_SECONDS = 86400
HOSTED_OPEN_SECONDS = 7200
HOSTED_PREFIX = ORIGIN + "/api/zpay/pay/"
MAX_NOTIFY_BODY = 32768
MAX_BODY = 1024
MAX_PRICING_BODY = 8192
PRICING_SETTINGS = ("fx", "fundingPct", "serviceUsd", "cardUsd", "collectionCny", "collectionPct")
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


def checked_terms(value):
    fee, minutes = value["fee"], value["minutes"]
    if not (type(fee) is int and 0 <= fee <= 9999 and type(minutes) is int and 1 <= minutes <= 10080):
        raise PortalError(400, "invalid_offer")
    return fee, minutes


def checked_selection(value):
    fields(value, ("region", "purpose", "minutes"), ("fee", "autoSubmit"))
    checked_terms(dict(value, fee=value.get("fee", 0)))
    if value["purpose"] not in PURPOSES or value["region"] not in ("default", *REGIONS):
        raise PortalError(400, "invalid_selection")
    if "autoSubmit" in value and type(value["autoSubmit"]) is not bool:
        raise PortalError(400, "invalid_selection")
    return {key: item for key, item in value.items() if key != "autoSubmit" or item}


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


def validate_progress(raw, *, portal=False):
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
    actions = ("read", "support", "reported", "target_same", "target_contact") if portal else ("read", "support", "reported")
    if not isinstance(value["action"], str) or value["action"] not in actions:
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
    def __init__(self, path, gateway=None):
        if gateway is not None and gateway.mode not in ("alipay", "zpay"):
            raise ValueError("unsupported gateway")
        self.gateway = gateway
        self.checkout_mode = gateway.mode if gateway is not None else "manual"
        self.hosted = self.checkout_mode == "zpay" and getattr(gateway, "hosted", False) is True
        self.gateway_binding = token_digest(json.dumps([gateway.gateway, gateway.app_id, gateway.seller_id], separators=(",", ":"))) if gateway is not None else None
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
        # SQLite must disable FK enforcement before BEGIN for parent-table rebuilds.
        # Only this private migration connection disables it; validate before commit.
        with self.connection(foreign_keys=False) as db:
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
            if version < 4:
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
            if version < 5:
                db.execute("""CREATE TABLE payment_intents (
                    order_id TEXT PRIMARY KEY REFERENCES orders(order_id) ON DELETE CASCADE,
                    out_trade_no TEXT NOT NULL UNIQUE, gateway_binding TEXT NOT NULL,
                    amount_fen INTEGER NOT NULL CHECK(typeof(amount_fen)='integer' AND amount_fen>0),
                    state TEXT NOT NULL CHECK(state IN ('creating','waiting','review','paid')),
                    trade_no TEXT UNIQUE, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
                    next_query_at INTEGER NOT NULL, last_recheck_at INTEGER NOT NULL DEFAULT 0)""")
            if version < 6:
                db.execute("""ALTER TABLE payment_intents ADD COLUMN provider TEXT NOT NULL
                    DEFAULT 'alipay' CHECK(provider IN ('alipay','zpay'))""")
                db.execute("""CREATE TABLE membership_offers (
                    service TEXT PRIMARY KEY REFERENCES catalog(service),
                    fee INTEGER NOT NULL CHECK(fee BETWEEN 0 AND 9999),
                    minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND 10080))""")
                db.executemany("INSERT INTO membership_offers VALUES (?,0,30)", [(s,) for s in sorted(MEMBERSHIPS)])
                db.execute("""CREATE TABLE regional_prices (
                    service TEXT NOT NULL REFERENCES membership_offers(service),
                    region TEXT NOT NULL, price INTEGER NOT NULL CHECK(price BETWEEN 1 AND 100000),
                    PRIMARY KEY(service,region))""")
                db.execute("""CREATE TABLE fulfillments (
                    order_id TEXT PRIMARY KEY REFERENCES portal_order_owners(order_id) ON DELETE CASCADE,
                    region TEXT NOT NULL, purpose TEXT NOT NULL, fee INTEGER NOT NULL, minutes INTEGER NOT NULL,
                    cdk TEXT UNIQUE, claimed_at INTEGER CHECK(claimed_at IS NULL OR cdk IS NOT NULL))""")
            if version < 7:
                db.execute("""ALTER TABLE fulfillments ADD COLUMN auto_submit INTEGER NOT NULL
                    DEFAULT 0 CHECK(auto_submit IN (0,1))""")
            if version < 8:
                db.execute("CREATE TABLE IF NOT EXISTS private_pricing_settings (id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL)")
                defaults = dict.fromkeys(PRICING_SETTINGS, 0)
                defaults["fx"] = None
                db.execute("INSERT OR IGNORE INTO private_pricing_settings VALUES (1,?)", (json.dumps(defaults),))
                db.execute("""CREATE TABLE IF NOT EXISTS private_regional_costs (
                    service TEXT NOT NULL, region TEXT NOT NULL, cost_usd TEXT,
                    commission_cny TEXT NOT NULL, PRIMARY KEY(service,region))""")
                db.execute("""CREATE TABLE IF NOT EXISTS order_profit_snapshots (
                    order_id TEXT PRIMARY KEY REFERENCES orders(order_id) ON DELETE CASCADE,
                    data TEXT NOT NULL)""")
            if version < 9:
                self._expand_service_checks(db)
                db.execute("INSERT OR IGNORE INTO catalog VALUES ('registration-help',10)")
            if version < 10:
                db.execute("""CREATE TABLE order_execution (
                    order_id TEXT PRIMARY KEY REFERENCES orders(order_id) ON DELETE CASCADE,
                    revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>=0),
                    state TEXT NOT NULL CHECK(state IN ('ready','started','submitted','hold','done')),
                    channel TEXT NOT NULL CHECK(channel IN ('','manual','partner')),
                    receipt TEXT COLLATE NOCASE UNIQUE,
                    reason TEXT NOT NULL CHECK(reason IN ('','account','region','balance','unknown','rejected')),
                    updated_at INTEGER NOT NULL)""")
                # Previously the operator could have submitted externally before
                # recording anything. Reconcile all legacy orders already in progress.
                db.execute("""INSERT INTO order_execution
                    SELECT f.order_id,0,CASE WHEN p.stage='done' THEN 'done' ELSE
                        COALESCE((SELECT a.action FROM portal_audit a WHERE a.order_id=f.order_id
                         AND a.action IN ('submitted','hold') ORDER BY audit_id DESC LIMIT 1),'hold') END,
                        '',NULL,'unknown',o.updated_at
                    FROM fulfillments f JOIN orders o USING(order_id) JOIN order_progress p USING(order_id)
                    WHERE f.claimed_at IS NOT NULL AND p.stage IN ('processing','done')""")
            if version < 11:
                db.execute("""CREATE TABLE order_handoff (
                    order_id TEXT PRIMARY KEY REFERENCES orders(order_id) ON DELETE CASCADE,
                    email TEXT NOT NULL, same INTEGER NOT NULL CHECK(same IN (0,1)),
                    subscription TEXT NOT NULL CHECK(subscription IN ('inactive','active','unknown')),
                    revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision>=1),
                    submitted_at INTEGER NOT NULL)""")
            if version < 12:
                db.execute("""CREATE TABLE order_redemption (
                    order_id TEXT PRIMARY KEY REFERENCES orders(order_id) ON DELETE CASCADE,
                    phase TEXT NOT NULL CHECK(phase IN ('reserve','reserved','sent','reported','verified','done')),
                    supply_ref TEXT COLLATE NOCASE UNIQUE,
                    reference TEXT)""")
            if [tuple(row) for row in db.execute("PRAGMA integrity_check")] != [("ok",)]:
                raise sqlite3.IntegrityError("database integrity check failed")
            if db.execute("PRAGMA foreign_key_check").fetchone() is not None:
                raise sqlite3.IntegrityError("database foreign key check failed")
            db.execute(f"PRAGMA user_version={SCHEMA_VERSION}")

    @staticmethod
    def _expand_service_checks(db):
        """Rebuild parents without renaming old parents or cascading child rows."""
        ids = ",".join("'" + service + "'" for service in SERVICE_IDS)
        for table in ("orders", "catalog"):
            sql = db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()[0]
            sql, count = re.subn(r"CHECK\(service IN \([^)]+\)\)", f"CHECK(service IN ({ids}))", sql)
            if count != 1:
                raise sqlite3.IntegrityError("unsupported service constraint")
            sql, count = re.subn(r'^CREATE TABLE (?:"' + table + r'"|' + table + r')(?=\s*\()',
                                "CREATE TABLE " + table + "_v9", sql, count=1, flags=re.I)
            if count != 1:
                raise sqlite3.IntegrityError("unsupported table definition")
            objects = [row[0] for row in db.execute("""SELECT sql FROM sqlite_master
                WHERE tbl_name=? AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type,name""", (table,))]
            db.execute(sql)
            db.execute(f"INSERT INTO {table}_v9 SELECT * FROM {table}")
            db.execute(f"DROP TABLE {table}")
            db.execute(f"ALTER TABLE {table}_v9 RENAME TO {table}")
            for statement in objects:
                db.execute(statement)

    def catalog(self, offers=False):
        with self.connection() as db:
            db.execute("BEGIN")
            prices = dict(db.execute("SELECT service,price FROM catalog"))
            items = {s: {"id": s, "price": prices[s]} for s in (SERVICE_IDS if offers else DESKTOP_SERVICE_IDS)}
            if offers:
                for s, fee, minutes in db.execute("SELECT service,fee,minutes FROM membership_offers"):
                    items[s]["offer"] = {"fee": fee, "minutes": minutes, "regions": []}
                for s, region, price in db.execute("SELECT service,region,price FROM regional_prices ORDER BY region"):
                    if s in CHATGPT_MEMBERSHIPS:
                        items[s]["offer"]["regions"].append({"region": region, "price": price})
        return {"items": list(items.values())}

    def _pricing(self, db):
        settings = json.loads(db.execute("SELECT data FROM private_pricing_settings WHERE id=1").fetchone()[0])
        rows = []
        for row in db.execute("""SELECT p.service,p.region,p.price,c.cost_usd,c.commission_cny
                FROM regional_prices p LEFT JOIN private_regional_costs c USING(service,region)
                ORDER BY p.service,p.region"""):
            if row["service"] in CHATGPT_MEMBERSHIPS and row["region"] in REGIONS:
                rows.append({"service": row["service"], "region": row["region"], "price": row["price"],
                             "costUsd": float(row["cost_usd"]) if row["cost_usd"] is not None else None,
                             "commissionCny": float(row["commission_cny"] or 0)})
        regional_services = {row["service"] for row in rows}
        for row in db.execute("""SELECT p.service,p.price,c.cost_usd,c.commission_cny FROM catalog p
                LEFT JOIN private_regional_costs c ON c.service=p.service AND c.region='default'
                WHERE p.price IS NOT NULL ORDER BY p.service"""):
            if row["service"] not in regional_services:
                rows.append({"service": row["service"], "region": "default", "price": row["price"],
                             "costUsd": float(row["cost_usd"]) if row["cost_usd"] is not None else None,
                             "commissionCny": float(row["commission_cny"] or 0)})
        rows.sort(key=lambda row: (row["service"], row["region"]))
        data = [settings, rows, [tuple(r) for r in db.execute("SELECT * FROM catalog ORDER BY service")],
                [tuple(r) for r in db.execute("SELECT * FROM membership_offers ORDER BY service")]]
        revision = token_digest(json.dumps(data, sort_keys=True, separators=(",", ":")))
        return {"revision": revision, "settings": settings, "rows": rows}

    def pricing(self):
        with self.connection() as db:
            db.execute("BEGIN")
            return self._pricing(db)

    def _check_pricing_revision(self, db, revision):
        if not isinstance(revision, str) or revision != self._pricing(db)["revision"]:
            raise PortalError(409, "pricing_changed")

    @staticmethod
    def _pricing_number(value, places=2, nullable=False, percent=False):
        if nullable and value is None:
            return None
        if type(value) not in (int, float):
            raise PortalError(400, "invalid_pricing")
        number = Decimal(str(value))
        if (not number.is_finite() or number < 0 or number > (Decimal("99.99") if percent else Decimal("100000"))
                or number != number.quantize(Decimal(1).scaleb(-places)) or (places == 6 and number == 0)):
            raise PortalError(400, "invalid_pricing")
        return float(number)

    def save_pricing(self, value, actor=None):
        """Atomically seed/edit private inputs and all enabled regional prices."""
        fields(value, ("revision", "settings", "rows"))
        fields(value["settings"], PRICING_SETTINGS)
        settings = {key: self._pricing_number(value["settings"][key], 6 if key == "fx" else 2,
                    nullable=key == "fx", percent=key.endswith("Pct")) for key in PRICING_SETTINGS}
        if not isinstance(value["rows"], list) or len(value["rows"]) > len(CHATGPT_MEMBERSHIPS) * len(REGIONS) + len(SERVICE_IDS):
            raise PortalError(400, "invalid_pricing")
        checked = {}
        for row in value["rows"]:
            fields(row, ("service", "region", "price", "costUsd", "commissionCny"))
            service, region = row["service"], row["region"]
            if (not isinstance(service, str) or service not in SERVICES or
                    not isinstance(region, str) or region not in (*REGIONS, "default") or
                    (region != "default" and service not in CHATGPT_MEMBERSHIPS) or (service, region) in checked or
                    row["price"] is None or not valid_price(row["price"])):
                raise PortalError(400, "invalid_pricing")
            checked[service, region] = (row["price"], self._pricing_number(row["costUsd"], nullable=True),
                                        self._pricing_number(row["commissionCny"]))
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            self._check_pricing_revision(db, value["revision"])
            enabled = {(r["service"], r["region"]) for r in self._pricing(db)["rows"]}
            fees = dict(db.execute("SELECT service,fee FROM membership_offers"))
            if set(checked) != enabled or any(price <= fees.get(service, 0) for (service, _), (price, _, _) in checked.items()):
                raise PortalError(400, "invalid_pricing")
            db.execute("UPDATE private_pricing_settings SET data=? WHERE id=1", (json.dumps(settings, sort_keys=True),))
            for (service, region), (price, cost, commission) in checked.items():
                if region == "default":
                    db.execute("UPDATE catalog SET price=? WHERE service=?", (price, service))
                else:
                    db.execute("UPDATE regional_prices SET price=? WHERE service=? AND region=?", (price, service, region))
                db.execute("""INSERT INTO private_regional_costs VALUES (?,?,?,?)
                    ON CONFLICT(service,region) DO UPDATE SET cost_usd=excluded.cost_usd,commission_cny=excluded.commission_cny""",
                    (service, region, str(cost) if cost is not None else None, str(commission)))
            self.audit(db, actor, "pricing")
            return self._pricing(db)

    def _snapshot_profit(self, db, order_id, service, region, total):
        row = db.execute("SELECT cost_usd,commission_cny FROM private_regional_costs WHERE service=? AND region=?",
                         (service, region)).fetchone()
        settings = json.loads(db.execute("SELECT data FROM private_pricing_settings WHERE id=1").fetchone()[0])
        if row is None or row["cost_usd"] is None or settings["fx"] is None:
            return
        data = {"settings": settings, "costUsd": row["cost_usd"], "commissionCny": row["commission_cny"], "total": total}
        db.execute("INSERT INTO order_profit_snapshots VALUES (?,?)", (order_id, json.dumps(data)))

    @staticmethod
    def _profit(data):
        snapshot = json.loads(data)
        settings = {key: Decimal(str(value)) for key, value in snapshot["settings"].items()}
        total, commission = Decimal(str(snapshot["total"])), Decimal(snapshot["commissionCny"])
        cost = ((Decimal(snapshot["costUsd"]) + settings["serviceUsd"] + settings["cardUsd"]) * settings["fx"] /
                (1 - settings["fundingPct"] / 100) + settings["collectionCny"] + total * settings["collectionPct"] / 100 + commission)
        cost = cost.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        profit = total - cost
        cents = lambda n: float(n.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))
        return {"costCny": cents(cost), "commissionCny": cents(commission), "profitCny": cents(profit),
                "marginPct": cents(profit / total * 100)}

    def set_offer(self, value, actor):
        fields(value, ("service", "fee", "minutes", "regions"), ("revision",))
        service, regions = value["service"], value["regions"]
        fee, minutes = checked_terms(value)
        if (not isinstance(service, str) or service not in MEMBERSHIPS or
                not isinstance(regions, list) or len(regions) > len(REGIONS) or
                (service not in CHATGPT_MEMBERSHIPS and regions)):
            raise PortalError(400, "invalid_offer")
        enabled = {}
        for entry in regions:
            fields(entry, ("region", "price"))
            region, price = entry["region"], entry["price"]
            if (region not in REGIONS or region in enabled or price is None or
                    not valid_price(price) or price <= fee):
                raise PortalError(400, "invalid_offer")
            enabled[region] = price
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            if "revision" in value:
                self._check_pricing_revision(db, value["revision"])
            default = db.execute("SELECT price FROM catalog WHERE service=?", (service,)).fetchone()[0]
            if default is not None and default <= fee:
                raise PortalError(400, "invalid_offer")
            db.execute("UPDATE membership_offers SET fee=?,minutes=? WHERE service=?", (fee, minutes, service))
            db.execute("DELETE FROM regional_prices WHERE service=?", (service,))
            db.executemany("INSERT INTO regional_prices VALUES (?,?,?)",
                           [(service, region, price) for region, price in enabled.items()])
            self.audit(db, actor, "offer")

    def set_price(self, service, price, actor=None, *, revision=None):
        if service not in SERVICES or not valid_price(price):
            raise ValueError("invalid price")
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            if revision is not None:
                self._check_pricing_revision(db, revision)
            terms = db.execute("SELECT fee FROM membership_offers WHERE service=?", (service,)).fetchone()
            if terms and price is not None and price <= terms[0]:
                raise ValueError("price must exceed the included service fee")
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
            # ZPAY requires the purchaser's current IP. A quote is created by staff.
            automatic = self.checkout_mode == "alipay" and db.execute("SELECT 1 FROM portal_order_owners WHERE order_id=?", (order_id,)).fetchone() is not None
            if automatic:
                self._new_intent(db, order_id, price)
        if automatic:
            self._precreate(order_id)
        return self.show(order_id)

    @contextlib.contextmanager
    def connection(self, *, foreign_keys=True):
        db = sqlite3.connect(self.path, timeout=5)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA secure_delete=ON")
        db.execute("PRAGMA foreign_keys=" + ("ON" if foreign_keys else "OFF"))
        try:
            with db:
                yield db
        finally:
            db.close()

    def create(self, value, owner=None, *, client_ip=None, contact_email=None):
        choice = checked_selection(value["selection"]) if "selection" in value else None
        if choice and (not owner or value["service"] not in MEMBERSHIPS or value.get("expectedPrice") is None):
            raise PortalError(400, "invalid_selection")
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            if contact_email is not None:
                try:
                    validate_email(contact_email)
                except InvalidBooking:
                    raise PortalError(400, "invalid_contact") from None
                account = db.execute("SELECT email FROM portal_users WHERE user_id=?", (owner,)).fetchone()
                if account is None:
                    raise PortalError(401, "authentication_required")
                if account["email"] and account["email"] != contact_email:
                    raise PortalError(409, "contact_changed")
                if value["email"] != contact_email or value.get("consent") is not True:
                    raise PortalError(400, "invalid_contact")
                # The first binding commits with the order. The write lock makes
                # concurrent checkouts observe the winner before checking again.
                if not account["email"]:
                    db.execute("UPDATE portal_users SET email=? WHERE user_id=? AND email=''", (contact_email, owner))
            old = db.execute("SELECT * FROM orders WHERE request_id=?", (value["requestId"],)).fetchone()
            if old:
                binding = db.execute("SELECT user_id FROM portal_order_owners WHERE order_id=?", (old["order_id"],)).fetchone()
                if (binding[0] if binding else None) != owner:
                    raise Conflict()
                if old["service"] != value["service"] or old["email"] != value["email"]:
                    raise Conflict()
                options = db.execute("SELECT region,purpose,fee,minutes,auto_submit FROM fulfillments WHERE order_id=?",
                                     (old["order_id"],)).fetchone()
                previous = None
                if options:
                    previous = {key: options[key] for key in ("region", "purpose", "fee", "minutes")}
                    if options["auto_submit"]:
                        previous["autoSubmit"] = True
                if choice is not None and options and "fee" not in choice:
                    choice["fee"] = options["fee"]
                if (previous != choice or
                        (choice and old["receipt_price"] != value["expectedPrice"])):
                    raise Conflict()
                # Idempotent response is the original receipt, even after admin updates.
                return {"orderId": old["order_id"], "price": old["receipt_price"], "status": "pending"}, False
            order_id, now = str(uuid.uuid4()), int(time.time())
            price = db.execute("SELECT price FROM catalog WHERE service=?", (value["service"],)).fetchone()[0]
            regional = value["service"] in CHATGPT_MEMBERSHIPS and db.execute(
                "SELECT 1 FROM regional_prices WHERE service=? LIMIT 1", (value["service"],)).fetchone()
            if owner is not None and not choice and price is not None and regional:
                raise PriceChanged()
            if choice:
                terms = db.execute("SELECT fee,minutes FROM membership_offers WHERE service=?",
                                   (value["service"],)).fetchone()
                if not terms or terms["minutes"] != choice["minutes"] or (
                        "fee" in choice and terms["fee"] != choice["fee"]):
                    raise PriceChanged()
                choice["fee"] = terms["fee"]
                # Explicit membership checkouts must use an enabled region.
                if choice["region"] == "default" and regional:
                    raise PriceChanged()
                if choice["region"] != "default":
                    if value["service"] not in CHATGPT_MEMBERSHIPS:
                        raise PriceChanged()
                    region = db.execute("SELECT price FROM regional_prices WHERE service=? AND region=?",
                                        (value["service"], choice["region"])).fetchone()
                    if region is None:
                        raise PriceChanged()
                    price = region["price"]
                if price is None or price <= terms["fee"]:
                    raise PriceChanged()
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
                if choice:
                    db.execute("""INSERT INTO fulfillments(order_id,region,purpose,fee,minutes,auto_submit)
                                  VALUES (?,?,?,?,?,?)""", (order_id, choice["region"], choice["purpose"],
                                                       choice["fee"], choice["minutes"], int(choice.get("autoSubmit", False))))
            if price is not None:
                self._snapshot_profit(db, order_id, value["service"], choice["region"] if choice else "default", price)
            if self.gateway is not None and owner is not None and price is not None:
                if self.checkout_mode == "zpay":
                    # Only the purchase location in the loopback proxy supplies this value.
                    if not isinstance(client_ip, str) or "%" in client_ip:
                        raise PortalError(503, "temporarily_unavailable")
                    try:
                        client_ip = str(ipaddress.ip_address(client_ip))
                    except ValueError:
                        raise PortalError(503, "temporarily_unavailable") from None
                self._new_intent(db, order_id, price)
        if self.gateway is not None and owner is not None and price is not None and not self.hosted:
            self._precreate(order_id, client_ip)
        return {"orderId": order_id, "price": price, "status": "pending"}, True

    def _new_intent(self, db, order_id, price):
        now = int(time.time())
        number = (str(10**31 + secrets.randbelow(9 * 10**31)) if self.checkout_mode == "zpay"
                  else order_id.replace("-", ""))
        db.execute("""INSERT INTO payment_intents(order_id,out_trade_no,gateway_binding,amount_fen,state,
                    trade_no,created_at,expires_at,next_query_at,provider) VALUES (?,?,?,?,'creating',NULL,?,?,?,?)""",
                   (order_id, number, self.gateway_binding, price * 100, now,
                    now + PAYMENT_LIFETIME_SECONDS, now + PAYMENT_RETRY_SECONDS, self.checkout_mode))
        if self.hosted:
            self._open_hosted(db, order_id, now)

    @staticmethod
    def _open_hosted(db, order_id, now):
        # Until first use there's no upstream order to query. Never store a
        # merchant signature in the database, the storefront API or the QR.
        url = HOSTED_PREFIX + secrets.token_hex(24)
        db.execute("UPDATE order_progress SET stage='awaiting_payment',payment_url=? WHERE order_id=?",
                   (url, order_id))
        db.execute("""UPDATE payment_intents SET state='waiting',expires_at=?,
                      next_query_at=created_at+? WHERE order_id=?""",
                   (now + HOSTED_OPEN_SECONDS, PAYMENT_RECONCILE_SECONDS, order_id))

    def restore_unissued(self, order_id):
        """Operator-only recovery of an orphaned mapi intent, never a new trade.

        No HTTP route. Require two independent facts: no link was ever delivered
        and an authenticated provider lookup explicitly found no such order.
        """
        if not self.hosted:
            raise ValueError("hosted checkout disabled")

        def unissued(db):
            now = int(time.time())
            row = db.execute("""SELECT i.out_trade_no, i.amount_fen FROM payment_intents i
                JOIN orders o USING(order_id) JOIN order_progress p USING(order_id)
                JOIN portal_order_owners x USING(order_id)
                WHERE i.order_id=? AND i.provider='zpay' AND i.gateway_binding=?
                AND i.state='review' AND i.trade_no IS NULL AND i.amount_fen=o.price*100
                AND p.stage='pending' AND p.payment_url IS NULL AND i.created_at BETWEEN ? AND ?""",
                (order_id, self.gateway_binding, now - PAYMENT_RECONCILE_SECONDS + HOSTED_OPEN_SECONDS
                 + PAYMENT_LIFETIME_SECONDS, now - PAYMENT_RETRY_SECONDS)).fetchone()
            if not row:
                raise ValueError("ineligible payment")
            return tuple(row)

        with self.connection() as db:
            original = unissued(db)
        if self.gateway.query_not_found(original[0]) is not True:
            raise ValueError("payment not confirmed absent")
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            if original != unissued(db):
                raise ValueError("payment changed")
            now = int(time.time())
            self._open_hosted(db, order_id, now)
            db.execute("UPDATE orders SET updated_at=? WHERE order_id=?", (now, order_id))
            self.audit(db, "operator", "restore_unissued", order_id)

    def hosted_destination(self, token):
        if self.checkout_mode != "zpay" or not re.fullmatch("[0-9a-f]{48}", token):
            raise OrderNotFound()
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            now = int(time.time())
            row = db.execute("""SELECT i.order_id, i.out_trade_no, i.amount_fen, o.service
                FROM order_progress p JOIN payment_intents i USING(order_id) JOIN orders o USING(order_id)
                WHERE p.payment_url=? AND p.stage='awaiting_payment' AND i.provider='zpay'
                AND i.state='waiting' AND i.gateway_binding=? AND i.trade_no IS NULL
                AND i.amount_fen=o.price*100 AND i.expires_at>?""",
                (HOSTED_PREFIX + token, self.gateway_binding, now)).fetchone()
            if row is None:
                raise OrderNotFound()
            # Repeat scans always use the same merchant number and amount.
            destination = self.gateway.hosted_url(row["out_trade_no"], row["amount_fen"],
                                                   "FrameAI " + row["service"])
            if not destination.startswith("https://zpayz.cn/submit.php?") or "\r" in destination or "\n" in destination:
                raise ValueError("invalid cashier destination")
            db.execute("""UPDATE payment_intents SET expires_at=min(expires_at,?),
                          next_query_at=min(next_query_at,?) WHERE order_id=?""",
                       (now + PAYMENT_LIFETIME_SECONDS, now + PAYMENT_RETRY_SECONDS, row["order_id"]))
        return destination

    def _payment_fields(self, db, order_id, *, staff=False):
        row = db.execute("SELECT state,gateway_binding,expires_at,provider,out_trade_no,created_at FROM payment_intents WHERE order_id=?", (order_id,)).fetchone()
        if row is None:
            return {}
        state = row["state"]
        if state != "paid" and (row["gateway_binding"] != self.gateway_binding or row["expires_at"] <= int(time.time())):
            state = "review"
        result = {"paymentMode": row["provider"], "paymentState": state}
        if row["provider"] == "zpay" and state in ("waiting", "review"):
            event = self._issuance_event(db, order_id)
            if state == "waiting" and event and event["action"] == "zpay_link":
                result["paymentDisplay"] = "link"
            if state == "review" and row["state"] == "review" and event and event["action"] == "zpay_balance":
                result["paymentIssue"] = "balance" if staff else "unavailable"
                if (not staff and not self.hosted and row["gateway_binding"] == self.gateway_binding
                        and row["created_at"] > int(time.time()) - PAYMENT_RECONCILE_SECONDS + PAYMENT_LIFETIME_SECONDS):
                    result["canRequestQr"] = True
        if staff:
            result["merchantOrder"] = row["out_trade_no"]
        return result

    @staticmethod
    def _issuance_event(db, order_id):
        return db.execute("""SELECT audit_id,action FROM portal_audit WHERE order_id=?
            AND action IN ('zpay_balance','zpay_retry','zpay_link')
            ORDER BY audit_id DESC LIMIT 1""", (order_id,)).fetchone()

    def retry_code(self, order_id, owner, client_ip):
        """Only an explicit no-funds refusal can qualify for a fresh request."""
        if self.checkout_mode != "zpay" or self.hosted or not isinstance(order_id, str):
            raise Conflict()
        if not isinstance(client_ip, str) or "%" in client_ip:
            raise PortalError(503, "temporarily_unavailable")
        try:
            client_ip = str(ipaddress.ip_address(client_ip))
        except ValueError:
            raise PortalError(503, "temporarily_unavailable") from None

        def eligible(db):
            row = db.execute("""SELECT i.out_trade_no,i.amount_fen FROM payment_intents i
                JOIN orders o USING(order_id) JOIN order_progress p USING(order_id)
                JOIN portal_order_owners x USING(order_id)
                WHERE i.order_id=? AND x.user_id=? AND i.gateway_binding=? AND i.provider='zpay'
                AND i.state='review' AND i.trade_no IS NULL AND i.amount_fen=o.price*100
                AND p.stage='pending' AND p.payment_url IS NULL AND i.created_at>?""",
                (order_id, owner, self.gateway_binding, int(time.time()) - PAYMENT_RECONCILE_SECONDS
                 + PAYMENT_LIFETIME_SECONDS)).fetchone()
            event = self._issuance_event(db, order_id) if row else None
            if not event or event["action"] != "zpay_balance":
                raise Conflict()
            return row["out_trade_no"], row["amount_fen"], event["audit_id"]

        with self.connection() as db:
            before = eligible(db)
        try:
            if self.gateway.query_not_found(before[0]) is not True:
                raise ValueError()
        except ValueError:
            raise PortalError(503, "temporarily_unavailable") from None
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            if eligible(db) != before:
                raise Conflict()
            now = int(time.time())
            db.execute("""UPDATE payment_intents SET state='creating',expires_at=?,next_query_at=?
                          WHERE order_id=?""", (now + PAYMENT_LIFETIME_SECONDS, now + PAYMENT_RETRY_SECONDS, order_id))
            self.audit(db, "owner", "zpay_retry", order_id)
        self._precreate(order_id, client_ip)
        return {"ok": True}

    def _precreate(self, order_id, client_ip=None):
        # Never replay an ambiguous create. A confirmed balance refusal has
        # a separate owner flow. Timeouts and crashes are query-only.
        with self.connection() as db:
            row = db.execute("SELECT i.*,o.service FROM payment_intents i JOIN orders o USING(order_id) WHERE order_id=?", (order_id,)).fetchone()
        if not row or row["state"] != "creating":
            return
        if row["provider"] == "zpay":
            from zpay_gateway import ZpayInsufficientBalance
        try:
            subject = "FrameAI " + row["service"] + " " + order_id[-8:]
            args = (row["out_trade_no"], row["amount_fen"], subject)
            if row["provider"] == "zpay":
                url = self.gateway.precreate(*args, client_ip)
            else:
                url = self.gateway.precreate(*args)
            if not isinstance(url, str) or not (
                    re.fullmatch(r"https://qr\.alipay\.com/[A-Za-z0-9_-]{6,160}", url) or
                    (row["provider"] == "zpay" and re.fullmatch(r"https://zpayz\.cn/pay/[A-Za-z0-9/_-]{1,160}", url))):
                raise ValueError("invalid gateway payment link")
        except Exception as exc:
            with self.connection() as db:
                changed = db.execute("UPDATE payment_intents SET state='review' WHERE order_id=? AND state='creating'", (order_id,))
                if changed.rowcount and row["provider"] == "zpay" and isinstance(exc, ZpayInsufficientBalance):
                    self.audit(db, "zpay", "zpay_balance", order_id)
            return
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            state = db.execute("SELECT state FROM payment_intents WHERE order_id=?", (order_id,)).fetchone()
            if state is not None and state[0] == "creating":
                # A malformed/reused provider URL must not strand an intent in
                # creating. Preserve it for query reconciliation without reissue.
                try:
                    db.execute("UPDATE order_progress SET stage='awaiting_payment',payment_url=? WHERE order_id=?", (url, order_id))
                except sqlite3.IntegrityError:
                    db.execute("UPDATE payment_intents SET state='review' WHERE order_id=?", (order_id,))
                else:
                    db.execute("UPDATE payment_intents SET state='waiting' WHERE order_id=?", (order_id,))
                    if row["provider"] == "zpay" and getattr(url, "qr", True) is False:
                        self.audit(db, "zpay", "zpay_link", order_id)

    def accept_payment(self, result):
        if (not isinstance(result, dict) or set(result) != {"out_trade_no", "trade_no", "amount_fen"}
                or not isinstance(result["out_trade_no"], str) or not isinstance(result["trade_no"], str)
                or not result["trade_no"] or len(result["trade_no"]) > 128
                or type(result["amount_fen"]) is not int):
            raise ValueError("invalid verified payment")
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            intent = db.execute("SELECT * FROM payment_intents WHERE out_trade_no=?", (result["out_trade_no"],)).fetchone()
            if (intent is None or intent["gateway_binding"] != self.gateway_binding
                    or self.gateway is None or intent["amount_fen"] != result["amount_fen"]):
                raise ValueError("payment mismatch")
            order = self._order(db, intent["order_id"])
            if order["price"] * 100 != result["amount_fen"]:
                raise ValueError("order amount mismatch")
            if intent["state"] == "paid":
                if intent["trade_no"] != result["trade_no"]:
                    raise ValueError("transaction mismatch")
                return
            if order["stage"] not in ("pending", "awaiting_payment"):
                raise ValueError("invalid payment stage")
            db.execute("UPDATE payment_intents SET state='paid',trade_no=? WHERE order_id=?", (result["trade_no"], intent["order_id"]))
            db.execute("UPDATE order_progress SET stage='paid' WHERE order_id=?", (intent["order_id"],))
            db.execute("UPDATE orders SET updated_at=? WHERE order_id=?", (int(time.time()), intent["order_id"]))
            self._issue_code(db, intent["order_id"])
            self.audit(db, self.checkout_mode, "payment_verified", intent["order_id"])

    def _issue_code(self, db, order_id):
        # A reference for the order owner, never a bearer token or proof of payment.
        alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        code = "FA-" + "-".join("".join(secrets.choice(alphabet) for _ in range(5)) for _ in range(4))
        db.execute("UPDATE fulfillments SET cdk=? WHERE order_id=? AND cdk IS NULL", (code, order_id))
        submitted = db.execute("""UPDATE fulfillments SET claimed_at=?
            WHERE order_id=? AND auto_submit=1 AND claimed_at IS NULL AND cdk IS NOT NULL""",
            (int(time.time()), order_id))
        if submitted.rowcount:
            self.audit(db, "owner", "auto_submit", order_id)

    @staticmethod
    def _fulfillment_fields(db, order_id, *, include_code=False):
        row = db.execute("SELECT * FROM fulfillments WHERE order_id=?", (order_id,)).fetchone()
        if not row:
            return {}
        details = {key: row[key] for key in ("region", "purpose", "fee", "minutes")}
        details.update(claimState="claimed" if row["claimed_at"] is not None else "ready" if row["cdk"] else "unpaid",
                       claimedAt=row["claimed_at"])
        if row["auto_submit"]:
            details["autoSubmit"] = True
        if include_code and row["cdk"] and not row["auto_submit"]:
            details["cdk"] = row["cdk"]
        return {"fulfillment": details}

    def claim(self, owner, order_id, cdk):
        if not isinstance(order_id, str) or not isinstance(cdk, str) or not re.fullmatch(r"FA(?:-[A-Z2-9]{5}){4}", cdk):
            raise PortalError(400, "invalid_claim")
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("""SELECT f.cdk,f.claimed_at,p.stage,i.state FROM fulfillments f
                JOIN portal_order_owners x USING(order_id) JOIN orders o USING(order_id)
                JOIN order_progress p USING(order_id) LEFT JOIN payment_intents i USING(order_id)
                WHERE f.order_id=? AND x.user_id=? AND o.created_at>?""",
                (order_id, owner, int(time.time()) - RETENTION_SECONDS)).fetchone()
            if not row or not row["cdk"] or not hmac.compare_digest(row["cdk"], cdk):
                raise OrderNotFound()
            if row["stage"] not in ("paid", "processing", "done") or row["state"] not in (None, "paid"):
                raise PortalError(409, "invalid_transition")
            if row["claimed_at"] is None:
                if row["stage"] != "paid":
                    raise PortalError(409, "invalid_transition")
                now = int(time.time())
                db.execute("UPDATE fulfillments SET claimed_at=? WHERE order_id=?", (now, order_id))
                db.execute("UPDATE orders SET updated_at=? WHERE order_id=?", (now, order_id))
                self.audit(db, "owner", "claim", order_id)
        return {"ok": True}

    def recheck(self, order_id, actor):
        # The staff action can recover an old uncertain payment but can never
        # issue another charge or bypass the gateway's verified result.
        if self.gateway is None:
            raise ValueError("automatic gateway unavailable")
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            self._order(db, order_id)  # Enforce the same 30-day retention boundary.
            intent = db.execute("SELECT * FROM payment_intents WHERE order_id=?", (order_id,)).fetchone()
            if intent is None or intent["gateway_binding"] != self.gateway_binding or intent["state"] == "paid":
                raise ValueError("payment cannot be rechecked")
            now = int(time.time())
            if intent["last_recheck_at"] > now - 30:
                raise PortalError(429, "rate_limited")
            # Reserve before I/O, including failures; concurrent staff requests
            # therefore cannot multiply queries of the same merchant number.
            db.execute("UPDATE payment_intents SET last_recheck_at=?,next_query_at=max(next_query_at,?) WHERE order_id=?",
                       (now, now + PAYMENT_RETRY_SECONDS, order_id))
            self.audit(db, actor, "payment_recheck", order_id)
        try:
            result = self.gateway.query(intent["out_trade_no"])
        except Exception:
            raise PortalError(503, "temporarily_unavailable") from None
        if result is None:
            return {"ok": True, "verified": False}
        if not isinstance(result, dict) or result.get("out_trade_no") != intent["out_trade_no"]:
            raise ValueError("query order mismatch")
        self.accept_payment(result)
        return {"ok": True, "verified": True}

    def reconcile_once(self):
        if self.gateway is None:
            return 0
        now = int(time.time())
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("UPDATE payment_intents SET state='review' WHERE state!='paid' AND expires_at<=?", (now,))
            rows = db.execute("SELECT out_trade_no FROM payment_intents WHERE state!='paid' AND next_query_at<=? AND created_at>? AND gateway_binding=? ORDER BY next_query_at,created_at,order_id LIMIT 50", (now, now - PAYMENT_RECONCILE_SECONDS, self.gateway_binding)).fetchall()
            db.executemany("UPDATE payment_intents SET next_query_at=? WHERE out_trade_no=?", [(now + PAYMENT_RETRY_SECONDS, row[0]) for row in rows])
        count = 0
        for row in rows:
            try:
                result = self.gateway.query(row[0], timeout=16) if self.checkout_mode == "zpay" else self.gateway.query(row[0])
                if result is not None:
                    if result.get("out_trade_no") != row[0]:
                        raise ValueError("query order mismatch")
                    self.accept_payment(result)
                    count += 1
            except Exception:
                pass  # A transient query failure does not invalidate an unexpired QR.
        return count

    def _order(self, db, order_id):
        row = db.execute("""SELECT o.*,p.stage,p.payment_url,p.contact_kind,p.contact_value,p.support_requested,
            i.state AS _payment_state,i.gateway_binding AS _payment_binding,i.expires_at AS _payment_expires
            FROM orders o JOIN order_progress p USING(order_id) LEFT JOIN payment_intents i USING(order_id)
            WHERE o.order_id=? AND o.created_at>?""",
            (order_id, int(time.time()) - RETENTION_SECONDS)).fetchone()
        if row is None:
            raise OrderNotFound()
        return row

    def _admin(self, row):
        result = dict(row)
        state = result.pop("_payment_state")
        result.pop("_payment_binding")
        result.pop("_payment_expires")
        if state is not None:
            result["payment_url"] = None
        result["supportRequested"] = bool(result.pop("support_requested"))
        return result

    def show(self, order_id):
        with self.connection() as db:
            return self._admin(self._order(db, order_id))

    def orders(self, limit, queue=False):
        filters = " AND (p.support_requested=1 OR p.stage IN ('pending','awaiting_payment','reported','paid','processing','legacy_confirmed'))" if queue else ""
        priority = "p.support_requested DESC,CASE WHEN p.stage='reported' THEN 0 WHEN p.stage='paid' THEN 1 ELSE 2 END," if queue else ""
        with self.connection() as db:
            rows = db.execute("""SELECT o.*,p.stage,p.payment_url,p.contact_kind,p.contact_value,p.support_requested,
                i.state AS _payment_state,i.gateway_binding AS _payment_binding,i.expires_at AS _payment_expires
                FROM orders o JOIN order_progress p USING(order_id) LEFT JOIN payment_intents i USING(order_id) WHERE o.created_at>?""" + filters +
                " ORDER BY " + priority + "o.created_at DESC,o.order_id LIMIT ?",
                (int(time.time()) - RETENTION_SECONDS, max(1, min(limit, 1000)))).fetchall()
            return [self._admin(row) for row in rows]

    @staticmethod
    def _target_choices(db, order_id=None):
        rows = db.execute("""SELECT order_id,action FROM portal_audit
            WHERE action IN ('target_same','target_contact') AND actor='owner'""" +
            (" AND order_id=?" if order_id else "") + " ORDER BY audit_id",
            (order_id,) if order_id else ()).fetchall()
        choices = {}
        for row in rows:
            choices.setdefault(row["order_id"], row["action"].removeprefix("target_"))
        return choices

    @staticmethod
    def _target_eligible(db, row):
        if row["service"] not in MEMBERSHIPS or row["stage"] not in ("paid", "processing"):
            return False
        if row["_payment_state"] not in (None, "paid"):
            return False
        claimed = db.execute("SELECT claimed_at FROM fulfillments WHERE order_id=?", (row["order_id"],)).fetchone()
        if not claimed or claimed[0] is None:
            return False
        if db.execute("SELECT 1 FROM order_execution WHERE order_id=? AND state!='ready'", (row["order_id"],)).fetchone():
            return False
        return db.execute("""SELECT 1 FROM portal_audit WHERE order_id=?
            AND action IN ('submitted','hold','done') LIMIT 1""", (row["order_id"],)).fetchone() is None

    def _target_fields(self, db, row):
        choice = self._target_choices(db, row["order_id"]).get(row["order_id"])
        result = {"accountTarget": choice} if choice else {}
        if self._target_eligible(db, row):
            if not choice:
                result["targetAvailable"] = True
            local, domain = row["email"].split("@", 1)
            result["targetHint"] = local[:1] + "***@" + domain
        return result

    @staticmethod
    def _handoff_required(db, row):
        return (row["service"] in MEMBERSHIPS and row["stage"] in ("paid", "processing", "done")
                and row["_payment_state"] == "paid"
                and db.execute("""SELECT 1 FROM fulfillments f JOIN portal_order_owners x USING(order_id)
                    WHERE f.order_id=? AND f.claimed_at IS NOT NULL""", (row["order_id"],)).fetchone() is not None)

    @staticmethod
    def _email_hint(email):
        local, domain = email.split("@", 1)
        return local[:1] + "***@" + domain

    def _handoff_fields(self, db, row, *, customer=False, viewer=None):
        if not self._handoff_required(db, row):
            return {}
        order_id = row["order_id"]
        execution = self._execution_fields(db, order_id)["execution"]
        result = {"handoffRequired": True}
        if customer:
            result.update(handoffEditable=row["stage"] in ("paid", "processing") and execution["state"] == "ready",
                          targetHint=self._email_hint(row["email"]),
                          deliveryState="done" if row["stage"] == "done" else "waiting" if row["stage"] == "paid" else execution["state"])
        handoff = db.execute("SELECT * FROM order_handoff WHERE order_id=?", (order_id,)).fetchone()
        if handoff:
            result["handoff"] = {"emailHint": self._email_hint(handoff["email"]),
                "subscription": handoff["subscription"], "revision": handoff["revision"],
                "submittedAt": handoff["submitted_at"], "same": bool(handoff["same"])}
            operator = self._operator_fields(db, order_id, row["stage"])["operator"]
            if not customer and viewer and row["stage"] == "processing" and operator and operator.lower() == viewer.lower():
                result["handoff"]["email"] = handoff["email"]
        return result

    def handoff(self, value, owner):
        fields(value, ("orderId", "action", "targetEmail", "subscription", "confirmed", "revision"))
        if (value["action"] != "handoff" or value["confirmed"] is not True
                or type(value["revision"]) is not int or value["revision"] < 0
                or not isinstance(value["subscription"], str) or value["subscription"] not in ("inactive", "active", "unknown")):
            raise PortalError(400, "invalid_handoff")
        email = value["targetEmail"]
        if email != "same":
            try:
                validate_email(email)
            except InvalidBooking:
                raise PortalError(400, "invalid_handoff") from None
        if not isinstance(value["orderId"], str):
            raise OrderNotFound()
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = self._order(db, value["orderId"])
            binding = db.execute("SELECT user_id FROM portal_order_owners WHERE order_id=?", (row["order_id"],)).fetchone()
            if not binding or binding[0] != owner:
                raise OrderNotFound()
            if (not self._handoff_required(db, row) or row["stage"] not in ("paid", "processing")
                    or self._execution_fields(db, row["order_id"])["execution"]["state"] != "ready"):
                raise PortalError(409, "handoff_locked")
            same = email == "same"
            email = row["email"] if same else email
            previous = db.execute("SELECT * FROM order_handoff WHERE order_id=?", (row["order_id"],)).fetchone()
            identical = previous and (previous["email"], previous["same"], previous["subscription"]) == (email, int(same), value["subscription"])
            revision = previous["revision"] if previous else 0
            # A retry may carry the revision immediately before its successful write.
            if value["revision"] != revision and not (identical and value["revision"] == revision - 1):
                raise PortalError(409, "stale_order")
            if not identical:
                now = int(time.time())
                db.execute("""INSERT INTO order_handoff VALUES (?,?,?,?,?,?)
                    ON CONFLICT(order_id) DO UPDATE SET email=excluded.email,same=excluded.same,
                    subscription=excluded.subscription,revision=excluded.revision,submitted_at=excluded.submitted_at""",
                    (row["order_id"], email, int(same), value["subscription"], revision + 1, now))
                if row["stage"] == "processing":
                    db.execute("""INSERT INTO order_execution VALUES (?,1,'ready','',NULL,'',?)
                        ON CONFLICT(order_id) DO UPDATE SET revision=revision+1,updated_at=excluded.updated_at""", (row["order_id"], now))
                self.audit(db, "owner", "handoff", row["order_id"])
        return self.progress({"orderId": value["orderId"], "action": "read"}, owner)

    @staticmethod
    def _business_reference(value, order_id):
        if (not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{5,31}", value)
                or not re.search(r"[0-9]", value)
                or re.search(r"(?i)(?:sk[-_]|token|secret|password|bearer|session|cookie|api[-_]?key|cdk[-_]|zc[-_]|jwt)", value)
                or value.replace('-', '').lower() == order_id.replace('-', '').lower()
                or re.fullmatch(r"[A-Za-z0-9]{4,8}(?:-[A-Za-z0-9]{4,8}){2,}", value)):
            raise PortalError(400, "invalid_reference")
        return value

    def _redemption_fields(self, db, row, *, viewer=None):
        item = db.execute("SELECT * FROM order_redemption WHERE order_id=?", (row["order_id"],)).fetchone()
        if not item:
            return {}
        result = {"phase": item["phase"], "revision": self._execution_fields(db, row["order_id"])["execution"]["revision"]}
        if item["reference"]:
            result["referenceHint"] = item["reference"][:2] + "***" + item["reference"][-2:]
        operator = self._operator_fields(db, row["order_id"], row["stage"])["operator"]
        if viewer and row["stage"] == "processing" and operator and viewer.lower() == operator.lower():
            if item["supply_ref"]:
                result["supplyRef"] = item["supply_ref"]
            elif item["phase"] != "reserve":
                result["deferredRef"] = True
            if item["reference"]:
                result["reference"] = item["reference"]
        return {"redemption": result}

    def redeem_report(self, value, owner):
        fields(value, ("orderId", "action", "reference", "revision"))
        if value["action"] != "redeem_report" or not isinstance(value["orderId"], str):
            raise PortalError(400, "invalid_request")
        reference = self._business_reference(value["reference"], value["orderId"])
        if type(value["revision"]) is not int or value["revision"] < 0:
            raise PortalError(400, "invalid_execution")
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = self._order(db, value["orderId"])
            binding = db.execute("SELECT user_id FROM portal_order_owners WHERE order_id=?", (row["order_id"],)).fetchone()
            if not binding or binding[0] != owner:
                raise OrderNotFound()
            if db.execute("SELECT 1 FROM orders WHERE replace(order_id,'-','')=? COLLATE NOCASE", (reference.replace('-', ''),)).fetchone():
                raise PortalError(400, "invalid_reference")
            item = db.execute("SELECT * FROM order_redemption WHERE order_id=?", (row["order_id"],)).fetchone()
            execution = self._execution_fields(db, row["order_id"])["execution"]
            if (row["stage"] != "processing" or row["_payment_state"] != "paid" or not item
                    or item["phase"] not in ("sent", "reported") or execution["state"] != "started"):
                raise PortalError(409, "redemption_conflict")
            if value["revision"] != execution["revision"]:
                raise PortalError(409, "stale_order")
            if item["reference"] != reference:
                db.execute("UPDATE order_redemption SET phase='reported',reference=? WHERE order_id=?", (reference, row["order_id"]))
                db.execute("UPDATE order_execution SET revision=revision+1,updated_at=? WHERE order_id=?", (int(time.time()), row["order_id"]))
                self.audit(db, "owner", "redeem_report", row["order_id"])
        return self.progress({"orderId": value["orderId"], "action": "read"}, owner)

    def progress(self, value, owner=None):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = self._order(db, value["orderId"])
            binding = db.execute("SELECT user_id FROM portal_order_owners WHERE order_id=?", (row["order_id"],)).fetchone()
            if ((binding[0] if binding else None) != owner
                    or (owner is None and row["email"] != value["email"])):
                raise OrderNotFound()
            if value["action"] in ("target_same", "target_contact"):
                if owner is None or self._handoff_required(db, row):
                    raise Conflict()
                choice = value["action"].removeprefix("target_")
                previous = self._target_choices(db, row["order_id"]).get(row["order_id"])
                if previous:
                    if previous != choice:
                        raise Conflict()
                else:
                    if not self._target_eligible(db, row):
                        raise Conflict()
                    self.audit(db, "owner", value["action"], row["order_id"])
                    # An operator may be looking at an older choice in a confirmation dialog.
                    # Invalidate that preflight under the same lock as the customer's update.
                    if row["stage"] == "processing":
                        db.execute("""INSERT INTO order_execution VALUES (?,1,'ready','',NULL,'',?)
                            ON CONFLICT(order_id) DO UPDATE SET revision=revision+1,updated_at=excluded.updated_at""",
                            (row["order_id"], int(time.time())))
                    if choice == "contact":
                        db.execute("UPDATE order_progress SET support_requested=1 WHERE order_id=?", (row["order_id"],))
            elif value["action"] == "support":
                db.execute("UPDATE order_progress SET support_requested=1 WHERE order_id=?", (row["order_id"],))
            elif value["action"] == "reported":
                if self._payment_fields(db, row["order_id"]):
                    raise Conflict()
                if row["stage"] == "awaiting_payment":
                    db.execute("UPDATE order_progress SET stage='reported' WHERE order_id=?", (row["order_id"],))
                elif row["stage"] != "reported":
                    raise Conflict()
            row = self._order(db, value["orderId"])
            result = {"orderId": row["order_id"], "service": row["service"], "price": row["price"],
                "stage": row["stage"],
                "paymentUrl": row["payment_url"] if row["stage"] == "awaiting_payment" else None,
                "contact": self.order_contact(db, row),
                "supportRequested": bool(row["support_requested"])}
            payment = self._payment_fields(db, row["order_id"])
            if payment and payment["paymentState"] != "waiting":
                result["paymentUrl"] = None
            if owner is not None:
                result.update(payment)
                result.update(self._fulfillment_fields(db, row["order_id"], include_code=True))
                if not self._handoff_required(db, row):
                    result.update(self._target_fields(db, row))
                result.update(self._handoff_fields(db, row, customer=True))
                result.update(self._redemption_fields(db, row))
            return result

    @staticmethod
    def _operator_events(db, order_id=None):
        # Read the event stream once for queue rendering, not once per order.
        rows = db.execute("""SELECT a.order_id,a.action,u.username AS operator FROM portal_audit a
            LEFT JOIN portal_users u ON u.username=a.actor AND u.role IN ('staff','admin')
            JOIN order_progress p ON p.order_id=a.order_id
            WHERE a.action IN ('confirmed','takeover','submitted','hold','done')
            AND p.stage IN ('processing','done')""" + (" AND a.order_id=?" if order_id else "") +
            " ORDER BY a.audit_id DESC", (order_id,) if order_id else ()).fetchall()
        events = {}
        for row in rows:
            item = events.setdefault(row["order_id"], {})
            if row["action"] in ("confirmed", "takeover") and "operator" not in item:
                item["operator"] = row["operator"]
            if row["action"] != "takeover" and "workState" not in item:
                item["workState"] = row["action"] if row["action"] in ("submitted", "hold") else "claimed"
        return events

    def _operator_fields(self, db, order_id, stage, *, events=None):
        # Audit IDs, rather than second-resolution timestamps, order handoffs.
        event = (events if events is not None else self._operator_events(db, order_id)).get(order_id, {})
        return {"operator": event.get("operator"),
                "workState": "done" if stage == "done" else event.get("workState", "claimed")}

    @staticmethod
    def _execution_fields(db, order_id):
        if not db.execute("SELECT 1 FROM fulfillments WHERE order_id=? AND claimed_at IS NOT NULL", (order_id,)).fetchone():
            return {}
        row = db.execute("SELECT * FROM order_execution WHERE order_id=?", (order_id,)).fetchone()
        return {"execution": {"state": row["state"] if row else "ready",
            "revision": row["revision"] if row else 0, "channel": row["channel"] if row else "",
            "receipt": (row["receipt"] or "") if row else "", "reason": row["reason"] if row else "",
            "updatedAt": row["updated_at"] if row else 0, "legacy": bool(row and not row["channel"] and row["state"] != "ready")}}

    def _execute(self, db, order_id, action, revision, channel, verified, receipt, reason, supply_ref=None):
        execution = self._execution_fields(db, order_id)["execution"]
        if type(revision) is not int or revision < 0:
            raise PortalError(400, "invalid_execution")
        if revision != execution["revision"]:
            raise PortalError(409, "stale_order")
        state = execution["state"]
        redemption = db.execute("SELECT * FROM order_redemption WHERE order_id=?", (order_id,)).fetchone()
        if action in ("reserve", "sent", "resume"):
            if not redemption:
                raise PortalError(409, "redemption_conflict")
            if action == "resume":
                if state != "hold":
                    raise PortalError(409, "execution_conflict")
                execution.update(state="submitted" if redemption["phase"] == "verified" else "started", reason="")
            elif state != "started":
                raise PortalError(409, "execution_conflict")
            elif action == "reserve":
                # Some providers issue the first public order number only after
                # the customer redeems. Never substitute a secret for a reference.
                if supply_ref is not None or verified is not True:
                    supply_ref = self._business_reference(supply_ref, order_id)
                    if db.execute("SELECT 1 FROM orders WHERE replace(order_id,'-','')=? COLLATE NOCASE", (supply_ref.replace('-', ''),)).fetchone():
                        raise PortalError(400, "invalid_reference")
                if redemption["phase"] != "reserve":
                    raise PortalError(409, "redemption_conflict")
                if db.execute("SELECT 1 FROM order_redemption WHERE supply_ref=? COLLATE NOCASE AND order_id!=?", (supply_ref, order_id)).fetchone():
                    raise PortalError(409, "supply_conflict")
                db.execute("UPDATE order_redemption SET phase='reserved',supply_ref=? WHERE order_id=?", (supply_ref, order_id))
            else:
                if redemption["phase"] != "reserved":
                    raise PortalError(409, "redemption_conflict")
                db.execute("UPDATE order_redemption SET phase='sent' WHERE order_id=?", (order_id,))
        elif action == "prepare":
            if channel not in ("manual", "partner") or verified is not True:
                raise PortalError(400, "invalid_execution")
            if state != "ready" or execution["legacy"]:
                raise PortalError(409, "execution_conflict")
            execution.update(state="started", channel=channel)
        elif action == "submitted":
            if redemption:
                self._business_reference(receipt, order_id)
                if verified is not True:
                    raise PortalError(400, "verification_required")
                if redemption["phase"] not in ("reported", "verified") or not redemption["reference"] or redemption["reference"].lower() != receipt.lower():
                    raise PortalError(409, "redemption_conflict")
            if (not isinstance(receipt, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{5,31}", receipt)
                    or not re.search(r"[0-9]", receipt)
                    or re.search(r"(?i)(?:sk[-_]|token|secret|password|bearer|session|cookie|api[-_]?key)", receipt)):
                raise PortalError(400, "invalid_execution")
            if state not in ("started", "hold") and not (execution["legacy"] and state == "submitted" and not execution["receipt"]):
                raise PortalError(409, "execution_conflict")
            if execution["receipt"] and execution["receipt"].lower() != receipt.lower():
                raise PortalError(409, "execution_conflict")
            if db.execute("SELECT 1 FROM order_execution WHERE receipt=? COLLATE NOCASE AND order_id!=?", (receipt, order_id)).fetchone():
                raise PortalError(409, "receipt_conflict")
            execution.update(state="submitted", receipt=execution["receipt"] or receipt, reason="")
            if redemption:
                db.execute("UPDATE order_redemption SET phase='verified' WHERE order_id=?", (order_id,))
        elif action == "hold":
            if reason not in ("account", "region", "balance", "unknown", "rejected"):
                raise PortalError(400, "invalid_execution")
            if state not in ("started", "submitted"):
                raise PortalError(409, "execution_conflict")
            execution.update(state="hold", reason=reason)
        elif action == "done":
            if state != "submitted" or not execution["receipt"]:
                raise PortalError(409, "execution_conflict")
            execution.update(state="done")
            if redemption:
                if verified is not True or redemption["phase"] != "verified":
                    raise PortalError(400, "verification_required")
                db.execute("UPDATE order_redemption SET phase='done' WHERE order_id=?", (order_id,))
        elif action != "takeover":
            raise PortalError(409, "execution_conflict")
        db.execute("""INSERT INTO order_execution VALUES (?,?,?,?,?,?,?)
            ON CONFLICT(order_id) DO UPDATE SET revision=excluded.revision,state=excluded.state,
            channel=excluded.channel,receipt=excluded.receipt,reason=excluded.reason,updated_at=excluded.updated_at""",
            (order_id, revision + 1, execution["state"], execution["channel"], execution["receipt"] or None,
             execution["reason"], int(time.time())))

    def mutate(self, order_id, action, amount=None, value=None, actor=None, *, expected_operator=None, _cli=False,
               revision=None, channel=None, verified=None, receipt=None, reason=None, supply_ref=None):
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
            if self._payment_fields(db, order_id) and action not in ("contact", "resolve", "confirmed", "prepare", "reserve", "sent", "resume", "done", "submitted", "hold", "takeover"):
                raise ValueError("automatic payment cannot be manually overridden")
            stage = row["stage"]
            target, status = stage, row["status"]
            # Only the restricted CLI retains its historical idempotent updates.
            cli = actor is None or _cli
            operator_action = action in ("confirmed", "prepare", "reserve", "sent", "resume", "done", "submitted", "hold", "takeover")
            if operator_action and not cli:
                user = db.execute("SELECT username,role FROM portal_users WHERE username=? AND disabled=0", (actor,)).fetchone()
                if user is None or user["role"] not in ("staff", "admin"):
                    raise PortalError(403, "forbidden")
                if action == "takeover":
                    if user["role"] != "admin":
                        raise PortalError(403, "forbidden")
                    operator = self._operator_fields(db, order_id, stage)["operator"]
                    if stage == "processing" and (operator != expected_operator or
                            (operator and operator.lower() == user["username"].lower())):
                        raise PortalError(409, "stale_order")
                if stage == "processing" and action != "takeover":
                    operator = self._operator_fields(db, order_id, stage)["operator"]
                    if action == "confirmed" or operator is None or operator.lower() != user["username"].lower():
                        raise PortalError(409, "stale_order")
            membership = row["service"] in MEMBERSHIPS and bool(db.execute("SELECT 1 FROM fulfillments WHERE order_id=?", (order_id,)).fetchone())
            if (action in ("prepare", "reserve", "sent", "resume", "submitted", "hold", "takeover") or (membership and action == "done")) and cli:
                raise PortalError(403, "forbidden")
            if action in ("prepare", "reserve", "sent", "resume", "submitted", "hold") or (membership and action in ("done", "takeover")):
                if (stage != "processing" or not self._execution_fields(db, order_id)
                        or (self._payment_fields(db, order_id).get("paymentState") not in (None, "paid"))):
                    raise PortalError(409, "execution_conflict")
                if action == "prepare" and self._handoff_required(db, row):
                    handoff = db.execute("SELECT subscription FROM order_handoff WHERE order_id=?", (order_id,)).fetchone()
                    if not handoff:
                        raise PortalError(409, "handoff_required")
                    if row["service"].startswith("chatgpt-") and channel == "partner" and handoff["subscription"] != "inactive":
                        raise PortalError(409, "subscription_conflict")
                if action == "done" and db.execute("SELECT 1 FROM order_handoff WHERE order_id=?", (order_id,)).fetchone() and verified is not True:
                    raise PortalError(400, "verification_required")
                self._execute(db, order_id, action, revision, channel, verified, receipt, reason, supply_ref)
                if action == "prepare" and self._handoff_required(db, row):
                    db.execute("INSERT INTO order_redemption VALUES (?,'reserve',NULL,NULL)", (order_id,))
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
                self._issue_code(db, order_id)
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
                if (stage not in ("paid", "processing")
                        or self._payment_fields(db, order_id).get("paymentState") not in (None, "paid")):
                    raise ValueError("processing requires verified payment")
                if db.execute("SELECT 1 FROM fulfillments WHERE order_id=? AND claimed_at IS NULL", (order_id,)).fetchone():
                    raise ValueError("owner must submit the paid order before fulfillment")
                if stage == "processing" and cli:
                    return self._admin(row)
                target, status = "processing", "confirmed"
            elif action in ("prepare", "reserve", "sent", "resume", "submitted", "hold"):
                fulfillment = db.execute("SELECT claimed_at FROM fulfillments WHERE order_id=?", (order_id,)).fetchone()
                if stage != "processing" or not fulfillment or fulfillment[0] is None:
                    raise ValueError("work state requires a submitted paid membership order in processing")
            elif action == "takeover":
                if stage != "processing":
                    raise ValueError("takeover requires processing")
            elif action == "done":
                if stage not in ("processing", "done"):
                    raise ValueError("completion requires processing")
                if stage == "done":
                    return self._admin(row)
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

    def portal_orders(self, user_id=None, *, admin=False, viewer=None):
        with self.connection() as db:
            selection = "JOIN portal_order_owners x USING(order_id) WHERE x.user_id=? AND" if user_id is not None else "WHERE"
            params = (user_id, int(time.time()) - RETENTION_SECONDS) if user_id is not None else (int(time.time()) - RETENTION_SECONDS,)
            rows = db.execute("""SELECT o.order_id AS orderId,o.service,o.price,p.stage,o.created_at AS createdAt,
                p.support_requested AS supportRequested,o.email FROM orders o JOIN order_progress p USING(order_id) """
                + selection + " o.created_at>? ORDER BY o.created_at DESC,o.order_id DESC"
                + (" LIMIT 1000" if user_id is not None else ""), params).fetchall()
            items = []
            operator_events = self._operator_events(db) if user_id is None else {}
            target_choices = self._target_choices(db) if user_id is None else {}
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
                item.update(self._payment_fields(db, item["orderId"], staff=user_id is None))
                item.update(self._fulfillment_fields(db, item["orderId"]))
                if user_id is None and item["orderId"] in target_choices:
                    item["accountTarget"] = target_choices[item["orderId"]]
                if user_id is None and item["stage"] in ("processing", "done"):
                    item.update(self._operator_fields(db, item["orderId"], item["stage"], events=operator_events))
                    item.update(self._execution_fields(db, item["orderId"]))
                if admin and user_id is None:
                    snapshot = db.execute("SELECT data FROM order_profit_snapshots WHERE order_id=?", (item["orderId"],)).fetchone()
                    if snapshot:
                        item["profit"] = self._profit(snapshot[0])
                item.update(self._handoff_fields(db, self._order(db, item["orderId"]), customer=user_id is not None, viewer=viewer))
                item.update(self._redemption_fields(db, self._order(db, item["orderId"]), viewer=viewer if user_id is None else None))
                if "redemption" in item and "execution" in item and "reference" not in item["redemption"]:
                    item["execution"]["receipt"] = ""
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

    @staticmethod
    def buyer_view(value):
        # Keep provider routing and fee snapshots internal; totals and URLs stay intact.
        if isinstance(value, list):
            return [Handler.buyer_view(item) for item in value]
        if isinstance(value, dict):
            result = {key: Handler.buyer_view(item) for key, item in value.items()}
            if isinstance(result.get("fulfillment"), dict):
                result["fulfillment"].pop("fee", None)
            for key in ("paymentMode", "checkoutMode"):
                if result.get(key) == "zpay":
                    result[key] = "alipay"
            return result
        return value

    def send_buyer_json(self, code, value):
        return self.send_json(code, self.buyer_view(value))

    @staticmethod
    def session_checkout_mode(store, user):
        return ("alipay" if store.checkout_mode == "zpay" and
                (not user or user["role"] not in ("staff", "admin")) else store.checkout_mode)

    def redirect_cashier(self, url):
        self.send_response(303)
        self.send_header("Location", url)
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if self.path.partition("?")[0] == "/api/zpay/return":
            # Browser returns carry no authority to mark payment or choose a URL.
            return self.redirect_cashier(ORIGIN + "/?orders=1")
        if self.path.startswith("/api/zpay/pay/"):
            try:
                destination = self.server.store.hosted_destination(self.path[len("/api/zpay/pay/"):])
            except OrderNotFound:
                return self.redirect_cashier(ORIGIN + "/?orders=1")
            except (ValueError, sqlite3.Error):
                return self.send_json(503, {"error": "temporarily_unavailable"})
            return self.redirect_cashier(destination)
        if self.path.partition("?")[0] == "/api/zpay/notify":
            return self.payment_notify("zpay")
        if self.path == "/api/catalog":
            try:
                store = self.server.store
                result = store.catalog(self.headers.get("X-FrameAI-Offers") == "1")
                user = store.user(self.portal_token()) if self.headers.get("X-FrameAI-Admin") == "1" else None
                if not user or user["role"] != "admin":
                    for item in result["items"]:
                        if "offer" in item:
                            item["offer"].pop("fee", None)
                return self.send_json(200, result)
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

    def payment_notify(self, provider):
        def reply(code, message):
            body = message.encode("ascii")
            self.send_response(code)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        store = self.server.store
        if provider != store.checkout_mode:
            return reply(404, "fail")
        types = self.headers.get_all("Content-Type", [])
        lengths = self.headers.get_all("Content-Length", [])
        try:
            if "Transfer-Encoding" in self.headers:
                return reply(400, "fail")
            if provider == "zpay":
                raw = self.path.partition("?")[2].encode("ascii")
                if lengths not in ([], ["0"]) or not 0 < len(raw) <= MAX_NOTIFY_BODY:
                    return reply(400, "fail")
            else:
                if (len(types) != 1 or not re.fullmatch(r"application/x-www-form-urlencoded(?:\s*;\s*charset\s*=\s*utf-8)?", types[0].strip(), re.IGNORECASE)
                        or len(lengths) != 1 or not re.fullmatch(r"[0-9]{1,6}", lengths[0])
                        or not 0 < int(lengths[0]) <= MAX_NOTIFY_BODY):
                    return reply(400, "fail")
                raw = self.rfile.read(int(lengths[0]))
                if len(raw) != int(lengths[0]):
                    raise ValueError("short body")
            result = store.gateway.parse_notify(raw)
            if result is None:
                raise ValueError("not a successful payment")
            store.accept_payment(result)
        except Exception:
            return reply(400, "fail")
        return reply(200, "success")

    def do_POST(self):
        if self.path == "/api/alipay/notify":
            return self.payment_notify("alipay")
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
        if length > (MAX_PRICING_BODY if self.path == "/api/portal/price" else MAX_BODY):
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
                return self.send_buyer_json(200, self.server.store.progress(validate_progress(raw)))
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
        if route not in ("session", "register", "login", "logout", "purchase", "payment-code", "orders", "status",
                         "queue", "manage", "invite", "price", "offer", "claim", "contact", "consult", "resolve"):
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
            return self.send_json(200, {"user": user, "contact": store.contact(), "consultation": consultation, "checkoutMode": self.session_checkout_mode(store, user)}, new_token)
        if route in ("session", "logout"):
            fields(value, ())
            if route == "logout":
                store.logout(token)
                user = None
            consultation = store.consultation(user["user_id"]) if user else None
            if user:
                del user["user_id"]
            return self.send_json(200, {"user": user, "contact": store.contact(), "consultation": consultation, "checkoutMode": self.session_checkout_mode(store, user)}, "" if route == "logout" else None)
        if user is None:
            raise PortalError(401, "authentication_required")
        if route in ("queue", "manage", "invite", "price", "offer", "contact", "resolve"):
            if user["role"] not in ("staff", "admin"):
                raise PortalError(403, "forbidden")
            if route in ("invite", "price", "offer", "contact") and user["role"] != "admin":
                raise PortalError(403, "forbidden")
        if route == "claim":
            fields(value, ("orderId", "cdk"))
            return self.send_buyer_json(200, store.claim(user["user_id"], value["orderId"], value["cdk"]))
        if route == "payment-code":
            fields(value, ("orderId",))
            self.server.rate_limit("payment-code:" + str(user["user_id"]), 4, 60)
            ips = self.headers.get_all("X-FrameAI-Client-IP", [])
            result = store.retry_code(value["orderId"], user["user_id"], ips[0] if len(ips) == 1 else None)
            return self.send_buyer_json(200, result)
        if route == "purchase":
            fields(value, ("requestId", "service", "expectedPrice", "consent"), ("selection", "contactEmail"))
            selection = checked_selection(value.pop("selection")) if "selection" in value else None
            contact_email = None
            if "contactEmail" in value:
                contact_email = value.pop("contactEmail")
                try:
                    validate_email(contact_email)
                except InvalidBooking:
                    raise PortalError(400, "invalid_contact") from None
                if user["email"] and user["email"] != contact_email:
                    raise PortalError(409, "contact_changed")
            elif not user["email"]:
                raise PortalError(400, "contact_required")
            purchase = validate(json.dumps(dict(value, email=contact_email if contact_email is not None else user["email"])).encode("utf-8"))
            if selection:
                purchase["selection"] = selection
            # Dedicated header is overwritten, not appended, by the trusted local proxy.
            ips = self.headers.get_all("X-FrameAI-Client-IP", [])
            result, created = store.create(purchase, user["user_id"], client_ip=ips[0] if len(ips) == 1 else None,
                                           contact_email=contact_email)
            return self.send_buyer_json(201 if created else 200, result)
        if route == "orders":
            fields(value, ())
            return self.send_buyer_json(200, {"items": store.portal_orders(user["user_id"])})
        if route == "consult":
            fields(value, ("service",))
            return self.send_json(200, store.consult(user["user_id"], value["service"]))
        if route == "resolve":
            fields(value, ("id",))
            store.resolve_consultation(value["id"], user["username"])
            return self.send_json(200, {"ok": True})
        if route == "status":
            if value.get("action") == "redeem_report":
                return self.send_buyer_json(200, store.redeem_report(value, user["user_id"]))
            if value.get("action") == "handoff":
                return self.send_buyer_json(200, store.handoff(value, user["user_id"]))
            fields(value, ("orderId", "action"))
            progress = validate_progress(json.dumps(dict(value, email=user["email"])).encode("utf-8"), portal=True)
            return self.send_buyer_json(200, store.progress(progress, user["user_id"]))
        if route == "queue":
            fields(value, ())
            return self.send_json(200, {"items": store.portal_orders(admin=user["role"] == "admin", viewer=user["username"]), "contact": store.contact(), "consultations": store.consultations()})
        if route == "invite":
            fields(value, ())
            return self.send_json(200, store.invite("staff", user["username"]))
        if route == "offer":
            store.set_offer(value, user["username"])
        elif route == "price":
            if value.get("action") == "pricing":
                fields(value, ("action",))
                return self.send_json(200, store.pricing())
            if value.get("action") == "savePricing":
                fields(value, ("action", "revision", "settings", "rows"))
                return self.send_json(200, store.save_pricing({key: value[key] for key in ("revision", "settings", "rows")}, user["username"]))
            fields(value, ("service", "price"), ("revision",))
            if not isinstance(value["service"], str):
                raise PortalError(400, "invalid_request")
            if "revision" in value and not isinstance(value["revision"], str):
                raise PortalError(400, "invalid_pricing")
            store.set_price(value["service"], value["price"], user["username"], revision=value.get("revision"))
        elif route == "contact":
            fields(value, ("wechat", "email"))
            store.set_contact(value["wechat"], value["email"], user["username"])
        elif route == "manage":
            fields(value, ("orderId", "action"), ("amount", "value", "expectedOperator", "revision", "channel", "verified", "receipt", "reason", "supplyRef"))
            action = value["action"]
            if not isinstance(action, str) or action not in ("quote", "paylink", "paid", "reopen", "confirmed", "prepare", "reserve", "sent", "resume", "done", "submitted", "hold", "takeover", "cancelled", "resolve", "recheck"):
                raise PortalError(400, "invalid_action")
            if not isinstance(value["orderId"], str):
                raise PortalError(400, "invalid_request")
            allowed = {"orderId", "action"} | ({"amount", "value"} if action == "paylink" else {"amount"} if action in ("quote", "paid", "reopen") else set())
            if action == "takeover":
                allowed.add("expectedOperator")
                if value.get("expectedOperator") is not None and not isinstance(value["expectedOperator"], str):
                    raise PortalError(400, "invalid_request")
            if action in ("prepare", "reserve", "sent", "resume", "submitted", "hold", "done", "takeover"):
                allowed.update({"prepare": {"revision", "channel", "verified"},
                    "reserve": {"revision", "supplyRef"}, "sent": {"revision"}, "resume": {"revision"},
                    "submitted": {"revision", "receipt"}, "hold": {"revision", "reason"},
                    "done": set(), "takeover": set()}[action])
                if action == "reserve" and value.get("supplyRef") is None and value.get("verified") is True:
                    allowed.add("verified")
                if action == "submitted" and "verified" in value:
                    allowed.add("verified")
                # Completion and takeover retain ordinary-order compatibility.
                # The store enforces a revision for membership execution.
                if action in ("done", "takeover") and "revision" in value:
                    allowed.add("revision")
                if action == "done" and "verified" in value:
                    allowed.add("verified")
            if set(value) != allowed:
                raise PortalError(400, "invalid_fields")
            if action == "recheck":
                return self.send_json(200, store.recheck(value["orderId"], user["username"]))
            try:
                if action == "quote":
                    store.quote(value["orderId"], value["amount"], user["username"])
                else:
                    store.mutate(value["orderId"], action, value.get("amount"), value.get("value"), user["username"],
                                 expected_operator=value.get("expectedOperator"), revision=value.get("revision"),
                                 channel=value.get("channel"), verified=value.get("verified"),
                                 receipt=value.get("receipt"), reason=value.get("reason"), supply_ref=value.get("supplyRef"))
            except sqlite3.IntegrityError:
                raise PortalError(409, "request_conflict") from None
            item = next((item for item in store.portal_orders(viewer=user["username"]) if item["orderId"] == value["orderId"]), None)
            if item and "execution" in item:
                return self.send_json(200, {"ok": True, "execution": item["execution"], **({"redemption": item["redemption"]} if "redemption" in item else {})})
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
    cli_actor = "cli:" + str(os.geteuid()) if os.name == "posix" else "cli:windows"
    gateway = None
    if args.command == "serve" and os.environ.get("FRAMEAI_ZPAY_CONFIG"):
        if os.environ.get("FRAMEAI_ALIPAY_CONFIG"):
            raise ValueError("configure only one payment gateway")
        from zpay_gateway import ZpayGateway
        method = os.environ.get("FRAMEAI_ZPAY_CHECKOUT", "mapi")
        if method not in ("hosted", "mapi"):
            raise ValueError("invalid checkout method")
        gateway = ZpayGateway.from_file(os.environ["FRAMEAI_ZPAY_CONFIG"], hosted=method == "hosted")
    elif args.command == "serve" and os.environ.get("FRAMEAI_ALIPAY_CONFIG"):
        from alipay_gateway import AlipayGateway, GATEWAYS
        gateway = AlipayGateway.from_file(os.environ["FRAMEAI_ALIPAY_CONFIG"])
        db_path = os.environ.get("FRAMEAI_DB", DEFAULT_DB)
        if gateway.gateway == GATEWAYS["sandbox"] and (
                not os.environ.get("FRAMEAI_DB") or Path(db_path).resolve() == Path(DEFAULT_DB).resolve()):
            raise ValueError("sandbox payments require an explicit isolated database")
    store = Store(os.environ.get("FRAMEAI_DB", DEFAULT_DB), gateway=gateway)
    if args.command == "serve":
        stop = threading.Event()
        def reconcile():
            while not stop.is_set():
                try:
                    store.reconcile_once()
                except Exception:
                    pass  # Retry on the next bounded interval; never log payment data.
                stop.wait(PAYMENT_RETRY_SECONDS)
        worker = None
        if gateway is not None:
            worker = threading.Thread(target=reconcile, daemon=True)
            worker.start()
        try:
            with BookingServer(store, args.port) as server:
                server.serve_forever()
        finally:
            stop.set()
            if worker is not None:
                worker.join(timeout=5)
        return
    if args.command == "prices":
        print(json.dumps(store.catalog(offers=True), ensure_ascii=False))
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
        result = store.mutate(args.order_id, args.status, actor=cli_actor, _cli=True)
    print(json.dumps(result, ensure_ascii=False))



if __name__ == "__main__":
    try:
        main()
    except (PermissionError, OSError, sqlite3.Error, ValueError):
        print("booking command failed; check permissions, database and configuration", file=sys.stderr)
        sys.exit(1)

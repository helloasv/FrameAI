"""Server-only Alipay public-key RSA2 adapter. Importing needs no crypto dependency.

Inject transport(url, body, *, timeout, max_bytes) -> bytes for offline tests.
Configuration belongs outside the repository and must never be sent to clients.
"""
import base64
from datetime import datetime, timedelta, timezone
import http.client
import json
import os
from pathlib import Path
import re
import ssl
import time
from urllib.parse import parse_qsl, urlencode, urlsplit


NOTIFY_URL = "https://ai.thelinkfx.com/api/alipay/notify"
GATEWAYS = {"sandbox": "https://openapi-sandbox.dl.alipaydev.com/gateway.do",
            "production": "https://openapi.alipay.com/gateway.do"}
MAX_BYTES = 65536
TIMEOUT = 8.0
_ORDER = re.compile(r"[A-Za-z0-9_-]{1,64}\Z")
_TRADE = re.compile(r"[A-Za-z0-9_-]{1,64}\Z")
_QR = re.compile(r"https://qr\.alipay\.com/[A-Za-z0-9_-]{6,160}\Z")


def _unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate payment field")
        result[key] = value
    return result


def _amount(value):
    if not isinstance(value, str) or not re.fullmatch(r"(?:0|[1-9][0-9]{0,8})(?:\.[0-9]{1,2})?", value):
        raise ValueError("Invalid payment amount")
    whole, _, fraction = value.partition(".")
    amount = int(whole) * 100 + int((fraction + "00")[:2])
    if not 1 <= amount <= 10000000000:
        raise ValueError("Invalid payment amount")
    return amount


def _canonical(fields, exclude=()):
    return "&".join(f"{key}={fields[key]}" for key in sorted(fields)
                    if key not in exclude and fields[key] != "").encode("utf-8")


def _https_transport(url, body, *, timeout, max_bytes):
    """Fixed-origin HTTPS, no proxies/redirects, bounded bytes and elapsed time."""
    if url not in GATEWAYS.values():
        raise ValueError("Invalid payment gateway")
    parts = urlsplit(url)
    connection = http.client.HTTPSConnection(parts.hostname, timeout=timeout,
                                             context=ssl.create_default_context())
    deadline = time.monotonic() + timeout
    try:
        connection.request("POST", parts.path, body=body, headers={
            "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
            "Accept": "application/json"})
        active_socket = connection.sock
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ValueError("Payment gateway timed out")
        if active_socket is not None:
            active_socket.settimeout(remaining)
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError("Payment gateway HTTP failure")
        chunks, size = [], 0
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ValueError("Payment gateway timed out")
            # read1 performs at most one underlying read, so a slow stream cannot
            # reset the overall deadline on every byte indefinitely.
            if active_socket is not None:
                active_socket.settimeout(remaining)
            chunk = response.read1(min(4096, max_bytes + 1 - size))
            if not chunk:
                return b"".join(chunks)
            chunks.append(chunk)
            size += len(chunk)
            if size > max_bytes:
                raise ValueError("Payment gateway response too large")
    except (OSError, http.client.HTTPException):
        raise ValueError("Payment gateway transport failed") from None
    finally:
        connection.close()


class AlipayGateway:
    mode = "alipay"

    def __init__(self, config, *, transport=None):
        allowed = {"environment", "enable_production", "app_id", "seller_id",
                   "merchant_private_key_pem", "alipay_public_key_pem"}
        if not isinstance(config, dict) or set(config) - allowed:
            raise ValueError("Invalid server payment configuration")
        environment = config.get("environment")
        if not isinstance(environment, str) or environment not in GATEWAYS:
            raise ValueError("Payment environment must be explicit")
        if environment == "production" and config.get("enable_production") is not True:
            raise ValueError("Production payment requires explicit enablement")
        for field in ("app_id", "seller_id"):
            if not isinstance(config.get(field), str) or not re.fullmatch(r"[0-9]{8,32}", config[field]):
                raise ValueError("Invalid merchant identity")
        self.app_id, self.seller_id = config["app_id"], config["seller_id"]
        self.gateway = GATEWAYS[environment]
        self._transport = transport if transport is not None else _https_transport
        try:
            from cryptography.hazmat.primitives import serialization
            from cryptography.hazmat.primitives.asymmetric import rsa
            self._private_key = serialization.load_pem_private_key(
                config["merchant_private_key_pem"].encode("ascii"), password=None)
            self._public_key = serialization.load_pem_public_key(
                config["alipay_public_key_pem"].encode("ascii"))
            if (not isinstance(self._private_key, rsa.RSAPrivateKey)
                    or not isinstance(self._public_key, rsa.RSAPublicKey)
                    or self._private_key.key_size < 2048 or self._public_key.key_size < 2048):
                raise ValueError("RSA keys must be at least 2048 bits")
        except ImportError:
            raise ValueError("Alipay requires the cryptography package") from None
        except (KeyError, TypeError, AttributeError, UnicodeError, ValueError):
            raise ValueError("Invalid server payment keys") from None

    @classmethod
    def from_file(cls, path, *, transport=None):
        path = Path(path)
        try:
            if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_BYTES:
                raise ValueError("Invalid server payment configuration file")
            if os.name != "nt" and path.stat().st_mode & 0o077:
                raise ValueError("Payment configuration must be owner-only")
            with path.open("rb") as file:
                raw = file.read(MAX_BYTES + 1)
            if len(raw) > MAX_BYTES:
                raise ValueError("Payment configuration too large")
            config = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique)
        except (OSError, UnicodeError, json.JSONDecodeError, RecursionError):
            raise ValueError("Cannot read server payment configuration") from None
        return cls(config, transport=transport)

    def _sign(self, data):
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import padding
        return base64.b64encode(self._private_key.sign(
            data, padding.PKCS1v15(), hashes.SHA256())).decode("ascii")

    def _verify(self, data, signature):
        from cryptography.exceptions import InvalidSignature
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.asymmetric import padding
        try:
            signature = base64.b64decode(signature, validate=True)
            self._public_key.verify(signature, data, padding.PKCS1v15(), hashes.SHA256())
        except (InvalidSignature, ValueError, TypeError):
            raise ValueError("Invalid Alipay signature") from None

    def _request(self, method, business):
        fields = {"app_id": self.app_id, "method": method, "format": "JSON",
                  "charset": "utf-8", "sign_type": "RSA2", "version": "1.0",
                  "timestamp": datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m-%d %H:%M:%S"),
                  "biz_content": json.dumps(business, ensure_ascii=False, separators=(",", ":"))}
        if method == "alipay.trade.precreate":
            fields["notify_url"] = NOTIFY_URL
        fields["sign"] = self._sign(_canonical(fields))
        raw = self._transport(self.gateway, urlencode(fields).encode("utf-8"),
                              timeout=TIMEOUT, max_bytes=MAX_BYTES)
        if not isinstance(raw, bytes) or len(raw) > MAX_BYTES:
            raise ValueError("Invalid payment gateway response")
        try:
            text = raw.decode("utf-8")
            envelope = json.loads(text, object_pairs_hook=_unique)
            name = method.replace(".", "_") + "_response"
            if not isinstance(envelope, dict) or set(envelope) - {name, "sign", "sign_type"}:
                raise ValueError("Invalid payment response envelope")
            if envelope.get("sign_type", "RSA2") != "RSA2":
                raise ValueError("Invalid payment signature type")
            # Decode each top-level value only to find its exact original span.
            # Re-serializing JSON would lose whitespace/escaping covered by RSA2.
            decoder = json.JSONDecoder(object_pairs_hook=_unique)
            position = text.index("{") + 1
            payload = None
            while True:
                while text[position].isspace() or text[position] == ",":
                    position += 1
                if text[position] == "}":
                    break
                key, position = decoder.raw_decode(text, position)
                while text[position].isspace():
                    position += 1
                if text[position] != ":":
                    raise ValueError("Invalid response JSON")
                position += 1
                while text[position].isspace():
                    position += 1
                start = position
                _, position = decoder.raw_decode(text, position)
                if key == name:
                    payload = text[start:position].encode("utf-8")
            if payload is None or not isinstance(envelope.get(name), dict):
                raise ValueError("Missing payment response")
            self._verify(payload, envelope.get("sign"))
            result = envelope[name]
        except (UnicodeError, json.JSONDecodeError, IndexError, TypeError, RecursionError):
            raise ValueError("Invalid payment response JSON") from None
        if "app_id" in result and result["app_id"] != self.app_id:
            raise ValueError("Payment application mismatch")
        if "seller_id" in result and result["seller_id"] != self.seller_id:
            raise ValueError("Payment merchant mismatch")
        if "seller_user_id" in result and result["seller_user_id"] != self.seller_id:
            raise ValueError("Payment merchant mismatch")
        return result

    @staticmethod
    def _order(out_trade_no):
        if not isinstance(out_trade_no, str) or not _ORDER.fullmatch(out_trade_no):
            raise ValueError("Invalid merchant order number")

    def precreate(self, out_trade_no, amount_fen, subject):
        self._order(out_trade_no)
        if type(amount_fen) is not int or not 1 <= amount_fen <= 10000000000:
            raise ValueError("Invalid payment amount")
        if not isinstance(subject, str) or not 1 <= len(subject) <= 256 or any(ord(c) < 32 for c in subject):
            raise ValueError("Invalid payment subject")
        result = self._request("alipay.trade.precreate", {
            "out_trade_no": out_trade_no, "total_amount": f"{amount_fen // 100}.{amount_fen % 100:02d}",
            "subject": subject, "seller_id": self.seller_id, "timeout_express": "15m"})
        if result.get("code") != "10000" or result.get("out_trade_no") != out_trade_no:
            raise ValueError("Alipay precreate failed or order mismatch")
        if "total_amount" in result and _amount(result["total_amount"]) != amount_fen:
            raise ValueError("Payment amount mismatch")
        qr = result.get("qr_code")
        if not isinstance(qr, str) or not _QR.fullmatch(qr):
            raise ValueError("Invalid Alipay QR URL")
        return qr

    def query(self, out_trade_no):
        self._order(out_trade_no)
        result = self._request("alipay.trade.query", {"out_trade_no": out_trade_no})
        if result.get("code") != "10000":
            if result.get("sub_code") == "ACQ.TRADE_NOT_EXIST":
                return None
            raise ValueError("Alipay query failed")
        if result.get("out_trade_no") != out_trade_no:
            raise ValueError("Payment order mismatch")
        return self._settled(result)

    def _settled(self, result):
        # Refund notifications can retain TRADE_SUCCESS. Never credit them.
        if any(result.get(key) not in (None, "", "0", "0.00") for key in (
                "refund_fee", "refund_amount", "refund_status", "gmt_refund", "out_biz_no")):
            return None
        if result.get("trade_status") not in ("TRADE_SUCCESS", "TRADE_FINISHED"):
            return None
        self._order(result.get("out_trade_no"))
        trade_no = result.get("trade_no")
        if not isinstance(trade_no, str) or not _TRADE.fullmatch(trade_no):
            raise ValueError("Invalid Alipay trade number")
        return {"out_trade_no": result["out_trade_no"], "trade_no": trade_no,
                "amount_fen": _amount(result.get("total_amount"))}

    def parse_notify(self, raw):
        if not isinstance(raw, bytes) or not raw or len(raw) > MAX_BYTES:
            raise ValueError("Invalid Alipay notification")
        try:
            text = raw.decode("utf-8")
            if re.search(r"%(?![0-9A-Fa-f]{2})", text):
                raise ValueError("Malformed form encoding")
            fields = _unique(parse_qsl(text, keep_blank_values=True, strict_parsing=True,
                                       encoding="utf-8", errors="strict", max_num_fields=128))
        except (UnicodeError, ValueError):
            raise ValueError("Invalid Alipay notification form") from None
        if fields.get("sign_type") != "RSA2":
            raise ValueError("Invalid payment signature type")
        self._verify(_canonical(fields, ("sign", "sign_type")), fields.get("sign"))
        if fields.get("app_id") != self.app_id or fields.get("seller_id") != self.seller_id:
            raise ValueError("Payment merchant identity mismatch")
        return self._settled(fields)

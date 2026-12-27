"""Optional server-only ZPAY adapter. No network occurs until a payment method runs.

Inject transport(url, body, *, timeout, max_bytes) -> bytes for isolated tests.
A None body denotes the documented TLS GET query; never log its secret URL.
"""
import hashlib
import hmac
import http.client
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import ssl
import time
from urllib.parse import parse_qsl, urlencode, urlsplit

from alipay_gateway import _amount, _unique

GATEWAY = "https://zpayz.cn/mapi.php"
QUERY_GATEWAY = "https://zpayz.cn/api.php"
HOSTED_GATEWAY = "https://zpayz.cn/submit.php"
NOTIFY_URL = "https://ai.thelinkfx.com/api/zpay/notify"
RETURN_URL = "https://ai.thelinkfx.com/api/zpay/return"
MAX_BYTES = 65536
TIMEOUT = 4.0
CREATE_TIMEOUT = 25.0
CONNECT_TIMEOUT = 8.0
MAX_CONNECT_ATTEMPTS = 3
MAX_QUERY_TIMEOUT = 16.0
BOUNDARY = "FrameAIZpayMultipartBoundary4f9d371b8a62"
_ORDER = re.compile(r"[1-9][0-9]{31}\Z")
_TRADE = re.compile(r"[A-Za-z0-9_-]{1,64}\Z")
_QR = re.compile(r"https://(?:qr\.alipay\.com/[A-Za-z0-9_-]{6,160}|zpayz\.cn/pay/[A-Za-z0-9/_-]{1,160})\Z")
_BALANCE_MSG = re.compile(r"(?:ZPAY)?账户余额不足，无法发起支付，请提前充值余额，抵扣手续费使用。\Z", re.IGNORECASE)


class ZpayInsufficientBalance(ValueError):
    """The gateway explicitly refused creation due to merchant balance."""


class PaymentDestination(str):
    def __new__(cls, value, *, qr):
        result = super().__new__(cls, value)
        result.qr = qr
        return result


def _https_transport(url, body, *, timeout, max_bytes):
    """Fixed TLS host, no proxies/redirects, bounded total response deadline."""
    parts = urlsplit(url)
    if body is None:
        if parts.scheme != "https" or parts.netloc != "zpayz.cn" or parts.path != "/api.php" or parts.fragment:
            raise ValueError("Invalid payment gateway")
        try:
            fields = _unique(parse_qsl(parts.query, strict_parsing=True))
        except ValueError:
            raise ValueError("Invalid payment query") from None
        if set(fields) != {"act", "pid", "key", "out_trade_no"} or fields["act"] != "order":
            raise ValueError("Invalid payment query")
    elif url != GATEWAY or not isinstance(body, bytes):
        raise ValueError("Invalid payment gateway")
    deadline = time.monotonic() + timeout
    context = ssl.create_default_context()
    connection = None
    try:
        addresses = list(dict.fromkeys(socket.getaddrinfo(
            "zpayz.cn", 443, type=socket.SOCK_STREAM)))
        if not addresses:
            raise OSError("No gateway addresses")
        # Retry only TLS establishment: after request() starts, the gateway may
        # have created an order even when sending or reading raises an error.
        for attempt in range(MAX_CONNECT_ATTEMPTS):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ValueError("Payment gateway timed out")
            connect_deadline = deadline - remaining + min(CONNECT_TIMEOUT, remaining)
            connection = http.client.HTTPSConnection(
                "zpayz.cn", timeout=min(CONNECT_TIMEOUT, remaining), context=context)
            family, socktype, protocol, _, address = addresses[attempt % len(addresses)]

            def connect_address(unused_host, timeout, source_address=None):
                # Only the TCP destination rotates; HTTPSConnection retains the
                # hostname for SNI and verification by the default SSL context.
                sock = socket.socket(family, socktype, protocol)
                try:
                    sock.settimeout(timeout)
                    if source_address:
                        sock.bind(source_address)
                    sock.connect(address)
                    tls_remaining = connect_deadline - time.monotonic()
                    if tls_remaining <= 0:
                        raise TimeoutError("Payment gateway connect timed out")
                    sock.settimeout(tls_remaining)
                    return sock
                except BaseException:
                    sock.close()
                    raise

            connection._create_connection = connect_address
            try:
                connection.connect()
                break
            except ssl.SSLCertVerificationError:
                raise
            except (OSError, http.client.HTTPException):
                connection.close()
                connection = None
                if attempt == MAX_CONNECT_ATTEMPTS - 1:
                    raise
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ValueError("Payment gateway timed out")
        active_socket = connection.sock
        if active_socket is not None:
            active_socket.settimeout(remaining)
        headers = {"Accept": "application/json"}
        if body is not None:
            headers["Content-Type"] = "multipart/form-data; boundary=" + BOUNDARY
        connection.request("GET" if body is None else "POST",
                           parts.path + ("?" + parts.query if parts.query else ""), body=body, headers=headers)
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
        if connection is not None:
            connection.close()


class ZpayGateway:
    mode = "zpay"
    gateway = GATEWAY

    def __init__(self, config, *, transport=None, hosted=False):
        if type(hosted) is not bool:
            raise ValueError("Invalid hosted payment mode")
        allowed = {"environment", "enable_production", "pid", "key"}
        if not isinstance(config, dict) or not allowed <= set(config) or set(config) - allowed - {"cid"}:
            raise ValueError("Invalid server ZPAY configuration")
        if config["environment"] != "production" or config["enable_production"] is not True:
            raise ValueError("ZPAY production requires explicit enablement")
        if not isinstance(config["pid"], str) or not re.fullmatch(r"[A-Za-z0-9]{1,64}", config["pid"]):
            raise ValueError("Invalid merchant identity")
        if not isinstance(config["key"], str) or not re.fullmatch(r"[A-Za-z0-9]{16,128}", config["key"]):
            raise ValueError("Invalid server payment key")
        if "cid" in config and (not isinstance(config["cid"], str) or not re.fullmatch(r"[0-9]{1,20}", config["cid"])):
            raise ValueError("Invalid payment channel identity")
        self.app_id = self.seller_id = self.pid = config["pid"]
        self._key = config["key"]
        self._cid = config.get("cid")
        self.hosted = hosted
        self._transport = transport if transport is not None else _https_transport

    @classmethod
    def from_file(cls, path, *, transport=None, hosted=False):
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
        return cls(config, transport=transport, hosted=hosted)

    def _sign(self, fields):
        canonical = "&".join(f"{key}={fields[key]}" for key in sorted(fields)
                             if key not in ("sign", "sign_type") and fields[key] != "")
        return hashlib.md5((canonical + self._key).encode("utf-8")).hexdigest()

    @staticmethod
    def _order(order):
        if not isinstance(order, str) or not _ORDER.fullmatch(order):
            raise ValueError("Invalid merchant order number")

    def _request(self, url, body, *, timeout=TIMEOUT, codes=(1,)):
        try:
            raw = self._transport(url, body, timeout=timeout, max_bytes=MAX_BYTES)
        except Exception:
            # An injected/network transport exception may contain the secret query.
            raise ValueError("ZPAY transport failed") from None
        if not isinstance(raw, bytes) or len(raw) > MAX_BYTES:
            raise ValueError("Invalid payment gateway response")
        try:
            result = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique)
            if isinstance(result, str):
                result = json.loads(result, object_pairs_hook=_unique)
        except (UnicodeError, ValueError, RecursionError):
            raise ValueError("Invalid payment gateway response") from None
        if (url == GATEWAY and body is not None and isinstance(result, dict)
                and set(result) == {"code", "msg"} and type(result["code"]) is int
                and result["code"] == 0 and isinstance(result["msg"], str)
                and _BALANCE_MSG.fullmatch(result["msg"])):
            raise ZpayInsufficientBalance("ZPAY merchant balance insufficient")
        if not isinstance(result, dict) or not self._flag(result.get("code"), codes):
            raise ValueError("ZPAY request failed")
        if "pid" in result:
            self._merchant(result["pid"])
        return result

    @staticmethod
    def _flag(value, allowed):
        return (type(value) is int and value in allowed) or (type(value) is str and value in tuple(str(item) for item in allowed))

    def _merchant(self, pid):
        if type(pid) is int:
            pid = str(pid)
        if not isinstance(pid, str) or pid != self.pid:
            raise ValueError("Payment merchant mismatch")

    def hosted_url(self, out_trade_no, amount_fen, subject):
        """Build the fixed hosted GET checkout URL without contacting ZPAY."""
        self._order(out_trade_no)
        if type(amount_fen) is not int or not 1 <= amount_fen <= 10000000000:
            raise ValueError("Invalid payment amount")
        if (not isinstance(subject, str) or not 1 <= len(subject) <= 100
                or any(ord(c) < 32 or ord(c) == 127 or c in "&=" for c in subject)):
            raise ValueError("Invalid payment subject")
        fields = {"pid": self.pid, "type": "alipay", "out_trade_no": out_trade_no,
                  "notify_url": NOTIFY_URL, "return_url": RETURN_URL, "name": subject,
                  "money": f"{amount_fen // 100}.{amount_fen % 100:02d}", "sign_type": "MD5"}
        if self._cid is not None:
            fields["cid"] = self._cid
        fields["sign"] = self._sign(fields)
        return HOSTED_GATEWAY + "?" + urlencode(fields)

    def precreate(self, out_trade_no, amount_fen, subject, client_ip):
        self._order(out_trade_no)
        if type(amount_fen) is not int or not 1 <= amount_fen <= 10000000000:
            raise ValueError("Invalid payment amount")
        if not isinstance(subject, str) or not 1 <= len(subject) <= 100 or any(ord(c) < 32 or ord(c) == 127 for c in subject):
            raise ValueError("Invalid payment subject")
        try:
            if not isinstance(client_ip, str) or "%" in client_ip:
                raise ValueError()
            ipaddress.ip_address(client_ip)
        except ValueError:
            raise ValueError("Invalid payment client IP") from None
        fields = {"pid": self.pid, "type": "alipay", "out_trade_no": out_trade_no,
                  "notify_url": NOTIFY_URL, "name": subject, "clientip": client_ip,
                  "money": f"{amount_fen // 100}.{amount_fen % 100:02d}", "sign_type": "MD5"}
        if self._cid is not None:
            fields["cid"] = self._cid
        fields["sign"] = self._sign(fields)
        body = b"".join((f'--{BOUNDARY}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n').encode("utf-8")
                        for key, value in fields.items()) + f"--{BOUNDARY}--\r\n".encode("ascii")
        result = self._request(GATEWAY, body, timeout=CREATE_TIMEOUT)
        if "out_trade_no" in result and result["out_trade_no"] != out_trade_no:
            raise ValueError("Payment order mismatch")
        if "money" in result and _amount(result["money"]) != amount_fen:
            raise ValueError("Payment amount mismatch")
        if "type" in result and result["type"] != "alipay":
            raise ValueError("Payment type mismatch")
        is_qr = "qrcode" in result
        qr = result.get("qrcode") if is_qr else result.get("payurl")
        if not isinstance(qr, str) or not _QR.fullmatch(qr):
            raise ValueError("Invalid ZPAY QR URL")
        return PaymentDestination(qr, qr=is_qr)

    def _settled(self, result):
        if any(result.get(key) not in (None, "", "0", "0.00", 0) for key in (
                "refund_fee", "refund_amount", "refund_status", "gmt_refund", "out_biz_no")):
            return None
        self._merchant(result.get("pid"))
        if result.get("type") != "alipay":
            raise ValueError("Payment type mismatch")
        self._order(result.get("out_trade_no"))
        trade_no = result.get("trade_no")
        if not isinstance(trade_no, str) or not _TRADE.fullmatch(trade_no):
            raise ValueError("Invalid ZPAY trade number")
        return {"out_trade_no": result["out_trade_no"], "trade_no": trade_no,
                "amount_fen": _amount(result.get("money"))}

    def query(self, out_trade_no, *, timeout=TIMEOUT):
        self._order(out_trade_no)
        if (type(timeout) not in (int, float) or not 0 < timeout <= MAX_QUERY_TIMEOUT):
            raise ValueError("Invalid payment query timeout")
        result = self._request(QUERY_GATEWAY + "?" + urlencode({"act": "order", "pid": self.pid,
                               "key": self._key, "out_trade_no": out_trade_no}), None,
                               timeout=timeout)
        if result.get("out_trade_no") != out_trade_no:
            raise ValueError("Payment order mismatch")
        self._merchant(result.get("pid"))
        if result.get("type") != "alipay":
            raise ValueError("Payment type mismatch")
        status = result.get("status")
        if not self._flag(status, (0, 1)):
            raise ValueError("Invalid payment status")
        return self._settled(result) if status in (1, "1") else None

    def query_not_found(self, out_trade_no):
        """Confirm only the exact observed absent-order response over bounded TLS."""
        self._order(out_trade_no)
        result = self._request(QUERY_GATEWAY + "?" + urlencode({"act": "order", "pid": self.pid,
                               "key": self._key, "out_trade_no": out_trade_no}), None,
                               timeout=MAX_QUERY_TIMEOUT, codes=(0,))
        if (set(result) != {"code", "msg"} or type(result["code"]) is not int
                or result["code"] != 0 or result["msg"] != "订单编号不存在"):
            raise ValueError("Ambiguous ZPAY absent-order response")
        return True

    def parse_notify(self, raw):
        if not isinstance(raw, bytes) or not raw or len(raw) > MAX_BYTES:
            raise ValueError("Invalid ZPAY notification")
        try:
            text = raw.decode("utf-8")
            if re.search(r"%(?![0-9A-Fa-f]{2})", text):
                raise ValueError()
            fields = _unique(parse_qsl(text, keep_blank_values=True, strict_parsing=True,
                                      encoding="utf-8", errors="strict", max_num_fields=128))
        except (UnicodeError, ValueError):
            raise ValueError("Invalid ZPAY notification form") from None
        signature = fields.get("sign")
        if fields.get("sign_type") != "MD5" or not isinstance(signature, str) or not re.fullmatch(r"[0-9a-f]{32}", signature):
            raise ValueError("Invalid ZPAY signature")
        if not hmac.compare_digest(self._sign(fields), signature):
            raise ValueError("Invalid ZPAY signature")
        self._merchant(fields.get("pid"))
        if fields.get("type") != "alipay":
            raise ValueError("Payment type mismatch")
        if fields.get("trade_status") != "TRADE_SUCCESS":
            return None
        accepted = self._settled(fields)
        if accepted is None:
            return None
        if self.query(accepted["out_trade_no"]) != accepted:
            raise ValueError("ZPAY notification query mismatch")
        return accepted

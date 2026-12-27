"""Synthetic ZPAY fixtures only; every payment transport is mocked."""
import hashlib
import json
import os
import socket
import ssl
from pathlib import Path
import tempfile
import unittest
from unittest import mock
from urllib.parse import parse_qsl, urlencode, urlsplit

from zpay_gateway import (ZpayGateway, BOUNDARY, GATEWAY, HOSTED_GATEWAY, MAX_BYTES,
                          CONNECT_TIMEOUT, CREATE_TIMEOUT, MAX_CONNECT_ATTEMPTS,
                          MAX_QUERY_TIMEOUT, NOTIFY_URL, RETURN_URL, TIMEOUT,
                          PaymentDestination, ZpayInsufficientBalance, _https_transport)

ORDER = "12345678901234567890123456789012"
CONFIG = {"environment": "production", "enable_production": True,
          "pid": "20260000000001", "key": "SyntheticTestSecretOnly1234567890"}
ADDRESSES = [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("192.0.2.1", 443)),
             (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", ("192.0.2.2", 443))]


def signature(fields):
    raw = "&".join(f"{k}={fields[k]}" for k in sorted(fields)
                   if k not in ("sign", "sign_type") and fields[k] != "")
    return hashlib.md5((raw + CONFIG["key"]).encode()).hexdigest()


class ZpayGatewayTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.created = {"code": 1, "qrcode": "https://qr.alipay.com/synthetic_QR123"}
        self.paid = {"code": 1, "pid": int(CONFIG["pid"]), "type": "alipay",
                     "out_trade_no": ORDER, "trade_no": "202600000001", "money": "12.34", "status": 1}
        self.gateway = ZpayGateway(CONFIG, transport=self.transport)

    def transport(self, url, body, *, timeout, max_bytes):
        self.assertEqual(timeout, TIMEOUT if body is None else CREATE_TIMEOUT)
        self.assertEqual(max_bytes, MAX_BYTES)
        self.calls.append((url, body))
        if body is None:
            self.assertEqual(urlsplit(url).netloc, "zpayz.cn")
            fields = dict(parse_qsl(urlsplit(url).query))
            self.assertEqual(fields, {"act": "order", "pid": CONFIG["pid"], "key": CONFIG["key"], "out_trade_no": ORDER})
            return json.dumps(self.paid).encode()
        self.assertEqual(url, GATEWAY)
        fields = {}
        for part in body.split(("--" + BOUNDARY).encode())[1:-1]:
            header, value = part.decode().split("\r\n\r\n", 1)
            fields[header.split('name="')[1].split('"')[0]] = value[:-2]
        self.assertEqual(fields["sign"], signature(fields))
        self.assertEqual(fields["money"], "12.34")
        self.assertEqual(fields["notify_url"], NOTIFY_URL)
        self.assertEqual(fields["type"], "alipay")
        self.assertEqual(fields["clientip"], "192.0.2.1")
        return json.dumps(self.created).encode()

    def notify(self, **changes):
        fields = {"pid": CONFIG["pid"], "type": "alipay", "out_trade_no": ORDER,
                  "trade_no": "202600000001", "money": "12.34", "trade_status": "TRADE_SUCCESS",
                  "sign_type": "MD5"}
        fields.update(changes)
        fields["sign"] = signature(fields)
        return urlencode(fields).encode()

    def test_hosted_url_fixed_origin_signature_and_no_network(self):
        for config in (CONFIG, dict(CONFIG, cid="00123")):
            gateway = ZpayGateway(config, transport=self.transport, hosted=True)
            self.assertIs(gateway.hosted, True)
            self.assertEqual(gateway.gateway, GATEWAY)
            self.assertEqual(gateway.app_id, CONFIG["pid"])
            self.assertEqual(gateway.seller_id, CONFIG["pid"])
            url = gateway.hosted_url(ORDER, 1234, "合成商品 + % # ?")
            self.assertTrue(url.startswith(HOSTED_GATEWAY + "?"))
            parts = urlsplit(url)
            self.assertFalse(parts.fragment)
            fields = dict(parse_qsl(parts.query, strict_parsing=True))
            expected = {"pid": CONFIG["pid"], "type": "alipay", "out_trade_no": ORDER,
                        "notify_url": NOTIFY_URL, "return_url": RETURN_URL,
                        "name": "合成商品 + % # ?", "money": "12.34", "sign_type": "MD5"}
            if "cid" in config:
                expected["cid"] = config["cid"]
            expected["sign"] = signature(expected)
            self.assertEqual(fields, expected)
            self.assertNotIn(CONFIG["key"], url)
            for amount, formatted in ((1, "0.01"), (10000000000, "100000000.00")):
                self.assertEqual(dict(parse_qsl(urlsplit(gateway.hosted_url(ORDER, amount, "fixture")).query))["money"], formatted)
        self.assertFalse(self.calls)
        self.assertIs(self.gateway.hosted, False)

    def test_hosted_invalid_inputs_never_connect(self):
        for order in ("0" + ORDER[1:], ORDER[:-1], None, True):
            with self.subTest(order=order), self.assertRaises(ValueError):
                self.gateway.hosted_url(order, 1234, "fixture")
        for amount in (True, 0, -1, "1234", 12.34, 10000000001):
            with self.subTest(amount=amount), self.assertRaises(ValueError):
                self.gateway.hosted_url(ORDER, amount, "fixture")
        for subject in ("", "x" * 101, None, "x\r\ny", "x\x00y", "x\x7fy", "x&money=1", "x=y"):
            with self.subTest(subject=subject), self.assertRaises(ValueError):
                self.gateway.hosted_url(ORDER, 1234, subject)
        for hosted in (1, None, "true"):
            with self.assertRaises(ValueError):
                ZpayGateway(CONFIG, hosted=hosted)
        with self.assertRaises(ValueError):
            ZpayGateway(dict(CONFIG, hosted=True))
        self.assertFalse(self.calls)

    def test_query_timeout_override_is_bounded_and_notify_keeps_default(self):
        calls = []
        def transport(url, body, *, timeout, max_bytes):
            calls.append(timeout)
            return json.dumps(self.paid).encode()
        self.gateway._transport = transport
        self.gateway.query(ORDER, timeout=16)
        self.gateway.query(ORDER)
        self.gateway.parse_notify(self.notify())
        self.assertEqual(calls, [MAX_QUERY_TIMEOUT, TIMEOUT, TIMEOUT])
        for timeout in (True, None, "16", 0, -1, 16.01, float("inf"), float("nan"), 10 ** 1000):
            with self.subTest(timeout=timeout), self.assertRaises(ValueError):
                self.gateway.query(ORDER, timeout=timeout)
        self.assertEqual(len(calls), 3)

    def test_query_not_found_only_exact_response_with_one_optional_wrapper(self):
        absent = {"code": 0, "msg": "订单编号不存在"}
        calls = []
        def transport(url, body, *, timeout, max_bytes):
            calls.append(timeout)
            self.assertIsNone(body)
            self.assertEqual(dict(parse_qsl(urlsplit(url).query)),
                             {"act": "order", "pid": CONFIG["pid"], "key": CONFIG["key"], "out_trade_no": ORDER})
            self.assertEqual(max_bytes, MAX_BYTES)
            return raw
        self.gateway._transport = transport
        for raw in (json.dumps(absent).encode(), json.dumps(json.dumps(absent)).encode()):
            self.assertIs(self.gateway.query_not_found(ORDER), True)
        self.assertEqual(calls, [MAX_QUERY_TIMEOUT, MAX_QUERY_TIMEOUT])
        invalid = [dict(absent, code=value) for value in ("0", False, 0.0, 1, None)]
        invalid += [dict(absent, msg=value) for value in ("订单不存在", "订单编号不存在 ", None, [])]
        invalid += [dict(absent, **{key: value}) for key, value in
                    (("status", 0), ("pid", CONFIG["pid"]), ("out_trade_no", ORDER),
                     ("trade_no", "synthetic"), ("money", "12.34"), ("type", "alipay"), ("refund_fee", "0"))]
        invalid += [{"code": 0}, self.paid, [], None, json.dumps(json.dumps(absent))]
        for response in invalid:
            for raw in (json.dumps(response).encode(), json.dumps(json.dumps(response)).encode()):
                with self.subTest(response=response), self.assertRaises(ValueError):
                    self.gateway.query_not_found(ORDER)
        for response in ('{"code":0,"code":0,"msg":"fixture"}',
                         '{"code":0,"msg":"fixture","msg":"fixture"}'):
            for raw in (response.encode(), json.dumps(response).encode()):
                with self.assertRaises(ValueError):
                    self.gateway.query_not_found(ORDER)
        for raw in (b'not json', b'x' * (MAX_BYTES + 1)):
            with self.assertRaises(ValueError):
                self.gateway.query_not_found(ORDER)
        before = len(calls)
        with self.assertRaises(ValueError):
            self.gateway.query_not_found("invalid")
        self.assertEqual(len(calls), before)
        def broken(*args, **kwargs):
            raise TimeoutError("SECRET=" + CONFIG["key"])
        self.gateway._transport = broken
        with self.assertRaisesRegex(ValueError, "ZPAY transport failed") as error:
            self.gateway.query_not_found(ORDER)
        self.assertNotIn(CONFIG["key"], str(error.exception))

    def test_precreate_multipart_and_both_allowlisted_links(self):
        for field, url in (("qrcode", "https://qr.alipay.com/synthetic_QR123"),
                           ("payurl", "https://zpayz.cn/pay/alipay/fixture_123/")):
            self.created = {"code": 1, field: url}
            destination = self.gateway.precreate(ORDER, 1234, "合成商品", "192.0.2.1")
            self.assertEqual(destination, url)
            self.assertIsInstance(destination, PaymentDestination)
            self.assertIs(destination.qr, field == "qrcode")
        self.assertEqual(self.gateway.app_id, CONFIG["pid"])
        self.assertEqual(self.gateway.seller_id, CONFIG["pid"])

    def test_qrcode_preferred_and_malformed_qrcode_never_falls_back_to_payurl(self):
        self.created = {"code": 1, "qrcode": "https://qr.alipay.com/abcdef", "payurl": "https://zpayz.cn/pay/fixture"}
        result = self.gateway.precreate(ORDER, 1234, "fixture", "192.0.2.1")
        self.assertEqual(result, self.created["qrcode"])
        self.assertIs(result.qr, True)
        for value in (None, "", False, [], "https://evil.invalid/fixture"):
            self.created["qrcode"] = value
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.gateway.precreate(ORDER, 1234, "fixture", "192.0.2.1")

    def test_only_exact_create_balance_refusal_has_typed_error(self):
        message = "账户余额不足，无法发起支付，请提前充值余额，抵扣手续费使用。"
        for prefix in ("", "ZPAY", "zpay"):
            response = {"code": 0, "msg": prefix + message}
            for raw in (json.dumps(response).encode(), json.dumps(json.dumps(response)).encode()):
                self.gateway._transport = lambda *a, **kw: raw
                with self.assertRaises(ZpayInsufficientBalance) as error:
                    self.gateway.precreate(ORDER, 1234, "fixture", "192.0.2.1")
                self.assertEqual(str(error.exception), "ZPAY merchant balance insufficient")
                with self.assertRaises(ValueError) as error:
                    self.gateway.query(ORDER)
                self.assertNotIsInstance(error.exception, ZpayInsufficientBalance)
        base = {"code": 0, "msg": "ZPAY" + message}
        invalid = [dict(base, code=code) for code in (True, False, "0", 0.0, 1, "error", -1)]
        invalid += [dict(base, msg=msg) for msg in (message[:-1], " " + message, message + " ", "余额不足", None)]
        invalid += [dict(base, **{key: value}) for key, value in
                    (("qrcode", "https://qr.alipay.com/abcdef"), ("payurl", "https://zpayz.cn/pay/fixture"),
                     ("status", "error"), ("pid", CONFIG["pid"]), ("success", False))]
        for response in invalid:
            self.gateway._transport = lambda *a, **kw: json.dumps(json.dumps(response)).encode()
            with self.subTest(response=response):
                try:
                    self.gateway.precreate(ORDER, 1234, "fixture", "192.0.2.1")
                except ValueError as error:
                    self.assertNotIsInstance(error, ZpayInsufficientBalance)
                else:
                    self.fail("Invalid response accepted")

    def test_optional_cid_is_validated_and_signed_in_multipart(self):
        for cid in ("0", "12345678901234567890", "00123"):
            with self.subTest(cid=cid):
                gateway = ZpayGateway(dict(CONFIG, cid=cid), transport=self.transport)
                gateway.precreate(ORDER, 1234, "fixture", "192.0.2.1")
                self.assertIn(('name="cid"\r\n\r\n' + cid + '\r\n').encode(), self.calls[-1][1])
        self.gateway.precreate(ORDER, 1234, "fixture", "192.0.2.1")
        self.assertNotIn(b'name="cid"', self.calls[-1][1])
        self.calls.clear()
        for cid in (None, True, 123, 1.0, "", "1,2", "1 2", " 1", "+1", "1\n", "１", "1" * 21):
            with self.subTest(cid=cid), self.assertRaises(ValueError):
                ZpayGateway(dict(CONFIG, cid=cid), transport=self.transport)
        self.assertFalse(self.calls)

    def test_bad_create_inputs_never_connect(self):
        for order in ("0" + ORDER[1:], ORDER[:-1], "A" * 32, None):
            with self.subTest(order=order), self.assertRaises(ValueError):
                self.gateway.precreate(order, 1234, "fixture", "192.0.2.1")
        for amount in (True, 0, -1, "1234", 12.34, 10000000001):
            with self.subTest(amount=amount), self.assertRaises(ValueError):
                self.gateway.precreate(ORDER, amount, "fixture", "192.0.2.1")
        for subject in ("", "a\r\nb", "x" * 101, None):
            with self.assertRaises(ValueError):
                self.gateway.precreate(ORDER, 1234, subject, "192.0.2.1")
        for ip in (None, "", "127.0.0.1\r\nX:1", "hostname", "fe80::1%eth0"):
            with self.assertRaises(ValueError):
                self.gateway.precreate(ORDER, 1234, "fixture", ip)
        self.assertFalse(self.calls)

    def test_create_rejects_untrusted_urls_and_mismatches(self):
        for url in ("http://qr.alipay.com/abcdef", "https://qr.alipay.com.evil/abcdef",
                    "https://qr.alipay.com/abcdef?x=1", "https://zpayz.cn/pay/a#x",
                    "https://zpayz.cn/pay/../a", "https://zpayz.cn/qrcode/a.jpg", "https://evil.invalid/pay/a"):
            self.created = {"code": 1, "qrcode": url}
            with self.subTest(url=url), self.assertRaises(ValueError):
                self.gateway.precreate(ORDER, 1234, "fixture", "192.0.2.1")
        for change in ({"pid": "wrong"}, {"money": "12.35"}, {"out_trade_no": "wrong"}, {"type": "wxpay"}):
            self.created = dict(code=1, qrcode="https://qr.alipay.com/abcdef", **change)
            with self.assertRaises(ValueError):
                self.gateway.precreate(ORDER, 1234, "fixture", "192.0.2.1")

    def test_query_and_notify_share_accepted_result(self):
        expected = {"out_trade_no": ORDER, "trade_no": "202600000001", "amount_fen": 1234}
        self.assertEqual(self.gateway.query(ORDER), expected)
        self.assertEqual(self.gateway.parse_notify(self.notify()), expected)
        self.assertEqual(len(self.calls), 2)

    def test_exact_code_and_status_values(self):
        for code in (1, "1"):
            self.created["code"] = code
            self.assertEqual(self.gateway.precreate(ORDER, 1234, "fixture", "192.0.2.1"), self.created["qrcode"])
            for status in (0, "0", 1, "1"):
                with self.subTest(code=code, status=status):
                    self.paid.update(code=code, status=status)
                    result = self.gateway.query(ORDER)
                    self.assertEqual(result is not None, status in (1, "1"))
        invalid = (True, False, 1.0, 0.0, None, "01", "1.0", " 1", "1 ", "1\n", [], {}, "junk", 2)
        for code in (*invalid, 0, "0"):
            self.created["code"] = code
            self.paid.update(code=code, status=1)
            with self.subTest(code=code):
                with self.assertRaises(ValueError):
                    self.gateway.precreate(ORDER, 1234, "fixture", "192.0.2.1")
                with self.assertRaises(ValueError):
                    self.gateway.query(ORDER)
        self.paid["code"] = 1
        for status in invalid:
            self.paid["status"] = status
            with self.subTest(status=status), self.assertRaises(ValueError):
                self.gateway.query(ORDER)

    def test_query_accepts_only_one_string_wrapper_and_keeps_identity_checks(self):
        expected = {"out_trade_no": ORDER, "trade_no": "202600000001", "amount_fen": 1234}
        self.gateway._transport = lambda *a, **kw: json.dumps(json.dumps(self.paid)).encode()
        self.assertEqual(self.gateway.query(ORDER), expected)
        self.assertEqual(self.gateway.parse_notify(self.notify()), expected)
        for changes in ({"pid": "other"}, {"out_trade_no": "22345678901234567890123456789012"},
                        {"type": "wxpay"}, {"money": "bad"}, {"trade_no": ""}):
            with self.subTest(changes=changes):
                response = dict(self.paid, **changes)
                self.gateway._transport = lambda *a, **kw: json.dumps(json.dumps(response)).encode()
                with self.assertRaises(ValueError):
                    self.gateway.query(ORDER)
        response = dict(self.paid, refund_fee="0.01")
        self.gateway._transport = lambda *a, **kw: json.dumps(json.dumps(response)).encode()
        self.assertIsNone(self.gateway.query(ORDER))
        for response in (json.dumps(json.dumps(self.paid)), "[]", "null", '"junk"'):
            self.gateway._transport = lambda *a, **kw: json.dumps(response).encode()
            with self.subTest(response=response), self.assertRaises(ValueError):
                self.gateway.query(ORDER)

    def test_create_accepts_one_wrapper_and_preserves_identity_validation(self):
        self.gateway._transport = lambda *a, **kw: json.dumps(json.dumps(self.created)).encode()
        self.assertEqual(self.gateway.precreate(ORDER, 1234, "fixture", "192.0.2.1"),
                         self.created["qrcode"])
        for changes in ({"pid": "other"}, {"out_trade_no": "22345678901234567890123456789012"},
                        {"type": "wxpay"}, {"money": "12.35"}, {"code": True}):
            response = dict(self.created, **changes)
            self.gateway._transport = lambda *a, **kw: json.dumps(json.dumps(response)).encode()
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.gateway.precreate(ORDER, 1234, "fixture", "192.0.2.1")
        for response in (json.dumps(json.dumps(self.created)), "[]", "null", '"junk"'):
            self.gateway._transport = lambda *a, **kw: json.dumps(response).encode()
            with self.subTest(response=response), self.assertRaises(ValueError):
                self.gateway.precreate(ORDER, 1234, "fixture", "192.0.2.1")

    def test_duplicate_response_fields_rejected_at_each_json_level(self):
        for response in ('{"code":1,"code":"1"}', '{"code":1,"extra":{"x":1,"x":2}}'):
            for raw in (response.encode(), json.dumps(response).encode()):
                self.gateway._transport = lambda *a, **kw: raw
                with self.subTest(raw=raw), self.assertRaises(ValueError):
                    self.gateway.query(ORDER)
                with self.assertRaises(ValueError):
                    self.gateway.precreate(ORDER, 1234, "fixture", "192.0.2.1")

    def test_notify_requires_matching_tls_query(self):
        for change in ({"money": "12.35"}, {"trade_no": "other"}, {"pid": "other"},
                       {"out_trade_no": "22345678901234567890123456789012"}, {"status": 0}, {"type": "wxpay"}):
            original = self.paid.copy()
            self.paid.update(change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.gateway.parse_notify(self.notify())
            self.paid = original

    def test_notify_invalid_signature_identity_form_and_amount_never_query(self):
        for raw in (self.notify().replace(b'12.34', b'12.35'), self.notify() + b'&money=12.34',
                    b'x=%ZZ', b'x=%FF', b'x', b'x' * (MAX_BYTES + 1), b'{}'):
            with self.subTest(raw=raw[:15]), self.assertRaises(ValueError):
                self.gateway.parse_notify(raw)
        for changes in ({"pid": "other"}, {"type": "wxpay"}, {"sign_type": "RSA2"},
                        {"out_trade_no": "1"}, {"trade_no": ""}):
            with self.assertRaises(ValueError):
                self.gateway.parse_notify(self.notify(**changes))
        for amount in ("0", "-1", "1e2", "1.001", "NaN", "01.00", "100000001.00"):
            with self.subTest(amount=amount), self.assertRaises(ValueError):
                self.gateway.parse_notify(self.notify(money=amount))
        self.assertFalse(self.calls)

    def test_refunds_and_unpaid_never_settle(self):
        self.assertIsNone(self.gateway.parse_notify(self.notify(trade_status="WAIT_BUYER_PAY")))
        for field in ("refund_fee", "refund_amount", "refund_status", "gmt_refund", "out_biz_no"):
            self.assertIsNone(self.gateway.parse_notify(self.notify(**{field: "1"})))
        self.assertFalse(self.calls)
        self.paid["status"] = 0
        self.assertIsNone(self.gateway.query(ORDER))
        self.paid["status"] = True
        with self.assertRaises(ValueError):
            self.gateway.query(ORDER)

    def test_malformed_response_and_secret_exception_are_sanitized(self):
        for raw in (b'{}', b'{"code":1,"code":1}', b'[]', b'{"code":true}', b'x' * (MAX_BYTES + 1)):
            self.gateway._transport = lambda *a, **kw: raw
            with self.assertRaises(ValueError):
                self.gateway.query(ORDER)
        def broken(*a, **kw):
            raise RuntimeError("SECRET=" + CONFIG["key"])
        self.gateway._transport = broken
        with self.assertRaises(ValueError) as error:
            self.gateway.query(ORDER)
        self.assertNotIn(CONFIG["key"], str(error.exception))

    def test_config_opt_in_and_read_only_file(self):
        for changes in ({"enable_production": False}, {"environment": "sandbox"}, {"key": "short"},
                        {"gateway": "https://evil.invalid"}, {"notify_url": "https://evil.invalid"}):
            with self.assertRaises(ValueError):
                ZpayGateway(dict(CONFIG, **changes), transport=self.transport)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "zpay.json"
            raw = json.dumps(CONFIG).encode()
            path.write_bytes(raw)
            os.chmod(path, 0o600)
            self.assertEqual(ZpayGateway.from_file(path, transport=self.transport).mode, "zpay")
            self.assertIs(ZpayGateway.from_file(path, transport=self.transport, hosted=True).hosted, True)
            self.assertEqual(path.read_bytes(), raw)
            path.write_text('{"pid":"a","pid":"b"}')
            with self.assertRaises(ValueError):
                ZpayGateway.from_file(path)
            if os.name != "nt":
                path.write_bytes(raw)
                os.chmod(path, 0o644)
                with self.assertRaises(ValueError):
                    ZpayGateway.from_file(path)
        self.assertFalse(self.calls)

    def test_transport_fixed_origin_redirects_deadline_and_size(self):
        with mock.patch("zpay_gateway.socket.getaddrinfo", return_value=ADDRESSES), \
                mock.patch("zpay_gateway.http.client.HTTPSConnection") as connection:
            for url, body in (("https://evil.invalid/mapi.php", b'x'),
                              ("https://zpayz.cn.evil/api.php?act=order", None),
                              ("https://zpayz.cn/api.php?act=refund", None)):
                with self.assertRaises(ValueError):
                    _https_transport(url, body, timeout=4, max_bytes=100)
            connection.assert_not_called()
            response = connection.return_value.getresponse.return_value
            response.status = 302
            with self.assertRaises(ValueError):
                _https_transport(GATEWAY, b'x', timeout=4, max_bytes=100)
            connection.return_value.request.assert_called_once()
            connection.return_value.close.assert_called_once()
            response.status = 200
            with mock.patch("zpay_gateway.time.monotonic", side_effect=[0, 0, 1, 2, 5]):
                with self.assertRaisesRegex(ValueError, "timed out"):
                    _https_transport(GATEWAY, b'x', timeout=4, max_bytes=100)
            response.read1.assert_not_called()
            response.read1.return_value = b'x' * 101
            with self.assertRaises(ValueError):
                _https_transport(GATEWAY, b'x', timeout=4, max_bytes=100)


class ZpayTransportTests(unittest.TestCase):
    def setUp(self):
        dns = mock.patch("zpay_gateway.socket.getaddrinfo", return_value=ADDRESSES)
        self.dns = dns.start()
        self.addCleanup(dns.stop)

    def test_retries_only_failed_tls_connect_with_shared_deadline(self):
        first, second, third = mock.Mock(), mock.Mock(), mock.Mock()
        first.connect.side_effect = TimeoutError("synthetic handshake timeout")
        second.connect.side_effect = ssl.SSLError("synthetic handshake failure")
        third.getresponse.return_value.status = 200
        third.getresponse.return_value.read1.side_effect = [b'{}', b'']
        with mock.patch("zpay_gateway.ssl.create_default_context") as context, \
                mock.patch("zpay_gateway.http.client.HTTPSConnection", side_effect=[first, second, third]) as factory, \
                mock.patch("zpay_gateway.time.monotonic", side_effect=[0, 0, 8, 16, 23, 24, 24, 24]):
            self.assertEqual(_https_transport(GATEWAY, b'fixture', timeout=25, max_bytes=100), b'{}')
        self.assertEqual(factory.call_count, MAX_CONNECT_ATTEMPTS)
        for call in factory.call_args_list:
            self.assertEqual(call.args, ("zpayz.cn",))
            self.assertEqual(call.kwargs, {"timeout": CONNECT_TIMEOUT, "context": context.return_value})
        first.request.assert_not_called()
        second.request.assert_not_called()
        third.request.assert_called_once()
        self.assertEqual(third.sock.settimeout.call_args_list, [mock.call(2), mock.call(1), mock.call(1), mock.call(1)])
        for connection in (first, second, third):
            connection.close.assert_called_once()

    def test_connect_deadline_exhaustion_never_posts(self):
        connection = mock.Mock()
        connection.connect.side_effect = TimeoutError("synthetic")
        with mock.patch("zpay_gateway.http.client.HTTPSConnection", return_value=connection) as factory, \
                mock.patch("zpay_gateway.time.monotonic", side_effect=[0, 0, 4]):
            with self.assertRaisesRegex(ValueError, "timed out"):
                _https_transport(GATEWAY, b'fixture', timeout=4, max_bytes=100)
        factory.assert_called_once()
        self.assertEqual(factory.call_args.kwargs["timeout"], 4)
        connection.request.assert_not_called()
        connection.close.assert_called_once()
        connection.reset_mock()
        connection.connect.side_effect = None
        with mock.patch("zpay_gateway.http.client.HTTPSConnection", return_value=connection), \
                mock.patch("zpay_gateway.time.monotonic", side_effect=[0, 0, 25]):
            with self.assertRaisesRegex(ValueError, "timed out"):
                _https_transport(GATEWAY, b'fixture', timeout=25, max_bytes=100)
        connection.request.assert_not_called()
        connection.close.assert_called_once()

    def test_never_replays_post_on_send_response_or_read_failure(self):
        for stage in ("request", "getresponse", "read1"):
            connection = mock.Mock()
            response = connection.getresponse.return_value
            response.status = 200
            target = response.read1 if stage == "read1" else getattr(connection, stage)
            target.side_effect = TimeoutError("synthetic ambiguous request")
            with self.subTest(stage=stage), \
                    mock.patch("zpay_gateway.http.client.HTTPSConnection", return_value=connection) as factory:
                with self.assertRaisesRegex(ValueError, "transport failed"):
                    _https_transport(GATEWAY, b'fixture', timeout=25, max_bytes=100)
            factory.assert_called_once()
            connection.connect.assert_called_once()
            connection.request.assert_called_once()
            connection.close.assert_called_once()

    def test_handshake_attempts_bounded_and_certificate_failure_not_retried(self):
        for error, expected in ((ssl.SSLError("synthetic"), MAX_CONNECT_ATTEMPTS),
                                (ssl.SSLCertVerificationError("synthetic"), 1)):
            connections = [mock.Mock() for _ in range(expected)]
            for connection in connections:
                connection.connect.side_effect = error
            with self.subTest(error=type(error)), \
                    mock.patch("zpay_gateway.http.client.HTTPSConnection", side_effect=connections) as factory:
                with self.assertRaisesRegex(ValueError, "transport failed"):
                    _https_transport(GATEWAY, b'fixture', timeout=25, max_bytes=100)
            self.assertEqual(factory.call_count, expected)
            for connection in connections:
                connection.request.assert_not_called()
                connection.close.assert_called_once()

    def test_resolved_addresses_rotate_and_verified_tls_keeps_hostname(self):
        # Real HTTPSConnection.connect, synthetic TCP/TLS and response only.
        first, second, secured = mock.Mock(), mock.Mock(), mock.Mock()
        context = mock.Mock()
        context.wrap_socket.side_effect = [ssl.SSLError("synthetic"), secured]
        response = mock.Mock(status=200)
        response.read1.side_effect = [b'{}', b'']
        with mock.patch("zpay_gateway.socket.socket", side_effect=[first, second]) as sockets, \
                mock.patch("zpay_gateway.ssl.create_default_context", return_value=context), \
                mock.patch("zpay_gateway.http.client.HTTPSConnection.request") as request, \
                mock.patch("zpay_gateway.http.client.HTTPSConnection.getresponse", return_value=response):
            self.assertEqual(_https_transport(GATEWAY, b'fixture', timeout=25, max_bytes=100), b'{}')
        self.dns.assert_called_once_with("zpayz.cn", 443, type=socket.SOCK_STREAM)
        self.assertEqual(sockets.call_count, 2)
        first.connect.assert_called_once_with(("192.0.2.1", 443))
        second.connect.assert_called_once_with(("192.0.2.2", 443))
        self.assertEqual(context.wrap_socket.call_args_list,
                         [mock.call(first, server_hostname="zpayz.cn"),
                          mock.call(second, server_hostname="zpayz.cn")])
        request.assert_called_once()
        first.close.assert_called_once()
        secured.close.assert_called_once()

    def test_tcp_time_is_subtracted_from_tls_budget(self):
        raw_socket, secured = mock.Mock(), mock.Mock()
        context = mock.Mock()
        context.wrap_socket.return_value = secured
        response = mock.Mock(status=200)
        response.read1.return_value = b''
        with mock.patch("zpay_gateway.socket.socket", return_value=raw_socket), \
                mock.patch("zpay_gateway.ssl.create_default_context", return_value=context), \
                mock.patch("zpay_gateway.http.client.HTTPSConnection.request"), \
                mock.patch("zpay_gateway.http.client.HTTPSConnection.getresponse", return_value=response), \
                mock.patch("zpay_gateway.time.monotonic", side_effect=[0, 0, 6, 7, 7, 7]):
            self.assertEqual(_https_transport(GATEWAY, b'fixture', timeout=25, max_bytes=100), b'')
        self.assertEqual(raw_socket.settimeout.call_args_list, [mock.call(8), mock.call(2)])

    def test_dns_elapsed_budget_prevents_connect_or_request(self):
        with mock.patch("zpay_gateway.http.client.HTTPSConnection") as factory, \
                mock.patch("zpay_gateway.time.monotonic", side_effect=[0, 26]):
            with self.assertRaisesRegex(ValueError, "timed out"):
                _https_transport(GATEWAY, b'fixture', timeout=25, max_bytes=100)
        factory.assert_not_called()


if __name__ == "__main__":
    unittest.main()

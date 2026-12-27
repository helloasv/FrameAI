"""Offline only: ephemeral test keys, signed synthetic replies, no gateway I/O."""
import base64
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
from urllib.parse import parse_qsl, urlencode

from alipay_gateway import AlipayGateway, GATEWAYS, MAX_BYTES, NOTIFY_URL, _https_transport

try:
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding, rsa
except ImportError:
    rsa = None


@unittest.skipIf(rsa is None, "Optional Alipay cryptography dependency unavailable")
class AlipayGatewayTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.merchant = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.platform = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.config = {"environment": "sandbox", "app_id": "2026000000000001",
                      "seller_id": "2088000000000001",
                      "merchant_private_key_pem": cls.merchant.private_bytes(
                          serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                          serialization.NoEncryption()).decode("ascii"),
                      "alipay_public_key_pem": cls.platform.public_key().public_bytes(
                          serialization.Encoding.PEM,
                          serialization.PublicFormat.SubjectPublicKeyInfo).decode("ascii")}

    def setUp(self):
        self.result = {"code": "10000", "out_trade_no": "TEST_ORDER_1",
                       "qr_code": "https://qr.alipay.com/test_QR123"}
        self.calls = []
        self.gateway = AlipayGateway(self.config, transport=self.transport)

    def sign(self, raw):
        return base64.b64encode(self.platform.sign(raw, padding.PKCS1v15(), hashes.SHA256())).decode("ascii")

    def response(self, method, result=None, payload=None):
        # Deliberate whitespace and escaped Unicode exercise original JSON spans.
        payload = payload or json.dumps(result if result is not None else self.result,
                                        ensure_ascii=True, indent=2)
        name = method.replace(".", "_") + "_response"
        return ('{ "sign": ' + json.dumps(self.sign(payload.encode("utf-8"))) + ', '
                + json.dumps(name) + ': ' + payload + ' }').encode("utf-8")

    def transport(self, url, body, *, timeout, max_bytes):
        self.assertEqual(url, GATEWAYS["sandbox"])
        self.assertEqual(timeout, 8.0)
        self.assertEqual(max_bytes, MAX_BYTES)
        fields = dict(parse_qsl(body.decode("utf-8")))
        signature = base64.b64decode(fields.pop("sign"))
        self.merchant.public_key().verify(signature, '&'.join(
            f'{k}={fields[k]}' for k in sorted(fields)).encode("utf-8"),
            padding.PKCS1v15(), hashes.SHA256())
        self.calls.append(fields)
        return self.response(fields["method"])

    def notify(self, **changes):
        fields = {"app_id": self.config["app_id"], "seller_id": self.config["seller_id"],
                  "out_trade_no": "TEST_ORDER_1", "trade_no": "202600000001",
                  "trade_status": "TRADE_SUCCESS", "total_amount": "12.34"}
        fields.update(changes)
        fields["sign"] = self.sign('&'.join(f'{k}={fields[k]}' for k in sorted(fields)
                                           if fields[k] != "").encode("utf-8"))
        fields["sign_type"] = "RSA2"
        return urlencode(fields).encode("utf-8")

    def paid(self, **changes):
        self.result = {"code": "10000", "out_trade_no": "TEST_ORDER_1",
                       "trade_no": "202600000001", "total_amount": "12.34",
                       "trade_status": "TRADE_SUCCESS"}
        self.result.update(changes)

    def test_precreate_signs_amount_identity_notify_and_timeout(self):
        self.assertEqual(self.gateway.precreate("TEST_ORDER_1", 1234, "合成订单"), self.result["qr_code"])
        fields = self.calls[0]
        self.assertEqual(fields["notify_url"], NOTIFY_URL)
        self.assertEqual(fields["app_id"], self.config["app_id"])
        self.assertEqual(json.loads(fields["biz_content"]), {
            "out_trade_no": "TEST_ORDER_1", "total_amount": "12.34", "subject": "合成订单",
            "seller_id": self.config["seller_id"], "timeout_express": "15m"})

    def test_precreate_rejects_bad_inputs_without_transport(self):
        for amount in (0, -1, True, 1.2, "1234", 10000000001):
            with self.subTest(amount=amount), self.assertRaises(ValueError):
                self.gateway.precreate("TEST_ORDER_1", amount, "fixture")
        for order in ("", "x&evil=1", "x" * 65, None):
            with self.subTest(order=order), self.assertRaises(ValueError):
                self.gateway.precreate(order, 1, "fixture")
        self.assertFalse(self.calls)

    def test_precreate_rejects_signed_mismatches_and_untrusted_qr(self):
        for changes in ({"out_trade_no": "OTHER"}, {"total_amount": "12.35"},
                        {"seller_id": "2088000000000099"}, {"app_id": "2026000000000099"},
                        {"qr_code": "http://qr.alipay.com/testQR123"},
                        {"qr_code": "https://qr.alipay.com.evil/testQR123"},
                        {"qr_code": "https://qr.alipay.com/testQR123?redirect=evil"},
                        {"qr_code": "https://qr.alipay.com/testQR123/other"}):
            with self.subTest(changes=changes):
                original = self.result.copy()
                self.result.update(changes)
                with self.assertRaises(ValueError):
                    self.gateway.precreate("TEST_ORDER_1", 1234, "fixture")
                self.result = original

    def test_response_signature_uses_original_json(self):
        self.result["extra"] = "合成字符串"
        self.gateway.precreate("TEST_ORDER_1", 1234, "fixture")
        raw = self.response("alipay.trade.precreate").replace(b'test_QR123', b'evil_QR123')
        self.gateway._transport = lambda *a, **kw: raw
        with self.assertRaisesRegex(ValueError, "signature"):
            self.gateway.precreate("TEST_ORDER_1", 1234, "fixture")

    def test_duplicate_or_unsigned_response_rejected(self):
        for raw in (b'{}', b'{"sign":"x","sign":"y"}',
                    self.response("alipay.trade.precreate", payload='{"code":"10000","code":"10000"}'),
                    b'x' * (MAX_BYTES + 1)):
            self.gateway._transport = lambda *a, **kw: raw
            with self.subTest(raw=raw[:30]), self.assertRaises(ValueError):
                self.gateway.precreate("TEST_ORDER_1", 1234, "fixture")

    def test_query_settled_and_order_binding(self):
        for status in ("TRADE_SUCCESS", "TRADE_FINISHED"):
            self.paid(trade_status=status)
            self.assertEqual(self.gateway.query("TEST_ORDER_1"), {
                "out_trade_no": "TEST_ORDER_1", "trade_no": "202600000001", "amount_fen": 1234})
        self.paid(out_trade_no="OTHER")
        with self.assertRaises(ValueError):
            self.gateway.query("TEST_ORDER_1")

    def test_query_unpaid_and_missing_trade(self):
        for status in ("WAIT_BUYER_PAY", "TRADE_CLOSED"):
            self.paid(trade_status=status)
            self.assertIsNone(self.gateway.query("TEST_ORDER_1"))
        self.result = {"code": "40004", "sub_code": "ACQ.TRADE_NOT_EXIST"}
        self.assertIsNone(self.gateway.query("TEST_ORDER_1"))
        self.result = {"code": "40004", "sub_code": "ACQ.OTHER_ERROR"}
        with self.assertRaises(ValueError):
            self.gateway.query("TEST_ORDER_1")

    def test_notify_settled_identity_and_tampering(self):
        self.assertEqual(self.gateway.parse_notify(self.notify())["amount_fen"], 1234)
        for changes in ({"app_id": "2026000000000099"}, {"seller_id": "2088000000000099"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                self.gateway.parse_notify(self.notify(**changes))
        with self.assertRaises(ValueError):
            self.gateway.parse_notify(self.notify().replace(b'12.34', b'12.35'))

    def test_refunds_and_unpaid_never_settle(self):
        for changes in ({"refund_fee": "1.00"}, {"refund_amount": "1.00"},
                        {"gmt_refund": "2026-12-26 00:00:00"}, {"out_biz_no": "REFUND_1"},
                        {"trade_status": "WAIT_BUYER_PAY"}, {"trade_status": "TRADE_CLOSED"}):
            with self.subTest(changes=changes):
                self.assertIsNone(self.gateway.parse_notify(self.notify(**changes)))
                self.paid(**changes)
                self.assertIsNone(self.gateway.query("TEST_ORDER_1"))

    def test_notify_rejects_duplicate_encoding_and_non_decimal_amounts(self):
        for raw in (self.notify() + b'&total_amount=12.34', b'x=%FF', b'x=%ZZ',
                    b'x' * (MAX_BYTES + 1), b'x', self.notify().replace(b'RSA2', b'RSA')):
            with self.subTest(raw=raw[:25]), self.assertRaises(ValueError):
                self.gateway.parse_notify(raw)
        for amount in ("0", "-1", "1e2", "1.001", "NaN", "01.00", "100000001.00"):
            with self.subTest(amount=amount), self.assertRaises(ValueError):
                self.gateway.parse_notify(self.notify(total_amount=amount))

    def test_config_requires_explicit_production_and_disallows_urls(self):
        for changes in ({"environment": "production"}, {"environment": "other"},
                        {"gateway": "https://evil.invalid"}, {"notify_url": "https://evil.invalid"}):
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                AlipayGateway(dict(self.config, **changes), transport=self.transport)
        gateway = AlipayGateway(dict(self.config, environment="production", enable_production=True),
                                transport=self.transport)
        self.assertEqual(gateway.gateway, GATEWAYS["production"])

    def test_from_file_is_read_only_and_does_not_connect(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "payment.json"
            raw = json.dumps(self.config).encode("utf-8")
            path.write_bytes(raw)
            os.chmod(path, 0o600)
            gateway = AlipayGateway.from_file(path, transport=self.transport)
            self.assertEqual(path.read_bytes(), raw)
            self.assertEqual(gateway.mode, "alipay")
            self.assertFalse(self.calls)

    def test_transport_does_not_follow_redirects(self):
        with mock.patch("alipay_gateway.http.client.HTTPSConnection") as connection:
            connection.return_value.getresponse.return_value.status = 302
            with self.assertRaises(ValueError):
                _https_transport(GATEWAYS["sandbox"], b'fixture', timeout=8, max_bytes=100)
            connection.return_value.request.assert_called_once()
            connection.return_value.close.assert_called_once()

    def test_transport_bounds_response_size(self):
        with mock.patch("alipay_gateway.http.client.HTTPSConnection") as connection:
            response = connection.return_value.getresponse.return_value
            response.status = 200
            response.read1.return_value = b'x' * 101
            with self.assertRaises(ValueError):
                _https_transport(GATEWAYS["sandbox"], b'fixture', timeout=8, max_bytes=100)

    def test_transport_has_total_deadline_and_fixed_origin(self):
        with mock.patch("alipay_gateway.http.client.HTTPSConnection") as connection:
            with self.assertRaises(ValueError):
                _https_transport("https://evil.invalid/gateway.do", b'fixture', timeout=8, max_bytes=100)
            connection.assert_not_called()
            response = connection.return_value.getresponse.return_value
            response.status = 200
            with mock.patch("alipay_gateway.time.monotonic", side_effect=[0.0, 1.0, 9.0]):
                with self.assertRaisesRegex(ValueError, "timed out"):
                    _https_transport(GATEWAYS["sandbox"], b'fixture', timeout=8, max_bytes=100)
            response.read1.assert_not_called()


class LazyImportTests(unittest.TestCase):
    def test_import_with_no_optional_dependencies(self):
        # -S disables site-packages: the old manual-payment service stays usable.
        result = subprocess.run([sys.executable, "-S", "-c", "import alipay_gateway"],
                                cwd=Path(__file__).parent, capture_output=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr.decode("utf-8"))


if __name__ == "__main__":
    unittest.main()

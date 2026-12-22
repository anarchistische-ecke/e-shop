#!/usr/bin/env python3
"""Private fake YooKassa + Keycloak discovery provider for checkout audit."""
import base64
import json
import os
import threading
import time
import uuid
from decimal import Decimal, InvalidOperation
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

SHOP_ID = "synthetic"
SECRET = "fake-checkout-only"
ISSUER = "http://provider:8080/realms/synthetic"
MINIMUM_EXPIRY_AGE = float(os.environ.get("PROMO_CAP_TEST_EXPIRY_AGE", 0))
ALLOWED_ORIGIN = "http://localhost:13180"
EXPECTED_AUTH = "Basic " + base64.b64encode(f"{SHOP_ID}:{SECRET}".encode()).decode()

_lock = threading.Lock()
_payments = {}
_refunds = {}
_refund_keys = {}


def valid_return_url(url):
    if not isinstance(url, str) or not url:
        return None
    try:
        p = urlparse(url)
    except ValueError:
        return None
    if p.scheme != "http" or p.netloc != "localhost:13180":
        return None
    if not p.path.startswith("/") or "\\" in url or "\r" in url or "\n" in url:
        return None
    out = f"{ALLOWED_ORIGIN}{p.path}"
    if p.query:
        out += "?" + p.query
    return out


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        pass  # never print raw headers/tokens/contact data

    def _send(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.close_connection = True
        self.end_headers()
        self.wfile.write(data)

    def _authorized(self):
        auth = self.headers.get("Authorization", "")
        if auth == EXPECTED_AUTH:
            return True
        if auth.lower().startswith("basic "):
            try:
                raw = base64.b64decode(auth.split(None, 1)[1]).decode()
                user, _, pwd = raw.partition(":")
                return user == SHOP_ID and pwd == SECRET
            except Exception:
                return False
        return False

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/health":
            self._send(200, {"status": "ok"})
            return
        if path == "/realms/synthetic/.well-known/openid-configuration":
            self._send(200, {
                "issuer": ISSUER,
                "authorization_endpoint": ISSUER + "/protocol/openid-connect/auth",
                "token_endpoint": ISSUER + "/protocol/openid-connect/token",
                "jwks_uri": ISSUER + "/protocol/openid-connect/certs",
            })
            return
        if path == "/realms/synthetic/protocol/openid-connect/certs":
            self._send(200, {"keys": [{"kty": "RSA", "kid": "synthetic", "use": "sig", "alg": "RS256", "n": "63zZDzagDAQb9r3DqMu52ux3v6ndq24gsPyk32MMxVqr9R56y_lRJnY13CD7VwSqNqLIuHxYBEPFsK2lsOJPZDY8oKyCa14X3zlHMh-6z9zu_0torbp7qRMuKVymcaDA7LAClFSoiypRB7tA2JwkcWwlwYzDwN6BHfnJAyatUfUaPOpFfk4B9zhgzj-FfkEPkBM_NYOJPw_51l_6SemB2jRTCTcRWGkiHfcSNNheuEqQvIxgJzUw-EUleNEeY9JcvIMgnqf3SLlWEJ77VXvF8wqVgepH4raF8NK7ni71Bvqj0r02pFH67W_WM9XDDO0n9KMAHMu33IIydjPh-8kBTw", "e": "AQAB"}]})
            return
        parts = path.split("/")
        if len(parts) == 4 and parts[1:3] == ["audit", "payments"]:
            if not self._authorized():
                self._send(401, {"type": "error", "code": "unauthorized"})
                return
            with _lock:
                rec = _payments.get(parts[3])
                fixture = ({key: rec[key] for key in ["paymentReadCount", "receipt", "receiptReady"]}
                           if rec and rec.get("receipt") is not None else None)
            if fixture is not None:
                self._send(200, fixture)
            else:
                self._send(404, {"code": "not_fixture"})
            return
        if len(parts) == 5 and parts[1:3] == ["audit", "payments"] and parts[4] == "refunds":
            if not self._authorized():
                self._send(401, {"type": "error", "code": "unauthorized"})
                return
            with _lock:
                rec = _payments.get(parts[3])
                fixture = ({"refundPostCount": rec.get("refundPostCount", 0),
                            "refunds": [{"id": item["id"], "status": item["status"],
                                         "amount": item["amount"]}
                                        for item in _refunds.values()
                                        if item["payment_id"] == parts[3]]}
                           if rec is not None else None)
            if fixture is not None:
                self._send(200, fixture)
            else:
                self._send(404, {"code": "not_fixture"})
            return
        if len(parts) == 4 and parts[1:3] == ["audit", "fake-receipts"]:
            with _lock:
                rec = _payments.get(parts[3])
                receipt_id = rec["id"] if rec and rec["receiptReady"] else None
            if receipt_id is None:
                self._send(404, {"code": "not_found"})
                return
            html = ("<!doctype html><html><body><h1>Synthetic YooKassa receipt</h1>"
                    f"<p>{receipt_id}</p></body></html>").encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(html)))
            self.send_header("Connection", "close")
            self.close_connection = True
            self.end_headers()
            self.wfile.write(html)
            return
        if len(parts) == 4 and parts[1:3] == ["v3", "refunds"]:
            if not self._authorized():
                self._send(401, {"type": "error", "code": "unauthorized"})
                return
            with _lock:
                refund = _refunds.get(parts[3])
            if refund is None:
                self._send(404, {"code": "not_found"})
            else:
                self._send(200, refund)
            return
        if len(parts) == 4 and parts[1] == "v3" and parts[2] == "payments" and parts[3]:
            if not self._authorized():
                self._send(401, {"type": "error", "code": "unauthorized"})
                return
            with _lock:
                rec = _payments.get(parts[3])
                if rec:
                    rec["paymentReadCount"] += 1
                    rec = rec.copy()
            if not rec:
                self._send(404, {"type": "error", "code": "not_found"})
                return
            will_expire = rec["expireAt"] is not None
            expired = will_expire and time.monotonic() >= rec["expireAt"]
            will_settle = rec["settleAt"] is not None
            settled = will_settle and time.monotonic() >= rec["settleAt"]
            pending = rec["keepPending"] or (will_expire and not expired) or (will_settle and not settled)
            payment = {
                "id": rec["id"],
                "status": "canceled" if expired else "pending" if pending else "succeeded",
                "paid": not expired and not pending,
                "test": True,
                "amount": rec["amount"],
                "metadata": rec["metadata"],
                "created_at": rec["created_at"],
                "confirmation": {"type": "redirect", "return_url": rec["return_url"]},
                **self._receipt_fields(rec),
            }
            if expired:
                payment["cancellation_details"] = {"party": "yoo_money", "reason": "expired_on_confirmation"}
            elif not pending:
                payment["captured_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            self._send(200, payment)
            return
        self._send(404, {"type": "error", "code": "not_found"})

    def _receipt_fields(self, rec):
        if rec["receipt"] is None:
            return {}
        if not rec["receiptReady"]:
            return {"receipt_registration": "pending"}
        return {
            "receipt_registration": "succeeded",
            "receipt_url": "http://127.0.0.1:18182/audit/fake-receipts/" + rec["id"],
        }

    def _create_refund(self, body):
        amount = body.get("amount") or {}
        key = self.headers.get("Idempotence-Key")
        if not key:
            self._send(400, {"code": "idempotence_key_required"})
            return
        try:
            value = Decimal(str(amount.get("value")))
            if amount.get("currency") != "RUB" or not value.is_finite() or value <= 0:
                raise ValueError("Invalid fixture refund amount")
        except (InvalidOperation, ValueError):
            self._send(400, {"code": "invalid_amount"})
            return
        with _lock:
            status, result = self._find_or_create_refund(key, body, value)
        self._send(status, result)

    def _find_or_create_refund(self, key, body, value):
        payment_id = body.get("payment_id")
        existing = _refund_keys.get(key)
        amount = {"value": format(value, ".2f"), "currency": "RUB"}
        payment = _payments.get(payment_id)
        if payment is not None:
            payment["refundPostCount"] = payment.get("refundPostCount", 0) + 1
        if existing:
            if existing["payment_id"] == payment_id and existing["amount"] == amount:
                return 200, existing
            return 409, {"code": "idempotence_conflict"}
        payment = _payments.get(payment_id)
        if payment is None:
            return 404, {"code": "payment_not_found"}
        if payment["keepPending"] or payment["paymentReadCount"] == 0:
            return 409, {"code": "payment_not_settled"}
        refunded = sum(Decimal(item["amount"]["value"])
                       for item in _refunds.values() if item["payment_id"] == payment_id)
        if refunded + value > Decimal(payment["amount"]["value"]):
            return 400, {"code": "amount_exceeds_payment"}
        refund = {
            "id": "fake-refund-" + uuid.uuid4().hex,
            "payment_id": payment_id,
            "status": "pending" if payment.get("pendingRefund") else "succeeded",
            "test": True,
            "amount": amount,
            "metadata": body.get("metadata"),
            "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        _refunds[refund["id"]] = refund
        _refund_keys[key] = refund
        return 200, refund

    def do_POST(self):
        path = urlparse(self.path).path
        parts = path.split("/")
        if len(parts) == 5 and parts[1:3] == ["audit", "payments"] and parts[4] == "receipt-ready":
            if not self._authorized():
                self._send(401, {"type": "error", "code": "unauthorized"})
                return
            with _lock:
                rec = _payments.get(parts[3])
                fixture = rec is not None and rec["receipt"] is not None
                if fixture:
                    rec["receiptReady"] = True
            if fixture:
                self._send(200, {"receiptReady": True})
            else:
                self._send(404, {"code": "not_fixture"})
            return
        if path not in ("/v3/payments", "/v3/refunds"):
            self._send(404, {"type": "error", "code": "not_found"})
            return
        if not self._authorized():
            self._send(401, {"type": "error", "code": "unauthorized"})
            return
        try:
            if "chunked" in self.headers.get("Transfer-Encoding", "").lower():
                data = bytearray()
                while True:
                    length = int(self.rfile.readline(128).split(b";", 1)[0].strip(), 16)
                    if length == 0:
                        break
                    if length < 0 or len(data) + length > 65536:
                        raise ValueError("Invalid local request size")
                    data.extend(self.rfile.read(length))
                    if self.rfile.read(2) != b"\r\n":
                        raise ValueError("Invalid local chunk")
            else:
                length = int(self.headers.get("Content-Length") or 0)
                if length < 1 or length > 65536:
                    raise ValueError("Invalid local request size")
                data = self.rfile.read(length)
            body = json.loads(data)
        except (ValueError, TypeError, OSError):
            self._send(400, {"type": "error", "code": "bad_request"})
            return
        if path == "/v3/refunds":
            self._create_refund(body)
            return
        amount = body.get("amount") or {}
        if not isinstance(amount, dict) or "value" not in amount or "currency" not in amount:
            self._send(400, {"type": "error", "code": "bad_request"})
            return
        return_url = valid_return_url(body.get("confirmation", {}).get("return_url"))
        if return_url is None:
            self._send(400, {"type": "error", "code": "invalid_return_url"})
            return
        pid = "fake-" + uuid.uuid4().hex
        receipt = body.get("receipt") or {}
        email = receipt.get("customer", {}).get("email", "")
        is_receipt_fixture = email.startswith("receipt-audit-") and email.endswith(".test")
        is_delayed_fixture = email.startswith("promo-audit-delayed-paid-") and email.endswith(".test")
        rec = {
            "id": pid,
            "amount": {"value": str(amount["value"]), "currency": str(amount["currency"])},
            "metadata": body.get("metadata") if isinstance(body.get("metadata"), dict) else {},
            "return_url": return_url,
            "receipt": receipt if is_receipt_fixture else None,
            "receiptReady": False,
            "paymentReadCount": 0,
            "keepPending": email.startswith("refund-audit-unpaid-") and email.endswith(".test"),
            "expireAt": time.monotonic() + MINIMUM_EXPIRY_AGE
            if email.startswith("promo-audit-expired-") and email.endswith(".test") else None,
            "settleAt": time.monotonic() + MINIMUM_EXPIRY_AGE
            if is_delayed_fixture else None,
            "pendingRefund": email.startswith("refund-audit-pending-") and email.endswith(".test"),
            "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        with _lock:
            _payments[pid] = rec
        self._send(200, {
            "id": pid,
            "status": "pending",
            "paid": False,
            "test": True,
            "amount": rec["amount"],
            "metadata": rec["metadata"],
            "created_at": rec["created_at"],
            **self._receipt_fields(rec),
            "confirmation": {
                "type": "redirect",
                "return_url": return_url,
                "confirmation_url": return_url,
            },
        })


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()

"""Allowance402 Python SDK tests against a local mock HTTP server.

Same contract and amounts as the TypeScript SDK tests
(test/sdk-mcp.test.js): budget remainingToday=8 XLM, quote 0.05 XLM /
500000 stroops, approved / needs_approval / denied decisions.
Run: python3 -m unittest discover -s sdk-python/tests -v
"""

import json
import threading
import unittest
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from allowance402 import (
    Allowance402Client,
    ApiError,
    DeliveryFailedError,
    NeedsApprovalError,
    NetworkError,
    OrderTimeoutError,
    PaymentDeniedError,
    __version__,
)

TOKEN = "test-agent-token"


class MockHandler(BaseHTTPRequestHandler):
    # Test-controlled state, reset in setUp.
    last_pay_body = None
    last_buy_body = None
    last_headers = None
    order_polls = 0
    delivery_attempts = 0

    def log_message(self, *args):  # keep test output clean
        pass

    def _json(self, status, body):
        payload = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def _handle(self, method):
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b""
        body = json.loads(raw) if raw else {}
        MockHandler.last_headers = self.headers
        if self.headers.get("Authorization") != "Bearer " + TOKEN:
            return self._json(401, {"error": "unauthorized"})
        url = self.path

        if method == "GET" and url == "/api/agent/budget":
            return self._json(200, {
                "agentId": "agent-1", "name": "test-agent", "frozen": False,
                "walletMode": "custodial", "asset": "XLM", "dailyLimit": 10,
                "spentToday": 1.5, "reservedToday": 0.5, "remainingToday": 8,
                "monthlyLimit": 100, "spentThisMonth": 20,
                "remainingThisMonth": 80, "approvalThreshold": 1,
                "perTxLimit": 5, "balances": [{"asset": "XLM", "amount": 42}],
            })
        if method == "POST" and url == "/api/agent/quote":
            return self._json(200, {"quote": {
                "merchantId": body.get("merchantId") or "merchant-1",
                "resource": body.get("resource") or "/paid/data",
                "priceMinor": 500000, "amount": 0.05,
                "asset": {"code": "XLM", "issuer": None, "decimals": 7,
                          "network": "testnet"},
                "recipient": "GRECIPIENT", "memo": "quote-1",
                "expiresAt": "2999-01-01T00:00:00.000Z",
            }})
        if method == "POST" and url == "/api/agent/pay":
            MockHandler.last_pay_body = body
            if body.get("category") == "blocked":
                return self._json(403, {
                    "decision": "denied", "orderId": "order-denied",
                    "reasons": ["category not allowed"],
                })
            if (body.get("amount") or 0) >= 1:
                return self._json(202, {
                    "decision": "needs_approval", "orderId": "order-pending",
                    "approvalId": "approval-1",
                    "reasons": ["amount above approval threshold"],
                })
            return self._json(200, {
                "decision": "approved", "status": "settled",
                "orderId": "order-settled", "hash": "abc123",
                "explorerUrl": "https://stellar.expert/explorer/testnet/tx/abc123",
            })
        if method == "POST" and url == "/api/agent/buy-api":
            MockHandler.last_buy_body = body
            if body.get("taskId") == "delivery-fails":
                return self._json(502, {
                    "error": "paid but delivery failed; retry delivery "
                             "without re-paying",
                    "decision": "approved", "status": "paid_pending_delivery",
                    "orderId": "order-paid", "hash": "def456",
                })
            if body.get("taskId") == "contract-over":
                return self._json(403, {
                    "decision": "denied", "status": "denied",
                    "orderId": "order-contract-denied",
                    "reasons": ["quote 0.7 XLM is 0.1 XLM above this "
                                "purchase's authorized maximum of 0.6 XLM"],
                    "purchaseContract": {
                        "maxAmountMinor": body.get("maxAmountMinor"),
                        "expectedAsset": body.get("expectedAsset"),
                        "merchantAddress": body.get("expectedMerchant"),
                        "resource": body.get("resource"),
                    },
                    "quote": {"priceMinor": 7000000, "resource": "/insight"},
                    "contractViolation": {
                        "code": "quote_above_max_amount",
                        "overByMinor": 1000000, "overBy": "0.1",
                    },
                })
            if body.get("taskId") == "needs-approval":
                return self._json(202, {
                    "decision": "needs_approval", "orderId": "order-pending",
                    "approvalId": "approval-1",
                    "reasons": ["amount above approval threshold"],
                })
            return self._json(200, {
                "decision": "approved", "status": "delivered",
                "orderId": "order-delivered",
                "authorizationId": body.get("authorizationId"),
                "authorizationVersion": 1 if body.get("authorizationId") else None,
                "authorization": (
                    {"id": body["authorizationId"], "version": 1,
                     "authorizer": "yin", "perPurchaseCapMinor": 6000000}
                    if body.get("authorizationId") else None
                ),
                "payment": {"hash": "def456"},
                "apiResponse": {"data": {"answer": 42}},
            })
        if method == "POST" and url == "/api/orders/order-paid/deliver":
            MockHandler.delivery_attempts += 1
            if MockHandler.delivery_attempts < 2:
                return self._json(502, {
                    "error": "paid but delivery failed; retry delivery "
                             "without re-paying",
                    "decision": "approved", "status": "paid_pending_delivery",
                    "orderId": "order-paid", "hash": "def456",
                })
            return self._json(200, {
                "decision": "approved", "status": "delivered",
                "orderId": "order-paid", "delivery": {"answer": 42},
                "apiResponse": {"data": {"answer": 42}},
                "payment": {"hash": "def456"},
            })
        if method == "GET" and url.startswith("/api/orders/"):
            order_id = url[len("/api/orders/"):]
            status = "settled"
            if order_id == "order-pending":
                MockHandler.order_polls += 1
                status = "delivered" if MockHandler.order_polls >= 3 \
                    else "pending_approval"
            elif order_id == "order-stuck":
                status = "pending_approval"
            elif order_id == "order-delivered":
                status = "delivered"
            return self._json(200, {"order": {
                "id": order_id, "status": status, "amountMinor": 500000,
                "amount": 0.05, "asset": "XLM", "recipient": "GRECIPIENT",
                "category": "api", "purpose": "test", "taskId": "task-1",
                "hash": "abc123",
                "explorerUrl": "https://stellar.expert/explorer/testnet/tx/abc123",
                "approvalId": "approval-1",
                "delivery": {"answer": 42} if status == "delivered" else None,
                "reasons": [],
                "createdAt": "2026-12-25T00:00:00.000Z",
                "updatedAt": "2026-12-25T00:00:00.000Z",
            }})
        return self._json(404, {"error": "not found"})

    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")


class ClientTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), MockHandler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = "http://127.0.0.1:%d" % cls.server.server_address[1]

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        MockHandler.last_pay_body = None
        MockHandler.last_buy_body = None
        MockHandler.order_polls = 0
        MockHandler.delivery_attempts = 0
        self.client = Allowance402Client(self.base, TOKEN)

    def test_version(self):
        self.assertEqual(__version__, "0.3.0")

    def test_get_budget(self):
        budget = self.client.get_budget()
        self.assertEqual(budget.agent_id, "agent-1")
        self.assertEqual(budget.asset, "XLM")
        self.assertEqual(budget.remaining_today, 8)
        self.assertEqual(budget.approval_threshold, 1)
        self.assertFalse(budget.frozen)

    def test_get_quote(self):
        quote = self.client.get_quote()
        self.assertEqual(quote.merchant_id, "merchant-1")
        self.assertEqual(quote.amount, 0.05)
        self.assertEqual(quote.price_minor, 500000)
        self.assertEqual(quote.asset["code"], "XLM")
        self.assertEqual(quote.asset["network"], "testnet")

    def test_buy_api_approved_and_auto_idempotency_key(self):
        result = self.client.buy_api(task_id="task-1")
        self.assertEqual(result.decision, "approved")
        self.assertEqual(result.status, "delivered")
        self.assertEqual(result.hash, "def456")
        self.assertEqual(result.api_data, {"answer": 42})
        key = MockHandler.last_buy_body["idempotencyKey"]
        uuid.UUID(key)  # auto-generated UUID
        self.assertEqual(MockHandler.last_headers.get("Idempotency-Key"), key)

    def test_buy_api_needs_approval_raises_typed(self):
        with self.assertRaises(NeedsApprovalError) as ctx:
            self.client.buy_api(task_id="needs-approval")
        err = ctx.exception
        self.assertEqual(err.status, 202)
        self.assertEqual(err.decision, "needs_approval")
        self.assertEqual(err.order_id, "order-pending")
        self.assertEqual(err.approval_id, "approval-1")

    def test_buy_api_purchase_contract_passed_and_violation_surfaced(self):
        # Guide 04: max_amount_minor + expected asset/merchant/resource are
        # sent; a contract denial raises PaymentDeniedError carrying the
        # new quote and how far above the authorized maximum it is.
        with self.assertRaises(PaymentDeniedError) as ctx:
            self.client.buy_api(
                task_id="contract-over",
                max_amount_minor=6_000_000,
                expected_asset={"network": "stellar-testnet",
                                "code": "XLM", "issuer": None},
                expected_merchant="GMERCHANT",
                resource="/insight",
            )
        body = MockHandler.last_buy_body
        self.assertEqual(body["maxAmountMinor"], 6_000_000)
        self.assertEqual(body["expectedAsset"]["code"], "XLM")
        self.assertEqual(body["expectedMerchant"], "GMERCHANT")
        self.assertEqual(body["resource"], "/insight")
        result = ctx.exception.result
        self.assertEqual(result.contract_violation["code"],
                         "quote_above_max_amount")
        self.assertEqual(result.contract_violation["overByMinor"], 1_000_000)
        self.assertEqual(result.quote["priceMinor"], 7_000_000)
        self.assertEqual(result.purchase_contract["maxAmountMinor"], 6_000_000)
        with self.assertRaises(ValueError):
            self.client.buy_api(max_amount_minor=0)
        with self.assertRaises(ValueError):
            self.client.buy_api(max_amount_minor=0.6)

    def test_authorization_id_passed_and_snapshot_surfaced(self):
        # Guide 04 managed purchase: authorization_id is a reference only;
        # it is sent as authorizationId and the bound snapshot/version
        # from the result are surfaced on PaymentResult.
        result = self.client.buy_api(authorization_id="auth-123")
        self.assertEqual(MockHandler.last_buy_body["authorizationId"], "auth-123")
        self.assertEqual(result.authorization_id, "auth-123")
        self.assertEqual(result.authorization_version, 1)
        self.assertEqual(result.authorization["authorizer"], "yin")

        self.client.request_payment(
            amount=0.1, recipient="GRECIPIENT", category="api",
            purpose="managed", authorization_id="auth-123",
            resource="/insight",
        )
        self.assertEqual(MockHandler.last_pay_body["authorizationId"], "auth-123")
        self.assertEqual(MockHandler.last_pay_body["resource"], "/insight")

    def test_request_payment_needs_approval_and_denied(self):
        with self.assertRaises(NeedsApprovalError):
            self.client.request_payment(
                amount=2, recipient="GRECIPIENT", category="api",
                purpose="big purchase",
            )
        self.assertTrue(MockHandler.last_pay_body["idempotencyKey"])

        with self.assertRaises(PaymentDeniedError) as ctx:
            self.client.request_payment(
                amount=0.1, category="blocked", purpose="nope",
                idempotency_key="fixed-key",
            )
        self.assertEqual(ctx.exception.status, 403)
        self.assertEqual(ctx.exception.reasons, ["category not allowed"])
        self.assertEqual(MockHandler.last_pay_body["idempotencyKey"], "fixed-key")

    def test_raise_on_business_false_returns_decision_like_ts(self):
        result = self.client.request_payment(
            amount=2, recipient="GRECIPIENT", category="api",
            purpose="big purchase", raise_on_business=False,
        )
        self.assertEqual(result.decision, "needs_approval")
        self.assertEqual(result.approval_id, "approval-1")
        denied = self.client.request_payment(
            amount=0.1, category="blocked", purpose="nope",
            raise_on_business=False,
        )
        self.assertEqual(denied.decision, "denied")

    def test_request_payment_amount_minor(self):
        result = self.client.request_payment(
            amount_minor=500000, recipient="GRECIPIENT", category="api",
            purpose="Paid data lookup",
        )
        self.assertEqual(result.decision, "approved")
        self.assertEqual(result.hash, "abc123")
        self.assertEqual(MockHandler.last_pay_body["amountMinor"], 500000)
        self.assertNotIn("amount", MockHandler.last_pay_body)

    def test_request_payment_validation(self):
        with self.assertRaises(ValueError):
            self.client.request_payment(category="api", purpose="x")
        with self.assertRaises(ValueError):
            self.client.request_payment(
                amount=0.05, amount_minor=500000, category="api", purpose="x")
        with self.assertRaises(ValueError):
            self.client.request_payment(
                amount_minor=0, category="api", purpose="x")
        with self.assertRaises(ValueError):
            Allowance402Client("", TOKEN)
        with self.assertRaises(ValueError):
            Allowance402Client(self.base, "")

    def test_get_order_and_wait(self):
        order = self.client.get_order_result("order-delivered")
        self.assertEqual(order.id, "order-delivered")
        self.assertEqual(order.status, "delivered")
        self.assertEqual(order.amount_minor, 500000)
        self.assertEqual(order.amount, 0.05)

        waited = self.client.wait_for_order(
            "order-pending", interval=0.01, timeout=5)
        self.assertEqual(waited.status, "delivered")
        self.assertGreaterEqual(MockHandler.order_polls, 3)

    def test_wait_for_order_timeout(self):
        with self.assertRaises(OrderTimeoutError) as ctx:
            self.client.wait_for_order("order-stuck", interval=0.01, timeout=0.05)
        self.assertEqual(ctx.exception.last_order.status, "pending_approval")

    def test_delivery_failure_then_retry_delivery(self):
        with self.assertRaises(DeliveryFailedError) as ctx:
            self.client.buy_api(task_id="delivery-fails")
        self.assertEqual(ctx.exception.status, 502)
        self.assertEqual(ctx.exception.order_id, "order-paid")
        self.assertEqual(ctx.exception.order_status, "paid_pending_delivery")

        with self.assertRaises(DeliveryFailedError):
            self.client.retry_delivery("order-paid")
        delivered = self.client.retry_delivery("order-paid")
        self.assertEqual(delivered.status, "delivered")
        self.assertEqual(delivered.delivery, {"answer": 42})
        self.assertEqual(delivered.api_data, {"answer": 42})

    def test_api_error_on_401(self):
        bad = Allowance402Client(self.base, "wrong")
        with self.assertRaises(ApiError) as ctx:
            bad.get_budget()
        self.assertEqual(ctx.exception.status, 401)


class RetryTest(unittest.TestCase):
    """Timeouts retry with the same idempotency key: never a second payment."""

    def test_timeout_retry_reuses_same_key_and_body(self):
        calls = []

        def flaky(method, url, headers, body, timeout):
            calls.append((method, url, dict(headers), body))
            if len(calls) < 3:
                raise TimeoutError("timed out")
            return 200, json.dumps({
                "decision": "approved", "status": "delivered",
                "orderId": "order-delivered", "payment": {"hash": "def456"},
                "apiResponse": {"data": {"answer": 42}},
            }).encode()

        client = Allowance402Client(
            "http://127.0.0.1:4020", TOKEN,
            transport=flaky, sleep=lambda s: None,
        )
        result = client.buy_api(task_id="task-1")
        self.assertEqual(result.decision, "approved")
        self.assertEqual(len(calls), 3)
        bodies = [c[3] for c in calls]
        self.assertEqual(bodies[0], bodies[1])
        self.assertEqual(bodies[1], bodies[2])
        keys = {json.loads(b)["idempotencyKey"] for b in bodies}
        self.assertEqual(len(keys), 1, "retry must reuse the same idempotency key")
        header_keys = {c[2]["Idempotency-Key"] for c in calls}
        self.assertEqual(header_keys, keys)

    def test_persistent_timeout_raises_network_error_with_key(self):
        calls = []

        def always_timeout(method, url, headers, body, timeout):
            calls.append(body)
            raise TimeoutError("timed out")

        client = Allowance402Client(
            "http://127.0.0.1:4020", TOKEN, max_retries=2,
            transport=always_timeout, sleep=lambda s: None,
        )
        with self.assertRaises(NetworkError) as ctx:
            client.request_payment(
                amount=0.05, recipient="GRECIPIENT", category="api",
                purpose="Paid data lookup",
            )
        err = ctx.exception
        self.assertEqual(len(calls), 3)  # 1 attempt + 2 retries
        self.assertIsInstance(err.cause, TimeoutError)
        keys = {json.loads(b)["idempotencyKey"] for b in calls}
        self.assertEqual(keys, {err.idempotency_key})
        # Caller can retry later with err.idempotency_key: same order,
        # no second payment.

    def test_http_error_is_not_retried(self):
        calls = []

        def unauthorized(method, url, headers, body, timeout):
            calls.append(body)
            return 401, json.dumps({"error": "unauthorized"}).encode()

        client = Allowance402Client(
            "http://127.0.0.1:4020", TOKEN,
            transport=unauthorized, sleep=lambda s: None,
        )
        with self.assertRaises(ApiError):
            client.buy_api()
        self.assertEqual(len(calls), 1)


if __name__ == "__main__":
    unittest.main()

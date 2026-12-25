"""Allowance402 Python SDK.

Talks to the agent-scoped Allowance402 API using an agent token
(``Authorization: Bearer <agentToken>``). An agent token can only act for
its own agent: it cannot approve payments, change policy, freeze the
agent, or top up funds -- those stay with the human owner. Payments
above the owner's approval threshold need owner approval and only
settle afterwards. Stellar **testnet** only.

Zero runtime dependencies: HTTP is ``urllib.request`` from the standard
library. Amounts mirror the TypeScript SDK: ``amount`` is in the asset's
major unit (XLM), ``amount_minor`` / ``price_minor`` are minor units
(stroops for XLM, 1 XLM = 10_000_000 stroops), and status / decision
strings are identical (``approved`` / ``needs_approval`` / ``denied``,
``delivered`` / ``paid_pending_delivery`` / ...).

Business outcomes are raised as typed exceptions so callers cannot
mistake them for success:

- :class:`NeedsApprovalError` -- HTTP 202, decision ``needs_approval``;
  carries ``order_id`` / ``approval_id`` / ``reasons``. Poll with
  :meth:`Allowance402Client.wait_for_order`.
- :class:`PaymentDeniedError` -- decision ``denied`` (HTTP 403, or an
  idempotent replay of a denied order); carries ``reasons``.
- :class:`DeliveryFailedError` -- paid but delivery failed (HTTP 502,
  status ``paid_pending_delivery``); call
  :meth:`Allowance402Client.retry_delivery`, never pay again.
- :class:`NetworkError` -- transport failure / timeout after retries.
- :class:`ApiError` -- any other HTTP error (401, 404, 409, ...).

Pass ``raise_on_business=False`` to ``buy_api`` / ``request_payment`` to
get the TypeScript SDK's return-the-decision behaviour instead.

Idempotency: every payment request carries an idempotency key
(client-generated UUID when the caller does not supply one, sent in both
the JSON body and the ``Idempotency-Key`` header). Network failures and
timeouts are retried with the *same* key and byte-identical body, so a
retry can never create a second payment -- the server replays the
original order. If all retries fail, :class:`NetworkError` carries the
``idempotency_key`` so the caller can retry later with the same key.
HTTP responses (including 5xx) are never auto-retried; they surface as
the typed errors above.
"""

from __future__ import annotations

import http.client
import json
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Callable, Dict, List, Optional, Tuple, Union

__version__ = "0.3.0"

__all__ = [
    "__version__",
    "Allowance402Client",
    "Allowance402Error",
    "ApiError",
    "NeedsApprovalError",
    "PaymentDeniedError",
    "DeliveryFailedError",
    "NetworkError",
    "OrderTimeoutError",
    "Budget",
    "Quote",
    "PaymentResult",
    "Order",
]

Asset = Union[str, Dict[str, Any]]

TERMINAL_STATUSES = frozenset(
    {"settled", "delivered", "rejected", "denied", "expired", "failed"}
)

# A transport performs one HTTP request and returns (status, body_bytes).
# It raises TimeoutError / OSError / urllib.error.URLError on transport
# failure. Injectable for tests; the default uses urllib.
Transport = Callable[[str, str, Dict[str, str], Optional[bytes], float], Tuple[int, bytes]]


# --------------------------------------------------------------------------
# Errors
# --------------------------------------------------------------------------


class Allowance402Error(Exception):
    """Base class for all Allowance402 SDK errors."""

    def __init__(
        self,
        message: str,
        status: int = 0,
        body: Any = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.body = body


class ApiError(Allowance402Error):
    """A non-business HTTP error (401/404/409/5xx without a decision)."""


class _BusinessError(Allowance402Error):
    """Shared shape for needs-approval / denied payment outcomes."""

    def __init__(self, message: str, status: int, result: "PaymentResult") -> None:
        super().__init__(message, status=status, body=result.raw)
        self.result = result
        self.decision = result.decision
        self.order_id = result.order_id
        self.approval_id = result.approval_id
        self.reasons = result.reasons


class NeedsApprovalError(_BusinessError):
    """Payment is queued for owner approval (HTTP 202).

    Not a failure: no money has moved yet. Poll
    ``client.wait_for_order(err.order_id)`` for the final outcome.
    """


class PaymentDeniedError(_BusinessError):
    """Payment was denied by policy (decision ``denied``). No money moved."""


class DeliveryFailedError(ApiError):
    """Paid, but merchant delivery failed (status ``paid_pending_delivery``).

    The payment already settled; recover with
    ``client.retry_delivery(err.order_id)`` -- do not pay again.
    """

    def __init__(self, message: str, status: int, body: Any) -> None:
        super().__init__(message, status=status, body=body)
        data = body if isinstance(body, dict) else {}
        self.order_id = data.get("orderId") or data.get("id")
        self.order_status = data.get("status")


class NetworkError(Allowance402Error):
    """Transport failure / timeout after all retries (status 0).

    ``idempotency_key`` is set for payment requests: retrying later with
    the same key replays the original order instead of paying twice.
    """

    def __init__(
        self,
        message: str,
        cause: Optional[BaseException] = None,
        idempotency_key: Optional[str] = None,
    ) -> None:
        super().__init__(message, status=0, body=None)
        self.cause = cause
        self.idempotency_key = idempotency_key


class OrderTimeoutError(Allowance402Error):
    """``wait_for_order`` timed out; ``last_order`` is the last seen order."""

    def __init__(self, message: str, last_order: Optional["Order"]) -> None:
        super().__init__(message, status=0, body=last_order.raw if last_order else None)
        self.last_order = last_order


# --------------------------------------------------------------------------
# Result types (field names are the snake_case mirrors of the TS SDK)
# --------------------------------------------------------------------------


@dataclass
class Budget:
    agent_id: Optional[str] = None
    name: Optional[str] = None
    frozen: bool = False
    wallet_mode: Optional[str] = None
    asset: Optional[Asset] = None
    daily_limit: Optional[float] = None
    spent_today: Optional[float] = None
    reserved_today: Optional[float] = None
    remaining_today: Optional[float] = None
    monthly_limit: Optional[float] = None
    spent_this_month: Optional[float] = None
    remaining_this_month: Optional[float] = None
    approval_threshold: Optional[float] = None
    per_tx_limit: Optional[float] = None
    balances: List[Any] = field(default_factory=list)
    raw: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "Budget":
        return cls(
            agent_id=data.get("agentId"),
            name=data.get("name"),
            frozen=bool(data.get("frozen", False)),
            wallet_mode=data.get("walletMode"),
            asset=data.get("asset"),
            daily_limit=data.get("dailyLimit"),
            spent_today=data.get("spentToday"),
            reserved_today=data.get("reservedToday"),
            remaining_today=data.get("remainingToday"),
            monthly_limit=data.get("monthlyLimit"),
            spent_this_month=data.get("spentThisMonth"),
            remaining_this_month=data.get("remainingThisMonth"),
            approval_threshold=data.get("approvalThreshold"),
            per_tx_limit=data.get("perTxLimit"),
            balances=data.get("balances") or [],
            raw=data,
        )


@dataclass
class Quote:
    merchant_id: Optional[str] = None
    resource: Optional[str] = None
    price_minor: Optional[int] = None
    amount: Optional[float] = None
    asset: Optional[Asset] = None
    recipient: Optional[str] = None
    memo: Optional[str] = None
    expires_at: Optional[str] = None
    raw: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "Quote":
        return cls(
            merchant_id=data.get("merchantId"),
            resource=data.get("resource"),
            price_minor=data.get("priceMinor"),
            amount=data.get("amount"),
            asset=data.get("asset"),
            recipient=data.get("recipient"),
            memo=data.get("memo"),
            expires_at=data.get("expiresAt"),
            raw=data,
        )


@dataclass
class PaymentResult:
    decision: Optional[str] = None
    order_id: Optional[str] = None
    status: Optional[str] = None
    approval_id: Optional[str] = None
    amount_minor: Optional[int] = None
    amount: Optional[float] = None
    asset: Optional[Asset] = None
    hash: Optional[str] = None
    explorer_url: Optional[str] = None
    reasons: List[str] = field(default_factory=list)
    payment: Optional[Dict[str, Any]] = None
    api_response: Optional[Dict[str, Any]] = None
    delivery: Any = None
    # Purchase contract bound to the order (None for legacy purchases),
    # the fresh quote evaluated, and the violation on a contract denial
    # (e.g. quote_above_max_amount with overByMinor).
    purchase_contract: Optional[Dict[str, Any]] = None
    quote: Optional[Dict[str, Any]] = None
    contract_violation: Optional[Dict[str, Any]] = None
    # User-confirmed task authorization bound to the order (None for
    # legacy free purchases): id, confirmed-terms version, snapshot of
    # the terms + server decision reasons, and the violation on an
    # authorization denial (e.g. quote_above_authorization_cap).
    authorization_id: Optional[str] = None
    authorization_version: Optional[int] = None
    authorization: Optional[Dict[str, Any]] = None
    authorization_violation: Optional[Dict[str, Any]] = None
    effective_cap_minor: Optional[int] = None
    raw: Dict[str, Any] = field(default_factory=dict)

    @property
    def api_data(self) -> Any:
        """Delivered API payload (``apiResponse.data``), when present."""
        if isinstance(self.api_response, dict):
            return self.api_response.get("data")
        return None

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "PaymentResult":
        return cls(
            decision=data.get("decision"),
            order_id=data.get("orderId") or data.get("id"),
            status=data.get("status"),
            approval_id=data.get("approvalId"),
            amount_minor=data.get("amountMinor"),
            amount=data.get("amount"),
            asset=data.get("asset"),
            hash=data.get("hash")
            or (data.get("payment") or {}).get("hash"),
            explorer_url=data.get("explorerUrl"),
            reasons=data.get("reasons") or [],
            payment=data.get("payment"),
            api_response=data.get("apiResponse"),
            delivery=data.get("delivery"),
            purchase_contract=data.get("purchaseContract"),
            quote=data.get("quote"),
            contract_violation=data.get("contractViolation"),
            authorization_id=data.get("authorizationId"),
            authorization_version=data.get("authorizationVersion"),
            authorization=data.get("authorization"),
            authorization_violation=data.get("authorizationViolation"),
            effective_cap_minor=data.get("effectiveCapMinor"),
            raw=data,
        )


@dataclass
class Order:
    id: Optional[str] = None
    status: Optional[str] = None
    decision: Optional[str] = None
    amount_minor: Optional[int] = None
    amount: Optional[float] = None
    asset: Optional[Asset] = None
    recipient: Optional[str] = None
    category: Optional[str] = None
    purpose: Optional[str] = None
    task_id: Optional[str] = None
    hash: Optional[str] = None
    explorer_url: Optional[str] = None
    approval_id: Optional[str] = None
    delivery: Any = None
    reasons: List[str] = field(default_factory=list)
    purchase_contract: Optional[Dict[str, Any]] = None
    authorization_id: Optional[str] = None
    authorization_version: Optional[int] = None
    authorization: Optional[Dict[str, Any]] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    raw: Dict[str, Any] = field(default_factory=dict)

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "Order":
        return cls(
            id=data.get("id") or data.get("orderId"),
            status=data.get("status"),
            decision=data.get("decision"),
            amount_minor=data.get("amountMinor"),
            amount=data.get("amount"),
            asset=data.get("asset"),
            recipient=data.get("recipient"),
            category=data.get("category"),
            purpose=data.get("purpose"),
            task_id=data.get("taskId"),
            hash=data.get("hash"),
            explorer_url=data.get("explorerUrl"),
            approval_id=data.get("approvalId"),
            delivery=data.get("delivery"),
            reasons=data.get("reasons") or [],
            purchase_contract=data.get("purchaseContract"),
            authorization_id=data.get("authorizationId"),
            authorization_version=data.get("authorizationVersion"),
            authorization=data.get("authorization"),
            created_at=data.get("createdAt"),
            updated_at=data.get("updatedAt"),
            raw=data,
        )


# --------------------------------------------------------------------------
# Client
# --------------------------------------------------------------------------


def _urllib_transport(
    method: str,
    url: str,
    headers: Dict[str, str],
    body: Optional[bytes],
    timeout: float,
) -> Tuple[int, bytes]:
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as err:
        # An HTTP response is a result, not a transport failure.
        return err.code, err.read()


class Allowance402Client:
    """Agent-scoped Allowance402 client (Stellar testnet).

    Args:
        base_url: Allowance402 server base URL, e.g. ``http://127.0.0.1:4020``.
        agent_token: Agent token (never logged by this SDK).
        timeout: Per-request timeout in seconds.
        max_retries: Extra attempts after a network failure / timeout.
            Retries reuse the identical body and idempotency key, so a
            retried payment can never pay twice. Set to 0 to disable.
        retry_backoff: Base backoff in seconds (doubled each attempt).
        transport: Injectable transport for tests (see ``Transport``).
        sleep: Injectable sleep for tests.
    """

    def __init__(
        self,
        base_url: str,
        agent_token: str,
        *,
        timeout: float = 10.0,
        max_retries: int = 2,
        retry_backoff: float = 0.2,
        transport: Optional[Transport] = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        if not base_url:
            raise ValueError("Allowance402Client: base_url is required")
        if not agent_token:
            raise ValueError("Allowance402Client: agent_token is required")
        if timeout <= 0:
            raise ValueError("Allowance402Client: timeout must be positive")
        if max_retries < 0:
            raise ValueError("Allowance402Client: max_retries must be >= 0")
        self._base_url = base_url.rstrip("/")
        self._agent_token = agent_token
        self._timeout = timeout
        self._max_retries = max_retries
        self._retry_backoff = retry_backoff
        self._transport = transport or _urllib_transport
        self._sleep = sleep

    # -- transport core ----------------------------------------------------

    def _request(
        self,
        method: str,
        path: str,
        body: Optional[Dict[str, Any]] = None,
        *,
        idempotency_key: Optional[str] = None,
    ) -> Tuple[int, Any]:
        """One logical request; network failures retry with identical bytes."""
        payload = None if body is None else json.dumps(body).encode("utf-8")
        headers = {
            "Authorization": "Bearer " + self._agent_token,
            "Accept": "application/json",
            "User-Agent": "allowance402-python/" + __version__,
        }
        if payload is not None:
            headers["Content-Type"] = "application/json"
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        url = self._base_url + path

        last_error: Optional[BaseException] = None
        for attempt in range(self._max_retries + 1):
            if attempt:
                self._sleep(self._retry_backoff * (2 ** (attempt - 1)))
            try:
                status, raw = self._transport(
                    method, url, headers, payload, self._timeout
                )
            except (
                urllib.error.URLError,
                TimeoutError,
                ConnectionError,
                OSError,
                http.client.HTTPException,
            ) as err:
                # Timeout / dropped connection: the request may or may not
                # have reached the server. Retrying with the same
                # idempotency key is safe either way.
                last_error = err
                continue
            return status, _parse_body(raw)

        raise NetworkError(
            "Allowance402 %s %s failed after %d attempt(s): %s"
            % (method, path, self._max_retries + 1, last_error),
            cause=last_error,
            idempotency_key=idempotency_key,
        )

    def _checked(
        self,
        method: str,
        path: str,
        body: Optional[Dict[str, Any]] = None,
        *,
        idempotency_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Request that must succeed with a JSON object (budget/quote/order)."""
        status, data = self._request(
            method, path, body, idempotency_key=idempotency_key
        )
        if 200 <= status < 300 and isinstance(data, dict):
            return data
        raise ApiError(
            "Allowance402 %s %s failed with HTTP %d%s"
            % (method, path, status, _detail(data)),
            status=status,
            body=data,
        )

    def _payment(
        self,
        path: str,
        body: Dict[str, Any],
        *,
        raise_on_business: bool,
    ) -> PaymentResult:
        key = body["idempotencyKey"]
        status, data = self._request("POST", path, body, idempotency_key=key)
        if isinstance(data, dict):
            result = PaymentResult.from_dict(data)
            if _is_delivery_failure(status, data):
                raise DeliveryFailedError(
                    "Allowance402 POST %s: paid but delivery failed "
                    "(HTTP %d); retry delivery without re-paying%s"
                    % (path, status, _detail(data)),
                    status=status,
                    body=data,
                )
            if result.decision == "needs_approval":
                if raise_on_business:
                    raise NeedsApprovalError(
                        "Payment needs owner approval "
                        "(orderId=%s, approvalId=%s): %s"
                        % (
                            result.order_id,
                            result.approval_id,
                            "; ".join(result.reasons) or "above approval threshold",
                        ),
                        status=status,
                        result=result,
                    )
                return result
            if result.decision == "denied":
                if raise_on_business:
                    raise PaymentDeniedError(
                        "Payment denied (orderId=%s): %s"
                        % (result.order_id, "; ".join(result.reasons) or "denied"),
                        status=status,
                        result=result,
                    )
                return result
            if 200 <= status < 300:
                return result
        raise ApiError(
            "Allowance402 POST %s failed with HTTP %d%s"
            % (path, status, _detail(data)),
            status=status,
            body=data,
        )

    # -- agent API ----------------------------------------------------------

    def get_budget(self) -> Budget:
        """Current budget / remaining allowance for this agent."""
        return Budget.from_dict(self._checked("GET", "/api/agent/budget"))

    def get_quote(
        self,
        merchant_id: Optional[str] = None,
        resource: Optional[str] = None,
    ) -> Quote:
        """Price quote for a merchant resource (defaults to the server's)."""
        body: Dict[str, Any] = {}
        if merchant_id is not None:
            body["merchantId"] = merchant_id
        if resource is not None:
            body["resource"] = resource
        data = self._checked("POST", "/api/agent/quote", body)
        return Quote.from_dict(data.get("quote") or {})

    def buy_api(
        self,
        merchant_id: Optional[str] = None,
        task_id: Optional[str] = None,
        idempotency_key: Optional[str] = None,
        *,
        max_amount_minor: Optional[int] = None,
        max_amount: Optional[Union[int, float, Decimal]] = None,
        expected_asset: Optional[Asset] = None,
        expected_merchant: Optional[str] = None,
        resource: Optional[str] = None,
        authorization_id: Optional[str] = None,
        raise_on_business: bool = True,
    ) -> PaymentResult:
        """Buy the paid API resource in one call: quote + pay + delivery.

        Approved results carry ``api_data``. Over-threshold purchases raise
        :class:`NeedsApprovalError` (or return the result when
        ``raise_on_business=False``, like the TypeScript SDK) and deliver
        later once the owner approves.

        Purchase contract: ``max_amount_minor`` is this purchase's
        authorized maximum price (6_000_000 = 0.6 XLM); pass
        ``expected_asset`` / ``expected_merchant`` / ``resource`` from
        :meth:`get_quote` to bind them too. A fresh quote above the
        maximum (or with a different asset issuer, merchant or resource,
        or expired) is denied before any reservation or payment -- owner
        approval cannot raise the cap -- and the denied result carries
        the new ``quote`` and ``contract_violation``. Omitting all
        contract fields keeps legacy behaviour (wallet policy only).

        Managed purchase: ``authorization_id`` references a
        user-confirmed task authorization. The server enforces its
        per-purchase/total caps, merchant, resource, asset and validity
        window against the fresh quote; ``max_amount_minor`` can only
        tighten the confirmed cap (effective cap is the minimum), and
        owner approval cannot raise it -- only user reconfirmation can.
        This SDK (agent token) cannot create/modify/revoke an
        authorization. The result carries ``authorization_id`` /
        ``authorization_version`` / ``authorization`` (snapshot +
        decision reasons) and ``authorization_violation`` on a denial.
        """
        if max_amount_minor is not None:
            if isinstance(max_amount_minor, bool) or not isinstance(max_amount_minor, int):
                raise ValueError("max_amount_minor must be an int (minor units)")
            if max_amount_minor <= 0:
                raise ValueError("max_amount_minor must be positive")
        body: Dict[str, Any] = {
            "idempotencyKey": idempotency_key or str(uuid.uuid4())
        }
        if merchant_id is not None:
            body["merchantId"] = merchant_id
        if task_id is not None:
            body["taskId"] = task_id
        if max_amount_minor is not None:
            body["maxAmountMinor"] = max_amount_minor
        if max_amount is not None:
            body["maxAmount"] = float(max_amount)
        if expected_asset is not None:
            body["expectedAsset"] = expected_asset
        if expected_merchant is not None:
            body["expectedMerchant"] = expected_merchant
        if resource is not None:
            body["resource"] = resource
        if authorization_id is not None:
            body["authorizationId"] = authorization_id
        return self._payment(
            "/api/agent/buy-api", body, raise_on_business=raise_on_business
        )

    def request_payment(
        self,
        *,
        category: str,
        purpose: str,
        amount: Optional[Union[int, float, Decimal]] = None,
        amount_minor: Optional[int] = None,
        asset: Optional[Asset] = None,
        recipient: Optional[str] = None,
        merchant_id: Optional[str] = None,
        task_id: Optional[str] = None,
        authorization_id: Optional[str] = None,
        resource: Optional[str] = None,
        idempotency_key: Optional[str] = None,
        raise_on_business: bool = True,
    ) -> PaymentResult:
        """Request an arbitrary payment within policy.

        Provide exactly one of ``amount`` (major unit, e.g. 0.05 XLM) or
        ``amount_minor`` (minor units, e.g. 500000 stroops). Returns the
        approved result; raises :class:`NeedsApprovalError` /
        :class:`PaymentDeniedError` for those business outcomes unless
        ``raise_on_business=False``.

        Managed purchase: ``authorization_id`` references a
        user-confirmed task authorization whose per-purchase/total caps,
        merchant, resource, asset and validity window the server
        enforces; owner approval cannot raise the cap, and this SDK
        (agent token) cannot create/modify/revoke an authorization.
        """
        if (amount is None) == (amount_minor is None):
            raise ValueError("provide exactly one of amount / amount_minor")
        body: Dict[str, Any] = {
            "category": category,
            "purpose": purpose,
            "idempotencyKey": idempotency_key or str(uuid.uuid4()),
        }
        if amount_minor is not None:
            if isinstance(amount_minor, bool) or not isinstance(amount_minor, int):
                raise ValueError("amount_minor must be an int (minor units)")
            if amount_minor <= 0:
                raise ValueError("amount_minor must be positive")
            body["amountMinor"] = amount_minor
        else:
            value = float(amount)  # Decimal -> float; server re-validates precision
            if value <= 0:
                raise ValueError("amount must be positive")
            body["amount"] = value
        if asset is not None:
            body["asset"] = asset
        if recipient is not None:
            body["recipient"] = recipient
        if merchant_id is not None:
            body["merchantId"] = merchant_id
        if task_id is not None:
            body["taskId"] = task_id
        if authorization_id is not None:
            body["authorizationId"] = authorization_id
        if resource is not None:
            body["resource"] = resource
        return self._payment(
            "/api/agent/pay", body, raise_on_business=raise_on_business
        )

    def get_order(self, order_id: str) -> Order:
        """Fetch one order belonging to this agent."""
        path = "/api/orders/" + urllib.parse.quote(order_id, safe="")
        data = self._checked("GET", path)
        return Order.from_dict(data.get("order") or {})

    # TS SDK name, kept as an alias for parity.
    get_order_result = get_order

    def retry_delivery(self, order_id: str) -> PaymentResult:
        """Retry delivery for a paid order without paying again.

        Safe to call repeatedly: the server replays the original payment
        credential. Raises :class:`DeliveryFailedError` if delivery still
        fails, :class:`ApiError` if the order is not awaiting delivery.
        """
        path = "/api/orders/" + urllib.parse.quote(order_id, safe="") + "/deliver"
        status, data = self._request("POST", path, {})
        if isinstance(data, dict) and _is_delivery_failure(status, data):
            raise DeliveryFailedError(
                "Delivery still failing for order %s (HTTP %d); "
                "retry delivery without re-paying%s"
                % (order_id, status, _detail(data)),
                status=status,
                body=data,
            )
        if 200 <= status < 300 and isinstance(data, dict):
            return PaymentResult.from_dict(data)
        raise ApiError(
            "Allowance402 POST %s failed with HTTP %d%s"
            % (path, status, _detail(data)),
            status=status,
            body=data,
        )

    def wait_for_order(
        self,
        order_id: str,
        *,
        interval: float = 1.0,
        timeout: float = 60.0,
    ) -> Order:
        """Poll an order until a terminal status or ``timeout`` seconds.

        Terminal: settled / delivered / rejected / denied / expired /
        failed. On timeout raises :class:`OrderTimeoutError` carrying the
        last seen order.
        """
        deadline = time.monotonic() + timeout
        while True:
            order = self.get_order(order_id)
            if order.status in TERMINAL_STATUSES:
                return order
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise OrderTimeoutError(
                    "Timed out after %ss waiting for order %s (last status: %s)"
                    % (timeout, order_id, order.status),
                    last_order=order,
                )
            self._sleep(min(interval, remaining))


def _parse_body(raw: bytes) -> Any:
    if not raw:
        return None
    text = raw.decode("utf-8", errors="replace")
    try:
        return json.loads(text)
    except ValueError:
        return text


def _detail(data: Any) -> str:
    if data is None or data == "":
        return ""
    if isinstance(data, dict) and data.get("error"):
        return ": " + str(data["error"])
    return ": " + json.dumps(data, default=str)[:500]


def _is_delivery_failure(status: int, data: Dict[str, Any]) -> bool:
    return status == 502 and (
        data.get("status") == "paid_pending_delivery"
        or "delivery failed" in str(data.get("error", ""))
    )

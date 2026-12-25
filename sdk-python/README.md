# Allowance402 Python SDK

Python SDK for [Allowance402](https://github.com/yinjiangchong/allowance402),
the spending-limit / approval wallet for AI agents on Stellar **testnet**.
Zero runtime dependencies (standard-library `urllib` only), Python >= 3.9.

It uses an **agent token** (`Authorization: Bearer <agentToken>`). An agent
token can only act for its own agent — check budget, get quotes, request
payments, and read its own orders. It cannot approve payments, change
policy, freeze the agent, or top up funds; those stay with the human owner.
Payments above the owner's approval threshold raise `NeedsApprovalError`
and only settle after the owner approves.

## Install

Not yet published to PyPI. Build and install from this repo:

```sh
python3 -m venv .venv && . .venv/bin/activate
pip install ./sdk-python          # or: pip wheel ./sdk-python, then install the wheel
```

## Usage

Amounts match the TypeScript SDK: `amount` is XLM (major unit),
`amount_minor` / `price_minor` are stroops (1 XLM = 10,000,000 stroops),
and decision/status strings are identical.

```python
import os
from allowance402 import (
    Allowance402Client, NeedsApprovalError, PaymentDeniedError,
)

client = Allowance402Client(
    base_url=os.environ.get("ALLOWANCE402_URL", "http://127.0.0.1:4020"),
    agent_token=os.environ["AGENT_TOKEN"],
)

budget = client.get_budget()
print(f"{budget.remaining_today} XLM left today")

quote = client.get_quote()  # default merchant/resource
print(f"Price: {quote.amount} {quote.asset['code']} ({quote.price_minor} stroops)")

# One-call purchase of the paid API resource, with a purchase contract:
# this purchase may cost at most 0.6 XLM for exactly the quoted
# asset/merchant/resource. A repriced quote above the cap is denied
# before any reservation/payment (PaymentDeniedError result carries
# contract_violation + the new quote); owner approval cannot raise the
# cap. Omitting all contract fields keeps legacy behaviour.
try:
    result = client.buy_api(
        task_id="my-task",
        max_amount_minor=6_000_000,  # 0.6 XLM
        expected_asset=quote.asset,
        expected_merchant=quote.recipient,
        resource=quote.resource,
    )
    print(result.api_data)
except NeedsApprovalError as err:
    print(f"Waiting on owner approval {err.approval_id}")
    order = client.wait_for_order(err.order_id)
    print(order.status, order.delivery)
except PaymentDeniedError as err:
    print("Denied:", err.reasons)

# Or request an arbitrary payment within policy:
payment = client.request_payment(
    amount=0.05,  # XLM; or amount_minor=500000
    recipient="G...",
    category="api",
    purpose="Paid data lookup",
    # idempotency_key is auto-generated when omitted
)
```

Methods: `get_budget()`, `get_quote(merchant_id=None, resource=None)`,
`buy_api(...)`, `request_payment(...)`, `get_order(order_id)`
(alias `get_order_result`), `retry_delivery(order_id)`,
`wait_for_order(order_id, interval=1.0, timeout=60.0)`.

## Errors

Business outcomes are typed exceptions, so they cannot be mistaken for
success (pass `raise_on_business=False` to `buy_api` / `request_payment`
for the TypeScript SDK's return-the-decision style):

| Exception | Meaning |
| --- | --- |
| `NeedsApprovalError` | HTTP 202, decision `needs_approval`; carries `order_id`, `approval_id`, `reasons` |
| `PaymentDeniedError` | Decision `denied` (HTTP 403); carries `order_id`, `reasons` |
| `DeliveryFailedError` | Paid but delivery failed (HTTP 502, `paid_pending_delivery`); recover with `retry_delivery(order_id)`, never pay again |
| `NetworkError` | Transport failure / timeout after retries; carries `cause` and, for payments, `idempotency_key` |
| `ApiError` | Any other HTTP error (401, 404, 409, ...), with `status` and `body` |
| `OrderTimeoutError` | `wait_for_order` timed out; carries `last_order` |

All inherit from `Allowance402Error`.

## Idempotency and retries

Every payment carries an idempotency key (client-generated UUID when
omitted, sent in the JSON body and the `Idempotency-Key` header).
Network failures and timeouts are retried (`max_retries=2` by default)
with the **same key and identical body**, so a retry can never create a
second payment — the server replays the original order. If all retries
fail, `NetworkError.idempotency_key` lets you retry later with the same
key. HTTP responses are never auto-retried.

## Tests

```sh
python3 -m unittest discover -s sdk-python/tests -v
```

Tests use a local mock HTTP server (same contract as the TypeScript
SDK tests); no real funds or network beyond 127.0.0.1.

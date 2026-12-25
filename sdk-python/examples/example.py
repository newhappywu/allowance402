"""Allowance402 Python SDK example: buy a small paid API resource.

No token is hardcoded -- provide both values via the environment:

    ALLOWANCE402_URL=http://127.0.0.1:4020 AGENT_TOKEN=<agent-token> \\
        python3 sdk-python/examples/example.py
"""

import os
import sys

from allowance402 import (
    Allowance402Client,
    NeedsApprovalError,
    PaymentDeniedError,
)


def main() -> int:
    base_url = os.environ.get("ALLOWANCE402_URL")
    agent_token = os.environ.get("AGENT_TOKEN")
    if not base_url or not agent_token:
        print("Set ALLOWANCE402_URL and AGENT_TOKEN environment variables first.",
              file=sys.stderr)
        return 1

    client = Allowance402Client(base_url=base_url, agent_token=agent_token)

    budget = client.get_budget()
    print(
        f"Agent {budget.name} ({budget.agent_id}): "
        f"{budget.remaining_today} XLM left today, "
        f"approval needed above {budget.approval_threshold} XLM."
    )

    try:
        result = client.buy_api(task_id="sdk-example")
    except NeedsApprovalError as err:
        # Over the approval threshold: the human owner must approve in the
        # Allowance402 console. Poll until the order settles / is delivered
        # (or is rejected / expires).
        print(f"Purchase needs owner approval. approvalId={err.approval_id} "
              f"orderId={err.order_id}")
        print("Waiting for the approval decision and delivery...")
        order = client.wait_for_order(err.order_id, interval=2.0, timeout=300.0)
        print(f"Final order status: {order.status}")
        if order.hash:
            print("Payment hash:", order.hash)
        if order.explorer_url:
            print("Explorer:", order.explorer_url)
        if order.delivery is not None:
            print("Delivery:", order.delivery)
        if order.reasons:
            print("Reasons:", "; ".join(order.reasons))
        return 0
    except PaymentDeniedError as err:
        print("Purchase denied:", "; ".join(err.reasons))
        return 1

    print("Purchase approved and delivered.")
    print("Payment hash:", result.hash)
    print("API response:", result.api_data)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

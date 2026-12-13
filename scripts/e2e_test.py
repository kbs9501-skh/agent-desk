#!/usr/bin/env python3
"""
Safe E2E test script for Agent Desk Relay (runs full queue flow 2 times).
Usage:
  export RELAY_URL="https://your-relay.onrender.com"
  export RELAY_SHARED_KEY="<your-shared-key>"
  python3 scripts/e2e_test.py
"""

import json
import os
import sys
import time
import urllib.error
import urllib.request


def req(base_url: str, key: str, method: str, path: str, body: dict | None = None):
    headers = {"X-API-Key": key, "Content-Type": "application/json"}
    data = json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
    r = urllib.request.Request(f"{base_url}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=30) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        if exc.code == 429:
            print("STOPPED: 429 Too Many Requests", file=sys.stderr)
            sys.exit(4)
        raise


def run_once(base_url: str, key: str, round_no: int):
    print(f"=== E2E Round {round_no} ===")
    status, health = req(base_url, key, "GET", "/health")
    assert status == 200 and health.get("ok"), f"health failed: {health}"

    status, sent = req(
        base_url,
        key,
        "POST",
        "/api/muse-chat/send",
        {"message": f"E2E 테스트 메시지 #{round_no}", "source": "e2e"},
    )
    assert status == 200 and sent.get("status") == "pending", f"send failed: {sent}"
    item_id = sent["id"]
    print(f"1. send OK: {item_id}")

    status, sig = req(base_url, key, "GET", "/api/muse-chat/signal")
    assert sig.get("has_pending") is True, f"signal true failed: {sig}"
    print(f"2. signal(true) OK: pending_count={sig.get('pending_count')}")

    status, pend = req(base_url, key, "GET", "/api/muse-chat/pending")
    assert any(x["id"] == item_id for x in pend.get("items", [])), f"pending missing {item_id}"
    print(f"3. pending OK: count={pend.get('count')}")

    status, rep = req(
        base_url,
        key,
        "POST",
        "/api/muse-chat/reply",
        {"id": item_id, "reply": f"E2E 테스트 응답 #{round_no}"},
    )
    assert rep.get("status") == "done", f"reply failed: {rep}"
    print("4. reply OK")

    status, reps = req(base_url, key, "GET", "/api/muse-chat/replies")
    assert any(x["id"] == item_id for x in reps.get("items", [])), f"replies missing {item_id}"
    print(f"5. replies OK: count={reps.get('count')}")

    status, ack = req(base_url, key, "POST", "/api/muse-chat/ack", {"id": item_id})
    assert ack.get("applied") is True, f"ack failed: {ack}"
    print("6. ack OK")

    status, sig2 = req(base_url, key, "GET", "/api/muse-chat/signal")
    assert sig2.get("has_pending") is False, f"signal false failed: {sig2}"
    print("7. signal(false) OK")


def main():
    base_url = os.environ.get("RELAY_URL", "").strip().rstrip("/")
    key = os.environ.get("RELAY_SHARED_KEY", "").strip()
    if not base_url or not key:
        print("Set RELAY_URL and RELAY_SHARED_KEY environment variables first.", file=sys.stderr)
        sys.exit(2)

    run_once(base_url, key, 1)
    time.sleep(0.5)
    run_once(base_url, key, 2)
    print("ALL E2E CHECKS PASSED (2/2 rounds).")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""
Relay bridge helper for Meta Muse Secure VM / scheduled polling hook.
Reads RELAY_URL and RELAY_SHARED_KEY from environment variables only.
Never prints or logs the API key.
"""

import argparse
import json
import os
import sys
import urllib.error
import urllib.request


def _require_env():
    relay_url = os.environ.get("RELAY_URL", "").strip().rstrip("/")
    shared_key = os.environ.get("RELAY_SHARED_KEY", "").strip()
    if not relay_url:
        print(json.dumps({"ok": False, "error": "missing_RELAY_URL"}, ensure_ascii=False))
        sys.exit(2)
    if not shared_key:
        print(json.dumps({"ok": False, "error": "missing_RELAY_SHARED_KEY"}, ensure_ascii=False))
        sys.exit(2)
    return relay_url, shared_key


def _request(method: str, path: str, payload: dict | None = None) -> dict:
    relay_url, shared_key = _require_env()
    url = f"{relay_url}{path}"
    headers = {
        "X-API-Key": shared_key,
        "Content-Type": "application/json",
    }
    data = None
    if payload is not None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw)
    except urllib.error.HTTPError as exc:
        body = exc.read().decode("utf-8", errors="replace")
        if exc.code == 429:
            print(
                json.dumps(
                    {"ok": False, "status": 429, "error": "rate_limited_stop_immediately"},
                    ensure_ascii=False,
                )
            )
            sys.exit(4)
        print(
            json.dumps(
                {"ok": False, "status": exc.code, "error": body[:300]},
                ensure_ascii=False,
            )
        )
        sys.exit(1)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description="Meta Muse <-> Relay queue helper")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("signal", help="Check whether pending messages exist")
    sub.add_parser("pending", help="Fetch pending messages")
    sub.add_parser("feed", help="Fetch chronological agent chat feed")

    rep = sub.add_parser("reply", help="Submit reply for a pending message id")
    rep.add_argument("--id", required=True, help="Target message id")
    rep.add_argument("--text", default="", help="Reply text (max 10000 chars)")
    rep.add_argument("--stdin", action="store_true", help="Read reply text from stdin")

    args = parser.parse_args()

    if args.cmd == "signal":
        res = _request("GET", "/api/muse-chat/signal")
        print(json.dumps(res, ensure_ascii=False))
    elif args.cmd == "pending":
        res = _request("GET", "/api/muse-chat/pending")
        print(json.dumps(res, ensure_ascii=False))
    elif args.cmd == "feed":
        res = _request("GET", "/api/agent-chat/feed")
        print(json.dumps(res, ensure_ascii=False))
    elif args.cmd == "reply":
        reply_text = sys.stdin.read() if args.stdin else args.text
        reply_text = reply_text.strip()
        if not reply_text:
            print(json.dumps({"ok": False, "error": "empty_reply"}, ensure_ascii=False))
            sys.exit(2)
        res = _request("POST", "/api/muse-chat/reply", {"id": args.id, "reply": reply_text})
        print(json.dumps(res, ensure_ascii=False))


if __name__ == "__main__":
    main()

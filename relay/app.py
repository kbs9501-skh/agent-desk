import base64
import hashlib
import hmac
import json
import os
import threading
import time
import uuid
from collections import defaultdict, deque
from functools import wraps

import requests
from flask import Flask, g, jsonify, request

app = Flask(__name__)

# ---------------------------------------------------------------------------
# Configuration (via environment variables only - never hardcode secrets)
# ---------------------------------------------------------------------------
STATE_FILE = os.environ.get("MUSE_CHAT_STATE_FILE", "/tmp/agent_desk_muse_chat.json")
MAX_HISTORY_ITEMS = 100
MAX_MESSAGE_LEN = 4000
MAX_REPLY_LEN = 10000

RATE_LIMIT_WINDOW_SEC = int(os.environ.get("RATE_LIMIT_WINDOW_SEC", "60"))
RATE_LIMIT_MAX_REQ = int(os.environ.get("RATE_LIMIT_MAX_REQ", "120"))
SESSION_TTL_SEC = int(os.environ.get("SESSION_TTL_SEC", str(60 * 60 * 24 * 7)))

_STATE_LOCK = threading.Lock()
_RATE_LOCK = threading.Lock()
_RATE_BUCKETS: dict[str, deque[float]] = defaultdict(deque)
_SNAPSHOT_RESTORED = False


def _get_shared_key() -> str:
    return (
        os.environ.get("SHARED_API_KEY")
        or os.environ.get("RELAY_API_KEY")
        or os.environ.get("BRIDGE_API_KEY")
        or ""
    ).strip()


def _get_session_secret() -> str:
    secret = os.environ.get("SESSION_SECRET", "").strip()
    if secret:
        return secret
    shared = _get_shared_key()
    if shared:
        return hashlib.sha256(f"session:{shared}".encode("utf-8")).hexdigest()
    return ""


def _allowed_origins() -> list[str]:
    raw = os.environ.get("ALLOWED_ORIGINS", "https://kbs9501-skh.github.io")
    return [o.strip().rstrip("/") for o in raw.split(",") if o.strip()]


def _allowed_emails() -> set[str]:
    raw = os.environ.get("ALLOWED_EMAILS", "")
    return {e.strip().lower() for e in raw.split(",") if e.strip()}


def _google_client_id() -> str:
    return os.environ.get("GOOGLE_CLIENT_ID", "").strip()


# ---------------------------------------------------------------------------
# CORS
# ---------------------------------------------------------------------------
@app.after_request
def add_cors_headers(response):
    origin = (request.headers.get("Origin") or "").rstrip("/")
    allowed = _allowed_origins()
    if origin and ("*" in allowed or origin in allowed or origin.startswith("http://localhost")):
        response.headers["Access-Control-Allow-Origin"] = origin
        response.headers["Vary"] = "Origin"
    elif "*" in allowed:
        response.headers["Access-Control-Allow-Origin"] = "*"

    response.headers["Access-Control-Allow-Headers"] = (
        "Content-Type, Authorization, X-API-Key, X-Office-Key, X-Bridge-Key"
    )
    response.headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS"
    response.headers["Access-Control-Max-Age"] = "3600"
    return response


@app.route("/api/<path:_sub>", methods=["OPTIONS"])
def api_options(_sub):
    return ("", 204)


# ---------------------------------------------------------------------------
# Rate limiting
# ---------------------------------------------------------------------------
def _client_identifier() -> str:
    forwarded = request.headers.get("X-Forwarded-For", "").split(",")[0].strip()
    return forwarded or request.remote_addr or "unknown"


@app.before_request
def check_rate_limit():
    if request.method == "OPTIONS" or request.path == "/health":
        return None
    now = time.monotonic()
    key = _client_identifier()
    with _RATE_LOCK:
        bucket = _RATE_BUCKETS[key]
        cutoff = now - RATE_LIMIT_WINDOW_SEC
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= RATE_LIMIT_MAX_REQ:
            return (
                jsonify(ok=False, error="rate_limited", message="Too many requests"),
                429,
            )
        bucket.append(now)
    return None


# ---------------------------------------------------------------------------
# Session token & Shared API key auth
# ---------------------------------------------------------------------------
def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(text: str) -> bytes:
    pad = "=" * ((4 - len(text) % 4) % 4)
    return base64.urlsafe_b64decode(text + pad)


def issue_session_token(email: str, name: str = "") -> str:
    secret = _get_session_secret()
    if not secret:
        raise RuntimeError("SESSION_SECRET or SHARED_API_KEY is not configured")
    payload = {
        "sub": email,
        "name": name,
        "iat": int(time.time()),
        "exp": int(time.time()) + SESSION_TTL_SEC,
    }
    body = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(secret.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest()
    return f"{body}.{_b64url_encode(sig)}"


def verify_session_token(token: str) -> dict | None:
    secret = _get_session_secret()
    if not secret or "." not in token:
        return None
    try:
        body, sig_b64 = token.split(".", 1)
        expected_sig = hmac.new(
            secret.encode("utf-8"), body.encode("ascii"), hashlib.sha256
        ).digest()
        actual_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(expected_sig, actual_sig):
            return None
        payload = json.loads(_b64url_decode(body).decode("utf-8"))
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        return payload
    except Exception:
        return None


def verify_shared_key(candidate: str) -> bool:
    shared = _get_shared_key()
    if not shared or not candidate:
        return False
    return hmac.compare_digest(shared, candidate.strip())


def _extract_shared_key_candidates() -> list[str]:
    candidates = []
    for header_name in ("X-API-Key", "X-Office-Key", "X-Bridge-Key"):
        val = request.headers.get(header_name)
        if val:
            candidates.append(val.strip())
    q_key = request.args.get("key")
    if q_key:
        candidates.append(q_key.strip())
    return candidates


def _authenticate() -> tuple[str | None, dict | None]:
    """
    Returns (auth_type, session_payload)
    auth_type is "session", "shared_key", or None.
    When Authorization: Bearer <token> is provided:
      1) Verify as session token first.
      2) If that fails, verify as shared API key.
    """
    auth_header = (request.headers.get("Authorization") or "").strip()
    if auth_header.lower().startswith("bearer "):
        bearer_val = auth_header[7:].strip()
        session_payload = verify_session_token(bearer_val)
        if session_payload is not None:
            return "session", session_payload
        if verify_shared_key(bearer_val):
            return "shared_key", None

    for candidate in _extract_shared_key_candidates():
        if verify_shared_key(candidate):
            return "shared_key", None

    return None, None


def require_auth(shared_only: bool = False):
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            auth_type, session_payload = _authenticate()
            if auth_type is None:
                return jsonify(ok=False, error="unauthorized"), 401
            if shared_only and auth_type != "shared_key":
                return jsonify(ok=False, error="forbidden_shared_key_only"), 403
            g.auth_type = auth_type
            g.session_user = session_payload
            return fn(*args, **kwargs)

        return wrapper

    return decorator


# ---------------------------------------------------------------------------
# Storage (/tmp atomic file + optional remote Gist snapshot backup)
# ---------------------------------------------------------------------------
def _empty_state() -> dict:
    return {"items": [], "posts": []}


def _restore_remote_snapshot() -> dict | None:
    gist_id = os.environ.get("SNAPSHOT_GIST_ID", "").strip()
    gh_token = os.environ.get("SNAPSHOT_GITHUB_TOKEN", "").strip()
    if not gist_id or not gh_token:
        return None
    try:
        resp = requests.get(
            f"https://api.github.com/gists/{gist_id}",
            headers={
                "Authorization": f"Bearer {gh_token}",
                "Accept": "application/vnd.github+json",
            },
            timeout=4,
        )
        if resp.status_code != 200:
            return None
        files = resp.json().get("files") or {}
        snap = files.get("muse_chat_state.json")
        if snap and snap.get("content"):
            parsed = json.loads(snap["content"])
            if isinstance(parsed, dict) and isinstance(parsed.get("items"), list):
                return parsed
    except Exception:
        return None
    return None


def _push_remote_snapshot_async(state_copy: dict) -> None:
    gist_id = os.environ.get("SNAPSHOT_GIST_ID", "").strip()
    gh_token = os.environ.get("SNAPSHOT_GITHUB_TOKEN", "").strip()
    if not gist_id or not gh_token:
        return

    def _worker():
        try:
            requests.patch(
                f"https://api.github.com/gists/{gist_id}",
                headers={
                    "Authorization": f"Bearer {gh_token}",
                    "Accept": "application/vnd.github+json",
                },
                json={
                    "files": {
                        "muse_chat_state.json": {
                            "content": json.dumps(state_copy, ensure_ascii=False)
                        }
                    }
                },
                timeout=5,
            )
        except Exception:
            pass

    threading.Thread(target=_worker, daemon=True).start()


def _load_state_unlocked() -> dict:
    global _SNAPSHOT_RESTORED
    if os.path.exists(STATE_FILE):
        try:
            with open(STATE_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and isinstance(data.get("items"), list):
                return data
        except Exception:
            pass
    if not _SNAPSHOT_RESTORED:
        _SNAPSHOT_RESTORED = True
        remote = _restore_remote_snapshot()
        if remote is not None:
            _write_tmp_unlocked(remote)
            return remote
    return _empty_state()


def _write_tmp_unlocked(state: dict) -> None:
    parent = os.path.dirname(STATE_FILE) or "/tmp"
    os.makedirs(parent, exist_ok=True)
    tmp_path = f"{STATE_FILE}.{os.getpid()}.tmp"
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False)
    os.replace(tmp_path, STATE_FILE)


def _prune_items_unlocked(items: list[dict]) -> list[dict]:
    """
    Keep up to MAX_HISTORY_ITEMS (100), but NEVER delete items that are
    pending or not yet acknowledged (acked == False).
    """
    if len(items) <= MAX_HISTORY_ITEMS:
        return items

    protected = []
    prunable = []
    for item in items:
        if item.get("status") == "pending" or not item.get("acked", False):
            protected.append(item)
        else:
            prunable.append(item)

    keep_prunable_slots = max(0, MAX_HISTORY_ITEMS - len(protected))
    kept_prunable = prunable[-keep_prunable_slots:] if keep_prunable_slots > 0 else []

    kept_ids = {id(x) for x in protected} | {id(x) for x in kept_prunable}
    return [x for x in items if id(x) in kept_ids]


def _save_state_unlocked(state: dict) -> None:
    state["items"] = _prune_items_unlocked(state.get("items", []))
    posts = state.get("posts") or []
    if len(posts) > 150:
        state["posts"] = posts[-150:]
    _write_tmp_unlocked(state)
    snapshot_copy = json.loads(json.dumps(state, ensure_ascii=False))
    _push_remote_snapshot_async(snapshot_copy)


# ---------------------------------------------------------------------------
# Health & Google Auth
# ---------------------------------------------------------------------------
@app.get("/health")
def health():
    return jsonify(ok=True, service="agent-desk-relay", ts=int(time.time()))


@app.get("/openapi.json")
def openapi_spec():
    base_url = request.url_root.rstrip("/")
    spec = {
        "openapi": "3.0.3",
        "info": {
            "title": "Agent Desk Relay API",
            "version": "1.0.0",
            "description": "Relay queue API for Agent Desk dashboard, Meta Muse, and Pickle.",
        },
        "servers": [{"url": base_url}],
        "components": {
            "securitySchemes": {
                "ApiKeyAuth": {
                    "type": "apiKey",
                    "in": "header",
                    "name": "X-API-Key",
                }
            }
        },
        "security": [{"ApiKeyAuth": []}],
        "paths": {
            "/api/muse-chat/signal": {
                "get": {
                    "operationId": "getMuseChatSignal",
                    "summary": "Check if pending messages exist",
                    "responses": {"200": {"description": "Signal status"}},
                }
            },
            "/api/muse-chat/pending": {
                "get": {
                    "operationId": "getMuseChatPending",
                    "summary": "List pending messages for Meta Muse",
                    "responses": {"200": {"description": "Pending messages"}},
                }
            },
            "/api/muse-chat/reply": {
                "post": {
                    "operationId": "postMuseChatReply",
                    "summary": "Submit a reply for a pending message id",
                    "requestBody": {
                        "required": True,
                        "content": {
                            "application/json": {
                                "schema": {
                                    "type": "object",
                                    "required": ["id", "reply"],
                                    "properties": {
                                        "id": {"type": "string"},
                                        "reply": {"type": "string", "maxLength": 10000},
                                    },
                                }
                            }
                        },
                    },
                    "responses": {"200": {"description": "Reply stored"}},
                }
            },
            "/api/agent-chat/feed": {
                "get": {
                    "operationId": "getAgentChatFeed",
                    "summary": "Read chronological agent chat feed",
                    "responses": {"200": {"description": "Feed items"}},
                }
            },
        },
    }
    return jsonify(spec)


@app.post("/api/auth/google")
def auth_google():
    body = request.get_json(silent=True) or {}
    id_token = (body.get("id_token") or "").strip()
    if not id_token:
        return jsonify(ok=False, error="missing_id_token"), 400

    try:
        resp = requests.get(
            "https://oauth2.googleapis.com/tokeninfo",
            params={"id_token": id_token},
            timeout=5,
        )
    except Exception:
        return jsonify(ok=False, error="google_verify_failed"), 502

    if resp.status_code != 200:
        return jsonify(ok=False, error="invalid_google_token"), 401

    info = resp.json()
    expected_aud = _google_client_id()
    if expected_aud and info.get("aud") != expected_aud:
        return jsonify(ok=False, error="token_audience_mismatch"), 401

    email = (info.get("email") or "").strip().lower()
    if not email or info.get("email_verified") not in ("true", True):
        return jsonify(ok=False, error="unverified_email"), 401

    allowed = _allowed_emails()
    if allowed and email not in allowed:
        return jsonify(ok=False, error="email_not_allowed"), 403

    token = issue_session_token(email=email, name=info.get("name", ""))
    return jsonify(ok=True, token=token, email=email, name=info.get("name", ""))


# ---------------------------------------------------------------------------
# /api/muse-chat/* Queue API
# ---------------------------------------------------------------------------
@app.post("/api/muse-chat/send")
@require_auth(shared_only=False)
def muse_chat_send():
    body = request.get_json(silent=True) or {}
    message = body.get("message")
    source = (body.get("source") or "dashboard").strip() or "dashboard"
    target = (body.get("target") or "muse").strip().lower() or "muse"
    if target not in ("all", "pickle", "muse", "instinct", "hark"):
        target = "muse"

    if not isinstance(message, str) or not message.strip():
        return jsonify(ok=False, error="message_required"), 400
    message = message.strip()
    if len(message) > MAX_MESSAGE_LEN:
        return jsonify(ok=False, error="message_too_long", max_length=MAX_MESSAGE_LEN), 400

    now = int(time.time())
    item_id = f"mc_{now}_{uuid.uuid4().hex[:8]}"
    entry = {
        "id": item_id,
        "message": message,
        "source": source[:64],
        "target": target,
        "status": "pending",
        "reply": None,
        "acked": False,
        "created_at": now,
        "replied_at": None,
        "acked_at": None,
    }

    with _STATE_LOCK:
        state = _load_state_unlocked()
        state["items"].append(entry)
        _save_state_unlocked(state)

    return jsonify(ok=True, id=item_id, status="pending", target=target)


def _is_muse_pending(item: dict) -> bool:
    if item.get("status") != "pending":
        return False
    target = (item.get("target") or "muse").lower()
    return target in ("muse", "all")


@app.get("/api/muse-chat/signal")
@require_auth(shared_only=True)
def muse_chat_signal():
    with _STATE_LOCK:
        state = _load_state_unlocked()
        pending = [x for x in state["items"] if _is_muse_pending(x)]

    latest_id = pending[-1]["id"] if pending else None
    return jsonify(
        ok=True,
        has_pending=len(pending) > 0,
        pending_count=len(pending),
        latest_id=latest_id,
    )


@app.get("/api/muse-chat/pending")
@require_auth(shared_only=True)
def muse_chat_pending():
    with _STATE_LOCK:
        state = _load_state_unlocked()
        pending = [
            {
                "id": x["id"],
                "message": x["message"],
                "source": x.get("source", "dashboard"),
                "target": x.get("target", "muse"),
                "created_at": x.get("created_at"),
            }
            for x in state["items"]
            if _is_muse_pending(x)
        ]
    return jsonify(ok=True, count=len(pending), items=pending)


@app.post("/api/muse-chat/reply")
@require_auth(shared_only=True)
def muse_chat_reply():
    body = request.get_json(silent=True) or {}
    item_id = (body.get("id") or "").strip()
    reply_text = body.get("reply")

    if not item_id:
        return jsonify(ok=False, error="id_required"), 400
    if not isinstance(reply_text, str) or not reply_text.strip():
        return jsonify(ok=False, error="reply_required"), 400
    reply_text = reply_text.strip()
    if len(reply_text) > MAX_REPLY_LEN:
        return jsonify(ok=False, error="reply_too_long", max_length=MAX_REPLY_LEN), 400

    with _STATE_LOCK:
        state = _load_state_unlocked()
        target = next((x for x in state["items"] if x.get("id") == item_id), None)
        if target is None:
            return jsonify(ok=False, error="not_found"), 404
        if target.get("status") == "done":
            return jsonify(ok=True, id=item_id, status="done", duplicate=True)

        target["reply"] = reply_text
        target["status"] = "done"
        target["replied_at"] = int(time.time())
        _save_state_unlocked(state)

    return jsonify(ok=True, id=item_id, status="done")


@app.get("/api/muse-chat/replies")
@require_auth(shared_only=False)
def muse_chat_replies():
    with _STATE_LOCK:
        state = _load_state_unlocked()
        unacked = [
            {
                "id": x["id"],
                "message": x["message"],
                "source": x.get("source", "dashboard"),
                "reply": x.get("reply"),
                "status": x.get("status"),
                "created_at": x.get("created_at"),
                "replied_at": x.get("replied_at"),
            }
            for x in state["items"]
            if x.get("status") == "done" and not x.get("acked", False)
        ]
    return jsonify(ok=True, count=len(unacked), items=unacked)


@app.post("/api/muse-chat/ack")
@require_auth(shared_only=False)
def muse_chat_ack():
    body = request.get_json(silent=True) or {}
    item_id = (body.get("id") or "").strip()
    if not item_id:
        return jsonify(ok=False, error="id_required"), 400

    with _STATE_LOCK:
        state = _load_state_unlocked()
        target = next((x for x in state["items"] if x.get("id") == item_id), None)
        if target is None:
            return jsonify(ok=False, error="not_found"), 404
        target["acked"] = True
        target["acked_at"] = int(time.time())
        _save_state_unlocked(state)

    return jsonify(ok=True, id=item_id, applied=True)


# ---------------------------------------------------------------------------
# /api/agent-chat/* Multi-Agent Orchestration Feed API
# ---------------------------------------------------------------------------
@app.post("/api/agent-chat/post")
@require_auth(shared_only=False)
def agent_chat_post():
    body = request.get_json(silent=True) or {}
    sender = (body.get("sender") or "pickle").strip().lower()
    if sender not in ("pickle", "orchestrator", "muse", "instinct", "hark", "system"):
        sender = "pickle"
    message = body.get("message")
    if not isinstance(message, str) or not message.strip():
        return jsonify(ok=False, error="message_required"), 400
    message = message.strip()
    if len(message) > MAX_REPLY_LEN:
        return jsonify(ok=False, error="message_too_long", max_length=MAX_REPLY_LEN), 400

    now = int(time.time())
    post_id = f"ap_{now}_{uuid.uuid4().hex[:8]}"
    post_entry = {
        "id": post_id,
        "sender": sender,
        "message": message,
        "ref_id": (body.get("ref_id") or "").strip()[:64] or None,
        "kind": (body.get("kind") or "message").strip()[:32] or "message",
        "created_at": now,
    }

    with _STATE_LOCK:
        state = _load_state_unlocked()
        if "posts" not in state or not isinstance(state["posts"], list):
            state["posts"] = []
        state["posts"].append(post_entry)
        _save_state_unlocked(state)

    return jsonify(ok=True, id=post_id, sender=sender)


@app.get("/api/agent-chat/feed")
@require_auth(shared_only=False)
def agent_chat_feed():
    with _STATE_LOCK:
        state = _load_state_unlocked()
        sorted_items = sorted(
            state.get("items", []),
            key=lambda x: (x.get("created_at") or 0, x.get("id") or ""),
        )
        feed_items = [
            {
                "id": x.get("id"),
                "message": x.get("message"),
                "source": x.get("source", "dashboard"),
                "target": x.get("target", "muse"),
                "status": x.get("status", "pending"),
                "reply": x.get("reply"),
                "acked": bool(x.get("acked", False)),
                "created_at": x.get("created_at"),
                "replied_at": x.get("replied_at"),
                "acked_at": x.get("acked_at"),
            }
            for x in sorted_items
        ]
        sorted_posts = sorted(
            state.get("posts", []),
            key=lambda p: (p.get("created_at") or 0, p.get("id") or ""),
        )
    return jsonify(
        ok=True,
        count=len(feed_items),
        items=feed_items,
        posts=sorted_posts,
    )


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    app.run(host="0.0.0.0", port=port)

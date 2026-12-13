from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time
from typing import Optional, Tuple

from fastapi import HTTPException, Request, Response

COOKIE_NAME = "pq_session"
SESSION_TTL_SECONDS = 30 * 24 * 3600  # 30 days for convenient mobile usage


def is_auth_enabled() -> bool:
    raw = os.getenv("AUTH_ENABLED", "").strip().lower()
    if raw in {"1", "true", "yes", "on"}:
        return True
    if raw in {"0", "false", "no", "off"}:
        return False
    # Auto-enable auth whenever AUTH_PASSWORD is configured
    return bool(os.getenv("AUTH_PASSWORD", "").strip())


def get_auth_credentials() -> Tuple[str, str]:
    username = os.getenv("AUTH_USERNAME", "admin").strip() or "admin"
    password = os.getenv("AUTH_PASSWORD", "pitchquant2026").strip()
    return username, password


def _get_secret() -> bytes:
    secret = os.getenv("AUTH_SECRET", "").strip()
    if not secret:
        # Derive deterministic secret from password + salt so restarts keep cookies valid
        _, pwd = get_auth_credentials()
        secret = hashlib.sha256(f"pitchquant-salt::{pwd}".encode("utf-8")).hexdigest()
    return secret.encode("utf-8")


def create_session_token(username: str) -> str:
    payload = {
        "u": username,
        "exp": int(time.time()) + SESSION_TTL_SECONDS,
    }
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    b64 = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    sig = hmac.new(_get_secret(), b64.encode("ascii"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def verify_session_token(token: Optional[str]) -> Optional[str]:
    if not token or "." not in token:
        return None
    try:
        b64, sig = token.split(".", 1)
        expected = hmac.new(_get_secret(), b64.encode("ascii"), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected):
            return None
        padded = b64 + "=" * (-len(b64) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
        if int(data.get("exp", 0)) < int(time.time()):
            return None
        return str(data.get("u", ""))
    except Exception:
        return None


def extract_token_from_request(request: Request) -> Optional[str]:
    cookie_tok = request.cookies.get(COOKIE_NAME)
    if cookie_tok:
        return cookie_tok
    auth_hdr = request.headers.get("Authorization", "")
    if auth_hdr.lower().startswith("bearer "):
        return auth_hdr[7:].strip()
    return None


def set_session_cookie(response: Response, token: str, secure: bool = False) -> None:
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        samesite="lax",
        secure=secure,
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(key=COOKIE_NAME, path="/")


def verify_credentials(username: str, password: str) -> bool:
    exp_user, exp_pass = get_auth_credentials()
    return hmac.compare_digest(username.strip(), exp_user) and hmac.compare_digest(password, exp_pass)


def require_auth(request: Request) -> Optional[str]:
    if not is_auth_enabled():
        return None
    token = extract_token_from_request(request)
    user = verify_session_token(token)
    if not user:
        raise HTTPException(status_code=401, detail="請先登入 (Authentication required)")
    return user

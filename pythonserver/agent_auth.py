"""High-security asymmetric Ed25519 Proof-of-Possession (PoP) + ephemeral token auth for AI agents.

Security properties:
- Public-key registry only (`AGENT_PUBLIC_KEYS_JSON`); private signing keys never leave the caller/agent host.
- Short-lived scoped HMAC-signed Bearer tokens (default 300s / 5 min, max 600s) sender-constrained to `cnf.kid`.
- Every API request requires BOTH the ephemeral Bearer token AND a fresh per-request Ed25519 signature over
  (METHOD, path?query, timestamp, nonce, sha256(body), sha256(token)).
- Single-use nonces stored atomically in Redis (`SET NX EX 180`), clock skew bounded to +-60s, and instant
  per-token (`jti`) / per-key (`kid`) revocation in Redis.
- Fail-closed (`503`) if signing secret, public keys, or Redis replay protection is unavailable.
"""

import base64
from datetime import datetime, timezone
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import time

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from fastapi import HTTPException

logger = logging.getLogger(__name__)

NONCE_PATTERN = re.compile(r"^[A-Za-z0-9_-]{16,128}$")
MAX_CLOCK_SKEW_SECONDS = 60
NONCE_TTL_SECONDS = 180
DEFAULT_TOKEN_TTL_SECONDS = 300
MAX_TOKEN_TTL_SECONDS = 600
MIN_SIGNING_SECRET_BYTES = 32


def b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def b64url_decode(text: str) -> bytes:
    if not isinstance(text, str) or not text:
        raise ValueError("Empty base64url input")
    padded = text + ("=" * ((4 - len(text) % 4) % 4))
    return base64.urlsafe_b64decode(padded.encode("ascii"))


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data or b"").hexdigest()


def canonical_payload(
    method: str,
    path_with_query: str,
    timestamp: str,
    nonce: str,
    body_bytes: bytes,
    token_bytes: bytes = b"",
) -> bytes:
    token_digest = sha256_hex(token_bytes) if token_bytes else ""
    parts = [
        (method or "GET").upper(),
        path_with_query or "/",
        str(timestamp),
        str(nonce),
        sha256_hex(body_bytes or b""),
        token_digest,
    ]
    return "\n".join(parts).encode("utf-8")


def load_ed25519_public_key(raw_value: str) -> Ed25519PublicKey:
    value = (raw_value or "").strip()
    if not value:
        raise ValueError("Empty public key")
    if "BEGIN PUBLIC KEY" in value:
        loaded = serialization.load_pem_public_key(value.encode("utf-8"))
        if not isinstance(loaded, Ed25519PublicKey):
            raise ValueError("PEM public key is not Ed25519")
        return loaded
    raw_bytes = b64url_decode(value)
    if len(raw_bytes) != 32:
        raise ValueError("Raw Ed25519 public key must be 32 bytes")
    return Ed25519PublicKey.from_public_bytes(raw_bytes)


def _parse_expiry(val):
    if not val:
        return None
    text = str(val).strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    dt = datetime.fromisoformat(text)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.timestamp()


def load_key_registry(raw_json: str) -> dict:
    """Parse AGENT_PUBLIC_KEYS_JSON into {kid: {key_obj, scopes, label, expires_at, revoked}}."""
    if not (raw_json or "").strip():
        raise HTTPException(status_code=503, detail="Agent auth public keys are not configured")
    try:
        parsed = json.loads(raw_json)
    except Exception:
        raise HTTPException(status_code=503, detail="Invalid AGENT_PUBLIC_KEYS_JSON configuration")
    if not isinstance(parsed, dict) or not parsed:
        raise HTTPException(status_code=503, detail="AGENT_PUBLIC_KEYS_JSON has no active agent keys")

    registry = {}
    for kid, entry in parsed.items():
        if not isinstance(kid, str) or not kid.strip() or not isinstance(entry, dict):
            continue
        try:
            pub_obj = load_ed25519_public_key(entry.get("public_key", ""))
            expires_ts = _parse_expiry(entry.get("expires_at"))
        except Exception as exc:
            logger.warning("Skipping malformed agent public key kid=%s (%s)", kid, type(exc).__name__)
            continue
        scopes = [str(s).strip() for s in (entry.get("scopes") or []) if str(s).strip()]
        registry[kid] = {
            "kid": kid,
            "key": pub_obj,
            "scopes": scopes,
            "label": str(entry.get("label") or kid),
            "expires_at": expires_ts,
            "revoked": bool(entry.get("revoked", False)),
        }
    if not registry:
        raise HTTPException(status_code=503, detail="No valid Ed25519 public keys configured")
    return registry


def get_signing_secret(env=None) -> bytes:
    source = os.environ if env is None else env
    secret = (source.get("AGENT_TOKEN_SIGNING_SECRET") or "").strip()
    if len(secret.encode("utf-8")) < MIN_SIGNING_SECRET_BYTES:
        raise HTTPException(
            status_code=503,
            detail="AGENT_TOKEN_SIGNING_SECRET is missing or shorter than 32 bytes",
        )
    return secret.encode("utf-8")


def configured_token_ttl(env=None, requested_ttl=None) -> int:
    source = os.environ if env is None else env
    try:
        max_ttl = int(source.get("AGENT_TOKEN_TTL_SECONDS") or DEFAULT_TOKEN_TTL_SECONDS)
    except ValueError:
        max_ttl = DEFAULT_TOKEN_TTL_SECONDS
    max_ttl = max(30, min(MAX_TOKEN_TTL_SECONDS, max_ttl))
    if requested_ttl is None:
        return max_ttl
    try:
        req = int(requested_ttl)
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Invalid ttl_seconds")
    return max(30, min(max_ttl, req))


def _require_redis(redis_client):
    if redis_client is None:
        raise HTTPException(status_code=503, detail="Replay-protection store is unavailable")
    return redis_client


def check_rate_limit(redis_client, key: str, limit: int, window_seconds: int) -> None:
    client = _require_redis(redis_client)
    try:
        count = int(client.incr(key))
        if count == 1:
            client.expire(key, int(window_seconds))
    except Exception as exc:
        logger.warning("Agent rate limit backend failure (%s)", type(exc).__name__)
        raise HTTPException(status_code=503, detail="Rate-limit store unavailable")
    if count > limit:
        raise HTTPException(
            status_code=429,
            detail="Agent rate limit exceeded; retry later",
            headers={"Retry-After": str(window_seconds)},
        )


def _validate_pop_and_consume_nonce(
    *,
    kid: str,
    timestamp_raw: str,
    nonce: str,
    signature_raw: str,
    method: str,
    path_with_query: str,
    body_bytes: bytes,
    token_bytes: bytes,
    registry: dict,
    redis_client,
    now: float = None,
) -> dict:
    entry = registry.get(kid)
    if entry is None:
        raise HTTPException(status_code=401, detail="Unknown agent key id")
    if entry["revoked"]:
        raise HTTPException(status_code=401, detail="Agent key has been revoked")

    now_ts = time.time() if now is None else float(now)
    if entry["expires_at"] is not None and now_ts >= entry["expires_at"]:
        raise HTTPException(status_code=401, detail="Agent key has expired")

    if not timestamp_raw or not nonce or not signature_raw:
        raise HTTPException(status_code=401, detail="Missing PoP signature headers")

    try:
        ts_val = int(float(timestamp_raw))
    except ValueError:
        raise HTTPException(status_code=401, detail="Invalid X-Agent-Timestamp header")
    if abs(now_ts - ts_val) > MAX_CLOCK_SKEW_SECONDS:
        raise HTTPException(status_code=401, detail="Request timestamp outside allowed 60s window")

    if not NONCE_PATTERN.fullmatch(nonce):
        raise HTTPException(status_code=401, detail="Invalid X-Agent-Nonce format")

    try:
        sig_bytes = b64url_decode(signature_raw)
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid X-Agent-Signature encoding")

    msg = canonical_payload(method, path_with_query, str(timestamp_raw), nonce, body_bytes, token_bytes)
    try:
        entry["key"].verify(sig_bytes, msg)
    except InvalidSignature:
        raise HTTPException(status_code=401, detail="Invalid Ed25519 signature")

    client = _require_redis(redis_client)
    try:
        if client.get(f"agent:revoked_kid:{kid}"):
            raise HTTPException(status_code=401, detail="Agent key revoked")
        ok = client.set(f"agent:nonce:{kid}:{nonce}", "1", nx=True, ex=NONCE_TTL_SECONDS)
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Redis failure checking agent nonce (%s)", type(exc).__name__)
        raise HTTPException(status_code=503, detail="Replay-protection store unavailable")

    if not ok:
        raise HTTPException(status_code=401, detail="Nonce replay detected")

    return entry


def mint_token(kid: str, scopes: list, ttl: int, signing_secret: bytes, now: int = None) -> tuple[str, dict]:
    iat = int(time.time() if now is None else now)
    exp = iat + int(ttl)
    jti = secrets.token_hex(16)
    payload = {
        "sub": kid,
        "cnf": {"kid": kid},
        "scopes": list(scopes),
        "jti": jti,
        "iat": iat,
        "exp": exp,
    }
    payload_bytes = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    payload_b64 = b64url_encode(payload_bytes)
    mac = hmac.new(signing_secret, f"v1.{payload_b64}".encode("ascii"), hashlib.sha256).digest()
    token = f"v1.{payload_b64}.{b64url_encode(mac)}"
    return token, payload


def verify_token(token: str, signing_secret: bytes, redis_client, now: float = None) -> dict:
    parts = (token or "").split(".")
    if len(parts) != 3 or parts[0] != "v1":
        raise HTTPException(status_code=401, detail="Malformed bearer token")
    _, payload_b64, sig_b64 = parts
    expected_mac = hmac.new(signing_secret, f"v1.{payload_b64}".encode("ascii"), hashlib.sha256).digest()
    try:
        supplied_mac = b64url_decode(sig_b64)
    except Exception:
        raise HTTPException(status_code=401, detail="Malformed bearer signature")
    if not hmac.compare_digest(expected_mac, supplied_mac):
        raise HTTPException(status_code=401, detail="Invalid bearer token signature")

    try:
        payload = json.loads(b64url_decode(payload_b64).decode("utf-8"))
    except Exception:
        raise HTTPException(status_code=401, detail="Corrupt bearer token payload")

    now_ts = time.time() if now is None else float(now)
    exp = payload.get("exp")
    if not isinstance(exp, (int, float)) or now_ts >= float(exp):
        raise HTTPException(status_code=401, detail="Bearer token has expired")

    cnf = payload.get("cnf")
    kid = cnf.get("kid") if isinstance(cnf, dict) else None
    jti = payload.get("jti")
    if not kid or not jti:
        raise HTTPException(status_code=401, detail="Bearer token missing PoP key binding")

    client = _require_redis(redis_client)
    try:
        if client.get(f"agent:revoked_jti:{jti}"):
            raise HTTPException(status_code=401, detail="Bearer token has been revoked")
    except HTTPException:
        raise
    except Exception as exc:
        logger.warning("Redis failure verifying token revocation (%s)", type(exc).__name__)
        raise HTTPException(status_code=503, detail="Token revocation store unavailable")

    return payload


def revoke_token(redis_client, jti: str, exp: float, now: float = None) -> None:
    client = _require_redis(redis_client)
    now_ts = time.time() if now is None else float(now)
    ttl = max(60, int(float(exp) - now_ts) + 60)
    try:
        client.setex(f"agent:revoked_jti:{jti}", ttl, "1")
    except Exception as exc:
        logger.warning("Failed to persist token revocation (%s)", type(exc).__name__)
        raise HTTPException(status_code=503, detail="Token revocation store unavailable")


def revoke_key(redis_client, kid: str, ttl: int = 86400 * 30) -> None:
    client = _require_redis(redis_client)
    client.setex(f"agent:revoked_kid:{kid}", int(ttl), "1")


def request_path_with_query(request) -> str:
    path = request.url.path
    query = request.url.query
    return f"{path}?{query}" if query else path


def authenticate_token_exchange(
    request,
    body_bytes: bytes,
    requested_scopes=None,
    requested_ttl=None,
    *,
    redis_client,
    env=None,
    now: float = None,
) -> dict:
    """Verify signed Ed25519 challenge for POST /api/agent/token and mint a 5-min PoP token."""
    source = os.environ if env is None else env
    registry = load_key_registry(source.get("AGENT_PUBLIC_KEYS_JSON", ""))
    signing_secret = get_signing_secret(source)

    kid = (request.headers.get("X-Agent-Key-Id") or "").strip()
    ts = (request.headers.get("X-Agent-Timestamp") or "").strip()
    nonce = (request.headers.get("X-Agent-Nonce") or "").strip()
    sig = (request.headers.get("X-Agent-Signature") or "").strip()
    if not kid:
        raise HTTPException(status_code=401, detail="Missing X-Agent-Key-Id header")

    entry = _validate_pop_and_consume_nonce(
        kid=kid,
        timestamp_raw=ts,
        nonce=nonce,
        signature_raw=sig,
        method=request.method,
        path_with_query=request_path_with_query(request),
        body_bytes=body_bytes,
        token_bytes=b"",
        registry=registry,
        redis_client=redis_client,
        now=now,
    )

    allowed_scopes = entry["scopes"]
    if not allowed_scopes:
        raise HTTPException(status_code=403, detail="Agent key has no granted scopes")

    if requested_scopes is not None:
        req_scopes = [str(s).strip() for s in requested_scopes if str(s).strip()]
        if not req_scopes or any(s not in allowed_scopes for s in req_scopes):
            raise HTTPException(status_code=403, detail="Requested scope exceeds key permissions")
        granted = list(dict.fromkeys(req_scopes))
    else:
        granted = list(allowed_scopes)

    ttl = configured_token_ttl(source, requested_ttl)
    token, payload = mint_token(kid, granted, ttl, signing_secret, now=now)
    return {
        "access_token": token,
        "token_type": "DPoP-Ed25519",
        "expires_in": ttl,
        "expires_at": payload["exp"],
        "kid": kid,
        "jti": payload["jti"],
        "scopes": granted,
    }


def authenticate_agent_request(
    request,
    required_scope: str = None,
    body_bytes: bytes = b"",
    *,
    redis_client,
    env=None,
    now: float = None,
) -> dict:
    """Verify both ephemeral Bearer token AND per-request Ed25519 PoP signature bound to cnf.kid."""
    source = os.environ if env is None else env
    registry = load_key_registry(source.get("AGENT_PUBLIC_KEYS_JSON", ""))
    signing_secret = get_signing_secret(source)

    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing Bearer access token")
    token = auth_header[7:].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Empty Bearer access token")

    claims = verify_token(token, signing_secret, redis_client, now=now)
    bound_kid = claims["cnf"]["kid"]

    header_kid = (request.headers.get("X-Agent-Key-Id") or "").strip()
    if header_kid and header_kid != bound_kid:
        raise HTTPException(status_code=401, detail="X-Agent-Key-Id does not match token binding")

    ts = (request.headers.get("X-Agent-Timestamp") or "").strip()
    nonce = (request.headers.get("X-Agent-Nonce") or "").strip()
    sig = (request.headers.get("X-Agent-Signature") or "").strip()

    entry = _validate_pop_and_consume_nonce(
        kid=bound_kid,
        timestamp_raw=ts,
        nonce=nonce,
        signature_raw=sig,
        method=request.method,
        path_with_query=request_path_with_query(request),
        body_bytes=body_bytes,
        token_bytes=token.encode("utf-8"),
        registry=registry,
        redis_client=redis_client,
        now=now,
    )

    token_scopes = claims.get("scopes") or []
    if required_scope and (required_scope not in token_scopes or required_scope not in entry["scopes"]):
        raise HTTPException(status_code=403, detail=f"Missing required scope: {required_scope}")

    return {"claims": claims, "key": entry, "kid": bound_kid, "jti": claims["jti"]}

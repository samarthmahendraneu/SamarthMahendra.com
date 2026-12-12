#!/usr/bin/env python3
"""Proof-of-Possession (Ed25519 + 5-min cycling tokens) client SDK & CLI for Luma Agent APIs."""

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import secrets
import subprocess
import time
from urllib.parse import urlencode

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
import requests


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data or b"").hexdigest()


def load_private_key(*, private_key_pem: str = None, private_key_path: str = None, keychain_service: str = None, kid: str = None) -> Ed25519PrivateKey:
    pem_text = private_key_pem
    if not pem_text and private_key_path:
        pem_text = Path(private_key_path).expanduser().read_text(encoding="utf-8")
    if not pem_text and keychain_service and kid:
        out = subprocess.check_output(
            ["security", "find-generic-password", "-a", kid, "-s", keychain_service, "-w"],
            text=True,
        )
        pem_text = out.strip()
    if not pem_text:
        raise RuntimeError("No Ed25519 private key supplied (set AGENT_PRIVATE_KEY_PATH or keychain)")
    loaded = serialization.load_pem_private_key(pem_text.encode("utf-8"), password=None)
    if not isinstance(loaded, Ed25519PrivateKey):
        raise ValueError("Loaded key is not an Ed25519 private key")
    return loaded


class LumaAgentClient:
    """Signs every request with a fresh Ed25519 PoP signature and automatically cycles 5-min tokens."""

    def __init__(
        self,
        *,
        base_url: str,
        kid: str,
        private_key: Ed25519PrivateKey,
        default_scopes=None,
        request_fn=None,
        timeout: int = 20,
    ):
        self.base_url = base_url.rstrip("/")
        self.kid = kid
        self.private_key = private_key
        self.default_scopes = default_scopes
        self.timeout = timeout
        self._session = None if request_fn is not None else requests.Session()
        self._request_fn = request_fn or self._requests_transport
        self._token = None
        self._token_exp = 0.0
        self._token_scopes = set()

    def _requests_transport(self, method: str, path_with_query: str, headers: dict, body_bytes: bytes):
        resp = self._session.request(
            method,
            f"{self.base_url}{path_with_query}",
            headers=headers,
            data=body_bytes if body_bytes else None,
            timeout=self.timeout,
        )
        return resp.status_code, resp.text

    def _sign_headers(self, method: str, path_with_query: str, body_bytes: bytes, token: str = None) -> dict:
        ts = str(int(time.time()))
        nonce = secrets.token_urlsafe(24)
        token_digest = _sha256_hex(token.encode("utf-8")) if token else ""
        canonical = "\n".join([
            method.upper(),
            path_with_query,
            ts,
            nonce,
            _sha256_hex(body_bytes),
            token_digest,
        ]).encode("utf-8")
        signature = _b64url_encode(self.private_key.sign(canonical))
        headers = {
            "X-Agent-Key-Id": self.kid,
            "X-Agent-Timestamp": ts,
            "X-Agent-Nonce": nonce,
            "X-Agent-Signature": signature,
        }
        if body_bytes:
            headers["Content-Type"] = "application/json"
        if token:
            headers["Authorization"] = f"Bearer {token}"
        return headers

    def mint_token(self, scopes=None, ttl_seconds: int = None) -> dict:
        body_obj = {}
        target_scopes = scopes if scopes is not None else self.default_scopes
        if target_scopes:
            body_obj["scopes"] = list(target_scopes)
        if ttl_seconds is not None:
            body_obj["ttl_seconds"] = int(ttl_seconds)
        body_bytes = json.dumps(body_obj, separators=(",", ":")).encode("utf-8") if body_obj else b""
        path = "/api/agent/token"
        headers = self._sign_headers("POST", path, body_bytes, token=None)
        status, raw = self._request_fn("POST", path, headers, body_bytes)
        if status >= 300:
            raise RuntimeError(f"Token exchange failed (HTTP {status}): {raw}")
        data = json.loads(raw)
        self._token = data["access_token"]
        self._token_exp = float(data["expires_at"])
        self._token_scopes = set(data.get("scopes") or [])
        return data

    def _ensure_token(self, required_scope: str = None):
        now = time.time()
        needs_cycle = (
            not self._token
            or now >= (self._token_exp - 45)
            or (required_scope and required_scope not in self._token_scopes)
        )
        if needs_cycle:
            self.mint_token(self.default_scopes)

    def _call(self, method: str, path_with_query: str, body_obj=None, *, required_scope=None, extra_headers=None):
        self._ensure_token(required_scope=required_scope)
        body_bytes = json.dumps(body_obj, separators=(",", ":")).encode("utf-8") if body_obj is not None else b""
        headers = self._sign_headers(method, path_with_query, body_bytes, token=self._token)
        if extra_headers:
            headers.update(extra_headers)
        status, raw = self._request_fn(method, path_with_query, headers, body_bytes)
        if status == 401:
            # Handle server-side token expiry or clock edge with one automatic token refresh.
            self.mint_token(self.default_scopes)
            headers = self._sign_headers(method, path_with_query, body_bytes, token=self._token)
            if extra_headers:
                headers.update(extra_headers)
            status, raw = self._request_fn(method, path_with_query, headers, body_bytes)
        if status >= 300:
            raise RuntimeError(f"Agent API error (HTTP {status}): {raw}")
        return json.loads(raw)

    def list_calls(self, *, since=None, kind=None, call_sid=None, phone_number=None, limit=25, offset=0) -> dict:
        params = {"limit": limit, "offset": offset}
        if since:
            params["since"] = since
        if kind:
            params["kind"] = kind
        if call_sid:
            params["call_sid"] = call_sid
        if phone_number:
            params["phone_number"] = phone_number
        return self._call("GET", f"/api/agent/calls?{urlencode(params)}", required_scope="calls:read")

    def get_call(self, record_id: str) -> dict:
        return self._call("GET", f"/api/agent/calls/{record_id}", required_scope="calls:read")

    def trigger_call(
        self,
        *,
        numbers,
        message: str,
        name: str = "",
        purpose: str = "",
        dry_run: bool = False,
        interactive: bool = False,
        agent_name: str = "",
        persona: str = "",
        instructions: str = "",
        opening_line: str = "",
        auto_reply: bool = True,
        idempotency_key: str = None,
    ) -> dict:
        payload = {
            "numbers": numbers,
            "message": message,
            "name": name,
            "purpose": purpose,
            "dry_run": dry_run,
            "interactive": interactive,
            "auto_reply": auto_reply,
        }
        if agent_name:
            payload["agent_name"] = agent_name
        if persona:
            payload["persona"] = persona
        if instructions:
            payload["instructions"] = instructions
        if opening_line:
            payload["opening_line"] = opening_line
        extra = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        return self._call(
            "POST",
            "/api/agent/calls/trigger",
            payload,
            required_scope="calls:trigger",
            extra_headers=extra,
        )

    def get_call_status(self, call_sid: str) -> dict:
        return self._call("GET", f"/api/agent/calls/live/{call_sid}", required_scope="calls:read")

    def poll_call_messages(self, call_sid: str, *, after: int = 0, limit: int = 100) -> dict:
        params = urlencode({"after": int(after), "limit": int(limit)})
        return self._call("GET", f"/api/agent/calls/live/{call_sid}/messages?{params}", required_scope="calls:read")

    def say_in_call(self, call_sid: str, content: str, *, mode: str = "say", idempotency_key: str = None) -> dict:
        extra = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        return self._call(
            "POST",
            f"/api/agent/calls/live/{call_sid}/say",
            {"content": content, "mode": mode},
            required_scope="calls:trigger",
            extra_headers=extra,
        )

    def hangup_call(self, call_sid: str, goodbye: str = "", idempotency_key: str = None) -> dict:
        extra = {"Idempotency-Key": idempotency_key} if idempotency_key else None
        return self._call(
            "POST",
            f"/api/agent/calls/live/{call_sid}/say",
            {"content": goodbye, "mode": "hangup"},
            required_scope="calls:trigger",
            extra_headers=extra,
        )

    def job_status(self, job_id: str) -> dict:
        return self._call("GET", f"/api/agent/jobs/{job_id}", required_scope="calls:read")

    def revoke(self) -> dict:
        if not self._token:
            return {"status": "noop"}
        res = self._call("POST", "/api/agent/revoke", {})
        self._token = None
        self._token_exp = 0.0
        self._token_scopes = set()
        return res


def main():
    parser = argparse.ArgumentParser(description="Luma Agent API CLI (Ed25519 PoP + automatic 5-min token cycling)")
    parser.add_argument("--base-url", default=os.getenv("LUMA_SERVER_URL", "https://samarthmahendra-github-io.onrender.com"))
    parser.add_argument("--kid", required=True)
    parser.add_argument("--key-path", default=os.getenv("AGENT_PRIVATE_KEY_PATH", ""))
    parser.add_argument("--keychain-service", default=os.getenv("AGENT_KEYCHAIN_SERVICE", ""))

    sub = parser.add_subparsers(dest="cmd", required=True)
    p_list = sub.add_parser("list-calls")
    p_list.add_argument("--since")
    p_list.add_argument("--kind")
    p_list.add_argument("--limit", type=int, default=25)
    p_list.add_argument("--offset", type=int, default=0)

    p_get = sub.add_parser("get-call")
    p_get.add_argument("record_id")

    p_trig = sub.add_parser("trigger-call")
    p_trig.add_argument("--to", nargs="+", required=True, help="1-3 E.164 phone numbers")
    p_trig.add_argument("--message", required=True)
    p_trig.add_argument("--name", default="")
    p_trig.add_argument("--purpose", default="")
    p_trig.add_argument("--interactive", action="store_true")
    p_trig.add_argument("--agent-name", default="")
    p_trig.add_argument("--persona", default="")
    p_trig.add_argument("--instructions", default="")
    p_trig.add_argument("--opening-line", default="")
    p_trig.add_argument("--wait-for-agent", action="store_true", help="Strict relay mode: wait for agent 'say' commands")
    p_trig.add_argument("--dry-run", action="store_true")
    p_trig.add_argument("--idempotency-key", default=None)

    p_status = sub.add_parser("call-status")
    p_status.add_argument("call_sid")

    p_msgs = sub.add_parser("poll-messages")
    p_msgs.add_argument("call_sid")
    p_msgs.add_argument("--after", type=int, default=0)
    p_msgs.add_argument("--limit", type=int, default=100)

    p_say = sub.add_parser("say")
    p_say.add_argument("call_sid")
    p_say.add_argument("content")
    p_say.add_argument("--mode", choices=["say", "instruct"], default="say")
    p_say.add_argument("--idempotency-key", default=None)

    p_hangup = sub.add_parser("hangup")
    p_hangup.add_argument("call_sid")
    p_hangup.add_argument("--goodbye", default="")
    p_hangup.add_argument("--idempotency-key", default=None)

    p_job = sub.add_parser("job-status")
    p_job.add_argument("job_id")
    sub.add_parser("revoke")

    args = parser.parse_args()
    key = load_private_key(
        private_key_path=args.key_path or None,
        keychain_service=args.keychain_service or None,
        kid=args.kid,
    )
    client = LumaAgentClient(base_url=args.base_url, kid=args.kid, private_key=key)

    if args.cmd == "list-calls":
        out = client.list_calls(since=args.since, kind=args.kind, limit=args.limit, offset=args.offset)
    elif args.cmd == "get-call":
        out = client.get_call(args.record_id)
    elif args.cmd == "trigger-call":
        out = client.trigger_call(
            numbers=args.to,
            message=args.message,
            name=args.name,
            purpose=args.purpose,
            dry_run=args.dry_run,
            interactive=args.interactive,
            agent_name=args.agent_name,
            persona=args.persona,
            instructions=args.instructions,
            opening_line=args.opening_line,
            auto_reply=not args.wait_for_agent,
            idempotency_key=args.idempotency_key,
        )
    elif args.cmd == "call-status":
        out = client.get_call_status(args.call_sid)
    elif args.cmd == "poll-messages":
        out = client.poll_call_messages(args.call_sid, after=args.after, limit=args.limit)
    elif args.cmd == "say":
        out = client.say_in_call(args.call_sid, args.content, mode=args.mode, idempotency_key=args.idempotency_key)
    elif args.cmd == "hangup":
        out = client.hangup_call(args.call_sid, goodbye=args.goodbye, idempotency_key=args.idempotency_key)
    elif args.cmd == "job-status":
        out = client.job_status(args.job_id)
    else:
        out = client.revoke()
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()

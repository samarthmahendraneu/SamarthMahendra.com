"""Security, retention, and functional tests for Luma AI-agent endpoints & PoP client."""

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import secrets
import sys
import time
import unittest
import uuid

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from fastapi import FastAPI
from fastapi.testclient import TestClient

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "pythonserver"))
sys.path.insert(0, str(REPO / "scripts"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import agent_auth
import agent_client
import agent_routes
import call_records_store
from jobs import JobStore
from memory_redis import MemoryRedis


class FakeResult:
    def __init__(self, inserted_id=None, deleted_count=0):
        self.inserted_id = inserted_id
        self.deleted_count = deleted_count


class FakeCursor:
    def __init__(self, docs):
        self.docs = list(docs)

    def sort(self, field, direction):
        rev = int(direction) < 0
        self.docs.sort(key=lambda d: d.get(field) or datetime.min, reverse=rev)
        return self

    def skip(self, n):
        self.docs = self.docs[int(n):]
        return self

    def limit(self, n):
        self.docs = self.docs[:int(n)]
        return self

    def __iter__(self):
        return iter(self.docs)


class FakeCollection:
    def __init__(self):
        self.docs = []
        self.indexes = []

    def create_index(self, keys, **kwargs):
        self.indexes.append((keys, kwargs))
        return "idx"

    def insert_one(self, doc):
        copy = dict(doc)
        if "_id" not in copy:
            copy["_id"] = uuid.uuid4().hex
        self.docs.append(copy)
        return FakeResult(inserted_id=copy["_id"])

    def _matches(self, doc, query):
        for k, v in query.items():
            val = doc.get(k)
            if isinstance(v, dict):
                if "$gte" in v and not (val is not None and val >= v["$gte"]):
                    return False
                if "$lt" in v and not (val is not None and val < v["$lt"]):
                    return False
            elif val != v:
                return False
        return True

    def count_documents(self, query):
        return sum(1 for d in self.docs if self._matches(d, query))

    def find(self, query):
        return FakeCursor([dict(d) for d in self.docs if self._matches(d, query)])

    def find_one(self, query):
        for d in self.docs:
            if self._matches(d, query):
                return dict(d)
        return None

    def delete_many(self, query):
        kept = []
        deleted = 0
        for d in self.docs:
            if self._matches(d, query):
                deleted += 1
            else:
                kept.append(d)
        self.docs = kept
        return FakeResult(deleted_count=deleted)


class FakeDB:
    def __init__(self):
        self.colls = {}

    def __getitem__(self, name):
        return self.colls.setdefault(name, FakeCollection())


def make_keypair():
    priv = Ed25519PrivateKey.generate()
    pub_raw = priv.public_key().public_bytes_raw()
    return priv, agent_auth.b64url_encode(pub_raw)


def sign_request(priv, *, kid, method, path_with_query, body_bytes=b"", token="", ts=None, nonce=None):
    ts_str = str(int(time.time() if ts is None else ts))
    nonce_str = nonce or secrets.token_urlsafe(24)
    token_bytes = token.encode("utf-8") if token else b""
    msg = agent_auth.canonical_payload(method, path_with_query, ts_str, nonce_str, body_bytes, token_bytes)
    sig = agent_auth.b64url_encode(priv.sign(msg))
    headers = {
        "X-Agent-Key-Id": kid,
        "X-Agent-Timestamp": ts_str,
        "X-Agent-Nonce": nonce_str,
        "X-Agent-Signature": sig,
    }
    if body_bytes:
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


class AgentAPITests(unittest.TestCase):
    def setUp(self):
        self.redis = MemoryRedis()
        self.db = FakeDB()
        self.queued_jobs = []
        self.jobs = JobStore(self.redis, enqueue=lambda job_id: self.queued_jobs.append(job_id))
        self.placed_calls = []
        self.discord_messages = []

        self.priv_full, self.pub_full = make_keypair()
        self.priv_read, self.pub_read = make_keypair()
        self.signing_secret = "super-secret-agent-signing-key-32bytes-minimum!"

        self.env = {
            "AGENT_PUBLIC_KEYS_JSON": json.dumps({
                "agent-full": {
                    "public_key": self.pub_full,
                    "scopes": ["calls:read", "calls:trigger"],
                    "label": "OpenClaw Full",
                },
                "agent-reader": {
                    "public_key": self.pub_read,
                    "scopes": ["calls:read"],
                    "label": "Reader Only",
                },
            }),
            "AGENT_TOKEN_SIGNING_SECRET": self.signing_secret,
            "AGENT_TOKEN_TTL_SECONDS": "300",
            "AGENT_CALL_LIMIT_PER_MIN": "3",
            "AGENT_CALL_LIMIT_PER_HOUR": "10",
            "AGENT_BLOCKED_NUMBERS": "+15550009999",
        }

        def fake_place_calls(args):
            self.placed_calls.append(args)
            return {
                "status": "placed",
                "placed": [{"to": n, "sid": f"CA{i:030d}"} for i, n in enumerate(args["numbers"], 1)],
                "failed": [],
            }

        def fake_send_discord(args):
            self.discord_messages.append(args["content"])
            return {"status": "sent", "message_id": "msg_123"}

        app = FastAPI()
        app.include_router(
            agent_routes.create_router(
                redis_getter=lambda: self.redis,
                db_getter=lambda: self.db,
                jobs_getter=lambda: self.jobs,
                place_calls_fn=fake_place_calls,
                send_discord_fn=fake_send_discord,
                env_getter=lambda: self.env,
            )
        )
        self.client = TestClient(app)

    def _mint(self, priv, kid, body=None, ttl=None):
        payload = {}
        if body is not None:
            payload.update(body)
        if ttl is not None:
            payload["ttl_seconds"] = ttl
        body_bytes = json.dumps(payload).encode("utf-8") if payload else b""
        headers = sign_request(priv, kid=kid, method="POST", path_with_query="/api/agent/token", body_bytes=body_bytes)
        resp = self.client.post("/api/agent/token", content=body_bytes, headers=headers)
        return resp

    def test_fail_closed_when_secrets_missing(self):
        self.env.pop("AGENT_PUBLIC_KEYS_JSON")
        resp = self.client.post("/api/agent/token")
        self.assertEqual(resp.status_code, 503)

    def test_60_day_retention_ttl_indexes_cutoff_and_explicit_flush(self):
        store = call_records_store.CallRecordsStore(self.db)
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        recent_id = store.record(
            "intake",
            "Incoming call from Alice",
            call_sid="CA1",
            caller_name="Alice",
            phone_number="+16175550100",
            created_at=now - timedelta(days=5),
        )
        old_id = store.record(
            "intake",
            "Very old call summary",
            call_sid="CA_OLD",
            caller_name="Old",
            phone_number="+16175550101",
            created_at=now - timedelta(days=61),
        )
        # Verify 60-day TTL indexes created cleanly on call_records, audit log, and legacy tables
        rec_indexes = self.db["call_records"].indexes
        self.assertTrue(any(
            keys == [("created_at", 1)] and kw.get("expireAfterSeconds") == 5184000
            for keys, kw in rec_indexes
        ))
        self.assertTrue(any(
            keys == [("timestamp", 1)] and kw.get("expireAfterSeconds") == 5184000
            for keys, kw in self.db["calls_intake"].indexes
        ))

        tok = self._mint(self.priv_read, "agent-reader").json()["access_token"]
        headers = sign_request(
            self.priv_read, kid="agent-reader", method="GET", path_with_query="/api/agent/calls?limit=25", token=tok
        )
        res = self.client.get("/api/agent/calls?limit=25", headers=headers)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.headers.get("cache-control"), "no-store")
        data = res.json()
        self.assertEqual(data["retention_days"], 60)
        self.assertEqual(data["total"], 1)
        self.assertEqual(data["items"][0]["id"], recent_id)
        self.assertEqual(data["items"][0]["discord_summary"], "Incoming call from Alice")

        # Fetching >60-day record directly must return 404 even before flush runs
        h_old = sign_request(
            self.priv_read, kid="agent-reader", method="GET", path_with_query=f"/api/agent/calls/{old_id}", token=tok
        )
        self.assertEqual(self.client.get(f"/api/agent/calls/{old_id}", headers=h_old).status_code, 404)

        flushed = store.flush_expired(now=now)
        self.assertEqual(flushed["call_records_deleted"], 1)

    def test_pop_security_invariants_and_revocation(self):
        tok_resp = self._mint(self.priv_full, "agent-full")
        self.assertEqual(tok_resp.status_code, 200)
        tok = tok_resp.json()["access_token"]

        # 1. Stolen bearer token without Ed25519 PoP headers -> 401
        r_no_pop = self.client.get("/api/agent/calls", headers={"Authorization": f"Bearer {tok}"})
        self.assertEqual(r_no_pop.status_code, 401)

        # 2. Tampered query string with signature computed for another path -> 401
        headers_tamper = sign_request(
            self.priv_full, kid="agent-full", method="GET", path_with_query="/api/agent/calls?limit=5", token=tok
        )
        r_tamper = self.client.get("/api/agent/calls?limit=50", headers=headers_tamper)
        self.assertEqual(r_tamper.status_code, 401)

        # 3. Replay exact nonce + signature -> 401
        headers_once = sign_request(
            self.priv_full, kid="agent-full", method="GET", path_with_query="/api/agent/calls", token=tok
        )
        self.assertEqual(self.client.get("/api/agent/calls", headers=headers_once).status_code, 200)
        self.assertEqual(self.client.get("/api/agent/calls", headers=headers_once).status_code, 401)

        # 4. Expired timestamp -> 401
        headers_old_ts = sign_request(
            self.priv_full, kid="agent-full", method="GET", path_with_query="/api/agent/calls",
            token=tok, ts=int(time.time()) - 120
        )
        self.assertEqual(self.client.get("/api/agent/calls", headers=headers_old_ts).status_code, 401)

        # 5. Wrong private key signing -> 401
        headers_wrong_key = sign_request(
            self.priv_read, kid="agent-full", method="GET", path_with_query="/api/agent/calls", token=tok
        )
        self.assertEqual(self.client.get("/api/agent/calls", headers=headers_wrong_key).status_code, 401)

        # 6. Read-only key cannot request or use calls:trigger -> 403
        self.assertEqual(
            self._mint(self.priv_read, "agent-reader", body={"scopes": ["calls:trigger"]}).status_code, 403
        )
        read_tok = self._mint(self.priv_read, "agent-reader").json()["access_token"]
        trig_body = json.dumps({"numbers": ["+16175550100"], "message": "Hello"}).encode()
        h_unauth_trig = sign_request(
            self.priv_read, kid="agent-reader", method="POST",
            path_with_query="/api/agent/calls/trigger", body_bytes=trig_body, token=read_tok
        )
        self.assertEqual(
            self.client.post("/api/agent/calls/trigger", content=trig_body, headers=h_unauth_trig).status_code, 403
        )

        # 7. Token revocation immediately invalidates active Bearer token -> 401
        h_rev = sign_request(
            self.priv_full, kid="agent-full", method="POST", path_with_query="/api/agent/revoke",
            body_bytes=b"{}", token=tok
        )
        self.assertEqual(self.client.post("/api/agent/revoke", content=b"{}", headers=h_rev).status_code, 200)
        h_after_rev = sign_request(
            self.priv_full, kid="agent-full", method="GET", path_with_query="/api/agent/calls", token=tok
        )
        self.assertEqual(self.client.get("/api/agent/calls", headers=h_after_rev).status_code, 401)

    def test_trigger_calls_guardrails_idempotency_discord_audit_and_rate_limits(self):
        tok = self._mint(self.priv_full, "agent-full").json()["access_token"]

        def post_trigger(payload, idemp=None):
            b = json.dumps(payload).encode("utf-8")
            h = sign_request(
                self.priv_full, kid="agent-full", method="POST",
                path_with_query="/api/agent/calls/trigger", body_bytes=b, token=tok
            )
            if idemp:
                h["Idempotency-Key"] = idemp
            return self.client.post("/api/agent/calls/trigger", content=b, headers=h)

        # Emergency number blocked -> 403
        self.assertEqual(post_trigger({"numbers": ["+1911"], "message": "Test"}).status_code, 403)
        # Invalid E.164 -> 400
        self.assertEqual(post_trigger({"numbers": ["6175550100"], "message": "Test"}).status_code, 400)
        # Explicitly blocked number -> 403
        self.assertEqual(post_trigger({"numbers": ["+15550009999"], "message": "Test"}).status_code, 403)

        # Allowlist enforcement when set
        self.env["AGENT_ALLOWED_NUMBERS"] = "+16175550123,+16175550124"
        self.assertEqual(post_trigger({"numbers": ["+16175550999"], "message": "No"}).status_code, 403)

        # Dry run succeeds without dialing
        dry = post_trigger({"numbers": ["+16175550123"], "message": "Check in", "dry_run": True})
        self.assertEqual(dry.status_code, 200)
        self.assertEqual(dry.json()["status"], "dry_run")
        self.assertEqual(len(self.placed_calls), 0)

        # Single number call places immediately + idempotency key prevents double-dial
        r1 = post_trigger(
            {"numbers": ["+16175550123"], "name": "Alex", "message": "Ping Samarth", "purpose": "interview"},
            idemp="idemp-req-0001",
        )
        self.assertEqual(r1.status_code, 200)
        self.assertEqual(r1.json()["status"], "placed")
        self.assertEqual(len(self.placed_calls), 1)
        self.assertEqual(len(self.discord_messages), 1)
        self.assertIn("+16175550123", self.discord_messages[0])

        r1_dup = post_trigger(
            {"numbers": ["+16175550123"], "name": "Alex", "message": "Ping Samarth", "purpose": "interview"},
            idemp="idemp-req-0001",
        )
        self.assertEqual(r1_dup.status_code, 200)
        self.assertTrue(r1_dup.json()["idempotent_replay"])
        self.assertEqual(len(self.placed_calls), 1)  # Did NOT double dial!

        # 2-number batch queues Celery job and is readable via GET /api/agent/jobs/{job_id}
        r2 = post_trigger({"numbers": ["+16175550123", "+16175550124"], "message": "Batch test"})
        self.assertEqual(r2.status_code, 202)
        job_id = r2.json()["job_id"]
        self.assertEqual(self.queued_jobs, [job_id])

        h_job = sign_request(
            self.priv_full, kid="agent-full", method="GET", path_with_query=f"/api/agent/jobs/{job_id}", token=tok
        )
        r_job = self.client.get(f"/api/agent/jobs/{job_id}", headers=h_job)
        self.assertEqual(r_job.status_code, 200)
        self.assertEqual(r_job.json()["status"], "queued")

        # Per-minute trigger rate limit (3/min): 3rd succeeds, 4th -> 429
        r3 = post_trigger({"numbers": ["+16175550123"], "message": "Third call"})
        self.assertEqual(r3.status_code, 200)
        r4 = post_trigger({"numbers": ["+16175550123"], "message": "Fourth call"})
        self.assertEqual(r4.status_code, 429)

    def test_client_sdk_end_to_end_and_automatic_token_cycling(self):
        store = call_records_store.CallRecordsStore(self.db)
        store.record("screening", "Screened caller summary", call_sid="CA_SDK", phone_number="+16175550199")

        def test_transport(method, path_with_query, headers, body_bytes):
            resp = self.client.request(
                method,
                path_with_query,
                headers=headers,
                content=body_bytes if body_bytes else None,
            )
            return resp.status_code, resp.text

        sdk = agent_client.LumaAgentClient(
            base_url="https://example.invalid",
            kid="agent-full",
            private_key=self.priv_full,
            request_fn=test_transport,
        )
        calls = sdk.list_calls(limit=10)
        self.assertEqual(calls["total"], 1)
        self.assertEqual(calls["items"][0]["discord_summary"], "Screened caller summary")
        first_token = sdk._token

        # Force token near-expiry window so SDK automatically cycles to a fresh token
        sdk._token_exp = time.time() + 10
        dry = sdk.trigger_call(numbers=["+16175550123"], message="SDK ping", dry_run=True)
        self.assertEqual(dry["status"], "dry_run")
        self.assertNotEqual(sdk._token, first_token)


if __name__ == "__main__":
    unittest.main()

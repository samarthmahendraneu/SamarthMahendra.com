"""Normalized call records & Discord summary store with automatic 60-day (2-month) flush.

Kept byte-identical in twilio_server/ and pythonserver/; test_questions.py checks parity.
"""

from datetime import datetime, timedelta, timezone
import logging

try:
    from bson import ObjectId
except Exception:  # pragma: no cover - bson ships with pymongo
    ObjectId = None

logger = logging.getLogger(__name__)

RETENTION_DAYS = 60
RETENTION_SECONDS = RETENTION_DAYS * 24 * 60 * 60  # 5,184,000 seconds (~2 months)

COLLECTION_RECORDS = "call_records"
COLLECTION_AUDIT = "agent_audit_log"
LEGACY_TIMESTAMP_COLLECTIONS = (
    "calls_intake",
    "calls_screened",
    "messages_relayed",
    "messages_voice_mail",
    "messages_personal",
)


def utc_now_naive():
    """Return current UTC time as a naive datetime (matching existing pymongo docs)."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def parse_since(since):
    """Parse an ISO8601 string, timestamp int/float, or datetime into naive UTC datetime."""
    if since is None or since == "":
        return None
    if isinstance(since, (int, float)):
        return datetime.fromtimestamp(float(since), tz=timezone.utc).replace(tzinfo=None)
    if isinstance(since, datetime):
        if since.tzinfo is not None:
            return since.astimezone(timezone.utc).replace(tzinfo=None)
        return since
    if isinstance(since, str):
        text = since.strip()
        if text.endswith("Z"):
            text = text[:-1] + "+00:00"
        dt = datetime.fromisoformat(text)
        if dt.tzinfo is not None:
            dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
        return dt
    raise ValueError("Invalid 'since' timestamp")


def _json_safe(val):
    if isinstance(val, datetime):
        if val.tzinfo is not None:
            val = val.astimezone(timezone.utc).replace(tzinfo=None)
        return val.isoformat() + "Z"
    if ObjectId is not None and isinstance(val, ObjectId):
        return str(val)
    if isinstance(val, dict):
        return {str(k): _json_safe(v) for k, v in val.items()}
    if isinstance(val, (list, tuple)):
        return [_json_safe(v) for v in val]
    return val


def serialize_record(doc):
    """Serialize a Mongo call_records document into a clean JSON dict."""
    if not doc:
        return None
    out = dict(doc)
    raw_id = out.pop("_id", None)
    if raw_id is not None and "id" not in out:
        out["id"] = str(raw_id)
    return _json_safe(out)


def ensure_ttl_indexes(db):
    """Ensure 60-day MongoDB TTL indexes on call records, audit logs, and legacy call tables."""
    if db is None:
        return False
    for name in (COLLECTION_RECORDS, COLLECTION_AUDIT):
        try:
            coll = db[name]
            coll.create_index([("created_at", 1)], expireAfterSeconds=RETENTION_SECONDS, background=True)
            if name == COLLECTION_RECORDS:
                coll.create_index([("call_sid", 1)], background=True)
                coll.create_index([("kind", 1), ("created_at", -1)], background=True)
        except Exception as exc:
            logger.debug("Skipping TTL index creation on %s (%s)", name, type(exc).__name__)
    for name in LEGACY_TIMESTAMP_COLLECTIONS:
        try:
            db[name].create_index([("timestamp", 1)], expireAfterSeconds=RETENTION_SECONDS, background=True)
        except Exception as exc:
            logger.debug("Skipping legacy TTL index creation on %s (%s)", name, type(exc).__name__)
    return True


class CallRecordsStore:
    """Stores every call event + Discord summary with a hard 60-day retention boundary."""

    def __init__(self, db_or_getter):
        self._db_or_getter = db_or_getter
        self._ttl_ensured = False

    def _db(self):
        if callable(self._db_or_getter):
            return self._db_or_getter()
        return self._db_or_getter

    def _ensure_ttl_once(self, db):
        if self._ttl_ensured or db is None:
            return
        ensure_ttl_indexes(db)
        self._ttl_ensured = True

    def record(
        self,
        kind,
        discord_summary,
        *,
        call_sid="",
        direction="inbound",
        caller_name="",
        phone_number="",
        status="",
        risk_level=None,
        details=None,
        triggered_by="caller",
        created_at=None,
    ):
        db = self._db()
        if db is None:
            return None
        self._ensure_ttl_once(db)
        now = parse_since(created_at) if created_at is not None else utc_now_naive()
        expires_at = now + timedelta(days=RETENTION_DAYS)
        doc = {
            "kind": str(kind or "call"),
            "direction": str(direction or "inbound"),
            "call_sid": str(call_sid or ""),
            "caller_name": str(caller_name or ""),
            "phone_number": str(phone_number or ""),
            "status": str(status or ""),
            "risk_level": risk_level,
            "discord_summary": str(discord_summary or ""),
            "details": _json_safe(details or {}),
            "triggered_by": str(triggered_by or "caller"),
            "created_at": now,
            "expires_at": expires_at,
        }
        result = db[COLLECTION_RECORDS].insert_one(doc)
        return str(result.inserted_id)

    def list_records(
        self,
        *,
        since=None,
        kind=None,
        call_sid=None,
        phone_number=None,
        limit=25,
        offset=0,
        now=None,
    ):
        db = self._db()
        if db is None:
            raise RuntimeError("Database is not configured")
        self._ensure_ttl_once(db)

        ref_now = parse_since(now) if now is not None else utc_now_naive()
        cutoff = ref_now - timedelta(days=RETENTION_DAYS)
        parsed_since = parse_since(since) if since is not None else None
        effective_since = max(parsed_since, cutoff) if parsed_since is not None else cutoff

        query = {"created_at": {"$gte": effective_since}}
        if kind:
            query["kind"] = str(kind).strip()
        if call_sid:
            query["call_sid"] = str(call_sid).strip()
        if phone_number:
            query["phone_number"] = str(phone_number).strip()

        safe_limit = max(1, min(100, int(limit)))
        safe_offset = max(0, int(offset))

        coll = db[COLLECTION_RECORDS]
        total = coll.count_documents(query)
        cursor = coll.find(query).sort("created_at", -1).skip(safe_offset).limit(safe_limit)
        items = [serialize_record(doc) for doc in cursor]
        return {
            "items": items,
            "total": total,
            "limit": safe_limit,
            "offset": safe_offset,
            "retention_days": RETENTION_DAYS,
        }

    def get_record(self, record_id, *, now=None):
        db = self._db()
        if db is None:
            raise RuntimeError("Database is not configured")
        self._ensure_ttl_once(db)

        ref_now = parse_since(now) if now is not None else utc_now_naive()
        cutoff = ref_now - timedelta(days=RETENTION_DAYS)
        coll = db[COLLECTION_RECORDS]

        doc = None
        if ObjectId is not None:
            try:
                oid = ObjectId(str(record_id))
                doc = coll.find_one({"_id": oid, "created_at": {"$gte": cutoff}})
            except Exception:
                doc = None
        if doc is None:
            doc = coll.find_one({"_id": record_id, "created_at": {"$gte": cutoff}})
        return serialize_record(doc) if doc else None

    def flush_expired(self, now=None):
        """Explicitly purge call records & agent audit logs older than 60 days."""
        db = self._db()
        if db is None:
            raise RuntimeError("Database is not configured")
        self._ensure_ttl_once(db)
        ref_now = parse_since(now) if now is not None else utc_now_naive()
        cutoff = ref_now - timedelta(days=RETENTION_DAYS)
        rec_res = db[COLLECTION_RECORDS].delete_many({"created_at": {"$lt": cutoff}})
        aud_res = db[COLLECTION_AUDIT].delete_many({"created_at": {"$lt": cutoff}})
        return {
            "call_records_deleted": getattr(rec_res, "deleted_count", 0),
            "audit_logs_deleted": getattr(aud_res, "deleted_count", 0),
            "cutoff": cutoff.isoformat() + "Z",
            "retention_days": RETENTION_DAYS,
        }

    def log_audit(self, kid, action, status, *, ip="", jti="", detail=None, created_at=None):
        db = self._db()
        if db is None:
            return None
        self._ensure_ttl_once(db)
        now = parse_since(created_at) if created_at is not None else utc_now_naive()
        doc = {
            "kid": str(kid or ""),
            "action": str(action or ""),
            "status": str(status or ""),
            "ip": str(ip or ""),
            "jti": str(jti or ""),
            "detail": _json_safe(detail or {}),
            "created_at": now,
            "expires_at": now + timedelta(days=RETENTION_DAYS),
        }
        result = db[COLLECTION_AUDIT].insert_one(doc)
        return str(result.inserted_id)

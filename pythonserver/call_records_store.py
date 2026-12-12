"""Normalized call records, live call sessions, and per-turn transcript store (60-day TTL).

Kept byte-identical in twilio_server/ and pythonserver/; test_questions.py checks parity.
"""

from datetime import datetime, timedelta, timezone
import json
import logging

try:
    from bson import ObjectId
except Exception:  # pragma: no cover - bson ships with pymongo
    ObjectId = None

logger = logging.getLogger(__name__)

RETENTION_DAYS = 60
RETENTION_SECONDS = RETENTION_DAYS * 24 * 60 * 60  # 5,184,000 seconds (~2 months)
LIVE_REDIS_TTL_SECONDS = 24 * 60 * 60  # 24h hot cache in Redis; Mongo holds 60 days

COLLECTION_RECORDS = "call_records"
COLLECTION_SESSIONS = "call_sessions"
COLLECTION_TURNS = "call_turns"
COLLECTION_AUDIT = "agent_audit_log"
LEGACY_TIMESTAMP_COLLECTIONS = (
    "calls_intake",
    "calls_screened",
    "messages_relayed",
    "messages_voice_mail",
    "messages_personal",
)

TERMINAL_CALL_STATUSES = frozenset({"completed", "busy", "no-answer", "failed", "canceled"})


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
    """Serialize a Mongo document into a clean JSON dict."""
    if not doc:
        return None
    out = dict(doc)
    raw_id = out.pop("_id", None)
    if raw_id is not None and "id" not in out:
        out["id"] = str(raw_id)
    return _json_safe(out)


def ensure_ttl_indexes(db):
    """Ensure 60-day MongoDB TTL indexes on call records, sessions, turns, audit logs, and legacy tables."""
    if db is None:
        return False
    for name in (COLLECTION_RECORDS, COLLECTION_SESSIONS, COLLECTION_TURNS, COLLECTION_AUDIT):
        try:
            coll = db[name]
            coll.create_index([("created_at", 1)], expireAfterSeconds=RETENTION_SECONDS, background=True)
            if name == COLLECTION_RECORDS:
                coll.create_index([("call_sid", 1)], background=True)
                coll.create_index([("kind", 1), ("created_at", -1)], background=True)
            elif name == COLLECTION_SESSIONS:
                coll.create_index([("call_sid", 1)], background=True)
            elif name == COLLECTION_TURNS:
                coll.create_index([("call_sid", 1), ("seq", 1)], background=True)
        except Exception as exc:
            logger.debug("Skipping TTL index creation on %s (%s)", name, type(exc).__name__)
    for name in LEGACY_TIMESTAMP_COLLECTIONS:
        try:
            db[name].create_index([("timestamp", 1)], expireAfterSeconds=RETENTION_SECONDS, background=True)
        except Exception as exc:
            logger.debug("Skipping legacy TTL index creation on %s (%s)", name, type(exc).__name__)
    return True


def _decode_redis(raw):
    if raw is None:
        return None
    if isinstance(raw, bytes):
        return raw.decode("utf-8")
    return str(raw)


def _normalize_call_status(status):
    s = str(status or "").strip().lower()
    if s == "answered":
        return "in-progress"
    return s or "initiated"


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
        """Explicitly purge call records, sessions, turns, and audit logs older than 60 days."""
        db = self._db()
        if db is None:
            raise RuntimeError("Database is not configured")
        self._ensure_ttl_once(db)
        ref_now = parse_since(now) if now is not None else utc_now_naive()
        cutoff = ref_now - timedelta(days=RETENTION_DAYS)
        rec_res = db[COLLECTION_RECORDS].delete_many({"created_at": {"$lt": cutoff}})
        sess_res = db[COLLECTION_SESSIONS].delete_many({"created_at": {"$lt": cutoff}})
        turn_res = db[COLLECTION_TURNS].delete_many({"created_at": {"$lt": cutoff}})
        aud_res = db[COLLECTION_AUDIT].delete_many({"created_at": {"$lt": cutoff}})
        return {
            "call_records_deleted": getattr(rec_res, "deleted_count", 0),
            "call_sessions_deleted": getattr(sess_res, "deleted_count", 0),
            "call_turns_deleted": getattr(turn_res, "deleted_count", 0),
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


class LiveCallStore:
    """Real-time call status & every-turn durable transcript store (Redis + 60-day MongoDB)."""

    def __init__(self, redis_or_getter, db_or_getter):
        self._redis_or_getter = redis_or_getter
        self._db_or_getter = db_or_getter
        self._ttl_ensured = False

    def _redis(self):
        return self._redis_or_getter() if callable(self._redis_or_getter) else self._redis_or_getter

    def _db(self):
        return self._db_or_getter() if callable(self._db_or_getter) else self._db_or_getter

    def _ensure_ttl_once(self, db):
        if self._ttl_ensured or db is None:
            return
        ensure_ttl_indexes(db)
        self._ttl_ensured = True

    @staticmethod
    def _state_key(call_sid):
        return f"call:state:{call_sid}"

    @staticmethod
    def _seq_key(call_sid):
        return f"call:seq:{call_sid}"

    @staticmethod
    def _turns_key(call_sid):
        return f"call:turns:{call_sid}"

    def _write_redis_state(self, call_sid, state_dict):
        r = self._redis()
        if r is None or not call_sid:
            return
        try:
            r.setex(self._state_key(call_sid), LIVE_REDIS_TTL_SECONDS, json.dumps(_json_safe(state_dict)))
        except Exception as exc:
            logger.debug("Redis call state write skipped (%s)", type(exc).__name__)

    def _upsert_mongo_session(self, call_sid, set_fields, created_at_default=None):
        db = self._db()
        if db is None or not call_sid:
            return
        self._ensure_ttl_once(db)
        try:
            now = created_at_default or utc_now_naive()
            expires_at = now + timedelta(days=RETENTION_DAYS)
            clean_set = dict(set_fields)
            clean_set.pop("_id", None)
            clean_set.pop("id", None)
            db[COLLECTION_SESSIONS].update_one(
                {"call_sid": call_sid},
                {
                    "$set": clean_set,
                    "$setOnInsert": {
                        "created_at": now,
                        "expires_at": expires_at,
                    },
                },
                upsert=True,
            )
        except Exception as exc:
            logger.warning("Mongo call session upsert failed call=%s (%s: %s)", call_sid, type(exc).__name__, exc)

    def start_session(
        self,
        call_sid,
        *,
        direction="outbound",
        phone_number="",
        callee_name="",
        agent_name="",
        interactive=False,
        auto_reply=True,
        goal="",
        triggered_by="agent",
        status="initiated",
        details=None,
        created_at=None,
    ):
        if not call_sid:
            return None
        now = parse_since(created_at) if created_at is not None else utc_now_naive()
        norm_status = _normalize_call_status(status)
        ended = norm_status in TERMINAL_CALL_STATUSES
        doc = {
            "call_sid": str(call_sid),
            "direction": str(direction or "outbound"),
            "phone_number": str(phone_number or ""),
            "callee_name": str(callee_name or ""),
            "agent_name": str(agent_name or ""),
            "interactive": bool(interactive),
            "auto_reply": bool(auto_reply),
            "goal": str(goal or ""),
            "triggered_by": str(triggered_by or "agent"),
            "status": norm_status,
            "is_live": norm_status == "in-progress",
            "ended": ended,
            "end_reason": norm_status if ended else "",
            "started_at": now,
            "answered_at": now if norm_status == "in-progress" else None,
            "ended_at": now if ended else None,
            "duration_seconds": None,
            "turn_count": 0,
            "latest_seq": 0,
            "last_turn_at": None,
            "last_message_preview": "",
            "summary": "",
            "details": _json_safe(details or {}),
            "updated_at": now,
            "created_at": now,
            "expires_at": now + timedelta(days=RETENTION_DAYS),
            "retention_days": RETENTION_DAYS,
        }
        self._write_redis_state(call_sid, doc)
        self._upsert_mongo_session(call_sid, doc, created_at_default=now)
        return _json_safe(doc)

    def _load_raw_state(self, call_sid, now=None):
        if not call_sid:
            return None
        ref_now = parse_since(now) if now is not None else utc_now_naive()
        cutoff = ref_now - timedelta(days=RETENTION_DAYS)

        r = self._redis()
        if r is not None:
            try:
                raw = _decode_redis(r.get(self._state_key(call_sid)))
                if raw:
                    data = json.loads(raw)
                    created = parse_since(data.get("created_at"))
                    if created is None or created >= cutoff:
                        return data
                    return None
            except Exception as exc:
                logger.debug("Redis call state read failed (%s)", type(exc).__name__)

        db = self._db()
        if db is not None:
            self._ensure_ttl_once(db)
            doc = db[COLLECTION_SESSIONS].find_one({"call_sid": str(call_sid), "created_at": {"$gte": cutoff}})
            if doc:
                return serialize_record(doc)
        return None

    def update_status(
        self,
        call_sid,
        status,
        *,
        is_live=None,
        ended=None,
        end_reason=None,
        duration_seconds=None,
        answered_at=None,
        ended_at=None,
        summary=None,
        extra=None,
    ):
        if not call_sid:
            return None
        now = utc_now_naive()
        existing = self._load_raw_state(call_sid) or {
            "call_sid": str(call_sid),
            "direction": "outbound",
            "phone_number": "",
            "callee_name": "",
            "agent_name": "",
            "interactive": False,
            "auto_reply": True,
            "goal": "",
            "triggered_by": "system",
            "status": "initiated",
            "is_live": False,
            "ended": False,
            "end_reason": "",
            "started_at": now,
            "answered_at": None,
            "ended_at": None,
            "duration_seconds": None,
            "turn_count": 0,
            "latest_seq": 0,
            "last_turn_at": None,
            "last_message_preview": "",
            "summary": "",
            "details": {},
            "created_at": now,
            "expires_at": now + timedelta(days=RETENTION_DAYS),
            "retention_days": RETENTION_DAYS,
        }

        cur_status = str(existing.get("status") or "").lower()
        new_status = _normalize_call_status(status)

        # Never un-end a call that has already reached a terminal state.
        if existing.get("ended") or cur_status in TERMINAL_CALL_STATUSES:
            if new_status not in TERMINAL_CALL_STATUSES:
                new_status = cur_status or "completed"

        terminal = bool(ended) if ended is not None else (new_status in TERMINAL_CALL_STATUSES)
        if new_status in TERMINAL_CALL_STATUSES:
            terminal = True

        existing["status"] = new_status
        existing["ended"] = terminal
        if terminal:
            existing["is_live"] = False
            if not existing.get("ended_at"):
                existing["ended_at"] = parse_since(ended_at) if ended_at is not None else now
            if end_reason is not None and (not existing.get("end_reason") or existing.get("end_reason") == "unknown"):
                existing["end_reason"] = str(end_reason)
            elif not existing.get("end_reason"):
                existing["end_reason"] = new_status
        else:
            if is_live is not None:
                existing["is_live"] = bool(is_live)
            elif new_status == "in-progress":
                existing["is_live"] = True

        if new_status == "in-progress" and not existing.get("answered_at"):
            existing["answered_at"] = parse_since(answered_at) if answered_at is not None else now
        elif answered_at is not None and not existing.get("answered_at"):
            existing["answered_at"] = parse_since(answered_at)

        if duration_seconds is not None:
            try:
                existing["duration_seconds"] = round(float(duration_seconds), 1)
            except (TypeError, ValueError):
                pass
        if summary:
            existing["summary"] = str(summary)
        if isinstance(extra, dict):
            details = dict(existing.get("details") or {})
            details.update(_json_safe(extra))
            existing["details"] = details

        existing["updated_at"] = now
        existing["retention_days"] = RETENTION_DAYS

        mongo_fields = dict(existing)
        for dt_key in ("started_at", "answered_at", "ended_at", "last_turn_at", "updated_at", "created_at", "expires_at"):
            val = mongo_fields.get(dt_key)
            if isinstance(val, str):
                try:
                    mongo_fields[dt_key] = parse_since(val)
                except ValueError:
                    pass

        self._write_redis_state(call_sid, existing)
        self._upsert_mongo_session(call_sid, mongo_fields, created_at_default=now)
        return _json_safe(existing)

    def _next_seq(self, call_sid):
        r = self._redis()
        if r is not None:
            try:
                seq = int(r.incr(self._seq_key(call_sid)))
                r.expire(self._seq_key(call_sid), LIVE_REDIS_TTL_SECONDS)
                return seq
            except Exception as exc:
                logger.debug("Redis seq incr failed (%s)", type(exc).__name__)
        db = self._db()
        if db is not None:
            try:
                return int(db[COLLECTION_TURNS].count_documents({"call_sid": str(call_sid)})) + 1
            except Exception:
                pass
        return 1

    def append_turn(self, call_sid, role, text, *, source="live", metadata=None, created_at=None):
        """Immediately persist a single conversational turn to Redis AND MongoDB."""
        clean_text = str(text or "").strip()
        if not call_sid or not clean_text:
            return None
        now = parse_since(created_at) if created_at is not None else utc_now_naive()
        seq = self._next_seq(call_sid)
        doc = {
            "call_sid": str(call_sid),
            "seq": seq,
            "role": str(role or "caller"),
            "text": clean_text,
            "source": str(source or "live"),
            "metadata": _json_safe(metadata or {}),
            "created_at": now,
            "expires_at": now + timedelta(days=RETENTION_DAYS),
        }

        db = self._db()
        if db is not None:
            self._ensure_ttl_once(db)
            try:
                res = db[COLLECTION_TURNS].insert_one(dict(doc))
                doc["id"] = str(getattr(res, "inserted_id", "") or "")
            except Exception as exc:
                logger.warning("Mongo turn insert failed call=%s seq=%d (%s: %s)", call_sid, seq, type(exc).__name__, exc)

        serialized = _json_safe(doc)

        r = self._redis()
        if r is not None:
            try:
                tkey = self._turns_key(call_sid)
                r.rpush(tkey, json.dumps(serialized))
                r.expire(tkey, LIVE_REDIS_TTL_SECONDS)
            except Exception as exc:
                logger.debug("Redis turn push skipped (%s)", type(exc).__name__)

        existing = self._load_raw_state(call_sid)
        preview = f"{doc['role']}: {clean_text}"
        if len(preview) > 160:
            preview = preview[:159].rstrip() + "…"
        if existing is None:
            existing = self.start_session(call_sid, status="in-progress", created_at=now)
        existing["turn_count"] = max(int(existing.get("turn_count") or 0) + 1, seq)
        existing["latest_seq"] = max(int(existing.get("latest_seq") or 0), seq)
        existing["last_turn_at"] = now
        existing["last_message_preview"] = preview
        existing["updated_at"] = now
        self._write_redis_state(call_sid, existing)

        mongo_patch = {
            "turn_count": existing["turn_count"],
            "latest_seq": existing["latest_seq"],
            "last_turn_at": now,
            "last_message_preview": preview,
            "updated_at": now,
        }
        self._upsert_mongo_session(call_sid, mongo_patch, created_at_default=now)
        return serialized

    def get_state(self, call_sid, *, events_stream=None, now=None):
        state = self._load_raw_state(call_sid, now=now)
        if state is None:
            return None
        out = _json_safe(state)
        out["retention_days"] = RETENTION_DAYS
        if events_stream is not None and not out.get("ended"):
            try:
                live = bool(events_stream.is_live(f"call:{call_sid}"))
            except Exception:
                live = False
            if live:
                out["is_live"] = True
                if out.get("status") in ("initiated", "ringing"):
                    out["status"] = "in-progress"
        return out

    def list_turns(self, call_sid, *, after=0, limit=100, now=None):
        if not call_sid:
            return {"messages": [], "next_cursor": 0, "has_more": False, "retention_days": RETENTION_DAYS}
        after_seq = max(0, int(after or 0))
        safe_limit = max(1, min(200, int(limit or 100)))
        ref_now = parse_since(now) if now is not None else utc_now_naive()
        cutoff = ref_now - timedelta(days=RETENTION_DAYS)

        items = None
        r = self._redis()
        if r is not None:
            try:
                raw_list = r.lrange(self._turns_key(call_sid), 0, -1)
                if raw_list:
                    parsed = [json.loads(_decode_redis(item)) for item in raw_list]
                    filtered = []
                    for item in parsed:
                        created = parse_since(item.get("created_at"))
                        if created is not None and created < cutoff:
                            continue
                        if int(item.get("seq") or 0) > after_seq:
                            filtered.append(item)
                    filtered.sort(key=lambda t: int(t.get("seq") or 0))
                    has_more = len(filtered) > safe_limit
                    items = filtered[:safe_limit]
                    next_cursor = int(items[-1]["seq"]) if items else after_seq
                    return {
                        "messages": items,
                        "next_cursor": next_cursor,
                        "has_more": has_more,
                        "retention_days": RETENTION_DAYS,
                    }
            except Exception as exc:
                logger.debug("Redis turn list skipped (%s)", type(exc).__name__)

        db = self._db()
        if db is not None:
            self._ensure_ttl_once(db)
            query = {
                "call_sid": str(call_sid),
                "seq": {"$gt": after_seq},
                "created_at": {"$gte": cutoff},
            }
            cursor = db[COLLECTION_TURNS].find(query).sort("seq", 1).limit(safe_limit + 1)
            docs = [serialize_record(doc) for doc in cursor]
            has_more = len(docs) > safe_limit
            page = docs[:safe_limit]
            next_cursor = int(page[-1]["seq"]) if page else after_seq
            return {
                "messages": page,
                "next_cursor": next_cursor,
                "has_more": has_more,
                "retention_days": RETENTION_DAYS,
            }

        return {
            "messages": [],
            "next_cursor": after_seq,
            "has_more": False,
            "retention_days": RETENTION_DAYS,
        }

    def format_transcript_summary(self, call_sid, *, max_chars=1600):
        turns = self.list_turns(call_sid, after=0, limit=200).get("messages") or []
        conversational = [t for t in turns if t.get("role") != "system" and t.get("source") != "lifecycle"]
        selected = conversational or turns
        if not selected:
            return ""
        lines = []
        total = 0
        for turn in selected:
            line = f"{turn.get('role', 'caller')}: {turn.get('text', '')}"
            if total + len(line) + 1 > max_chars:
                remaining = max_chars - total - 1
                if remaining > 12:
                    lines.append(line[:remaining - 1].rstrip() + "…")
                break
            lines.append(line)
            total += len(line) + 1
        return "\n".join(lines)

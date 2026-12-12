"""FastAPI routes for high-security AI-agent call summaries (60-day retention) & outbound calls."""

import asyncio
import json
import logging
import os
import re
from typing import Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

import agent_auth
import call_records_store

logger = logging.getLogger(__name__)

E164_PATTERN = re.compile(r"^\+[1-9]\d{6,14}$")
IDEMPOTENCY_PATTERN = re.compile(r"^[A-Za-z0-9_.:-]{8,128}$")
EMERGENCY_DIGITS = {"911", "112", "999", "000", "110", "119", "1911", "100", "101", "102"}


def _no_store(payload, status_code: int = 200) -> JSONResponse:
    return JSONResponse(
        content=payload,
        status_code=status_code,
        headers={"Cache-Control": "no-store", "Pragma": "no-cache"},
    )


def _client_ip(request: Request) -> str:
    return request.headers.get("cf-connecting-ip") or (request.client.host if request.client else "")


def _parse_phone_set(raw: str) -> set:
    return {p.strip() for p in (raw or "").split(",") if p.strip()}


def _is_emergency_number(number: str) -> bool:
    digits = re.sub(r"\D", "", number or "")
    if digits in EMERGENCY_DIGITS:
        return True
    if digits.startswith("1") and digits[1:] in EMERGENCY_DIGITS:
        return True
    return False


def _validate_target_numbers(body: dict, env) -> list:
    if "numbers" in body and body["numbers"] is not None:
        raw_numbers = body["numbers"]
        if isinstance(raw_numbers, str):
            raw_numbers = [raw_numbers]
        if not isinstance(raw_numbers, list):
            raise HTTPException(status_code=400, detail="'numbers' must be a list of E.164 phone numbers")
    elif body.get("phone_number"):
        raw_numbers = [body["phone_number"]]
    else:
        raise HTTPException(status_code=400, detail="Provide 'numbers' (1-3 E.164 numbers) or 'phone_number'")

    cleaned = [str(n).strip() for n in raw_numbers if str(n).strip()]
    if not cleaned or len(cleaned) > 3:
        raise HTTPException(status_code=400, detail="Between 1 and 3 destination numbers are allowed per request")

    allowed = _parse_phone_set(env.get("AGENT_ALLOWED_NUMBERS", ""))
    blocked = _parse_phone_set(env.get("AGENT_BLOCKED_NUMBERS", ""))

    validated = []
    for num in cleaned:
        if _is_emergency_number(num):
            raise HTTPException(status_code=403, detail="Emergency numbers cannot be dialed via agent API")
        if not E164_PATTERN.fullmatch(num):
            raise HTTPException(status_code=400, detail=f"Invalid E.164 phone number: {num}")
        if num in blocked:
            raise HTTPException(status_code=403, detail=f"Destination number is blocked: {num}")
        if allowed and num not in allowed:
            raise HTTPException(status_code=403, detail=f"Destination number is outside AGENT_ALLOWED_NUMBERS: {num}")
        validated.append(num)
    return validated


def create_router(
    *,
    redis_getter,
    db_getter,
    jobs_getter,
    place_calls_fn,
    send_discord_fn,
    env_getter=lambda: os.environ,
) -> APIRouter:
    router = APIRouter(prefix="/api/agent", tags=["agent"])
    records_store = call_records_store.CallRecordsStore(db_getter)

    def _audit(kid: str, action: str, status: str, ip: str, jti: str = "", detail=None):
        try:
            records_store.log_audit(kid, action, status, ip=ip, jti=jti, detail=detail)
        except Exception as exc:
            logger.debug("Agent audit log skipped (%s)", type(exc).__name__)

    @router.post("/token")
    async def agent_mint_token(request: Request):
        body_bytes = await request.body()
        env = env_getter()
        redis_client = redis_getter()
        ip = _client_ip(request)
        kid_hint = (request.headers.get("X-Agent-Key-Id") or ip or "anon").strip()
        agent_auth.check_rate_limit(redis_client, f"agent:rl:token:{kid_hint}", 20, 60)

        requested_scopes = None
        requested_ttl = None
        if body_bytes.strip():
            try:
                body = json.loads(body_bytes.decode("utf-8"))
            except Exception:
                raise HTTPException(status_code=400, detail="Invalid JSON body")
            if not isinstance(body, dict):
                raise HTTPException(status_code=400, detail="Expected JSON object")
            requested_scopes = body.get("scopes")
            requested_ttl = body.get("ttl_seconds")

        token_info = agent_auth.authenticate_token_exchange(
            request,
            body_bytes,
            requested_scopes=requested_scopes,
            requested_ttl=requested_ttl,
            redis_client=redis_client,
            env=env,
        )
        _audit(
            token_info["kid"],
            "token.mint",
            "ok",
            ip,
            jti=token_info["jti"],
            detail={"scopes": token_info["scopes"], "ttl": token_info["expires_in"]},
        )
        return _no_store(token_info)

    @router.post("/revoke")
    async def agent_revoke_token(request: Request):
        body_bytes = await request.body()
        env = env_getter()
        redis_client = redis_getter()
        ip = _client_ip(request)
        ctx = agent_auth.authenticate_agent_request(
            request,
            required_scope=None,
            body_bytes=body_bytes,
            redis_client=redis_client,
            env=env,
        )
        claims = ctx["claims"]
        agent_auth.revoke_token(redis_client, claims["jti"], claims["exp"])
        _audit(ctx["kid"], "token.revoke", "ok", ip, jti=claims["jti"])
        return _no_store({"status": "revoked", "jti": claims["jti"]})

    @router.get("/calls")
    async def agent_list_calls(
        request: Request,
        since: Optional[str] = None,
        kind: Optional[str] = None,
        call_sid: Optional[str] = None,
        phone_number: Optional[str] = None,
        limit: int = 25,
        offset: int = 0,
    ):
        env = env_getter()
        redis_client = redis_getter()
        ip = _client_ip(request)
        ctx = agent_auth.authenticate_agent_request(
            request,
            required_scope="calls:read",
            body_bytes=b"",
            redis_client=redis_client,
            env=env,
        )
        agent_auth.check_rate_limit(redis_client, f"agent:rl:read:{ctx['kid']}", 30, 60)

        if limit < 1 or limit > 100:
            raise HTTPException(status_code=400, detail="'limit' must be between 1 and 100")
        if offset < 0:
            raise HTTPException(status_code=400, detail="'offset' must be >= 0")

        try:
            payload = await asyncio.to_thread(
                records_store.list_records,
                since=since,
                kind=kind,
                call_sid=call_sid,
                phone_number=phone_number,
                limit=limit,
                offset=offset,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception as exc:
            logger.warning("Failed listing call records (%s)", type(exc).__name__)
            raise HTTPException(status_code=503, detail="Call records store unavailable")

        _audit(
            ctx["kid"],
            "calls.list",
            "ok",
            ip,
            jti=ctx["jti"],
            detail={"count": len(payload.get("items") or []), "kind": kind},
        )
        return _no_store(payload)

    @router.get("/calls/{record_id}")
    async def agent_get_call(request: Request, record_id: str):
        env = env_getter()
        redis_client = redis_getter()
        ip = _client_ip(request)
        ctx = agent_auth.authenticate_agent_request(
            request,
            required_scope="calls:read",
            body_bytes=b"",
            redis_client=redis_client,
            env=env,
        )
        agent_auth.check_rate_limit(redis_client, f"agent:rl:read:{ctx['kid']}", 30, 60)

        try:
            record = await asyncio.to_thread(records_store.get_record, record_id)
        except Exception as exc:
            logger.warning("Failed fetching call record %s (%s)", record_id, type(exc).__name__)
            raise HTTPException(status_code=503, detail="Call records store unavailable")

        if record is None:
            raise HTTPException(status_code=404, detail="Call record not found or expired past 60-day window")

        _audit(ctx["kid"], "calls.get", "ok", ip, jti=ctx["jti"], detail={"record_id": record_id})
        return _no_store(record)

    @router.post("/calls/trigger")
    async def agent_trigger_calls(request: Request):
        body_bytes = await request.body()
        env = env_getter()
        redis_client = redis_getter()
        ip = _client_ip(request)

        ctx = agent_auth.authenticate_agent_request(
            request,
            required_scope="calls:trigger",
            body_bytes=body_bytes,
            redis_client=redis_client,
            env=env,
        )
        kid = ctx["kid"]

        try:
            body = json.loads(body_bytes.decode("utf-8"))
        except Exception:
            raise HTTPException(status_code=400, detail="Expected valid JSON body")
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="Expected JSON object body")

        validated_numbers = _validate_target_numbers(body, env)
        name = str(body.get("name") or "").strip()
        if len(name) > 120:
            raise HTTPException(status_code=400, detail="'name' must be <= 120 characters")
        message = str(body.get("message") or "").strip()
        if not message or len(message) > 1000:
            raise HTTPException(status_code=400, detail="'message' is required (1..1000 characters)")
        purpose = str(body.get("purpose") or "").strip()
        if len(purpose) > 300:
            raise HTTPException(status_code=400, detail="'purpose' must be <= 300 characters")
        dry_run = bool(body.get("dry_run", False))

        idemp_key = (request.headers.get("Idempotency-Key") or "").strip()
        if idemp_key:
            if not IDEMPOTENCY_PATTERN.fullmatch(idemp_key):
                raise HTTPException(status_code=400, detail="Invalid Idempotency-Key header format")
            cached_raw = redis_client.get(f"agent:idemp:{kid}:{idemp_key}")
            if cached_raw:
                try:
                    cached_obj = json.loads(cached_raw)
                    cached_obj["idempotent_replay"] = True
                    return _no_store(cached_obj, status_code=int(cached_obj.get("_http_status", 200)))
                except Exception:
                    pass

        if dry_run:
            _audit(kid, "calls.trigger.dry_run", "ok", ip, jti=ctx["jti"],
                   detail={"count": len(validated_numbers)})
            return _no_store({
                "status": "dry_run",
                "validated_numbers": validated_numbers,
                "would_place": len(validated_numbers),
                "kid": kid,
            })

        per_min = max(1, int(env.get("AGENT_CALL_LIMIT_PER_MIN") or 3))
        per_hour = max(1, int(env.get("AGENT_CALL_LIMIT_PER_HOUR") or 10))
        agent_auth.check_rate_limit(redis_client, f"agent:rl:trig_m:{kid}", per_min, 60)
        agent_auth.check_rate_limit(redis_client, f"agent:rl:trig_h:{kid}", per_hour, 3600)

        call_args = {"numbers": validated_numbers, "name": name, "message": message}
        if len(validated_numbers) == 1:
            try:
                outcome = await asyncio.to_thread(place_calls_fn, call_args)
            except Exception as exc:
                _audit(kid, "calls.trigger", "failed", ip, jti=ctx["jti"],
                       detail={"error": str(exc)[:200]})
                raise HTTPException(status_code=502, detail=str(exc))

            placed = outcome.get("placed") or []
            failed = outcome.get("failed") or []
            call_sid = placed[0].get("sid", "") if placed else ""
            audit_summary = (
                f"[AGENT CALL · {ctx['key']['label']}] Dialed {', '.join(validated_numbers)}"
                + (f" for {name}" if name else "")
                + (f" ({purpose})" if purpose else "")
                + f": {message[:280]}"
            )
            record_id = None
            try:
                record_id = await asyncio.to_thread(
                    records_store.record,
                    "outbound_trigger",
                    audit_summary,
                    call_sid=call_sid,
                    direction="outbound",
                    caller_name=name,
                    phone_number=validated_numbers[0],
                    status=outcome.get("status", "placed"),
                    details={
                        "kid": kid,
                        "purpose": purpose,
                        "message": message,
                        "placed": placed,
                        "failed": failed,
                    },
                    triggered_by=f"agent:{kid}",
                )
            except Exception as exc:
                logger.warning("Failed saving agent outbound record (%s)", type(exc).__name__)

            try:
                await asyncio.to_thread(send_discord_fn, {"content": audit_summary})
            except Exception as exc:
                logger.warning("Discord audit post failed for agent call (%s)", type(exc).__name__)

            response_body = {
                "status": "placed",
                "placed": placed,
                "failed": failed,
                "record_id": record_id,
                "kid": kid,
            }
            status_code = 200
        else:
            jobs = jobs_getter()
            if jobs is None:
                raise HTTPException(status_code=503, detail="Job queue unavailable")
            job_id = await asyncio.to_thread(
                jobs.start,
                "calls.place",
                call_args,
                announce="never",
                label=f"agent {kid} calls ({len(validated_numbers)})",
            )
            audit_summary = (
                f"[AGENT CALL BATCH · {ctx['key']['label']}] Queued {len(validated_numbers)} calls "
                f"({', '.join(validated_numbers)})"
                + (f" ({purpose})" if purpose else "")
                + f": {message[:240]}"
            )
            record_id = None
            try:
                record_id = await asyncio.to_thread(
                    records_store.record,
                    "outbound_trigger",
                    audit_summary,
                    direction="outbound",
                    caller_name=name,
                    phone_number=",".join(validated_numbers),
                    status="queued",
                    details={"kid": kid, "purpose": purpose, "message": message, "job_id": job_id},
                    triggered_by=f"agent:{kid}",
                )
            except Exception as exc:
                logger.warning("Failed saving batch agent outbound record (%s)", type(exc).__name__)

            try:
                await asyncio.to_thread(send_discord_fn, {"content": audit_summary})
            except Exception as exc:
                logger.warning("Discord audit post failed for batch agent call (%s)", type(exc).__name__)

            response_body = {
                "status": "queued",
                "job_id": job_id,
                "numbers": validated_numbers,
                "record_id": record_id,
                "kid": kid,
            }
            status_code = 202

        if idemp_key:
            try:
                cached_save = dict(response_body, _http_status=status_code)
                redis_client.setex(f"agent:idemp:{kid}:{idemp_key}", 3600, json.dumps(cached_save))
            except Exception:
                pass

        _audit(
            kid,
            "calls.trigger",
            response_body["status"],
            ip,
            jti=ctx["jti"],
            detail={"count": len(validated_numbers), "record_id": response_body.get("record_id")},
        )
        return _no_store(response_body, status_code=status_code)

    @router.get("/jobs/{job_id}")
    async def agent_job_status(request: Request, job_id: str):
        env = env_getter()
        redis_client = redis_getter()
        ip = _client_ip(request)
        ctx = agent_auth.authenticate_agent_request(
            request,
            required_scope="calls:read",
            body_bytes=b"",
            redis_client=redis_client,
            env=env,
        )
        agent_auth.check_rate_limit(redis_client, f"agent:rl:read:{ctx['kid']}", 30, 60)

        jobs = jobs_getter()
        if jobs is None:
            raise HTTPException(status_code=503, detail="Job queue unavailable")
        try:
            record = await asyncio.to_thread(jobs.get, job_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        if record is None:
            raise HTTPException(status_code=404, detail="Job not found or expired")

        described = jobs.describe(record)
        described["id"] = record["id"]
        _audit(ctx["kid"], "jobs.get", "ok", ip, jti=ctx["jti"], detail={"job_id": job_id})
        return _no_store(described)

    return router

"""Twilio phone assistant using GPT-Live 1 with Responses delegation."""

import asyncio
import hmac
import json
import logging
import os
import re
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime
from urllib.parse import parse_qs, urlencode

import websockets
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Request, WebSocket
from fastapi.responses import HTMLResponse, JSONResponse, Response
from fastapi.websockets import WebSocketDisconnect
from twilio.request_validator import RequestValidator
from twilio.rest import Client
from twilio.twiml.voice_response import Connect, VoiceResponse

load_dotenv()

import call_screening
import call_records_store
from call_intake import IntakeDrafts
import mongo_tool
import worker_client
from call_events import finish_call, watch_call
from callbacks import MISSED_STATUSES, CallbackStore
from events import EventStream, channel_id, valid_channel
from jobs import JobStore
import timezones
from live_bridge import LiveBridge
from question_store import QuestionStore
import redis_pool
from live_config import AGENT_TOOLS, LIVE_URL, TOOLS, VOICEMAIL_TOOLS, LiveSettings, greeting, session_config

# Render runs `uvicorn main:app`, which sets up only uvicorn's own loggers: without
# this, every logger.info here and in the bridge was dropped, and warnings printed
# bare. A handler someone else already installed is left alone.
logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO").upper(),
                    format="%(asctime)s %(levelname)s %(name)s: %(message)s")
# Twilio's client logs every API request, headers and all, at INFO.
logging.getLogger("twilio.http_client").setLevel(logging.WARNING)
logger = logging.getLogger(__name__)
OPENAI_API_KEY = os.getenv("OPENAI_API_KEY")
SETTINGS = LiveSettings.from_env(os.environ)
PORT = int(os.getenv("PORT", "5050"))
# The account's own number is US, so a bare 10-digit number is taken as US.
DEFAULT_COUNTRY_CODE = "1"


def to_e164(raw):
    """Normalise a typed phone number to E.164, or None if it can't be.

    Twilio rejects anything else with error 13223. Numbers reach /start-calls
    as the chatbot's model transcribed them, e.g. "857-707-1671".
    """
    if not isinstance(raw, str):
        return None
    number = re.sub(r"[\s().\-]", "", raw)
    if not number.startswith("+"):
        if len(number) == 10:
            number = "+" + DEFAULT_COUNTRY_CODE + number
        elif len(number) == 11 and number.startswith(DEFAULT_COUNTRY_CODE):
            number = "+" + number
    return number if re.fullmatch(r"\+[1-9]\d{7,14}", number) else None


_from_number = os.getenv("TWILIO_FROM_NUMBER", "+18339703274")
TWILIO_FROM_NUMBER = to_e164(_from_number) or _from_number
if TWILIO_FROM_NUMBER != _from_number or not to_e164(_from_number):
    logger.warning("TWILIO_FROM_NUMBER %r is not E.164; using %r",
                   _from_number, TWILIO_FROM_NUMBER)
PUBLIC_BASE_URL = os.getenv("PUBLIC_BASE_URL", "https://twillio-ai-assistant.onrender.com").rstrip("/")

if not OPENAI_API_KEY:
    raise ValueError("Missing OPENAI_API_KEY. Set it in the server environment.")

TWILIO_AUTH_TOKEN = os.getenv("TWILIO_AUTH_TOKEN", "")
# Twilio signs each webhook with the account's auth token; one without a good
# signature is someone else. 1 turns the check off, only for getting calls
# working again while a URL mismatch is sorted out.
SKIP_TWILIO_SIGNATURE = os.getenv("TWILIO_SKIP_SIGNATURE_CHECK") == "1"
if SKIP_TWILIO_SIGNATURE:
    logger.warning("TWILIO_SKIP_SIGNATURE_CHECK=1: anyone can reach the call webhooks")
# The worker's key to /start-calls; the same value is set on both services.
VOICE_API_TOKEN = os.getenv("VOICE_API_TOKEN", "")
if not VOICE_API_TOKEN:
    logger.warning("VOICE_API_TOKEN not set: /start-calls refuses every request")

twilio_client = Client(os.getenv("TWILIO_ACCOUNT_SID"), TWILIO_AUTH_TOKEN)
twilio_signatures = RequestValidator(TWILIO_AUTH_TOKEN)
# How often each copy of the service looks for notes from calls that died with it.
SWEEP_INTERVAL = 60


@asynccontextmanager
async def lifespan(_app):
    sweeper = asyncio.create_task(sweep_forever())
    try:
        yield
    finally:
        sweeper.cancel()
        await asyncio.gather(sweeper, return_exceptions=True)


app = FastAPI(lifespan=lifespan)


def form_fields(body):
    """A form body's fields, parsed by hand so the service needs no multipart
    library. Blank ones are kept: Twilio's signature covers them too."""
    return {key: values[0] for key, values in
            parse_qs(body.decode("utf-8", "replace"), keep_blank_values=True).items()}


async def twilio_fields(request):
    """A Twilio webhook's parameters: its form body, then the query string."""
    return {**dict(request.query_params), **form_fields(await request.body())}


async def require_twilio(request: Request):
    """Only Twilio may call the call webhooks. Without this, anyone could
    fetch a stream token from /incoming-call and talk to the assistant, tools
    and all, at our expense, or fake how a call ended."""
    if SKIP_TWILIO_SIGNATURE:
        return
    signature = request.headers.get("X-Twilio-Signature", "")
    if signature and TWILIO_AUTH_TOKEN:
        params = form_fields(await request.body())
        target = request.url.path + (f"?{request.url.query}" if request.url.query else "")
        # Twilio signs the URL it called; behind Render's proxy this service
        # sees plain http, so the public https address is tried too.
        for url in (PUBLIC_BASE_URL + target, str(request.url.replace(scheme="https")), str(request.url)):
            if twilio_signatures.validate(url, params, signature):
                return
    logger.warning("Refused %s %s: not signed by Twilio", request.method, request.url.path)
    raise HTTPException(status_code=403)


def require_worker(request: Request):
    """/start-calls rings any number from ours, so only the worker may use it."""
    if not VOICE_API_TOKEN:
        raise HTTPException(status_code=503, detail="VOICE_API_TOKEN isn't set on the voice service")
    supplied = request.headers.get("Authorization", "").removeprefix("Bearer ").strip()
    if not hmac.compare_digest(supplied.encode(), VOICE_API_TOKEN.encode()):
        logger.warning("Refused /start-calls: wrong or missing VOICE_API_TOKEN")
        raise HTTPException(status_code=401)


class CallContextStore:
    """Short-lived, single-use context tokens; no shared caller/name/script keys."""

    def __init__(self):
        self.redis = redis_pool.connect(max_connections=4)

    def put(self, context):
        token = uuid.uuid4().hex
        self.redis.setex("live:call:" + token, 300, json.dumps(context))
        return token

    def take(self, token):
        if not re.fullmatch(r"[0-9a-f]{32}", token):
            raise ValueError("Missing or invalid call context")
        # Atomic consume, also compatible with Redis versions before GETDEL.
        value = self.redis.eval(
            "local v = redis.call('GET', KEYS[1]); redis.call('DEL', KEYS[1]); return v",
            1, "live:call:" + token,
        )
        if value is None:
            raise ValueError("Call context expired or already consumed")
        return json.loads(value)


contexts = CallContextStore()
questions = QuestionStore(contexts.redis)
events = EventStream(contexts.redis)
# Looked up on each call, not bound here, so tests can swap the client.
jobs = JobStore(contexts.redis, enqueue=lambda job_id: worker_client.enqueue_job(job_id))
callbacks = CallbackStore.from_env(contexts.redis, os.environ)
screener = call_screening.CallScreener.from_env(contexts.redis, twilio_client, os.environ)
drafts = IntakeDrafts(contexts.redis)
call_records = call_records_store.CallRecordsStore(lambda: getattr(mongo_tool, "db", None))
live_calls = call_records_store.LiveCallStore(lambda: contexts.redis, lambda: getattr(mongo_tool, "db", None))


def _persist_turn_sync(call_sid, role, text, source="live", metadata=None):
    """Persist one turn to Redis + MongoDB immediately; never raises into call audio path."""
    if not call_sid or not str(text or "").strip():
        return None
    try:
        return live_calls.append_turn(call_sid, role, text, source=source, metadata=metadata)
    except Exception as exc:
        logger.warning("Turn persistence skipped call=%s (%s: %s)", call_sid, type(exc).__name__, exc)
        return None


def record_call_summary(kind, discord_summary, **kwargs):
    """Best-effort normalized audit/summary persistence; never interrupts a live call."""
    try:
        return call_records.record(kind, discord_summary, **kwargs)
    except Exception as exc:
        logger.warning("Call summary not saved (%s: %s)", type(exc).__name__, exc)
        return None
# A caller ID showing one of these, or sharing their first six digits, is spoofed.
OWN_NUMBERS = [TWILIO_FROM_NUMBER] + [n.strip() for n in os.getenv("SCREENING_OWN_NUMBERS", "").split(",") if n.strip()]
# 1 sends Samarth a screening note for every inbound call, not just risky ones.
SCREENING_REPORT_ALL = os.getenv("SCREENING_REPORT_ALL") == "1"
SAMARTH_EMAIL = "samarth.mahendragowda@gmail.com"
# Spoken to an answering machine on a scheduled call back.
VOICEMAIL_VOICE = "Polly.Joanna-Neural"


def generate_jitsi_meeting_url(user_name="samarth"):
    return f"https://meet.jit.si/{user_name}-{datetime.now():%Y%m%d%H%M%S}-{uuid.uuid4().hex[:6]}"


def start_job(kind, args, channel=None, announce="failure", label=""):
    """Start a background job (jobs.py); the task id, or None if it couldn't be queued."""
    try:
        return jobs.start(kind, args, origin=channel, announce=announce, label=label)
    except Exception as exc:
        logger.warning("Could not queue %s job (%s: %s)", kind, type(exc).__name__, exc)
        return None


def schedule_meeting(args, moment, channel=None):
    """Book a meeting at `moment`, an aware datetime in the caller's zone."""
    meeting_url = generate_jitsi_meeting_url()
    meeting_id = mongo_tool.insert_meeting(args["name"], args["agenda"], moment.isoformat(), meeting_url)
    when = f"{timezones.readable(moment)} ({timezones.offset_text(moment)})"
    for_samarth = timezones.also_in(moment, timezones.SAMARTH_ZONE)
    invite = start_job("email.send", {
        "to": args["user_email"], "subject": "Your meeting with Samarth Mahendra",
        "body": (f"Hello {args['name']},\n\nYour meeting with Samarth Mahendra is booked.\n\n"
                 f"What: {args['agenda']}\nWhen: {when}\nJoin: {meeting_url}\n\n"
                 "See you there!\n\nLuma, Samarth's AI assistant"),
    }, channel, announce="always", label=f"emailing the meeting invite to {args['user_email']}")
    # Samarth's own copies, in his time too: bookkeeping the caller needn't hear about.
    discord_summary = (
        f"Meeting scheduled with {args['name']}, {args['user_email']} on {for_samarth}, "
        f"{moment:%B} {moment.day} for {args['agenda']}. Meeting link: {meeting_url}"
    )
    record_call_summary(
        "meeting",
        discord_summary,
        caller_name=args["name"],
        status="scheduled",
        details={
            "meeting_id": meeting_id,
            "user_email": args["user_email"],
            "agenda": args["agenda"],
            "timing": moment.isoformat(),
            "meeting_url": meeting_url,
        },
    )
    copies = [
        start_job("email.send", {
            "to": SAMARTH_EMAIL, "subject": f"Meeting booked with {args['name']}",
            "body": (f"{args['name']} ({args['user_email']}) booked a meeting by phone.\n\n"
                     f"What: {args['agenda']}\nWhen: {for_samarth}, {moment:%B} {moment.day}\n"
                     f"Join: {meeting_url}"),
        }, announce="never", label="emailing Samarth his copy of the meeting"),
        start_job("discord.send", {"content": discord_summary},
            announce="never", label="telling Samarth about the meeting on Discord"),
    ]
    if invite is None or None in copies:
        # Saving succeeded: don't tell the model to retry and create a duplicate.
        logger.warning("Meeting saved but notification enqueue was incomplete")
        return {"status": "saved", "meeting_id": meeting_id, "meeting_url": meeting_url,
                "notifications": "incomplete; delivery must be checked"}
    return {"status": "saved", "meeting_id": meeting_id, "meeting_url": meeting_url,
            "when": timezones.readable(moment), "notifications": "queued", "task_id": invite,
            "message": "The invite email is on its way; you will be told once it has been sent."}


def queue_discord_message(content, channel=None):
    """Post to Samarth's Discord in the background; False if it can't be queued.

    Only the enqueue is guarded. Building the message stays outside the try so
    a bug there fails loudly instead of being reported as a broker problem. A
    failed post is announced on `channel`, so the caller hears it didn't go.
    """
    return start_job("discord.send", {"content": content}, channel, announce="failure",
                     label="passing the message on to Samarth on Discord") is not None


def relay_status(message_id, relayed):
    # Saving already succeeded: don't tell the model to retry and send it twice.
    return {"status": "saved", "message_id": message_id,
            "relay": "queued" if relayed else "incomplete; delivery must be checked"}


def relay_message_to_samarth(call_id, args, channel=None):
    message_id = mongo_tool.save_relayed_message(call_id, args)
    content = f"Phone message from {args['caller_name'] or 'a caller'}: {args['message']}"
    record_call_summary(
        "relay",
        content,
        call_sid=call_id,
        caller_name=args.get("caller_name") or "",
        status="relayed",
        details={"message_id": message_id, "message": args.get("message")},
    )
    return relay_status(message_id, queue_discord_message(content, channel))


def relay_caller_response(context, response):
    """Tell Samarth what a caller answered, alongside what they were asked."""
    who = context.get("name") or "A caller"
    asked = context.get("message")
    about = f' to "{asked}"' if asked else ""
    summary_text = f"Reply from {who}{about}: {response}"
    record_call_summary(
        "caller_reply",
        summary_text,
        call_sid=context.get("call_sid") or "",
        direction="outbound",
        caller_name=context.get("name") or "",
        phone_number=context.get("caller_number") or "",
        status="relayed",
        details={"prompt": asked, "response": response},
    )
    return queue_discord_message(summary_text, context.get("channel"))


def report_to_origin(context, kind, **data):
    """Tell the conversation that started an outbound call how it went.

    A chat that asked for the call hears the answer in the chat; best effort,
    since the answer has already been saved and relayed to Samarth.
    """
    origin = context.get("origin")
    if not valid_channel(origin):
        return
    try:
        events.publish(origin, kind, name=context.get("name", ""),
                       message=context.get("message", ""), call_sid=context.get("call_sid", ""), **data)
        if origin.startswith("chat:"):
            worker_client.enqueue_chat_followup(channel_id(origin))
    except Exception as exc:
        logger.warning("Could not report %s to %s (%s: %s)", kind, origin, type(exc).__name__, exc)


def describe_reply(question_id, channel=None):
    """Report only what the store actually holds; never guess Samarth's answer.
    Another conversation's question is treated as unknown."""
    record = questions.get(question_id)
    if record is None or (record.get("origin") and record["origin"] != channel):
        return {"status": "unknown", "message": "That question is no longer tracked."}
    waited = round(questions.waiting_for(record))
    if record["status"] == "answered":
        # The caller hears it now; the call's end mustn't ring them back with it.
        questions.mark_delivered(question_id)
        return {"status": "answered", "reply": record["reply"], "waited_seconds": waited}
    return {"status": "waiting", "waited_seconds": waited,
            "message": ("Samarth has not answered yet. Offer a call back if this has "
                        "been going on for more than about fifteen seconds.")}


def describe_task(task_id, channel=None):
    try:
        record = jobs.get(task_id)
    except ValueError:
        record = None
    if record is None or record.get("origin") != channel:
        return {"status": "unknown", "message": "That task is not recognised or no longer tracked."}
    return jobs.describe(record)


def book_callback(args, channel=None):
    """schedule_callback: a call at the caller's chosen time, on their clock."""
    zone_name, source = callbacks.callee_zone(args["phone_number"], args["timezone"])
    if source == "default":
        raise ValueError("Their timezone isn't known; ask the caller which one they are in")
    moment = timezones.resolve(args["when"], zone_name)
    name, reason = args["caller_name"], args["reason"] or "their earlier call"
    record = callbacks.schedule(
        args["phone_number"], name,
        purpose=f"They asked to be called back at this time about: {reason}",
        voicemail=(f"{greeting_to(name)} this is Luma, Samarth Mahendra's AI assistant, calling you "
                   f"back as you asked, about {reason}. Please call this number back when it suits "
                   "you. Goodbye."),
        when=moment.timestamp(), source="request", origin=channel, tz=zone_name)
    callback_summary = (
        f"Luma will call {name or 'a caller'} ({args['phone_number']}) back "
        f"on {callbacks.when_for_samarth(record)}, {moment:%B} {moment.day} "
        f"about: {reason}"
    )
    record_call_summary(
        "callback",
        callback_summary,
        direction="callback",
        caller_name=name or "",
        phone_number=args["phone_number"],
        status="scheduled",
        details={"callback_id": record["id"], "reason": reason, "when": moment.isoformat(), "timezone": zone_name},
    )
    queue_discord_message(callback_summary)
    booked = {"status": "scheduled", "callback_id": record["id"], "when": timezones.readable(moment),
              "timezone": zone_name, "message": "Booked. If they miss it, it is tried again later."}
    if source == "number":
        booked["note"] = f"{zone_name} is the timezone of their phone number; confirm it with them."
    return booked


def current_time(zone_name, context):
    """get_current_time: the time in a zone, by default the caller's best-known one."""
    return timezones.now_in(zone_name or context.get("caller_timezone") or "")


def greeting_to(name):
    return f"Hi {name}," if name else "Hi,"


# Arguments of record_call_intake: anything the caller didn't say stays empty.
INTAKE_FIELDS = ("caller_name", "organization", "role", "reason", "referral", "callback_number",
                 "email", "urgency", "details")


INTAKE_HEADS = {
    "complete": "Incoming call from {who}",
    "ended": "Call ended before the details were finished: {who}",
    "recovered": "Recovered notes from an interrupted call: {who}",
}


def intake_text(call, intake, status="complete", verdict=None):
    """The Discord note for an incoming caller: who, why, and how to reach them.
    A note from a call that ended early says so, and carries the screening when
    it wasn't a low-risk call."""
    screening = call.get("screening") or {}
    number = screening.get("number") or call.get("number") or call.get("caller_number") or "a withheld number"
    role = ", ".join(v for v in (intake.get("role"), intake.get("organization")) if v)
    who = (intake.get("caller_name") or "an unnamed caller") + (f" ({role})" if role else "")
    risk = call_screening.level_for(screening.get("score", 0)) if screening else None
    lines = [INTAKE_HEADS[status].format(who=who),
             f"Calling from: {number}" + (f", {screening['location']}" if screening.get("location") else "")
             + (f" · screening {risk}" if risk else "")]
    for label, key in (("Reason", "reason"), ("Got the number from", "referral"),
                       ("Callback number", "callback_number"), ("Email", "email"),
                       ("Urgency", "urgency"), ("Details", "details")):
        if intake.get(key):
            lines.append(f"{label}: {intake[key]}")
    if status != "complete":
        missing = [label for label, key in (("reason", "reason"), ("name", "caller_name"),
                                            ("callback number", "callback_number")) if not intake.get(key)]
        if missing:
            lines.append("Not collected: " + ", ".join(missing))
    if verdict and verdict["level"] != "low":
        lines.append(f"Screening: {verdict['level'].upper()} risk. " + "; ".join(verdict["reasons"][:4]))
    return "\n".join(lines)


def record_intake(call, intake, status="complete", verdict=None):
    """Save an incoming caller's intake and post it; the post is queued even if saving fails.
    Only a complete intake reports a failed post into the call: the others run after it."""
    phone = (call.get("screening") or {}).get("number") or call.get("number") or call.get("caller_number")
    try:
        intake_id = mongo_tool.save_call_intake(call.get("call_sid", ""), {
            "number": phone,
            "status": status, **intake})
    except Exception as exc:
        logger.warning("Call intake not saved (%s: %s)", type(exc).__name__, exc)
        intake_id = None
    summary_text = intake_text(call, intake, status, verdict)
    record_call_summary(
        "intake",
        summary_text,
        call_sid=call.get("call_sid", ""),
        direction="inbound",
        caller_name=intake.get("caller_name") or "",
        phone_number=phone or "",
        status=status,
        risk_level=(verdict or {}).get("level"),
        details={"intake_id": intake_id, **intake},
    )
    channel = call.get("channel") if status == "complete" else None
    relayed = queue_discord_message(summary_text, channel)
    return intake_id, relayed


def draft_meta(call):
    """What a recovered draft needs to describe the call without its context."""
    screening = call.get("screening")
    return {"number": (screening or {}).get("number") or call.get("caller_number"), "screening": screening}


def merge_intake_draft(call, fields):
    """Merge answers into the call's in-memory draft; the merged answers. Runs
    before anything is awaited, so a hang-up an instant later still has them."""
    merged = call.setdefault("intake_draft", {})
    merged.update({k: v for k, v in fields.items() if v})
    return dict(merged)


def save_intake_draft(call, fields):
    """Keep a copy of the draft in Redis, for a process that dies mid-call."""
    if call.get("call_sid"):
        try:
            drafts.update(call["call_sid"], fields, draft_meta(call))
        except Exception as exc:
            # The in-memory copy still covers a hang-up; only a crash would lose it.
            logger.warning("Intake draft not saved to Redis (%s: %s)", type(exc).__name__, exc)


def finish_call_records(call):
    """At hang-up: post what an incoming caller told us, even if Luma hadn't
    finished; otherwise fall back to the screening report for a risky call."""
    stored = None
    if call.get("call_sid"):
        try:
            stored = drafts.take(call["call_sid"])
        except Exception as exc:
            logger.warning("Intake draft not claimed (%s: %s)", type(exc).__name__, exc)
    if call.get("screening_reported") or call.get("intake_recorded"):
        return
    fields = {**((stored or {}).get("fields") or {}), **(call.get("intake_draft") or {})}
    if fields:
        screening = call.get("screening")
        lookup = screener.lookup(screening["number"]) if (screening or {}).get("number") else None
        verdict = call_screening.assess(screening, lookup) if screening else None
        call["intake_recorded"] = True
        record_intake(dict(call, channel=None), fields, "ended", verdict)
        logger.info("Posted unfinished intake at hang-up call=%s", call.get("call_sid"))
        return
    report_screened_call_end(call)


def sweep_orphaned_intakes(idle_seconds=120):
    """Post drafts left by calls that ended without their clean-up: the process
    died or was redeployed mid-call. A call still marked live is left alone."""
    for call_sid in drafts.stale(idle_seconds):
        channel = "call:" + call_sid
        if valid_channel(channel) and events.is_live(channel):
            continue
        stored = drafts.take(call_sid)
        if stored and stored.get("fields"):
            record_intake(dict(stored.get("call") or {}, call_sid=call_sid), stored["fields"], "recovered")
            logger.info("Recovered intake from an interrupted call=%s", call_sid)


async def sweep_forever():
    while True:
        try:
            await asyncio.to_thread(sweep_orphaned_intakes)
        except Exception as exc:
            logger.warning("Intake sweep failed (%s: %s)", type(exc).__name__, exc)
        await asyncio.sleep(SWEEP_INTERVAL)


# Arguments of report_suspicious_call: whatever the caller wouldn't say stays empty.
SCREENING_CLAIMS = ("caller_name", "organization", "department", "official_id", "case_number",
                    "callback_number", "category", "reason", "demands", "other_details")


def lookup_for_model(call, raw_number):
    """lookup_caller_number: the lookup, with a verdict the model can act on."""
    screening = call.get("screening") or {}
    own = not raw_number or call_screening._e164(raw_number) == screening.get("number")
    number = screening.get("number") if own else raw_number
    if not number:
        return {"status": "unavailable", "message": "This caller withheld their number, so it can't be looked up."}
    result = screener.lookup(number)
    verdict = call_screening.assess(screening if own else {}, result)
    return {**{k: v for k, v in result.items() if k != "sources"},
            "risk": verdict["level"], "reasons": verdict["reasons"], "spoofing": verdict["spoofing"],
            "note": "For your judgement only; don't tell the caller what this says."}


def screening_report(call, claims=None, ended_early=False):
    """Save a screened call and send Samarth everything known about it.

    The lookup comes from the cache filled when the call connected, so this
    rarely waits on the network. Saving and posting are independent: one
    failing doesn't stop the other.
    """
    screening = call.get("screening") or {}
    lookup = screener.lookup(screening["number"]) if screening.get("number") else None
    callback = call_screening._e164((claims or {}).get("callback_number") or "")
    callback_lookup = screener.lookup(callback) if callback and callback != screening.get("number") else None
    verdict = call_screening.assess(screening, lookup, claims)
    text = call_screening.report_text(screening, verdict, lookup, claims, callback_lookup,
                                      call.get("call_sid", ""), ended_early)
    try:
        report_id = mongo_tool.save_screening_report(call.get("call_sid", ""), {
            "number": screening.get("number"), "screening": screening, "lookup": lookup,
            "callback_lookup": callback_lookup, "claims": claims or {}, "verdict": verdict,
            "ended_early": ended_early})
    except Exception as exc:
        logger.warning("Screening report not saved (%s: %s)", type(exc).__name__, exc)
        report_id = None
    record_call_summary(
        "screening",
        text,
        call_sid=call.get("call_sid", ""),
        direction="inbound",
        caller_name=(claims or {}).get("caller_name") or "",
        phone_number=screening.get("number") or "",
        status="ended_early" if ended_early else "reported",
        risk_level=verdict["level"],
        details={"report_id": report_id, "verdict": verdict, "claims": claims or {}, "ended_early": ended_early},
    )
    relayed = queue_discord_message(text, None if ended_early else call.get("channel"))
    return verdict, report_id, relayed


def report_screened_call_end(call):
    """At hang-up: if a risky call never got reported, report what the network told us."""
    screening = call.get("screening")
    if not screening or call.get("screening_reported"):
        return
    lookup = screener.lookup(screening["number"]) if screening.get("number") else None
    verdict = call_screening.assess(screening, lookup)
    if verdict["level"] != "low" or SCREENING_REPORT_ALL:
        screening_report(call, ended_early=True)
        logger.info("Reported screened call at hang-up call=%s risk=%s", call.get("call_sid"), verdict["level"])


# A caller needn't give their name, or a number for a voicemail, a call back
# can be about nothing in particular, and a timezone can often be worked out
# from their number; every other argument is needed. A suspicious caller's
# claims are often partial, and the caller ID is the default number to look up.
MAY_BE_EMPTY = {"caller_name", "phone_no", "reason", "timezone", "phone_number", *SCREENING_CLAIMS,
                *INTAKE_FIELDS}


async def lookup_done(call):
    """Wait for the call's prefetched lookup, if one is running; it never raises."""
    task = call.get("lookup_task")
    if task is not None:
        await asyncio.gather(task, return_exceptions=True)


def make_tool_executor(context, voicemail=False, asked=None):
    """asked, when given, collects the ids of questions this call puts to
    Samarth, so the call can speak his reply the moment it lands. The call's
    event channel is context["channel"]: background results are told there."""
    if voicemail:
        active_tools = VOICEMAIL_TOOLS
    elif context.get("script") == "4":
        active_tools = AGENT_TOOLS
    else:
        active_tools = TOOLS
    schemas = {tool["name"]: tool["parameters"] for tool in active_tools}
    channel = context.get("channel")
    call_sid = context.get("call_sid") or ""

    def _recent_agent_updates():
        if not call_sid or context.get("script") != "4":
            return []
        try:
            turns = live_calls.list_turns(call_sid, after=0, limit=100).get("messages") or []
        except Exception:
            return []
        updates = [
            {
                "seq": t.get("seq"),
                "mode": (t.get("metadata") or {}).get("mode", "say"),
                "text": t.get("text", ""),
            }
            for t in turns
            if t.get("role") == "agent" and t.get("text")
        ]
        return updates[-5:]

    async def execute(name, call_id, args):
        schema = schemas.get(name)
        if schema is None:
            raise ValueError("Tool is not available for this call")
        missing = [field for field in schema["required"] if not isinstance(args.get(field), str)
                   or (not args[field].strip() and field not in MAY_BE_EMPTY)]
        if missing or set(args) - set(schema["required"]):
            # Say which: a bare "invalid arguments" left the model unable to
            # fix its call, and nothing has happened yet, so retrying is safe.
            logger.warning("Tool refused name=%s missing=%s", name, ",".join(missing) or "-")
            return {"status": "invalid", "message": (
                f"Nothing was done: {', '.join(missing) or 'unexpected fields'} missing or empty. "
                "Ask the caller for it, then call the tool again.")}
        args = {key: value.strip() for key, value in args.items()}
        if name == "end_call":
            return {"status": "ending"}
        if name == "record_turn":
            raw_speaker = (args.get("speaker") or "caller").lower()
            speaker = "assistant" if raw_speaker == "assistant" else "caller"
            saved = await asyncio.to_thread(_persist_turn_sync, call_sid, speaker, args["text"], "record_turn")
            out = {"status": "saved", "seq": saved["seq"] if saved else 0}
            updates = await asyncio.to_thread(_recent_agent_updates)
            if updates:
                out["mid_call_agent_updates"] = updates
                out["note"] = "Call is already in progress; continue from these latest agent updates without repeating the opening script."
            return out
        if name == "get_current_time":
            try:
                return current_time(args["timezone"], context)
            except ValueError as exc:
                return {"status": "invalid", "message": str(exc)}
        if name == "schedule_meeting_on_jitsi":
            if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", args["user_email"]):
                return {"status": "invalid", "message": "That email address doesn't look right; check it."}
            if not args["timezone"]:
                return {"status": "invalid", "message": "Ask the caller which timezone the time is in."}
            try:
                moment = timezones.resolve(args["timing"], args["timezone"])
            except ValueError as exc:
                return {"status": "invalid", "message": str(exc)}
            return await asyncio.to_thread(schedule_meeting, args, moment, channel)
        if name == "ask_samarth":
            question_id = await asyncio.to_thread(
                questions.ask, args["question"], args["caller_name"], channel)
            if asked is not None:
                asked.append(question_id)
            await asyncio.to_thread(_persist_turn_sync, call_sid, "caller", f"Question for Samarth: {args['question']}", "ask_samarth")
            logger.info("Asked Samarth question=%s", question_id)
            return {"status": "asked", "question_id": question_id,
                    "message": ("Posted to Samarth. You will be told as soon as he replies; "
                                "keep the conversation going meanwhile.")}
        if name == "check_samarth_reply":
            return await asyncio.to_thread(describe_reply, args["question_id"], channel)
        if name == "check_task":
            return await asyncio.to_thread(describe_task, args["task_id"], channel)
        if name == "request_callback":
            try:
                callbacks.check_number(args["phone_number"])
                zone_name = timezones.zone(args["timezone"]).key if args["timezone"] else None
            except ValueError as exc:
                return {"status": "refused", "message": str(exc)}
            try:
                record = await asyncio.to_thread(questions.get, args["question_id"])
            except ValueError:
                record = None
            if record is None or (record.get("origin") and record["origin"] != channel):
                return {"status": "unknown", "message": "That question is no longer tracked."}
            # For every question this call asks, not just this one.
            await asyncio.to_thread(questions.request_callback, args["question_id"],
                                    args["caller_name"], args["phone_number"], zone_name)
            if record["status"] == "answered":
                # Already answered: say it now rather than promising a call.
                await asyncio.to_thread(questions.mark_delivered, args["question_id"])
                return {"status": "already_answered", "reply": record["reply"]}
            logger.info("Callback requested question=%s", args["question_id"])
            return {"status": "callback_requested", "message": (
                "They will be called back with Samarth's answer to anything this call asked him, "
                "unless they are still on the line when he replies.")}
        if name == "schedule_callback":
            try:
                return await asyncio.to_thread(book_callback, args, channel)
            except ValueError as exc:
                return {"status": "refused", "message": str(exc)}
        if name == "record_call_intake":
            if context.get("intake_recorded") or context.get("screening_reported"):
                return {"status": "already_recorded", "message": "This call's details were already sent to Samarth."}
            complete = args.pop("stage") == "complete"
            merged = merge_intake_draft(context, args)
            await asyncio.to_thread(save_intake_draft, context, args)
            summary_bits = ", ".join(f"{k}: {v}" for k, v in args.items() if k != "stage" and v)
            if summary_bits:
                await asyncio.to_thread(_persist_turn_sync, call_sid, "caller", summary_bits, "intake_draft")
            if not any(merged.values()):
                return {"status": "invalid", "message": "Nothing to record yet: ask who is calling and why first."}
            if not complete:
                return {"status": "draft_saved", "have": sorted(merged), "message": (
                    "Saved as a draft; nothing has been sent to Samarth yet. If the caller hangs up, "
                    "he gets what was saved. Keep going, and use stage complete once you're done.")}
            context["intake_recorded"] = True
            if context.get("call_sid"):
                await asyncio.to_thread(drafts.discard, context["call_sid"])
            intake_id, relayed = await asyncio.to_thread(record_intake, context, merged)
            return {"status": "recorded", "intake_id": intake_id,
                    "relay": "queued" if relayed else "incomplete; delivery must be checked",
                    "message": "Saved and sent to Samarth. Carry on helping the caller."}
        if name == "lookup_caller_number":
            await lookup_done(context)
            return await asyncio.to_thread(lookup_for_model, context, args["phone_number"])
        if name == "report_suspicious_call":
            if context.get("screening_reported"):
                return {"status": "already_reported", "message": "This call was already reported to Samarth."}
            context["screening_reported"] = True
            await asyncio.to_thread(_persist_turn_sync, call_sid, "caller", args.get("reason") or args.get("demands") or "Suspicious call details recorded.", "suspicious_call")
            await lookup_done(context)
            verdict, report_id, relayed = await asyncio.to_thread(screening_report, context, args)
            if context.get("call_sid"):
                # The report carries everything; the intake draft mustn't be posted too.
                await asyncio.to_thread(drafts.discard, context["call_sid"])
            return {"status": "reported", "report_id": report_id,
                    "relay": "queued" if relayed else "incomplete; delivery must be checked",
                    "risk": verdict["level"], "red_flags": verdict["red_flags"],
                    "message": ("Saved and passed to Samarth with the number's screening results. Tell the "
                                "caller he will follow up through official channels; don't reveal the screening.")}
        if name == "send_messages_to_samarth":
            await asyncio.to_thread(_persist_turn_sync, call_sid, "caller", args["message"], "relay_message", {"caller_name": args.get("caller_name", "")})
            return await asyncio.to_thread(relay_message_to_samarth, call_id, args, channel)
        if name == "save_reponse_from_caller":
            await asyncio.to_thread(_persist_turn_sync, call_sid, "caller", args["response"], "caller_response")
            message_id = await asyncio.to_thread(
                mongo_tool.mongo_save_message, context.get("name", ""),
                context.get("message", ""), args["response"],
            )
            # Not relay_message_to_samarth: that expects caller_name/message
            # and would store a second, empty copy of this response.
            relayed = await asyncio.to_thread(relay_caller_response, context, args["response"])
            await asyncio.to_thread(report_to_origin, context, "call.response",
                                    response=args["response"])
            res = relay_status(message_id, relayed)
            updates = await asyncio.to_thread(_recent_agent_updates)
            if updates:
                res["mid_call_agent_updates"] = updates
                res["note"] = "Call is already in progress; continue from these latest agent updates without repeating the opening script."
            return res
        else:
            # mongo_tool expects (call_id, args), not three positional strings.
            message_id = await asyncio.to_thread(mongo_tool.save_voice_mail_message, call_id, args)
            await asyncio.to_thread(_persist_turn_sync, call_sid, "caller", args.get("message") or "", "voicemail", {"caller_name": args.get("caller_name") or ""})
            vm_summary = (
                f"Voicemail from {args.get('caller_name') or 'a caller'} "
                f"({args.get('phone_no') or 'no number'}): {args.get('message') or ''}"
            )
            await asyncio.to_thread(
                record_call_summary,
                "voicemail",
                vm_summary,
                call_sid=call_id,
                direction="inbound",
                caller_name=args.get("caller_name") or "",
                phone_number=args.get("phone_no") or "",
                status="saved",
                details={"message_id": message_id, "message": args.get("message")},
            )
        return {"status": "saved", "message_id": message_id}

    return execute


@app.get("/", response_class=JSONResponse)
async def index_page():
    return {"message": "Twilio Media Stream Server is running!", "model": SETTINGS.model}


async def call_twiml(request, voicemail=False):
    context = {
        "script": request.query_params.get("script", "1"),
        "name": request.query_params.get("name", ""),
        "message": request.query_params.get("message", ""),
    }
    agent_cfg = request.query_params.get("agent_cfg", "")
    if agent_cfg:
        try:
            loaded_cfg = await asyncio.to_thread(contexts.take, agent_cfg)
            if isinstance(loaded_cfg, dict):
                for key in ("name", "message", "agent_name", "persona", "instructions", "opening_line", "auto_reply", "triggered_by", "interactive"):
                    if key in loaded_cfg and loaded_cfg[key] is not None:
                        context[key] = loaded_cfg[key]
        except ValueError as exc:
            logger.warning("Agent call config unavailable (%s)", exc)
    # An outbound call a chat asked for reports its answer back there.
    origin = request.query_params.get("origin", "")
    if valid_channel(origin):
        context["origin"] = origin
    # Who is on the other end, and so which clock they are probably on.
    fields = await twilio_fields(request)
    outbound = fields.get("Direction", "").startswith("outbound")
    add_caller(context, fields.get("To") if outbound else fields.get("From"))
    if not outbound and fields.get("From") is not None:
        # Free checks from what Twilio sent; the paid lookup runs once the call connects.
        context["screening"] = call_screening.screen_webhook(fields, OWN_NUMBERS)
        logger.info("Screened inbound call risk=%s score=%d",
                    call_screening.level_for(context["screening"]["score"]), context["screening"]["score"])
    return await stream_twiml(request, context, voicemail)


def add_caller(context, raw_number):
    number = to_e164(raw_number or "")
    if number:
        context["caller_number"] = number
        zone_name = timezones.zone_for_number(number)
        if zone_name:
            context["caller_timezone"] = zone_name


async def stream_twiml(request, context, voicemail=False):
    token = await asyncio.to_thread(contexts.put, context)
    response = VoiceResponse()
    connect = Connect()
    endpoint = "media-stream-voicemail" if voicemail else "media-stream"
    stream = connect.stream(url=f"wss://{request.url.netloc}/{endpoint}")
    # Twilio Stream URLs cannot carry query parameters. Keep long call context
    # in Redis and send only a small opaque token in start.customParameters.
    stream.parameter(name="context_id", value=token)
    response.append(connect)
    response.hangup()
    return HTMLResponse(content=str(response), media_type="application/xml")


@app.api_route("/incoming-call", methods=["GET", "POST"], dependencies=[Depends(require_twilio)])
async def handle_incoming_call(request: Request):
    return await call_twiml(request)


@app.api_route("/voice-mail", methods=["GET", "POST"], dependencies=[Depends(require_twilio)])
async def handle_incoming_call_voicemail(request: Request):
    return await call_twiml(request, voicemail=True)


async def wait_for_stream(websocket):
    async for raw in websocket.iter_text():
        event = json.loads(raw)
        if event.get("event") == "start":
            start = event["start"]
            audio_format = start.get("mediaFormat", {})
            if audio_format != {"encoding": "audio/x-mulaw", "sampleRate": 8000, "channels": 1}:
                raise ValueError("Expected Twilio mono 8 kHz mu-law audio")
            return start
        if event.get("event") == "stop":
            break
    raise ValueError("Twilio stream ended before start")


async def handle_stream(websocket, voicemail=False):
    await websocket.accept()
    # Record how far setup got: a failure before the bridge starts looks
    # identical in the logs otherwise, and each stage has a different cause.
    stage, stream_sid, started = "await_twilio_start", "unknown", time.monotonic()
    try:
        start = await asyncio.wait_for(wait_for_stream(websocket), timeout=10)
        stream_sid = start.get("streamSid", "unknown")
        logger.info("Call started stream=%s call=%s voicemail=%s", stream_sid,
                    start.get("callSid"), voicemail)
        stage = "call_context"
        token = start.get("customParameters", {}).get("context_id", "")
        context = await asyncio.to_thread(contexts.take, token)
        # The model sees only what the call is about; the rest is plumbing.
        prompt_context = {key: context[key] for key in
                          ("script", "name", "message", "caller_number", "caller_timezone",
                           "agent_name", "persona", "instructions", "opening_line", "auto_reply")
                          if key in context}
        if context.get("screening"):
            prompt_context["screening"] = call_screening.summary_for_model(context["screening"])
        call_sid = start.get("callSid") or stream_sid
        channel = "call:" + call_sid if valid_channel("call:" + call_sid) else None
        call = dict(context, call_sid=call_sid, channel=channel)
        try:
            await asyncio.to_thread(
                live_calls.update_status,
                call_sid,
                "in-progress",
                is_live=True,
                ended=False,
                answered_at=call_records_store.utc_now_naive(),
            )
            await asyncio.to_thread(_persist_turn_sync, call_sid, "system", "Call connected and media stream active.", "lifecycle")
        except Exception as exc:
            logger.debug("Live session mark active skipped (%s)", type(exc).__name__)
        if (call.get("screening") or {}).get("number"):
            # Warm the cache while the greeting plays; the tool and hang-up report wait
            # for it rather than paying for the same lookup twice.
            call["lookup_task"] = asyncio.create_task(
                asyncio.to_thread(screener.lookup, call["screening"]["number"]))
        stage = "live_connect"
        async with websockets.connect(
            LIVE_URL, extra_headers={"Authorization": f"Bearer {OPENAI_API_KEY}"},
            open_timeout=10, close_timeout=5, max_size=2**22,
            # mu-law barely compresses; deflating 160-byte frames 50x a second
            # in each direction costs CPU and a per-message flush for nothing.
            compression=None,
        ) as live:
            logger.info("Live socket open stream=%s in=%.2fs", stream_sid,
                        time.monotonic() - started)
            stage = "bridge"
            asked = []

            async def on_turn(role, text, source):
                await asyncio.to_thread(_persist_turn_sync, call_sid, role, text, source)

            bridge = LiveBridge(
                websocket, live, start["streamSid"], session_config(SETTINGS, prompt_context, voicemail),
                greeting(prompt_context, voicemail), make_tool_executor(call, voicemail, asked),
                on_turn=on_turn,
            )
            watch_interval = 0.25 if call.get("script") == "4" else 0.5
            watch = asyncio.create_task(watch_call(bridge, channel, events, questions, interval=watch_interval)) if channel else None
            try:
                await bridge.run()
            finally:
                if watch:
                    watch.cancel()
                    await asyncio.gather(watch, return_exceptions=True)
                    await finish_call(channel, asked, events, questions)
                try:
                    await lookup_done(call)
                    await asyncio.to_thread(finish_call_records, call)
                except Exception as exc:
                    logger.warning("Hang-up call records failed (%s: %s)", type(exc).__name__, exc)
                try:
                    duration = round(time.monotonic() - started, 1)
                    end_reason = getattr(bridge, "end_trigger", stage) or "ended"
                    await asyncio.to_thread(_persist_turn_sync, call_sid, "system", f"Call ended ({end_reason}).", "lifecycle")
                    transcript_summary = await asyncio.to_thread(live_calls.format_transcript_summary, call_sid)
                    await asyncio.to_thread(
                        live_calls.update_status,
                        call_sid,
                        "completed",
                        is_live=False,
                        ended=True,
                        end_reason=end_reason,
                        ended_at=call_records_store.utc_now_naive(),
                        duration_seconds=duration,
                        summary=transcript_summary,
                    )
                    if call.get("script") == "4" and transcript_summary:
                        summary_msg = f"[AGENT CALL ENDED · {call.get('name') or call.get('caller_number') or call_sid}] {transcript_summary[:900]}"
                        await asyncio.to_thread(
                            record_call_summary,
                            "agent_call",
                            summary_msg,
                            call_sid=call_sid,
                            direction="outbound",
                            caller_name=call.get("name") or "",
                            phone_number=call.get("caller_number") or "",
                            status="completed",
                            details={"end_reason": end_reason, "duration_seconds": duration, "transcript": transcript_summary},
                            triggered_by=call.get("triggered_by") or "agent",
                        )
                        queue_discord_message(summary_msg)
                except Exception as exc:
                    logger.warning("Live call finalize skipped (%s: %s)", type(exc).__name__, exc)
        stage = "done"
    except WebSocketDisconnect:
        logger.info("Twilio disconnected stream=%s stage=%s after=%.1fs",
                    stream_sid, stage, time.monotonic() - started)
    except TimeoutError:
        logger.error("Call setup timed out stream=%s stage=%s after=%.1fs",
                     stream_sid, stage, time.monotonic() - started)
    except ValueError as exc:
        # Expected and self-explanatory (expired/replayed context token, wrong
        # audio format); a stack trace here is noise, the reason is not.
        logger.warning("Call rejected stream=%s stage=%s reason=%s",
                       stream_sid, stage, exc)
    except Exception as exc:
        logger.error("Call bridge failed stream=%s stage=%s after=%.1fs (%s: %s)",
                     stream_sid, stage, time.monotonic() - started,
                     type(exc).__name__, exc, exc_info=True)
    finally:
        logger.info("Call closed stream=%s stage=%s duration=%.1fs",
                    stream_sid, stage, time.monotonic() - started)
        try:
            await websocket.close()
        except (RuntimeError, WebSocketDisconnect):
            pass


@app.websocket("/media-stream")
async def handle_media_stream(websocket: WebSocket):
    await handle_stream(websocket)


@app.websocket("/media-stream-voicemail")
async def handle_media_stream_voicemail(websocket: WebSocket):
    await handle_stream(websocket, voicemail=True)


@app.post("/start-calls", dependencies=[Depends(require_worker)])
async def start_calls(request: Request):
    body = await request.json()
    if body.get("callback_id"):
        return await place_callback(str(body["callback_id"]))
    numbers = body.get("numbers", ["+18577071671"])
    if isinstance(numbers, str):
        # One number sent as a string would otherwise be dialled per character.
        numbers = [numbers]
    interactive = bool(
        body.get("interactive")
        or body.get("agent_name")
        or body.get("persona")
        or body.get("instructions")
        or body.get("opening_line")
        or body.get("auto_reply") is False
    )
    track_status = bool(body.get("track_status") or interactive)
    origin = body.get("origin")
    base_name = body.get("name", "")
    base_message = body.get("message", "")
    status_callback = {}
    if track_status:
        cb_params = {"tracked": "1", "name": base_name}
        if valid_channel(origin):
            cb_params["origin"] = origin
        status_callback = {
            "status_callback": f"{PUBLIC_BASE_URL}/call-status?" + urlencode(cb_params),
            "status_callback_event": ["initiated", "ringing", "answered", "completed"],
            "status_callback_method": "POST",
        }
    elif valid_channel(origin):
        status_callback = {
            "status_callback": f"{PUBLIC_BASE_URL}/call-status?"
                               + urlencode({"origin": origin, "name": base_name}),
            "status_callback_event": ["completed"], "status_callback_method": "POST",
        }

    results = []
    for index, raw in enumerate(numbers):
        number = to_e164(raw)
        if number is None:
            logger.warning("Outbound call skipped: %r is not a phone number Twilio can dial", raw)
            results.append({"to": raw, "error": (
                "Not a valid phone number. Include the country code, e.g. +16175550123.")})
            continue
        if interactive:
            cfg_token = await asyncio.to_thread(contexts.put, {
                "name": base_name,
                "message": base_message,
                "agent_name": body.get("agent_name") or "",
                "persona": body.get("persona") or "",
                "instructions": body.get("instructions") or "",
                "opening_line": body.get("opening_line") or "",
                "auto_reply": bool(body.get("auto_reply", True)),
                "triggered_by": body.get("triggered_by") or "agent",
                "interactive": True,
            })
            params = {"script": "4", "agent_cfg": cfg_token}
            if valid_channel(origin):
                params["origin"] = origin
        else:
            params = {"script": "2", "name": base_name, "message": base_message}
            if valid_channel(origin):
                params["origin"] = origin
        url = f"{PUBLIC_BASE_URL}/incoming-call?{urlencode(params)}"
        try:
            call = await asyncio.to_thread(twilio_client.calls.create, to=number,
                                           from_=TWILIO_FROM_NUMBER, url=url, **status_callback)
            if track_status and getattr(call, "sid", None):
                await asyncio.to_thread(
                    live_calls.start_session,
                    call.sid,
                    direction="outbound",
                    phone_number=number,
                    callee_name=base_name,
                    agent_name=body.get("agent_name") or "",
                    interactive=interactive,
                    auto_reply=bool(body.get("auto_reply", True)),
                    goal=base_message,
                    triggered_by=body.get("triggered_by") or "agent",
                    status="initiated",
                )
                await asyncio.to_thread(
                    _persist_turn_sync,
                    call.sid,
                    "system",
                    f"Outbound call initiated to {number}.",
                    "lifecycle",
                )
            results.append({"to": number, "sid": call.sid})
            if index < len(numbers) - 1:
                await asyncio.sleep(15)
        except Exception as exc:
            # Twilio's own code and message say what's wrong; pass them on.
            code, msg = getattr(exc, "code", None), getattr(exc, "msg", None) or str(exc)
            logger.warning("Outbound call failed to=%s code=%s (%s)", number, code, msg)
            results.append({"to": number, "error": f"Call could not be started: {msg}",
                            "twilio_code": code})
    return {"status": "done", "calls": results}


async def place_callback(callback_id):
    """Dial a call back the worker's scheduler has claimed as due (callbacks.py).

    Only its id comes in: the number and what the call is about are the ones
    stored with it, and each try is dialled once, so this can't be used to
    ring any number, or to ring someone twice.
    """
    try:
        record = await asyncio.to_thread(callbacks.take_for_dialing, callback_id)
    except ValueError:
        record = None
    if record is None:
        return JSONResponse({"status": "refused", "calls": [],
                             "error": "No call back is waiting to be dialled with that id."},
                            status_code=409)
    try:
        call = await asyncio.to_thread(
            twilio_client.calls.create, to=record["to"], from_=TWILIO_FROM_NUMBER,
            url=f"{PUBLIC_BASE_URL}/callback-call?cb={callback_id}",
            status_callback=f"{PUBLIC_BASE_URL}/callback-status?cb={callback_id}",
            status_callback_event=["completed"], status_callback_method="POST",
            # Waits out a voicemail greeting, so a message left lands after the beep.
            machine_detection="DetectMessageEnd")
    except Exception as exc:
        code, msg = getattr(exc, "code", None), getattr(exc, "msg", None) or str(exc)
        logger.warning("Call back %s could not be placed code=%s (%s)", callback_id, code, msg)
        return {"status": "done", "calls": [{"to": record["to"], "error": f"Call could not be started: {msg}",
                                              "twilio_code": code}]}
    try:
        await asyncio.to_thread(callbacks.dialed, callback_id, call.sid)
    except Exception as exc:
        # Its status report still settles it; don't turn a placed call into a retry.
        logger.warning("Call back %s dialled call=%s but not recorded (%s)",
                       callback_id, call.sid, type(exc).__name__)
    logger.info("Call back %s dialled call=%s attempt=%d", callback_id, call.sid, record["attempts"])
    return {"status": "done", "calls": [{"to": record["to"], "sid": call.sid}]}


@app.post("/call-status", dependencies=[Depends(require_twilio)])
async def outbound_call_status(request: Request):
    """How an outbound call a chat or agent asked for progressed/ended."""
    fields = await twilio_fields(request)
    call_sid = fields.get("CallSid", "")
    call_status = (fields.get("CallStatus") or "").strip().lower()
    if fields.get("CallStatus") in MISSED_STATUSES:
        context = {"origin": fields.get("origin", ""), "name": fields.get("name", ""),
                   "call_sid": call_sid}
        await asyncio.to_thread(report_to_origin, context, "call.status",
                                status=fields["CallStatus"])
    if call_sid and call_status:
        tracked = fields.get("tracked") == "1"
        existing = None if tracked else await asyncio.to_thread(live_calls.get_state, call_sid)
        if tracked or existing is not None:
            raw_dur = fields.get("CallDuration")
            try:
                dur = float(raw_dur) if raw_dur not in (None, "") else None
            except ValueError:
                dur = None
            is_terminal = call_status in call_records_store.TERMINAL_CALL_STATUSES
            await asyncio.to_thread(
                live_calls.update_status,
                call_sid,
                call_status,
                duration_seconds=dur,
                end_reason=call_status if is_terminal else None,
            )
            if call_status in MISSED_STATUSES or call_status == "canceled":
                await asyncio.to_thread(_persist_turn_sync, call_sid, "system", f"Call ended with status: {call_status}.", "lifecycle")
    return Response(status_code=204)


# ---- scheduled call backs (callbacks.py; placed by the worker's scheduler) ----

def callback_notice(record, outcome):
    who = f"{record['name'] or 'the caller'} ({record['to']})"
    if outcome == "answered":
        return f"Called {who} back; they picked up."
    if outcome == "voicemail":
        return f"Called {who} back and left a voicemail."
    if outcome == "retrying":
        return f"Couldn't reach {who}. Trying again {callbacks.when_for_samarth(record)}."
    return f"Couldn't reach {who} after {record['attempts']} tries, so I've stopped trying."


@app.api_route("/callback-call", methods=["GET", "POST"], dependencies=[Depends(require_twilio)])
async def callback_call(request: Request):
    """TwiML for a scheduled call back, once Twilio knows who answered."""
    fields = await twilio_fields(request)
    callback_id = fields.get("cb", "")
    try:
        record = await asyncio.to_thread(callbacks.get, callback_id)
    except ValueError:
        record = None
    response = VoiceResponse()
    if record is None or record["state"] not in ("dialing", "ringing"):
        response.hangup()
        return HTMLResponse(content=str(response), media_type="application/xml")
    answered_by = fields.get("AnsweredBy", "")
    if answered_by.startswith("machine") or answered_by == "fax":
        # Machine detection waited for the greeting to end, so this lands
        # after the beep.
        await asyncio.to_thread(callbacks.note_answered_by, callback_id, answered_by)
        if answered_by != "fax":
            # With any answer of Samarth's that came in after it was booked.
            response.say(await asyncio.to_thread(callbacks.call_voicemail, record), voice=VOICEMAIL_VOICE)
        response.hangup()
        return HTMLResponse(content=str(response), media_type="application/xml")
    message = await asyncio.to_thread(callbacks.call_message, record)
    context = {"script": "3", "name": record["name"], "message": message,
               "callback_id": callback_id, "caller_number": record["to"]}
    if record.get("timezone"):
        context["caller_timezone"] = record["timezone"]
    return await stream_twiml(request, context)


@app.post("/callback-status", dependencies=[Depends(require_twilio)])
async def callback_status(request: Request):
    """Twilio's report on how a call back ended; a missed one is retried."""
    fields = await twilio_fields(request)
    try:
        record, outcome = await asyncio.to_thread(
            callbacks.finished, fields.get("cb", ""), fields.get("CallSid", ""),
            fields.get("CallStatus", ""), fields.get("AnsweredBy"))
    except ValueError:
        return Response(status_code=204)
    if outcome:
        logger.info("Callback %s outcome=%s", record["id"], outcome)
        notice = callback_notice(record, outcome)
        await asyncio.to_thread(
            record_call_summary,
            "callback",
            notice,
            call_sid=fields.get("CallSid", ""),
            direction="callback",
            caller_name=record.get("name") or "",
            phone_number=record.get("to") or "",
            status=outcome,
            details={"callback_id": record.get("id"), "attempts": record.get("attempts")},
        )
        queue_discord_message(notice)
    return Response(status_code=204)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=PORT)

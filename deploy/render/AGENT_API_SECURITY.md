# Luma Agent APIs — Zero-Secret Asymmetric Security Guide

Even when this GitHub repository is **public**, the AI-agent endpoints expose **zero usable credentials**:

1. **Asymmetric Ed25519 Proof-of-Possession (Sender-Constrained Auth):**
   - Your Render service stores only the agent's **Ed25519 public key** (`AGENT_PUBLIC_KEYS_JSON`) — public keys are safe to leak and cannot forge requests.
   - Your AI agent runner holds the private `.pem` key outside the git repo (`~/.config/luma-agent/<kid>.pem` with `chmod 600`, or macOS Keychain), and ideally executes requests via a wrapper/tool (`scripts/agent_client.py`) so the private key is never injected into an LLM prompt.
   - Every HTTP request must carry **both** a short-lived Bearer token (`5 minutes`, auto-cycled by `LumaAgentClient`) **and** a fresh per-request Ed25519 signature (`X-Agent-Timestamp`, `X-Agent-Nonce`, `X-Agent-Signature`) over `(METHOD, path?query, timestamp, nonce, sha256(body), sha256(token))`.
   - Even if an attacker steals a Bearer token over TLS logs/proxies, they **cannot replay or reuse it** without the agent's hardware/local Ed25519 private key.

2. **Automatic 2-Month (60-Day) Call Record Flush:**
   - Every call intake, screening report, relay message, voicemail, meeting, callback notice, and agent-triggered outbound call is stored in `call_records` alongside the exact `discord_summary` text.
   - MongoDB TTL indexes (`expireAfterSeconds=5184000`, 60 days) automatically purge `call_records`, `agent_audit_log`, and legacy call collections (`calls_intake`, `calls_screened`, `messages_relayed`, `messages_voice_mail`, `messages_personal`).
   - Additionally, `GET /api/agent/calls` and `GET /api/agent/calls/{record_id}` enforce a hard 60-day cutoff even before Mongo's background TTL sweep runs.

---

## Render Environment Variables

Generate keys locally on the machine that will run your AI agent:

```bash
python3 scripts/agent_keygen.py --kid my-agent-2026 --label "OpenClaw/Claude" --scopes calls:read calls:trigger
```

Paste the printed public configuration and signing secret into **Render -> Environment Variables**:

- `AGENT_PUBLIC_KEYS_JSON`: JSON map of active key IDs -> public keys & scopes, e.g.
  ```json
  {"my-agent-2026":{"public_key":"<base64url-32B-pub>","scopes":["calls:read","calls:trigger"],"label":"OpenClaw/Claude"}}
  ```
- `AGENT_TOKEN_SIGNING_SECRET`: Random 32+ byte secret used server-side to mint 5-minute PoP tokens.
- `AGENT_TOKEN_TTL_SECONDS`: Optional (default `300`, hard max `600`).
- `AGENT_ALLOWED_NUMBERS`: Optional comma-separated E.164 allowlist (recommended if your agent should only call verified numbers, e.g. `+18577071671,+1...`).
- `AGENT_BLOCKED_NUMBERS`: Optional comma-separated E.164 blocklist (emergency numbers `911/112/999/000/110/119` are always blocked).
- `AGENT_CALL_LIMIT_PER_MIN`: Optional trigger rate cap per minute per key (default `3`).
- `AGENT_CALL_LIMIT_PER_HOUR`: Optional trigger rate cap per hour per key (default `10`).

---

## Zero-Downtime Key Rotation & Instant Revocation

- **Rotate keys safely:**
  1. Generate a second keypair (`--kid my-agent-2026-v2`).
  2. Add the new entry alongside the old key inside `AGENT_PUBLIC_KEYS_JSON` on Render and deploy.
  3. Point your agent to `--kid my-agent-2026-v2`.
  4. Delete the old `kid` from `AGENT_PUBLIC_KEYS_JSON` (or set `"revoked": true`).
- **Instant token/session revocation:**
  - Call `POST /api/agent/revoke` (or `python3 scripts/agent_client.py --kid ... revoke`) to immediately blacklist the current `jti` in Redis.
  - Every `POST /api/agent/calls/trigger` call also posts an immediate Discord audit message showing which `kid` placed the call, the target number, and the purpose/message.

---

## Async Live Agent Calling & Every-Turn Durability

1. **Start an interactive outbound call (`calls:trigger`):**
   - `POST /api/agent/calls/trigger` with `"interactive": true`, optional `"agent_name"`, `"persona"`, `"instructions"`, `"opening_line"`, and `"auto_reply"` (`true` = autonomous toward goal + live steering; `false` = strict relay waiting for your agent's `say` commands).
   - Returns immediately (async) with `call_sid`, `status_url`, `messages_url`, and `say_url`.
2. **Track live status & detect call end (`calls:read`):**
   - Poll `GET /api/agent/calls/live/{call_sid}` (`initiated` -> `ringing` -> `in-progress` with `is_live: true` -> terminal `completed` / `busy` / `no-answer` / `failed` / `canceled` with `ended: true`, `ended_at`, `end_reason`, `duration_seconds`).
3. **Poll messages during & after the call (`calls:read`):**
   - Poll `GET /api/agent/calls/live/{call_sid}/messages?after=<seq>` while live and post-call.
   - Every spoken turn and tool capture is immediately saved to both Redis (24h fast cursor reads) and MongoDB `call_turns` / `call_sessions` (60-day TTL), so sudden caller hangup never loses prior turns.
4. **Talk live / steer / hang up mid-call (`calls:trigger`):**
   - `POST /api/agent/calls/live/{call_sid}/say` with `{"mode": "say"|"instruct"|"hangup", "content": "..."}`.
   - Returns `409 Conflict` if the call has already ended.

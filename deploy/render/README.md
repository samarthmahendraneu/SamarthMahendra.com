# One Render service for chat and voice

Use the repository root (leave Render's Root Directory blank).

- Build Command: `bash deploy/render/build.sh`
- Start Command: `python deploy/render/start.py`
- Health Check Path: `/health`
- `PUBLIC_BASE_URL`: the destination service's HTTPS URL, with no trailing slash.

Merge the current chat, worker, and voice environment settings. Preserve the
existing Redis, MongoDB, API keys, Discord, email, model, and authorization
settings. Existing service-level settings override linked environment groups.
The launcher sets `TWILIO_SERVICE_URL` to the voice app on localhost so background
work does not depend on the retired service's hostname.

Caddy receives the public Render port. It sends the eight Twilio HTTP/WebSocket
paths to the voice app and every other path to the chat app. `/voice/health`
reports the voice app's configuration without contacting OpenAI. Both Python
apps remain separate processes because their `mongo_tool` modules differ.
HTTP streams are flushed immediately and WebSockets pass through the proxy.
All five processes are stopped if any child exits; SIGTERM reaches each process
group and Celery has up to 25 seconds for warm shutdown.

After both health endpoints work and Celery/Discord report ready, update the
Twilio phone number's voice URL and fallback URL to the new host, preserving
`/incoming-call` and `/voice-mail` respectively. Preserve other Twilio settings.
Check for active calls before switching or suspending the old voice service.
Suspend the old worker once the combined service is ready to avoid two Discord
listeners consuming the same events. Keep both old services suspended for
rollback rather than deleting them.

Rollback: restore the prior start command and `pythonserver` root, restore the
old Twilio webhook host, and resume the old voice and worker services.

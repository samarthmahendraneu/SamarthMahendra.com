"""Run chat, voice, Celery, and the Discord listener on one Render instance."""

import os
from pathlib import Path
import signal
import subprocess
import sys
import time
from urllib.error import URLError
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[2]


class Shutdown(Exception):
    def __init__(self, code):
        self.code = code


def stop_processes(processes, timeout=25):
    # Each direct child owns its process group, including any grandchildren.
    for name, process in reversed(processes):
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    deadline = time.monotonic() + timeout
    for name, process in reversed(processes):
        try:
            process.wait(timeout=max(0, deadline - time.monotonic()))
        except subprocess.TimeoutExpired:
            pass
    # Also remove descendants whose parent exited before forwarding SIGTERM.
    for name, process in reversed(processes):
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait()


def ensure_running(processes):
    for name, process in processes:
        status = process.poll()
        if status is not None:
            raise RuntimeError(f"{name} exited with status {status}")


def wait_for_apps(processes, chat_port, voice_port, timeout=90):
    pending = {f"http://127.0.0.1:{chat_port}/health",
               f"http://127.0.0.1:{voice_port}/"}
    deadline = time.monotonic() + timeout
    while pending:
        ensure_running(processes)
        for url in tuple(pending):
            try:
                with urlopen(url, timeout=1) as response:
                    if response.status == 200:
                        pending.remove(url)
            except (URLError, TimeoutError, OSError):
                pass
        if time.monotonic() >= deadline:
            raise RuntimeError("Chat or voice did not become ready within 90 seconds")
        if pending:
            time.sleep(0.25)


def main():
    env = os.environ.copy()
    env.setdefault("PORT", "10000")
    env.setdefault("CHAT_INTERNAL_PORT", "18001")
    env.setdefault("VOICE_INTERNAL_PORT", "18002")
    env["PYTHONUNBUFFERED"] = "1"
    # Workers call the voice app locally; Twilio callbacks use PUBLIC_BASE_URL.
    env["TWILIO_SERVICE_URL"] = f"http://127.0.0.1:{env['VOICE_INTERNAL_PORT']}"
    if not env.get("PUBLIC_BASE_URL", "").startswith("https://"):
        raise RuntimeError("Set PUBLIC_BASE_URL to this Render service's public HTTPS URL")
    ports = [int(env[key]) for key in ("PORT", "CHAT_INTERNAL_PORT", "VOICE_INTERNAL_PORT")]
    if len(set(ports)) != 3 or any(not 1024 <= port <= 65535 for port in ports):
        raise RuntimeError("Public, chat, and voice ports must be distinct ports above 1023")

    processes = []

    def start(name, args, directory):
        print(f"single-server: starting {name}", flush=True)
        process = subprocess.Popen(args, cwd=ROOT / directory, env=env,
                                   start_new_session=True)
        processes.append((name, process))

    def shutdown(signum, _frame):
        raise Shutdown(128 + signum)

    for signum in (signal.SIGTERM, signal.SIGINT):
        signal.signal(signum, shutdown)
    try:
        for name, module, directory, port in (
            ("chat", "app:app", "pythonserver", env["CHAT_INTERNAL_PORT"]),
            ("voice", "main:app", "twilio_server", env["VOICE_INTERNAL_PORT"]),
        ):
            start(name, [sys.executable, "-m", "uvicorn", module, "--host", "127.0.0.1",
                         "--port", port, "--proxy-headers", "--forwarded-allow-ips", "127.0.0.1"],
                  directory)
        wait_for_apps(processes, env["CHAT_INTERNAL_PORT"], env["VOICE_INTERNAL_PORT"])
        start("celery", [sys.executable, "-m", "celery", "-A", "celery_worker", "worker",
                         "--loglevel=info", "--pool=threads", "--concurrency=8",
                         "--without-gossip", "--without-mingle", "--without-heartbeat"],
              "pythonserver")
        start("discord", [sys.executable, "discord_listener.py"], "pythonserver")
        start("proxy", [str(ROOT / ".render-bin/caddy"), "run", "--config",
                        str(ROOT / "deploy/render/Caddyfile"), "--adapter", "caddyfile"], ".")
        print("single-server: all five processes launched", flush=True)
        while True:
            ensure_running(processes)
            time.sleep(0.25)
    except Shutdown as exc:
        return exc.code
    except Exception as exc:
        print(f"single-server: {exc}", file=sys.stderr, flush=True)
        return 1
    finally:
        # Don't interrupt cleanup on a second termination signal.
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
        signal.signal(signal.SIGINT, signal.SIG_IGN)
        stop_processes(processes)


if __name__ == "__main__":
    sys.exit(main())

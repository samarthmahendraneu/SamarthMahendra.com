#!/usr/bin/env python3
"""Generate an Ed25519 agent keypair cleanly outside the git repository.

Usage:
  python3 scripts/agent_keygen.py --kid claude-desktop-2026 --scopes calls:read calls:trigger
"""

import argparse
import base64
import json
import os
from pathlib import Path
import secrets

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey


def b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def main():
    parser = argparse.ArgumentParser(description="Generate Ed25519 keypair for Luma Agent APIs")
    parser.add_argument("--kid", required=True, help="Key identifier, e.g. agent-primary-2026")
    parser.add_argument("--label", default="", help="Human-readable label for Discord/audit logs")
    parser.add_argument(
        "--scopes",
        nargs="+",
        default=["calls:read", "calls:trigger"],
        help="Permitted scopes (calls:read, calls:trigger)",
    )
    parser.add_argument(
        "--out-dir",
        default=os.path.expanduser("~/.config/luma-agent"),
        help="Private key directory outside the git repo (default: ~/.config/luma-agent)",
    )
    args = parser.parse_args()

    out_dir = Path(args.out_dir).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(out_dir, 0o700)

    priv_path = out_dir / f"{args.kid}.pem"
    if priv_path.exists():
        raise SystemExit(f"Refusing to overwrite existing key file: {priv_path}")

    private_key = Ed25519PrivateKey.generate()
    private_pem = private_key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    pub_raw = private_key.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )

    priv_path.write_bytes(private_pem)
    os.chmod(priv_path, 0o600)

    public_entry = {
        args.kid: {
            "public_key": b64url_encode(pub_raw),
            "scopes": args.scopes,
            "label": args.label or args.kid,
        }
    }
    signing_secret = secrets.token_urlsafe(48)

    print(f"\n[OK] Private key saved (chmod 600, NEVER commit this): {priv_path}")
    print("\n1) Render Environment Variable -> AGENT_PUBLIC_KEYS_JSON (safe public key only):")
    print(json.dumps(public_entry))
    print("\n2) Render Environment Variable -> AGENT_TOKEN_SIGNING_SECRET (if not already set):")
    print(signing_secret)
    print("\n3) Optional macOS Keychain storage instead of keeping PEM on disk:")
    print(f'security add-generic-password -U -a "{args.kid}" -s "luma-agent-key" -w "$(cat {priv_path})"')
    print("\n4) Run client SDK against Render:")
    print(f'AGENT_PRIVATE_KEY_PATH="{priv_path}" python3 scripts/agent_client.py --kid "{args.kid}" list-calls\n')


if __name__ == "__main__":
    main()

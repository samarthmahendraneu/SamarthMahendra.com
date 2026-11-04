#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
python -m pip install packaging -r twilio_server/requirements.txt -r pythonserver/requirements.txt

# Pinned official Caddy binary; no system packages or root permissions needed.
version=2.11.8
case "$(uname -m)" in
    x86_64) arch=amd64 ;;
    aarch64|arm64) arch=arm64 ;;
    *) echo "Unsupported architecture" >&2; exit 1 ;;
esac
mkdir -p .render-bin
archive="caddy_${version}_linux_${arch}.tar.gz"
base="https://github.com/caddyserver/caddy/releases/download/v${version}"
curl --fail --location --retry 3 "$base/$archive" -o ".render-bin/$archive"
curl --fail --location --retry 3 "$base/caddy_${version}_checksums.txt" -o .render-bin/checksums.txt
(cd .render-bin && sha512sum --check --ignore-missing checksums.txt)
tar -xzf ".render-bin/$archive" -C .render-bin caddy
chmod +x .render-bin/caddy
.render-bin/caddy validate --config deploy/render/Caddyfile --adapter caddyfile

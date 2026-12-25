#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
#
# Dev runner: ai-gateway as a HOST process (make ai-up / ai-down / ai-status), so it can use the host's Claude Code
# login and Ollama on 127.0.0.1:11434 without copying credentials into a container or reconfiguring Ollama.
# Binds only to the docker bridge gateway IP; the O3 nginx gateway reaches it via host.docker.internal (host-gateway).
# Not supervised: after a reboot run `make up` (or `make ai-up`) again.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
run="$root/.harness-tmp/ai-gateway"; pidf="$run/ai-gateway.pid"; logf="$run/ai-gateway.log"
mkdir -p "$run"

alive() { [ -f "$pidf" ] && kill -0 "$(cat "$pidf")" 2>/dev/null; }

# BUG-0395: local speech recogniser (asr/server.py, faster-whisper) in its own venv; /v1/transcribe uses it.
asr_venv="${AI_ASR_VENV:-$root/docker/data/asr-venv}"; asr_pidf="$run/asr.pid"; asr_logf="$run/asr.log"
asr_alive() { [ -f "$asr_pidf" ] && kill -0 "$(cat "$asr_pidf")" 2>/dev/null; }
asr_start() {
  if asr_alive; then echo "asr: already running (pid $(cat "$asr_pidf"))"; return 0; fi
  [ -x "$asr_venv/bin/python" ] || { echo "asr: not set up (make asr-setup): voice / dictation answers 503 transcribe_unavailable"; return 0; }
  cd "$here"
  HF_HUB_OFFLINE=1 $(command -v setsid || true) nohup "$asr_venv/bin/python" -m asr.server >>"$asr_logf" 2>&1 < /dev/null &
  echo $! > "$asr_pidf"
  sleep 1
  if asr_alive; then echo "asr: running on 127.0.0.1 (pid $(cat "$asr_pidf"), log $asr_logf)"
  else echo "asr: failed to start, see $asr_logf"; tail -5 "$asr_logf"; rm -f "$asr_pidf"; fi
}
asr_stop() { if asr_alive; then kill "$(cat "$asr_pidf")"; echo "asr: stopped"; fi; rm -f "$asr_pidf"; }

bridge_ip() {
  [ -n "${AI_GATEWAY_BIND_HOST:-}" ] && { echo "$AI_GATEWAY_BIND_HOST"; return; }
  docker network inspect bridge -f '{{(index .IPAM.Config 0).Gateway}}' 2>/dev/null || true
}

case "${1:-status}" in
  start)
    asr_start
    if alive; then echo "ai-gateway: already running (pid $(cat "$pidf"))"; exit 0; fi
    python3 -c "import yaml" 2>/dev/null || { echo "ai-gateway: needs python3 + PyYAML (pip install --user PyYAML==6.0.2); not started"; exit 1; }
    python3 -c "import PIL" 2>/dev/null || echo "ai-gateway: note: Pillow missing (pip install --user Pillow), the label check (/v1/med-label) stays off"
    command -v pdftoppm >/dev/null && command -v pdftotext >/dev/null && command -v pdfinfo >/dev/null || echo "ai-gateway: note: poppler-utils missing (apt install poppler-utils), PDFs to /v1/credential-extract answer 503 no_pdf_tool (photos still work)"
    [ -s "$root/docker/data/secrets/med-label-hmac.key" ] || [ -n "${AI_GATEWAY_MED_LABEL_KEY_FILE:-}" ] || echo "ai-gateway: note: no med-label key (make secrets), the label check (/v1/med-label) stays off"
    ip=$(bridge_ip)
    [ -n "$ip" ] || { echo "ai-gateway: could not find the docker bridge IP (set AI_GATEWAY_BIND_HOST); not started"; exit 1; }
    command -v "${AI_GATEWAY_CLAUDE_BIN:-claude}" >/dev/null || echo "ai-gateway: note: claude CLI not on PATH, the assistant will use Ollama, then rules"
    cd "$here"
    # SEC-1598: this is the dev runner, so the environment is dev unless the operator set one (production / other =
    # no cloud for staff documents; credextract.cloud_allowed refuses any value but dev|development|production).
    AGENTICMRS_ENV="${AGENTICMRS_ENV:-dev}" \
    AI_GATEWAY_BIND_HOST="$ip" AI_GATEWAY_PORT="${AI_GATEWAY_PORT:-8765}" \
    AI_GATEWAY_SESSION_URL="http://127.0.0.1:${AGENTICMRS_PORT:-${PORT:-80}}/openmrs/ws/rest/v1/session" \
      $(command -v setsid || true) nohup python3 -m app.server >>"$logf" 2>&1 < /dev/null &
    echo $! > "$pidf"
    sleep 1
    if alive; then echo "ai-gateway: running on $ip:${AI_GATEWAY_PORT:-8765} (pid $(cat "$pidf"), log $logf)"
    else echo "ai-gateway: failed to start, see $logf"; tail -5 "$logf"; rm -f "$pidf"; exit 1; fi
    ;;
  stop)
    if alive; then kill "$(cat "$pidf")"; echo "ai-gateway: stopped"; else echo "ai-gateway: not running"; fi
    rm -f "$pidf"
    asr_stop
    ;;
  asr-setup)
    # BUG-0395: idempotent. venv + pinned faster-whisper (asr/requirements.txt), then the public model weights once
    # (providers.asr.model -> providers.asr.server.model_dir). After this the recogniser runs offline.
    command -v python3 >/dev/null || { echo "asr-setup: needs python3"; exit 1; }
    [ -x "$asr_venv/bin/python" ] || python3 -m venv "$asr_venv" || { echo "asr-setup: python3 -m venv failed (apt install python3-venv)"; exit 1; }
    "$asr_venv/bin/pip" install -q -r "$here/asr/requirements.txt"
    (cd "$here" && "$asr_venv/bin/python" -m asr.server --download)
    ;;
  status)
    if alive; then echo "ai-gateway: running (pid $(cat "$pidf"))"; else echo "ai-gateway: not running"; fi
    if asr_alive; then echo "asr: running (pid $(cat "$asr_pidf"))"; else echo "asr: not running"; fi
    ;;
  *) echo "usage: $0 start|stop|status|asr-setup"; exit 2 ;;
esac

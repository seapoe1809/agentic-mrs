#!/usr/bin/env bash
# Auto-apply knowledgebase edits: polls knowledgebase/**/*.json every 10 s.
# Billing / labs / attribute-type changes -> make kb-reload (backend restart).
# providers.json changes -> make seed (REST, no restart).
cd "$(dirname "$0")/../.." || exit 1
sum() { find knowledgebase -name '*.json' -not -path '*/generated/*' -not -name providers.json -print0 | sort -z | xargs -0 cat | md5sum; }
psum() { md5sum knowledgebase/credentialing/providers.json; }
last=$(sum); plast=$(psum)
echo "Watching knowledgebase/ (Ctrl-C to stop)"
while true; do
  sleep 10
  now=$(sum); pnow=$(psum)
  # SEC[P2|PAYMENT|SEC-0012]: any edit to billing/lab JSON (incl. status draft) is applied to the running system with no audit record of who changed prices/ranges and no approval check — production needs signed-off, audited, versioned releases only
  if [ "$now" != "$last" ]; then
    echo "[$(date '+%F %T')] knowledgebase changed"
    if make --no-print-directory kb-check; then make --no-print-directory kb-reload; else echo "invalid; not applied"; fi
    last=$now
  fi
  if [ "$pnow" != "$plast" ]; then
    echo "[$(date '+%F %T')] providers.json changed"
    make --no-print-directory kb-check && make --no-print-directory seed
    plast=$pnow
  fi
done

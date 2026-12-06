#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
#
# Re-pin the upstream O3 images (gateway, frontend, backend) in docker/compose.agenticmrs.yml (TASK-0032).
# Usage: docker/repin-images.sh [TAG]   (default nightly = upstream main builds; qa only moves on release-candidate cuts)
# Pulls <image>:TAG, rewrites the "image:" line to <image>:TAG@<digest>, prints old -> new. Then recreate the stack
# (make up) and re-run the checks. After bumping the gateway, re-diff docker/gateway/agenticmrs-default.conf.template
# against the upstream gateway/default.conf.template.
set -euo pipefail
cd "$(dirname "$0")"
TAG="${1:-nightly}"
F=compose.agenticmrs.yml
for svc in gateway frontend backend; do
  img="openmrs/openmrs-reference-application-3-$svc"
  docker pull -q "$img:$TAG" >/dev/null
  digest=$(docker image inspect "$img:$TAG" --format '{{range .RepoDigests}}{{println .}}{{end}}' | grep -m1 "^$img@" | cut -d@ -f2)
  [ -n "$digest" ] || { echo "no repo digest for $img:$TAG" >&2; exit 1; }
  old=$(grep -oE "image: $img:[^ ]+" "$F" | cut -d' ' -f2)
  [ -n "$old" ] || { echo "no image line for $img in $F" >&2; exit 1; }
  new="$img:$TAG@$digest"
  sed -i.bak "s|image: $old|image: $new|" "$F" && rm -f "$F.bak"
  echo "$svc: ${old#*@} -> $digest ($TAG)"
done
echo "Pinned. Next: make up, then make gates + smoke/e2e. Note the old digests above to roll back."

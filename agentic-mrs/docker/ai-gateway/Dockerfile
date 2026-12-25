# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
# ai-gateway (TASK-0012, ADR 0006): stdlib HTTP server + PyYAML. Runs with network_mode: host (see compose overlay).
FROM python:3.12-slim@sha256:a39549e211a16149edf74e5fdc9ef03a6767e46cd987c5048b6659b6c9904c94
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /srv
# TASK-0077 /v1/credential-extract: poppler CLIs (pdfinfo, pdftotext, pdftoppm) read untrusted PDFs in a limited child
# process (SEC-1595). Separate executables (GPL), not linked into the gateway.
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app
COPY prompts ./prompts
COPY config.yaml .
USER 65534:65534
CMD ["python", "-m", "app.server"]

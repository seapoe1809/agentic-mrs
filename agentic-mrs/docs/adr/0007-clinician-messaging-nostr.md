<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.
-->
# ADR 0007: Clinician messaging over Nostr (NIP-17) + mailto: email

Date: 2026-12-04 · Status: accepted for dev (project owner, 2026-12-04, TASK-0021: "use nostr to send texts so each provider will get a nostr id and mailbox"). Key custody and PHI-in-messages are dev-only and SEC-tagged; hardened before production.

## Decision
- **Relay:** self-hosted `scsibug/nostr-rs-relay:0.9.0` (digest-pinned) in `docker/compose.agenticmrs.yml`, volume `relay-data`, no host port. The gateway proxies it as a websocket at `/relay` (overlay template). Open relay in dev (SEC-0210).
- **Identity:** every provider gets a secp256k1 keypair (`make seed-nostr`, idempotent). The npub is the provider attribute "Nostr public key" (uuid `a9e1c021-…-0001`, Initializer CSV in `docker/initializer/attributetypes/` + REST fallback). Email = person attribute "email" (synthetic `…@example.org`).
- **Key custody (DEV ONLY):** secret key in the user property `agenticmrs.nostr.nsec` (the phone reads it from the session) and in the gitignored `docker/data/nostr/dev-keys.json` (chmod 600) for providers without a login. A user without a key gets one generated on the phone on first open of Messages; the npub is published to the provider record when the user may edit providers, otherwise `make seed-nostr` copies it (the user property wins). SEC-0213 / SEC-0219 (P1). Production: device keystore or NIP-46 remote signer.
- **Protocol:** NIP-17 private DMs (kind 14 rumor → kind 13 seal → kind 1059 gift wrap, NIP-44). One rumor is sealed to the recipient and to the sender (nostr-tools' `wrapManyEvents` would make a separate rumor per copy and lose the recipient on the sender copy). NIP-04 is not used: verified working against the relay, so no fallback was needed.
- **Email:** `mailto:` with a subject only; nothing from the chart is ever put in an email automatically. "Message about this patient" attaches only a chart link (patient UUID path).
- **Assistant:** `send_message {to, text}` is a write tier (`one_tap`): the phone opens the thread prefilled; only the human's Send tap sends. The recipient must be in the user's words and must not be a patient (gateway-enforced).

## Consequences
- Messages are in memory on the phone (no offline cache); unread state = per-colleague last-read timestamps in localStorage.
- Production needs: relay auth (NIP-42 + provider allow-list), retention/encryption of the relay volume, wss://, key custody off the server, message audit metadata, a messaging privilege (currently `[]`).

<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.
-->
# Runtime encryption key rotation (runbook, DEV, 2026-12-24, SEC-1787)

## What the key is
OpenMRS core keeps an AES key and IV in `encryption.key` and `encryption.vector` in
`/openmrs/data/openmrs-runtime.properties`, inside the backend data volume. Core's `Security.encrypt` / `decrypt` use them.
On this distro only one module stores values with them: the **authentication module's TOTP secrets** (user properties).
This was checked by scanning every installed module and core on 2026-12-24.
- Passwords and secret answers are salted hashes, so the key does not touch them.
- The episodes module, Nostr keys (`agenticmrs.nostr.nsec`, stored in clear, SEC-0401) and the credentialing files do not
  use the key.
- The dev DB holds 0 TOTP secrets, because 2FA is not configured.

## Why rotate
On 2026-12-24 an agent printed the dev values into a local session log (SEC-1787). It was a dev key with synthetic data,
and nothing was committed. Rotate whenever the key may have been seen, and give every new deployment its own key.

## Impact
| What | Effect |
|---|---|
| TOTP secrets (authentication module) | Cannot be decrypted after the rotation, so those users must re-enrol. The script refuses while any exist, unless you pass `--force` |
| Signed-in sessions | The backend restart signs everyone out (phones show the sign-in screen) |
| ui-tester / Playwright run | Breaks. The script refuses while a Playwright container is running, unless you pass `--force` |
| DB dumps in `docker/data/backups` | Not affected (the key is not in the DB). A dump restored onto a backend with a different key loses only TOTP secrets |
| `clone_stack.sh` | Copies the live runtime properties, so the next clone gets the new key |

## Procedure (dev)
1. `make rotate-dev-key ARGS="--check"` prints counts only (encryption lines present, TOTP secrets, Playwright containers)
   and changes nothing.
2. Pick a quiet moment with no ui-tester run. Then run `make rotate-dev-key ARGS="--yes --restart"`, or leave out
   `--restart` and run `docker restart agenticmrs-backend-1` yourself.
   - The new 16-byte key and vector come from `os.urandom`.
   - The file goes container → pipe → container. Nothing is written on the host, and no value is printed.
   - The old file is kept in the volume as `openmrs-runtime.properties.bak-<UTC>` with mode 600.
3. Check the backend. Wait for it to be healthy, then sign in on the phone. `GET /ws/rest/v1/session` must answer 200.
4. Delete the backup: `docker exec agenticmrs-backend-1 sh -c 'rm /openmrs/data/openmrs-runtime.properties.bak-*'`.
   - To undo instead, before you delete it, use the `undo:` line the script printed: copy the backup back, then restart.

Never `cat`, `grep` or `docker cp` the runtime properties into a terminal, a log or an agent session. Read it only
through a pipe that does not print it, as the script and `clone_stack.sh` do.

## Production (not this script)
- The script refuses when `AGENTICMRS_ENV=production`.
- Each deployment gets a fresh key from the secret store, written into the runtime properties at deploy time.
- The runtime properties file is mode 600, owned by the backend user, and kept outside agent reach. A deny rule like the
  one for `.env` is a human decision, recorded in harness/board/DEFERRED.md.
- Rotate on suspected exposure. Re-enrol TOTP users afterwards, or re-encrypt their secrets with a migration tool, if 2FA
  is live.

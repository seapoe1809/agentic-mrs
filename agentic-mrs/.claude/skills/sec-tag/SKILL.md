---
name: sec-tag
description: Security tagging convention for AgenticMRS — how to write, update and remove SEC[...] tags marking code that must be hardened before production. Use whenever writing code that touches PHI, auth, payments, AI calls, secrets or logging.
---
# SEC tags

Tag format (in any comment syntax, on the risky line or the line directly above):

```
SEC[<severity>|<category>|<id>]: <what is missing and why>
```

- **severity**: `P1` exploitable / PHI exposure · `P2` control required before production · `P3` defence-in-depth · `P4` hygiene
- **category**: `AUTHN AUTHZ PHI-ACCESS PHI-AT-REST PHI-IN-TRANSIT AUDIT INPUT CRYPTO SECRETS PAYMENT AI-PROMPT AI-OUTPUT DEPENDENCY LOGGING`
- **id**: `SEC-NNNN`, unique across the repo. Get the next id: `harness/gates/sec-tags.sh --next-id`
- Optional owner/status suffix: `... (owner: billing)`; status lives in the register.

Examples:
```java
// SEC[P2|AUDIT|SEC-0007]: patient chart read not written to access audit log
```
```ts
// SEC[P1|PHI-ACCESS|SEC-0012]: search returns full Patient resource; restrict fields by persona
```

## Rules
- Tag when you knowingly leave a gap; don't tag hypothetical issues everywhere.
- Fixing the gap → delete the tag in the same change.
- Never downgrade severity without security agent agreement.
- `harness/gates/sec-tags.sh` fails on: malformed tags, unknown category, duplicate ids, and untagged risky patterns (raw SQL concatenation, direct LLM vendor SDK use outside ai-gateway, logging of obvious PHI fields).
- Production gate (`make gates-prod`): zero open P1/P2.

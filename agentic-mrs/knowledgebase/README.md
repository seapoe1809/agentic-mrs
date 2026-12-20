# Knowledgebase

Human-editable source of truth for content the system loads automatically. Replaces CPT (no AMA license needed).
Edit JSON here → `make kb-sync` → OpenMRS picks it up (via the Initializer module; see `sync/`).

| Folder | File | What it controls | Loaded into OpenMRS as |
|---|---|---|---|
| `billing/` | `unit-rates.json` | Money value of 1 work unit per currency (e.g. 1 unit = ₹5000 or $100) and the active currency | `jsonkeyvalues` + every price in `cashieritemprices` |
| `billing/` | `work-units.json` | Billable encounter codes (OP-NEW = 2 units, OP-FU = 1, IP-D1 = 2, IP-FU = 1) | `billableservices` + `cashieritemprices` |
| `billing/` | `modifiers.json` | Procedure / circumstance modifiers that add units | `billableservices` + `cashieritemprices` |
| `billing/` | `payment-modes.json` | Cash, card, UPI, insurance, Bitcoin… + `retire_stock`: billing-module stock modes retired (BUG-0081) | `paymentmodes` (retire rows = `Void/Retire`) |
| `labs/` | `reference-ranges.json` | Standard adult lab ranges (normal / critical / absolute), by sex where needed | `conceptreferencerange` (on CIEL concepts) |
| `labs/` | `lab-catalog.json` | Unit-duplicate lab concepts the phone hides (aliases) + quick-order lab sets ("Diabetes review"), cited, draft | frontend config `labAliases`, `labSets` (served, no restart) |
| `labs/` | `critical-notification.json` | Critical-result notification record (TASK-0046, ADR 0010): obs-group concepts, methods (verbal → read-back expected), draft | frontend config `criticalNotification` (concepts: `docker/initializer/concepts/agenticmrs-critical-notification.csv`) |
| `clinical/` | `guardian-consent.json` | Child's parent / lawful guardian (TASK-0048, ADR 0012): which relationship types count as guardian (Guardian/Ward, Parent/Child; guardian = person A), age below which a patient is a child, guardian phone attribute, consent record (decision, scope, given by, verification), cited, draft | frontend config `guardian` (concepts: `docker/initializer/concepts/agenticmrs-guardian-consent.csv`) |
| `clinical/` | `order-defaults.json` | Medicine order form (BUG-0078): dosage form -> route (CIEL), one-tap chip shortlists of the server's units / routes / frequencies / durations, order sentences (empty until clinical sign-off), cited, draft | bundled by the phone UI (`resources/order-defaults.ts`; rebuild the UI after a change) |
| `clinical/` | `flowsheet-fields.json` | Vitals+ field set: groups (vitals, glucose, intake & output, mental status, CIWA-Ar), enabled/order, units, min/max, score items + bands, per-location presets | frontend config `flowsheet` (concepts: `docker/initializer/concepts/agenticmrs-flowsheet.csv`) |
| `clinical/` | `consult-services.json` | Internal consult services (TASK-0072, ADR 0017): the service list (one concept set; GP `agenticmrsepisodes.consult.serviceConceptSetUuid`), the provider attribute type "Consult service" (who answers for a service), urgency labels (ids fixed by the server), cited, draft | concepts: `docker/initializer/concepts/agenticmrs-consult-services.csv` (kb-check keeps them in step); `attributetypes/agenticmrs-consult-services.csv` (Provider, Concept datatype); frontend config `consult`; services served by `GET /agenticmrs/consult/services` |
| `clinical/` | `medication-administration.json` | Medicine doses (MAR, TASK-0074 / TASK-0075, ADR 0018): CMS timing windows (time-critical ±30 min, more than daily ±60, daily or less ±120), ward times per frequency, frequency name → schedule, time-critical and ISMP high-alert word lists (with route limits), paediatric weight limits, `second_check.mode` (off / ai_label default / optional / required_for_high_alert), label-check word lists; cited, draft | global property `agenticmrsepisodes.mar.config` (`generated/globalproperties/agenticmrs-mar.xml`, with the active classes of `allergy-cross-reactivity.json`); the episodes module refuses dose saves without it. Concepts: `docker/initializer/concepts/agenticmrs-mar.csv` |
| `ui/` | `buttons.json` | Button catalogue (TASK-0060): every phone action with screen, location, function, writes, endpoint, privileges, sources. `buttons` = persona switches (`gated`, 1 shown / 0 hidden per persona; persona = existing O3 role names; no match = `default` (1)); `catalogue` = actions without a switch yet; `nav` = navigation only. Display only, the server still checks every request | frontend config `buttons` (switches only) + readable view `docs/design/button-catalogue.md` (written by kb-sync) |
| `credentialing/` | `attribute-types.json` | Credential fields on providers (licence no., council, expiry, …) | `attributetypes` (Provider) |
| `credentialing/` | `providers.json` | Credentialed doctors, nurses and other staff (**synthetic in dev**) | REST loader `sync/load_providers.py` |

## Rules
- Every file has `version` and `status` (`draft` | `approved`). Clinical files (labs) and money files (billing) need human sign-off: set `approved_by` + `approved_on`.
- Codes and UUIDs are **stable**: never reuse or renumber; retire with `"active": false`.
- Price = `units × rate[active_currency]`; never type prices by hand.
- `make kb-check` validates everything (`sync/kb_sync.py --check`); it runs as a gate. When OpenMRS is reachable it also compares lab units with the concept units (BUG-0003); offline it prints SKIP.
- Dev data only: providers in `providers.json` are fictitious.

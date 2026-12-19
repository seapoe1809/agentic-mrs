# ADR 0015: Pending orders and cosign: the basket is held in a module table until the named cosigner signs

Date: 2026-12-19 · Status: proposed (schema, TASK-0070; the owner asked for cosign on 2026-12-19; security reviews SEC-1460..1463)

## Context
PERSONAS.md §5 says a nurse's order must not reach the lab, the pharmacy or the active order list until a doctor
cosigns it (mode `hold_until_cosigned`). O3 has no cosign. Core `Order` has no "draft" state that every reader
(fhir2, lab, pharmacy, order lists) would skip, so an unsigned core order would leak.

## Decision
1. **A separate store, not an OpenMRS Order.** Table `agenticmrs_pending_order` (episodes module 1.4.0) holds the
   basket as JSON: the exact encounter payload the phone POSTs to `/encounter` today (drug and test orders, care
   setting, dosing). Only NEW and REVISE orders. Stopping orders does not go through cosign. Obs and other encounter
   fields are refused. Each transition (SUBMITTED, EDITED, COSIGNED, RETURNED, WITHDRAWN) is a row in the append-only
   `agenticmrs_pending_order_event`.
2. **Cosign creates the real encounter in one transaction.** The REST module's own Encounter resource converts the
   payload (the same code path as POST /encounter), and the module service saves it with core
   `EncounterService.saveEncounter`. The pending row is updated in the same transaction. A `SELECT ... FOR UPDATE` on
   the row serialises concurrent cosigns. A second cosign returns the first result, so cosign is idempotent.
3. **Orderer = the cosigning provider.** The server overwrites `orderer` on every order and rebuilds the encounter
   providers. **The submitter is recorded as a second encounter provider**, with the encounter role in GP
   `agenticmrsepisodes.cosign.submitterEncounterRoleUuid` (empty = core "Unknown" role). We chose this over an obs or
   an attribute: it needs no concept, the chart already shows it, and it is the same pattern as the mid-level
   "Supervising provider" (§6). The pending row (`cosigned_encounter_id`, `submitted_by`) is the authoritative link.
4. **Who may decide: only the named cosigner, or an admin.** The cosigner is chosen at submit time and must then be
   eligible: a non-retired provider whose user holds `AgenticMRS: Cosign Orders` and `Add Orders` through any role or
   inherited role. Cosigning or returning needs the same two privileges and a provider record. The caller must also be
   the named cosigner, or hold the new `AgenticMRS: Cosign Any Order` (admin override; super users hold it). An admin
   acts as their own provider, and the named cosigner stays on the row. Nobody cosigns their own submission, admin
   included. Any eligible doctor was rejected: it would let a nurse's choice be overridden silently, and the inbox
   would no longer belong to one person.
5. **Edit and cosign** keeps the submitted basket unchanged. It stores the basket actually ordered and a positional
   diff (`changed` field / from / to, `added`, `removed`). An edit with no clinical change counts as a plain cosign.
6. **Duplicate-safe submit** follows ADR 0014: the client uuid is the row uuid. A retry by the same user for the same
   patient returns the same row.

## Consequences
- Pending orders are invisible to fhir2, lab, pharmacy and the O3 order basket by construction.
- The basket JSON is PHI outside the order tables' controls: SEC-1462 (retention, at rest). Reads are not scoped to
  the parties: SEC-1460. The admin override needs a reason and an alert: SEC-1461. Reads are not audited: SEC-1463.
- Active-then-cosign (verbal orders) is not built. It needs the owner's decision.

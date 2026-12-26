# Order templates (TASK-0084, ADR 0021 draft)

Status: **built (phone, jest), not deployed; needs ui-tester VERIFY + human review** · Owner: humanizer

Admins build standard order templates on the phone. Clinicians see them as one-tap chips on New order, so a common
order (a tablet course, a STAT test, a physiotherapy review) is filled in with one tap and then checked, reviewed and
signed as before. Phone only, under **Settings**; no desktop link. Smoother design system (ADR 0004), ADR 0008 targets
(48 px hits), copy guide (plain words; state = icon / tick + word, never colour alone).

Code (`src/frontend/esm-agenticmrs-ui/src/`): `resources/order-templates.resource.ts` (stock REST, parse, template JSON,
checks, picks, save = create + retire, version chain), `order-templates/settings-entry.component.tsx`,
`order-templates/order-templates-home.component.tsx` (list + screen), `order-templates/template-form-sheet.component.tsx`
(New / Edit), `order-templates/template-sheets.component.tsx` (detail, Retire, History), `order-templates/order-templates.scss`.
Order form picks: `chart/order-new.component.tsx` (`useOrderTemplatePicks`, `templateBlock`). Route `/settings/order-templates`.
Button `settings.orderTemplates` (catalogue, `knowledgebase/ui/buttons.json`; `super_admin.json` `privileges.for_screens`).
Tests: `src/task-0084.test.tsx`. Kit: AppShell (fab), Section, List/ListRow, Field, ChipPick / ChipChoices / ChipButton
(the order form's own chips), Segmented, SwitchRow, ChoiceList, Sheet, Alert, EmptyLine, SkeletonList.

## Storage (probed live 2026-12-24, ordertemplates 2.2.0)
Stock `order_template` via `/ws/rest/v1/ordertemplates/orderTemplate`; no new table, no module build.
- `GET ?v=custom:(uuid,name,description,retired,retireReason,concept:(uuid,display),drug:(uuid,display,strength,dosageForm:(uuid,display)),template,auditInfo)&limit=100`
  (active only); `&includeAll=true` adds retired rows (History). `?drug=<uuid>` and `?concept=<uuid>` filter (non-retired);
  `?concept=` also returns drug templates of that concept, so the phone filters by kind.
- `POST {name, description, concept, drug?, template: "<JSON string>"}` -> 201 (super_admin). doctor / nurse -> 403
  "Privileges required: Manage OrderTemplates".
- `DELETE /{uuid}?reason=` -> 204 (stock retire; again -> 204, so Retry is safe). `?purge=true` is never sent.
- `auditInfo` (custom rep) gives creator / dateCreated / retiredBy / dateRetired / retireReason. `v=full` has no auditInfo.
- One row = one orderable: `concept` (drug concept, test concept, or config `orders.otherConceptUuid` for Other), `drug`
  for medicines. `template` JSON: drug = the O3 simple drug template
  (`type https://openmrs.org/order/template/drug/simple/v1`, `dosingType`, `dosingInstructions.{dose,units,route,frequency}`
  lists of `{value, valueCoded, default}`, `asNeeded`, `asNeededCondition`; matched from memory of O3
  `esm-patient-medications-app` `OrderTemplate`, no web check in this run) + `agenticmrs {v, kind, duration, durationUnits,
  quantity, quantityUnits, instructions, replaces}`; test / Other = `type agenticmrs/order/template/test/v1`,
  `agenticmrs {v, kind, urgency, instructions (test), text (Other), replaces}`.
- Versioned: Edit = new row (`replaces` = old uuid), then retire the old one with `replaced by <new uuid>`. Who / when = stock
  audit columns of each version. Content is never edited in place from the phone.
- BUG-0386: `name` is UNIQUE in the table (Liquibase `unique="true"`), retired rows included, case-insensitive (live probe
  2026-12-24: a reused name = 500 `Duplicate entry … for key 'name'`). Save first reads every name
  (`?includeAll=true&v=custom:(uuid,name,retired)`, paged by 100). Another active template with the name = refused before
  anything is written. Else the name is freed by a name-only `POST /{uuid} {name}` (works on retired rows too, 200) to
  `<name> (old version yyyy-mm-dd <first 8 of uuid>)`, for the old version (Edit keeping the name) and any retired holder;
  then the create under the original name, then the retire. Lists and History show the name without the suffix. Create
  fails -> the old version gets its name back (best effort); a retry renames again by uuid (harmless).

## Persona and access
| Who | Sees | Can change |
|---|---|---|
| `Manage OrderTemplates` (super_admin) | Settings › Ordering › Order templates | New, Edit (new version), Retire (reason), History |
| ordering personas (`View OrderTemplates`: doctor, mid-level, nurse, pharmacist) | template chips on New order / Send for cosign / Cosign | nothing |
| everyone else, or an unknown privilege list | no Settings row; the route says "Only a clinic admin can manage order templates." | nothing |

## 1. Settings row
Section **Ordering** › row **Order templates** · "Standard doses and test choices clinicians tap when they order." ›.
Drawn only with the privilege; nothing is fetched for anyone else.

## 2. Order templates (list)
- Purpose: find, add, change and retire templates. Data: active templates, grouped **Medicines (n) / Tests (n) / Other (n)**,
  A-Z; row = name + one-line summary ("1 Tablet · Oral · Twice daily · 5 Days"). "Search templates" filters name, summary
  and item name. FAB **New template** (thumb zone).
- Row tap -> detail sheet: For (item), Fills in (summary), Saved (time by name); note "Clinicians see it as a chip after
  they pick this item. Nothing is chosen for them; they check, review and sign." Footer **Edit** · **Retire** · **History**.
- States: loading skeleton "Loading order templates"; error "Order templates didn't load. Try again." + Retry; empty "No
  order templates yet. Add one: clinicians then fill in that order in one tap, and still check and sign it." + **Add the
  first template**; no match "No template matches "x"."; offline "Offline. Connect to add or change templates." (writes off);
  no privilege (above).

## 3. New / Edit template (sheet)
- New starts with **What is it for?** Medicine · Test · Other (nothing chosen). Edit keeps the kind.
- Medicine: Search medicines (2+ letters, formulary) -> product (required; Change). Picking it fills, only where empty, the
  dose unit, route and dispensing unit from the product (BUG-0078 rule). Dose (required, > 0), Unit (required), Route,
  How often (required), For how long (3 / 5 / 7 days chips + Other = number + Duration unit), Quantity to dispense
  (optional, "Leave empty to work it out on each order from dose, how often and how long.") + Dispensing unit, As needed
  (PRN) switch + As needed for (required when on, ISMP), Instructions (optional). Chips = knowledgebase shortlists of the
  server's own options + "More…" with every option.
- Test: Search tests (the orderable test set) -> test; Urgency Routine · STAT; Instructions (optional).
- Other: Order words (required, ≤ 250, "Sent as written, for example "Physiotherapy review"."), Urgency. No instructions
  field (the Other order has none). Without `orders.otherConceptUuid`: "Other orders are not set up on this server. Ask
  your system administrator."
- **Template name** (1..255): filled in from the content until typed over ("Paracetamol 500mg 1 tablet oral twice daily 5
  days"); hint "Filled in from the content. Clinicians see this on the chip." Description = the one-line summary.
- Checks before Save (deterministic, no clinical judgement): the needed fields; dose and quantity finite and > 0 (stored as a
  number: "5", never "5.0"; "0.5", never ".5"); PRN reason with PRN; only coded values the server lists (else "This choice
  is not on this server any more. Choose again."). Same name as another active template (any item, any case) = field
  error, shown as it is typed, Save blocked: "Another template already has this name. Choose a different name." (BUG-0386:
  the server refuses it; a retired template's name is fine, it is freed on Save).
  No dose-range check exists in the order form and none is added here.
- **Dose notice** (BUG-0397; draft rule, not clinically approved): the order form's notice (`orders-results.md`), under Unit, on
  New and on opening Edit: "500 tablets per dose?" with **Change to 1 Tablet** / **Change to 500 Milligram**. Save is never
  blocked. A quantity typed on the template is kept; the line after the tap says to check it. A stored template with such a
  dose shows the same notice on the order form when its chip is tapped.
- Large count per dose (TASK-0089 O5; draft rule, not clinically approved): "1000 tablets per dose is 500,000 mg. Check the
  dose." No Change button; Save is never blocked.
- Another kind with something entered asks the same question (BUG-0431).
- Closing with something entered or changed asks "Discard what you entered?" (H9); untouched, or only the kind chosen, closes
  at once. The sheet stays while saving.
- Footer Cancel · **Save template**. Saved -> toast "Template saved. Clinicians see it when they order." Edit whose retire
  failed -> alert "The new version is saved, but the old one is still active. The order form on the phone offers only the new one. Retire the old one too." +
  **Retry**. 403 -> "Only a clinic admin can manage order templates."; the server's duplicate-name refusal ->
  "Another template already has this name. Choose a different name." (never the 500 text); other -> "The template wasn't
  saved. Check your connection and try again."

## 4. Retire (sheet)
"Retire <name>?" · "Clinicians stop seeing it at once. Orders already made are not changed. It stays in History with your
reason." Reason chips **No longer used · Content is wrong · Duplicate · Other** (Other -> "Other reason" text, required).
Footer Keep template · **Retire template** (danger). Toast "<name> retired. Clinicians no longer see it."

## 5. History (sheet)
Versions, newest first: "Version n (in use)" / "Version n", the name and summary of that version, "Created|Changed <time>
by <name>", and for a retired version "Retired <time> by <name>: <reason>" (`replaced by <uuid>` reads "replaced by a newer
version"). Read only. Loading / error / "No versions found."

## 6. On New order (clinicians)
See `orders-results.md` "Order templates on the New order form": chips under "Templates (tap to fill in)" before the
knowledgebase "Common doses", never pre-selected, tap fills + says which fields, everything editable, not on Renew /
Change, Review -> Sign unchanged, allergy / duplicate / basket checks unchanged, the order does not reference the template.

## Tap budgets (tests in `src/task-0084.test.tsx`)
| Journey | Taps |
|---|---|
| New medicine template: Settings, Order templates, New, Medicine, product, (dose typing), frequency chip, duration chip, Save | **8** + typing |
| Edit: row, Edit, one chip, Save | **4** |
| Retire: row, Retire, reason chip, Retire template | **4** |
| Clinician J6T (lab + tablet with a template) | **9** (J6 today 12) |

## Accessibility
Chips 48 px with tick + `aria-pressed` (chosen state never by colour only); groups are fieldsets with legends ("Templates
(tap to fill in)", "Reason", "How often"); errors named under their field; sheets trap focus and close on Back. Axe at
390x844 + 360x800 light / dark is a ui-tester (Playwright) check; jest has no axe here.

## Not built / handoffs
- Admin-built order **sets** (groups of templates), review-due dates (Joint Commission MM.04.01.01 periodic review), a
  pharmacist / P&T reviewer persona (roles change), weight-based templates. Shipped knowledgebase sentences stay separate
  (draft until clinical sign-off).
- SEC-1826 (P3 AUDIT): stock REST still allows in-place `POST /{uuid}`. SEC-1827 (P3 INPUT): template JSON not validated
  server-side. Tag only.
- Sources (from memory, re-check links before production): ISMP Guidelines for Standard Order Sets (2010) and for Safe
  Electronic Communication of Medication Information (2019); Joint Commission MM.04.01.01; ONC 45 CFR 170.315(a)(1) CPOE;
  HL7 FHIR R4 Dosage / MedicationRequest.dosageInstruction; Cerner order sentences, Epic order composer defaults.

## Leaving and lost replies (2026-12-26)
- The sheet closes at any time while it saves ("Don't wait"). Not saved: the message at the top of every screen shows what was entered, and
  "Open the form" opens it again with everything in it (this phone, this user, until the page is loaded again).
- An Edit whose old version was not retired: the list shows "Two versions of "{name}" are active. The order form offers only the new one." until it is done, on
  every phone and after a reload. **Retire the old version** does only that step.
- No answer: the phone looks on the server first (an Edit: the version that replaces the old one; New: same name and content as this form sent).
  Save again never makes a second version. A newer version with other content: nothing is written, and the sheet says so.

## Versions in the order form (BUG-0527)
- Only the newest version is offered. If the phone cannot tell which is newest, both are shown as "{name} (saved {date})".
- Every tap asks the server for the list again (BUG-0541). Changed: nothing is filled in, and it says so.
  No answer in 4 seconds: filled in, with "this template may be an old version (saved {date}). Check every field."
- Review repeats it ("It may be an old version. Check the dose.") until the prescriber taps "The dose is right" or edits the dose. It never blocks Sign.
- A save that broke off leaves "{name} (old version ...)". 4 seconds after an admin opens the list the phone puts the name back, if no newer version exists (BUG-0560).

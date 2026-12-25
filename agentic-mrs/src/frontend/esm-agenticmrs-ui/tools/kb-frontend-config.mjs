/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Builds dist/agenticmrs-ui-config.json (O3 frontend config for this module) from the knowledgebase,
 * which stays the single source for rates, units, modifiers and currency (CLAUDE.md). Nothing is typed
 * here: values are copied from knowledgebase/sync/generated/jsonkeyvalues (output of `make kb-sync`)
 * and knowledgebase/billing/{modifiers,unit-rates}.json. Missing inputs -> empty billing config, so the
 * checkout shows "Prices aren't set up" instead of a guessed price.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../..');
const kb = (p) => resolve(repo, 'knowledgebase', p);
const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null);

const keyValues = readJson(kb('sync/generated/jsonkeyvalues/agenticmrs-billing.json')) ?? {};
const modifiers = readJson(kb('billing/modifiers.json'));
const rates = readJson(kb('billing/unit-rates.json'));

const billing = { keyValues };
if (modifiers?.status === 'approved') {
  billing.modifierCodes = (modifiers.modifiers ?? []).filter((m) => m.active).map((m) => m.code);
}
const currency = keyValues['agenticmrs.billing.currency'];
const decimals = rates?.rates?.[currency]?.decimals;
if (Number.isInteger(decimals)) {
  billing.currencyDecimals = decimals;
}

// TASK-0039 #1: the drug classes the chart assistant uses (ai-gateway chart_agent.py) feed the order form's allergy
// check too: one list, two readers. Draft content is copied as well: a flag never blocks, and missing it is the worse
// failure (clinical sign-off pending; the file's own status says so).
const allergy = readJson(kb('clinical/allergy-cross-reactivity.json'));
const allergyClasses = (allergy?.classes ?? [])
  .filter((c) => c && c.active !== false && typeof c.name === 'string')
  .map((c) => ({ name: c.name, aliases: c.aliases ?? [], members: c.members ?? [] }));

// TASK-0039 #11: provider attribute types for the printed prescription (credentialed staff, knowledgebase).
const att = readJson(kb('credentialing/attribute-types.json'));
const attUuid = (key) => (att?.types ?? []).find((x) => x.key === key)?.uuid ?? '';
const prescription = {
  qualificationAttributeTypeUuid: attUuid('qualification'),
  registrationAttributeTypeUuid: attUuid('license_number'),
  registrationAuthorityAttributeTypeUuid: attUuid('license_authority'),
};

// TASK-0039 #12: lab display names from the approved reference-range list ("HbA1c" for CIEL 159644): shown in search,
// basket and Results, with the full concept name as a sub-line. Concept uuid = CIEL number padded with "A" (kb_sync).
const ranges = readJson(kb('labs/reference-ranges.json'));
const labDisplayNames = {};
for (const r of ranges?.status === 'approved' ? (ranges.ranges ?? []) : []) {
  if (Number.isInteger(r?.ciel) && typeof r.test === 'string') {
    const uuid = String(r.ciel) + 'A'.repeat(36 - String(r.ciel).length);
    labDisplayNames[uuid] ??= r.test;
  }
}

// BUG-0341: how old a child's weight may be before the phone asks for a new one: the limits the server's dose guard uses
// (kb-sync writes the same file to agenticmrsepisodes.mar.config). Copied while draft, as the server does. Missing = the
// phone flags any weight that is not from today.
const marKb = readJson(kb('clinical/medication-administration.json'));
const maxAge = marKb?.paediatric?.weight_max_age_days;
const paediatric =
  maxAge?.under_1_year > 0 && maxAge?.default > 0
    ? { weightMaxAgeDays: { under1Year: maxAge.under_1_year, from1Year: maxAge.default } }
    : undefined;

// BUG-0356: how far back the due list reads, so a missed dose stays "Not recorded" in Overdue until someone records it:
// the late-entry limit the server's dose guard applies (same file). Missing = the phone reads the widest period.
const lateEntry = marKb?.late_entry_max_hours;
const mar = Number.isInteger(lateEntry) && lateEntry > 0 ? { lateEntryMaxHours: lateEntry } : undefined;

// optional argument: another output file (tests), so the live-mounted dist is not touched
const out = process.argv[2] ? resolve(process.argv[2]) : resolve(here, '../dist/agenticmrs-ui-config.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  JSON.stringify(
    { '@agenticmrs/esm-agenticmrs-ui': { billing, allergyClasses, prescription, labDisplayNames, ...(paediatric ? { paediatric } : {}), ...(mar ? { mar } : {}) } },
    null,
    2,
  ) + '\n',
);
console.log(
  `kb-frontend-config: wrote ${out} (${Object.keys(keyValues).length} billing keys, ${allergyClasses.length} allergy classes)`,
);

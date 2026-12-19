/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useMemo } from 'react';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import type { SessionUserLike } from '../assistant/privileges';
import { buttonAllowed } from './button-privileges';
import { matchPersonas, policyAllowsButton, resolvePersonaPolicy, rolesOf } from './persona-policy';

/**
 * Per-persona button visibility (owner request 2026-12-04). knowledgebase/ui/buttons.json -> make kb-sync -> config
 * `buttons`: personas (existing O3 role names) with 1 = shown / 0 = hidden for every button id below.
 * A user matching several personas sees a button if any of them has 1; a user matching none gets `default` (1).
 * No config at all = every button shown. Display only: nothing is granted or removed, the server checks every request.
 * TASK-0062: the personas come from knowledgebase/ui/<persona>.json (one per file) and also carry order_policy /
 * note_policy / acknowledge_scope (shell/persona-policy.ts, usePersonaPolicy).
 */
// SEC[P3|AUTHZ|SEC-0484]: button visibility per persona is UI-only (from the cached session's role names); hiding a button is not access control — the REST/FHIR privilege checks are. Review the 1/0 matrix against the persona matrix before production
// SEC[P2|AUTHZ|SEC-1271]: P1 -> P2 by security 2026-12-19 (SEC-REVIEW-2026-12-19): TASK-0064 v6 roles applied in dev and verified live (independent admin GET /role + /user closure: only the admin chain reaches Privilege Level: High; no non-admin login holds Edit Users, Edit User Passwords, Get Users, Manage Roles/Privileges/Providers/Global Properties/Modules/Scheduler; ui-tester VERIFY26 22/22 must-not refused). Residual, required before production: nothing keeps it that way — no roles-verify gate in make gates-prod (verify.py against effective-v6-nopending.json), the Initializer roles checksum lets a re-pinned / older CSV silently restore High, the role CSVs sit in docker/ outside the tag scan (SEC-0482), and core 2.9 cannot retire the 4 inert TASK-0057 roles. Fix = roles-verify gate (gate change = human approval) (owner: setup)
export const BUTTON_IDS = [
  'patient.register',
  'patient.edit',
  'visit.start',
  'visit.end',
  'queue.add',
  'queue.callIn',
  'queue.callNext',
  'queue.done',
  'allergy.add',
  'diagnosis.add',
  'immunization.add',
  'medicine.add',
  'medicine.stop',
  'contact.edit',
  'record.add',
  'vitals.record',
  'vitals.save',
  'note.write',
  'note.save',
  'note.aiDraft',
  'note.dictate',
  'order.new',
  'order.sign',
  'order.stop',
  'appointment.book',
  'appointment.checkIn',
  'checkout.takePayment',
  'checkout.addItem',
  'message.new',
  'message.send',
  'assistant.open',
  'assistant.voice',
  'program.enrol',
  'program.complete',
  'program.changeState',
  'lab.start',
  'lab.decline',
  'lab.enterResults',
  'allergy.edit',
  'allergy.delete',
  'condition.edit',
  'condition.delete',
  'form.fill',
  'dispense.dispense',
  'dispense.pause',
  'dispense.close',
  'dispense.substitute',
  'ward.admit',
  'ward.transfer',
  'ward.discharge',
  // TASK-0029: patient chart header photo, care plan, family, episodes of care
  'patient.photo',
  'pcp.edit',
  'proxy.edit',
  'careTeam.add',
  'family.link',
  'family.unlink',
  'episode.start',
  'episode.end',
  'carePlan.add',
  'carePlan.aiSummary',
  // TASK-0030: patient chart vitals (custom metric) and results (add by typing, photo or PDF)
  'vitals.addMetric',
  'result.add',
  // TASK-0028: admin "Add location" in the location list (sign-in, More); queue.add is also on Patients rows + menu
  'location.add',
  // TASK-0042 #12: Records Delete has its own id (was record.add)
  'record.delete',
  // TASK-0059: admin Manage queues (Queue screen + menu): add, edit, retire a queue
  'queue.create',
  'queue.edit',
  'queue.retire',
  // TASK-0062: New order -> Refer tab -> Save referral (was catalogue, gated_by order.new); Print follows it
  'referral.save',
  // TASK-0066 (cycle 3): Acknowledge order on Orders / Laboratory / Dispensing rows + Tasks "Orders to acknowledge"
  'order.acknowledge',
] as const;
export type ButtonId = (typeof BUTTON_IDS)[number];

interface ButtonsConfig {
  default?: 0 | 1;
  /** Per-switch default (kb-sync output); the raw knowledgebase file carries it as `buttons[].default` instead. */
  defaults?: Record<string, number>;
  buttons?: Array<{ id: string; default?: number }>;
  personas?: Array<{ id: string; roles: Array<string>; show: Record<string, number> }>;
}

/**
 * TASK-0059: a switch may carry its own default (0 = hidden for a user who matches no persona, and for a matched
 * persona with no 1/0 for it). Used for the queue admin buttons, which stay admin-only while roles are wide (SEC-1271).
 */
function ownDefault(cfg: ButtonsConfig, id: ButtonId): number | undefined {
  const d = cfg.defaults?.[id] ?? cfg.buttons?.find((b) => b?.id === id)?.default;
  return d === 0 || d === 1 ? d : undefined;
}

export function buttonVisible(raw: unknown, roleNames: Array<string>, id: ButtonId): boolean {
  const cfg = (raw && typeof raw === 'object' ? raw : {}) as ButtonsConfig;
  const own = ownDefault(cfg, id);
  const mine = matchPersonas<{ roles: Array<string>; show: Record<string, number> }>(cfg, roleNames);
  if (!mine.length) {
    return own !== undefined ? own !== 0 : cfg.default !== 0;
  }
  return mine.some((p) => (p.show?.[id] ?? own ?? 1) !== 0);
}

/**
 * (id) => show this button? Both must say yes: the persona matrix above (what the clinic wants each job to see) and
 * TASK-0057's privilege map (shell/button-privileges.ts: what the server will accept from this session).
 */
export function useShowButton(): (id: ButtonId) => boolean {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const user = session?.user as SessionUserLike | undefined;
  const roles = useMemo(() => rolesOf(user), [user]);
  const raw = config?.buttons;
  // TASK-0062: a persona that signs no orders (order_policy.sign = none, after the merge) sees no order entry point
  const policy = useMemo(() => resolvePersonaPolicy(raw, roles), [raw, roles]);
  return useCallback(
    (id: ButtonId) => buttonVisible(raw, roles, id) && buttonAllowed(user, id) && policyAllowsButton(policy, id),
    [raw, roles, user, policy],
  );
}

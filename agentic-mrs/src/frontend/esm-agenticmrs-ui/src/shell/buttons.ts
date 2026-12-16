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

/**
 * Per-persona button visibility (owner request 2026-12-04). knowledgebase/ui/buttons.json -> make kb-sync -> config
 * `buttons`: personas (existing O3 role names) with 1 = shown / 0 = hidden for every button id below.
 * A user matching several personas sees a button if any of them has 1; a user matching none gets `default` (1).
 * No config at all = every button shown. Display only: nothing is granted or removed, the server checks every request.
 */
// SEC[P3|AUTHZ|SEC-0484]: button visibility per persona is UI-only (from the cached session's role names); hiding a button is not access control — the REST/FHIR privilege checks are. Review the 1/0 matrix against the persona matrix before production
// SEC[P1|AUTHZ|SEC-1271]: the server roles behind every persona are far wider than the matrix: all reference-distro 'Application: …' roles (and Registration Clerk via Registers Patients) inherit 'Privilege Level: High' = 305 privileges, incl. Manage Providers, Get/Add/Edit/Delete Users, Edit User Passwords, Manage Roles, Manage Modules, Manage Global Properties, Manage RESTWS (verified read-only via GET /role 2026-12-16; BUG-0012) — any clinical or front-desk login can administer users, roles, modules and system settings; replace the inheritance with least-privilege roles per docs/design/persona-matrix-proposal.md before production (roles/privileges = human approval)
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
] as const;
export type ButtonId = (typeof BUTTON_IDS)[number];

interface ButtonsConfig {
  default?: 0 | 1;
  personas?: Array<{ id: string; roles: Array<string>; show: Record<string, number> }>;
}

export function buttonVisible(raw: unknown, roleNames: Array<string>, id: ButtonId): boolean {
  const cfg = (raw && typeof raw === 'object' ? raw : {}) as ButtonsConfig;
  const mine = (cfg.personas ?? []).filter((p) => Array.isArray(p.roles) && p.roles.some((r) => roleNames.includes(r)));
  if (!mine.length) {
    return cfg.default !== 0;
  }
  return mine.some((p) => (p.show?.[id] ?? 1) !== 0);
}

/** (id) => show this button? */
export function useShowButton(): (id: ButtonId) => boolean {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const roles = useMemo(
    () =>
      ((session?.user as { roles?: Array<{ display?: string; name?: string }> } | undefined)?.roles ?? []).map(
        (r) => r.display ?? r.name ?? '',
      ),
    [session?.user],
  );
  const raw = config?.buttons;
  return useCallback((id: ButtonId) => buttonVisible(raw, roles, id), [raw, roles]);
}

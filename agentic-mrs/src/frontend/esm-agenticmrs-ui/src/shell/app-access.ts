/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useMemo } from 'react';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import { useTranslation } from '../utils/i18n';
import type { AccessEntry, AgenticConfig } from '../config-schema';
import { type SessionUserLike, userHasPrivileges } from '../assistant/privileges';
import { type ButtonId, useShowButton } from './buttons';

/**
 * L-12 (TASK-0035, docs/design/persona-matrix-proposal.md §4). Which part of the phone app a signed-in user sees:
 * - full: has access.requiredPrivileges (or System Developer): every screen, as before.
 * - limited: lacks them but matches an access.limitedEntries item (e.g. a pharmacist on role Inventory Dispensing):
 *   only that entry's routes plus More/Settings; every other path goes to the entry's landing screen.
 * - none: neither: "You don't have access to this app".
 * Display routing only. Nothing is granted; every screen calls the same REST/FHIR endpoints and the server decides.
 */
export type AccessMode = 'full' | 'limited' | 'none';

export interface AppAccess {
  mode: AccessMode;
  entry?: AccessEntry;
  /** May the shell show this path? Always true in full mode. */
  allowed: (path: string) => boolean;
  /**
   * BUG-0173: may the Assistant open in this mode? Full mode: yes (the assistant.open switch still decides). Limited
   * mode: only for a job entry with `personaScreens` whose persona shows assistant.open; never for a fallback entry.
   */
  assistant?: boolean;
  /** BUG-0173: the persona screens this limited entry opened (PERSONA_SCREENS keys), for the bottom bar and the menu. */
  screens?: Array<PersonaScreen['key']>;
}

/**
 * BUG-0173 (orchestrator decision 2026-12-18: the persona file is the spec). A job entry (`onlyRoles`, e.g. the lab
 * technician) with `personaScreens: true` keeps its focused landing, and also opens each screen below whose switches the
 * persona's `show` turns on (useShowButton: persona show + privilege map + order policy), plus the Assistant when it
 * shows assistant.open. No per-persona list: change the 1/0 in knowledgebase/ui/<persona>.json, `make kb-sync`.
 * Messages has no switch of its own on the menu (buttons.json nav.menuApp): its menu entry follows the route.
 */
export interface PersonaScreen {
  key: 'queue' | 'messages';
  path: string;
  switches: ReadonlyArray<ButtonId>;
}
export const PERSONA_SCREENS: ReadonlyArray<PersonaScreen> = [
  { key: 'queue', path: '/queue', switches: ['queue.callIn', 'queue.callNext', 'queue.done'] },
  { key: 'messages', path: '/messages', switches: ['message.new', 'message.send'] },
];

/** Paths every limited user keeps: account, theme, settings, sign-in. */
export const ALWAYS_ALLOWED = ['/more', '/settings', '/login'];

/** `prefix` may hold `*` for one path segment (TASK-0042 #14: "/patient/*\/results"). */
const under = (path: string, prefix: string) => {
  if (!prefix.includes('*')) {
    return path === prefix || path.startsWith(`${prefix}/`);
  }
  const p = path.split('/');
  const want = prefix.split('/');
  return p.length >= want.length && want.every((w, i) => w === '*' ? Boolean(p[i]) : w === p[i]);
};

/** Roles every signed-in user has; they say nothing about the job. */
const GENERIC_ROLES = ['Authenticated', 'Anonymous'];
const roleNames = (user: SessionUserLike) =>
  (user.roles ?? []).map((r) => (r.display ?? r.name) as string).filter((r) => r && !GENERIC_ROLES.includes(r));

const hasAnyRole = (user: SessionUserLike, roles: Array<string>) => roleNames(user).some((r) => roles.includes(r));

export function entryMatches(user: SessionUserLike | undefined | null, entry: AccessEntry): boolean {
  if (!user || !entry?.path) {
    return false;
  }
  const privileges = entry.privileges ?? [];
  const roles = entry.roles ?? [];
  if (!privileges.length && !roles.length) {
    return false; // an entry with no condition would open the app to everyone: never match
  }
  if (entry.onlyRoles) {
    // TASK-0042 #14: the user's job roles are ALL in the list (e.g. only "Organizational: Lab Technician" = a lab tech)
    const mine = roleNames(user);
    return userHasPrivileges(user, privileges) && mine.length > 0 && mine.every((r) => roles.includes(r));
  }
  return userHasPrivileges(user, privileges) && (!roles.length || hasAnyRole(user, roles));
}

// SEC[P3|AUTHZ|SEC-1350]: lab-only mode now opens Queue (call in / call next / done) and the Assistant when the lab_tech persona file shows them (BUG-0173). Display routing only: the queue transitions need Manage Queue Entries on the server, and the assistant's read tools call the same REST/FHIR endpoints, so a lab role that can read charts through them is a roles question (TASK-0057 v3, SEC-1271), not this gate (refs SEC-0483, SEC-0484)
const limited = (entry: AccessEntry, show?: (id: ButtonId) => boolean): AppAccess => {
  const own = entry.routes?.length ? entry.routes : [entry.path];
  const persona = entry.personaScreens && show ? PERSONA_SCREENS.filter((p) => p.switches.some((id) => show(id))) : [];
  const routes = [...own, ...persona.map((p) => p.path), ...ALWAYS_ALLOWED];
  const allowed = (path: string) => routes.some((r) => under(path, r));
  return {
    mode: 'limited',
    entry,
    allowed,
    assistant: Boolean(entry.personaScreens && show?.('assistant.open')),
    screens: PERSONA_SCREENS.filter((p) => allowed(p.path)).map((p) => p.key),
  };
};

export function appAccess(
  user: SessionUserLike | undefined | null,
  access: { requiredPrivileges?: Array<string>; limitedEntries?: Array<AccessEntry> } | undefined,
  show?: (id: ButtonId) => boolean,
): AppAccess {
  // TASK-0042 #14: an `onlyRoles` entry describes a whole job (e.g. lab technician) and wins over full mode, so that user
  // lands on their worklist instead of the clinician's Today. Never for System Developer (the superuser sees everything).
  // TASK-0057: the lab entry is keyed on the real lab role + Edit Orders (config-schema.ts), no longer on a stand-in role.
  if (!hasAnyRole(user ?? {}, ['System Developer'])) {
    const job = (access?.limitedEntries ?? []).find((e) => e.onlyRoles && entryMatches(user, e));
    if (job) {
      return limited(job, show);
    }
  }
  if (userHasPrivileges(user, access?.requiredPrivileges)) {
    return { mode: 'full', allowed: () => true, assistant: true };
  }
  const entry = (access?.limitedEntries ?? []).find((e) => !e.onlyRoles && entryMatches(user, e));
  if (!entry) {
    return { mode: 'none', allowed: () => false };
  }
  return limited(entry, show);
}

/** The signed-in user's access; signed out = full (the login screen is never gated). */
export function useAppAccess(): AppAccess {
  const session = useSession();
  const config = useConfig<AgenticConfig>();
  const user = session?.user as SessionUserLike | undefined;
  const signedIn = Boolean(session?.authenticated && user);
  const show = useShowButton();
  return useMemo(
    () => (signedIn ? appAccess(user, config?.access, show) : { mode: 'full' as const, allowed: () => true, assistant: true }),
    [signedIn, user, config?.access, show],
  );
}

/** L-12 limited mode: the entry's name in the bottom bar and the menu (known keys are translated). */
export function useEntryLabel(): (key: string) => string {
  const { t } = useTranslation();
  return (key: string) =>
    key === 'dispensing' ? t('dispensing', 'Dispensing') : key === 'lab' ? t('laboratory', 'Laboratory') : key;
}

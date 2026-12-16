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
}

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
    // TASK-0042 #14: the user's job roles are ALL in the list (e.g. only "Uses Patient Summary" = the lab stand-in)
    const mine = roleNames(user);
    return userHasPrivileges(user, privileges) && mine.length > 0 && mine.every((r) => roles.includes(r));
  }
  return userHasPrivileges(user, privileges) && (!roles.length || hasAnyRole(user, roles));
}

const limited = (entry: AccessEntry): AppAccess => {
  const routes = [...(entry.routes?.length ? entry.routes : [entry.path]), ...ALWAYS_ALLOWED];
  return { mode: 'limited', entry, allowed: (path: string) => routes.some((r) => under(path, r)) };
};

export function appAccess(
  user: SessionUserLike | undefined | null,
  access: { requiredPrivileges?: Array<string>; limitedEntries?: Array<AccessEntry> } | undefined,
): AppAccess {
  // TASK-0042 #14: an `onlyRoles` entry describes a whole job (e.g. lab technician) and wins over full mode, so that user
  // lands on their worklist instead of the clinician's Today. Never for System Developer (the superuser sees everything).
  // SEC[P3|AUTHZ|SEC-1122]: the lab-only phone mode is display routing keyed on the persona matrix's stand-in role set (only "Application: Uses Patient Summary"; O3 has no lab-technician role); a real clinic user with that single role also gets the lab-only screens. Replace with the lab role's own privilege once the owner creates one (persona matrix, DEFERRED 2026-12-10), before production
  if (!hasAnyRole(user ?? {}, ['System Developer'])) {
    const job = (access?.limitedEntries ?? []).find((e) => e.onlyRoles && entryMatches(user, e));
    if (job) {
      return limited(job);
    }
  }
  if (userHasPrivileges(user, access?.requiredPrivileges)) {
    return { mode: 'full', allowed: () => true };
  }
  const entry = (access?.limitedEntries ?? []).find((e) => !e.onlyRoles && entryMatches(user, e));
  if (!entry) {
    return { mode: 'none', allowed: () => false };
  }
  return limited(entry);
}

/** The signed-in user's access; signed out = full (the login screen is never gated). */
export function useAppAccess(): AppAccess {
  const session = useSession();
  const config = useConfig<AgenticConfig>();
  const user = session?.user as SessionUserLike | undefined;
  const signedIn = Boolean(session?.authenticated && user);
  return useMemo(
    () => (signedIn ? appAccess(user, config?.access) : { mode: 'full' as const, allowed: () => true }),
    [signedIn, user, config?.access],
  );
}

/** L-12 limited mode: the entry's name in the bottom bar and the menu (known keys are translated). */
export function useEntryLabel(): (key: string) => string {
  const { t } = useTranslation();
  return (key: string) =>
    key === 'dispensing' ? t('dispensing', 'Dispensing') : key === 'lab' ? t('laboratory', 'Laboratory') : key;
}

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
import type { AgenticConfig } from '../config-schema';

/**
 * BUG-0095: does this user bill during an open visit? True when the session user has one of the EXISTING O3 roles in
 * config `billing.dockCheckoutRoles` (default: Registration Clerk, the cashier stand-in). Then the summary dock shows
 * "Checkout" as its primary while a visit is open (India: the consultation fee is paid before or during the visit), so
 * J5.1 (summary -> checkout) is 1 thumb-zone tap. Display only: no privilege is granted or checked here.
 */
// SEC[P3|AUTHZ|SEC-1257]: dock content per role is UI-only (cached session role names); the billing REST privilege checks are the control
export function billsDuringVisit(roleNames: Array<string>, dockCheckoutRoles: Array<string> | undefined): boolean {
  const wanted = new Set((dockCheckoutRoles ?? []).map((r) => r.trim().toLowerCase()).filter(Boolean));
  return roleNames.some((r) => wanted.has(r.trim().toLowerCase()));
}

export function useBillsDuringVisit(): boolean {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const roles = (session?.user as { roles?: Array<{ display?: string; name?: string }> } | undefined)?.roles;
  const wanted = config?.billing?.dockCheckoutRoles;
  return useMemo(() => billsDuringVisit((roles ?? []).map((r) => r.display ?? r.name ?? ''), wanted), [roles, wanted]);
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback } from 'react';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { type ToolName, isWrite } from './contract';

/**
 * Persona check for assistant write cards (TASK-0018). Same rule as the framework's userHasAccess: every
 * listed privilege, or the "System Developer" super-user role. Privilege names come from config
 * (assistant.toolPrivileges); nothing here grants anything, and the server stays the authority (a 403 on save
 * is shown as "no access" too).
 */
// SEC[P2|AUTHZ|SEC-0195]: the phone hides "Confirm & save" from users without the configured O3 privileges, but this is UI-only; the REST endpoints' own privilege checks are the real control, and the tool→privilege map must be reviewed against the persona matrix (TASK-0017) before production
export interface SessionUserLike {
  privileges?: Array<{ display?: string; name?: string }>;
  roles?: Array<{ display?: string; name?: string }>;
}

export function userHasPrivileges(user: SessionUserLike | undefined | null, required: Array<string> | undefined): boolean {
  if (!required || required.length === 0) {
    return true;
  }
  if (!user || !Array.isArray(user.privileges)) {
    return false;
  }
  if ((user.roles ?? []).some((r) => (r.display ?? r.name) === 'System Developer')) {
    return true;
  }
  const have = new Set(user.privileges.flatMap((p) => [p.display, p.name]).filter(Boolean) as Array<string>);
  return required.every((p) => have.has(p));
}

/** (tool) => may this user be offered the write? Reads are always offered (the screens behind them check access). */
export function useToolAccess(): (tool: ToolName) => boolean {
  const session = useSession();
  const config = useConfig<AgenticConfig>();
  const map = config?.assistant?.toolPrivileges ?? {};
  const user = session?.user as SessionUserLike | undefined;
  return useCallback((tool: ToolName) => !isWrite(tool) || userHasPrivileges(user, map[tool]), [user, map]);
}

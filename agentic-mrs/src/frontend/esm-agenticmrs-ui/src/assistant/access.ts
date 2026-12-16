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

// TASK-0056 part 2: the privilege check (and its SEC tag) is in ./privileges, so the app shell's access rules
// (shell/app-access.ts) do not pull the assistant contract into the first chunk. Re-exported; logic unchanged.
export { type SessionUserLike, userHasPrivileges } from './privileges';
import { type SessionUserLike, userHasPrivileges } from './privileges';

/** (tool) => may this user be offered the write? Reads are always offered (the screens behind them check access). */
export function useToolAccess(): (tool: ToolName) => boolean {
  const session = useSession();
  const config = useConfig<AgenticConfig>();
  const map = config?.assistant?.toolPrivileges ?? {};
  const user = session?.user as SessionUserLike | undefined;
  return useCallback((tool: ToolName) => !isWrite(tool) || userHasPrivileges(user, map[tool]), [user, map]);
}

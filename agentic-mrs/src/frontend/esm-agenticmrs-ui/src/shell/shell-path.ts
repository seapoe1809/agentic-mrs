/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { createContext, useContext } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * The bars, the menu and the assistant pick their variant (app vs patient) from the route. The design
 * gallery renders patient screens under /design/<name>, so it can pretend to be on a patient route here.
 */
export const ShellPathOverride = createContext<{ pathname: string; patientName?: string } | null>(null);

export function useShellPath(): { pathname: string; patientName?: string } {
  const override = useContext(ShellPathOverride);
  const { pathname } = useLocation();
  return override ?? { pathname };
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { createContext } from 'react';

/** BUG-0405: true inside a `role="menu"` (GlassMenu). A row that is a switch elsewhere takes a role a menu may hold. */
export const MenuContext = createContext(false);

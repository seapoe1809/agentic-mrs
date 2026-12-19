/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { setDesktopOptOut } from './phone-redirect';

/**
 * TASK-0028 (phone first): the ONE way from the phone to the desktop, the top-right menu item "Full system"
 * (account menu on app screens, the menu on patient screens). Opens the stock O3 home in the full desktop view:
 * sets the "full desktop view" flag for this tab so the phone redirect (docker/frontend/agenticmrs-phone-redirect.js)
 * does not bounce the user back.
 */
export function openFullSystem() {
  setDesktopOptOut(true);
  window.location.assign(`${window.getOpenmrsSpaBase()}home`);
}

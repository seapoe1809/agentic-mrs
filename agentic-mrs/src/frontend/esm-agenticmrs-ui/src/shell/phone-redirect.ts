/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */

/**
 * Phone landing lives in docker/frontend/agenticmrs-phone-redirect.js: it must run before the O3 shell
 * boots, and O3 only loads this module's code on its own routes. This file holds the in-app side of it:
 * "Open full desktop view" turns the redirect off for this browser tab (same key as the boot script).
 */
const OPT_OUT_KEY = 'agenticmrs.desktopView';

export function setDesktopOptOut(on: boolean) {
  try {
    if (on) {
      window.sessionStorage.setItem(OPT_OUT_KEY, '1');
    } else {
      window.sessionStorage.removeItem(OPT_OUT_KEY);
    }
  } catch {
    // storage blocked: the redirect simply stays on
  }
}

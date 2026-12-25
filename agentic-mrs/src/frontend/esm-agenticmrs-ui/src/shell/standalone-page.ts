/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useLayoutEffect } from 'react';
import { applyTheme } from './theme';

/**
 * BUG-0061: a full page that does not mount AppShell (no access, set a new password) marks <html> the way the sign-in
 * page does, so the phone rule in shell/shell.scss hides the stock O3 chrome and the theme applies. Restored on unmount.
 */
export function useStandalonePage() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const had = root.hasAttribute('data-amrs-shell');
    const hadTheme = root.hasAttribute('data-amrs-auto-theme');
    root.setAttribute('data-amrs-shell', '');
    root.setAttribute('data-amrs-auto-theme', '');
    applyTheme();
    return () => {
      if (!had) {
        root.removeAttribute('data-amrs-shell');
      }
      if (!hadTheme) {
        root.removeAttribute('data-amrs-auto-theme');
      }
    };
  }, []);
}

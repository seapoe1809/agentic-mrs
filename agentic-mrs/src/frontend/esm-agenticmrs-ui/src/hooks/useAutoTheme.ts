/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useEffect } from 'react';

/**
 * While an AgenticMRS screen is open, let the OS colour scheme pick Smoother light/dark
 * (tokens.css: :root[data-amrs-auto-theme]). Stock O3 screens stay light unless <html data-theme="dark">
 * is set explicitly, because some of their colours are compiled in (tokens.md 1.6).
 */
export function useAutoTheme() {
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-amrs-auto-theme', '');
    return () => root.removeAttribute('data-amrs-auto-theme');
  }, []);
}

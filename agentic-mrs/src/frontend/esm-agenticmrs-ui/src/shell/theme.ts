/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useSyncExternalStore } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';

// UI preference only (no PHI). localStorage so it survives a reload on this device.
const KEY = 'agenticmrs.theme';
const listeners = new Set<() => void>();

export function readTheme(): ThemePreference {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

/**
 * Apply the preference to <html data-theme="dark|light">, or none = follow the OS. Dark only takes effect
 * while an AgenticMRS screen has set data-amrs-auto-theme (tokens.css): stock O3 screens always stay light
 * (tokens.md 6, a safety decision from TASK-0010). Also keeps the browser theme-color in step.
 */
export function applyTheme(pref: ThemePreference = readTheme()) {
  const root = document.documentElement;
  if (pref === 'system') {
    root.removeAttribute('data-theme');
  } else {
    root.setAttribute('data-theme', pref);
  }
  const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta && bg) {
    meta.content = bg;
  }
}

export function setTheme(pref: ThemePreference) {
  try {
    if (pref === 'system') {
      window.localStorage.removeItem(KEY);
    } else {
      window.localStorage.setItem(KEY, pref);
    }
  } catch {
    // private mode: the choice lasts for this page only
  }
  applyTheme(pref);
  listeners.forEach((l) => l());
}

export function useThemePreference(): [ThemePreference, (p: ThemePreference) => void] {
  const pref = useSyncExternalStore((cb) => {
    listeners.add(cb);
    return () => listeners.delete(cb);
  }, readTheme);
  return [pref, useCallback((p: ThemePreference) => setTheme(p), [])];
}

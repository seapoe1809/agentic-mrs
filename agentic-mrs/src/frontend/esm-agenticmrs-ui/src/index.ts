/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { defineConfigSchema, getAsyncLifecycle } from '@openmrs/esm-framework';
import { configSchema } from './config-schema';
import { applyTheme } from './shell/theme';
import { preloadChartPatient } from './resources/patient-preload';
import { installAuthGuard } from './utils/auth-guard';
import { startSessionMemory } from './utils/session-memory';

const moduleName = '@agenticmrs/esm-agenticmrs-ui';
const options = { featureName: 'agenticmrs-mobile', moduleName };

export const importTranslation = require.context('../translations', false, /.json$/, 'lazy');

export function startupApp() {
  defineConfigSchema(moduleName, configSchema);
  // BUG-0103: a 401 inside the phone app opens "Sign in again" over the screen instead of O3's redirect to login
  installAuthGuard();
  // BUG-0121 / BUG-0122: remember (in memory) whether and where the user was signed in, for "Sign in again"
  startSessionMemory();
  // Smoother tokens (ADR 0004). The frontend container links them into index.html, so the shell and
  // every O3 screen get them before first paint. Only a standalone dev server lacks that link.
  if (!getComputedStyle(document.documentElement).getPropertyValue('--amrs-smoother').trim()) {
    import('./styles/smoother/tokens.css');
  }
  // Theme choice from the More tab (light / dark / system) applies to every page, stock O3 included.
  applyTheme();
  // Phones land on the AgenticMRS app via docker/frontend/agenticmrs-phone-redirect.js (runs before the shell).
}

/** The phone app: ${openmrsSpaBase}agenticmrs/(today|patients|tasks|more|login|patient/:uuid/...) */
export const root = getAsyncLifecycle(() => {
  prefetchChart();
  const code = import('./root.component');
  // VERIFY12: a chart opened by URL sends its Patient read now (not when the shell mounts), so the banner and a
  // `?open=` sheet skeleton have the name sooner; the shell's usePatient takes this request over (one call)
  const cancel = preloadChartPatient();
  return cancel ? code.finally(cancel) : code;
}, options);

const loadChart = () => import('./patient-summary/patient-summary.component');

/**
 * TASK-0041 #17: the chart is the screen clinicians open most, and its chunk otherwise starts downloading only after
 * the root chunk has run (one more round trip, ~0.6 s on 3G). A chart opened by URL (reload, shared link) fetches both
 * chunks at once; any other screen fetches the chart chunk once the page is idle, so the first chart tap is instant.
 */
function prefetchChart() {
  const quiet = () => void loadChart().catch(() => undefined);
  if (/\/agenticmrs\/patient\/[^/]+\/summary\/?$/.test(window.location.pathname)) {
    quiet();
    // The shell asks for our strings only once the screen renders: one more serial round trip. en.json is the only
    // translation shipped (and the fallback), so start it with the chunks.
    void Promise.resolve(importTranslation('./en.json')).catch(() => undefined);
  } else if (typeof window.requestIdleCallback === 'function') {
    const idle = () => window.requestIdleCallback(quiet, { timeout: 10000 });
    if (document.readyState === 'complete') idle();
    else window.addEventListener('load', idle, { once: true });
  }
}

/** Phone-only "Open mobile summary" button at the top of the existing chart summary dashboard. */
export const mobileSummaryLink = getAsyncLifecycle(
  () => import('./patient-summary/mobile-summary-link.extension'),
  options,
);

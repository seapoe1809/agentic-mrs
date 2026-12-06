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

const moduleName = '@agenticmrs/esm-agenticmrs-ui';
const options = { featureName: 'agenticmrs-mobile', moduleName };

export const importTranslation = require.context('../translations', false, /.json$/, 'lazy');

export function startupApp() {
  defineConfigSchema(moduleName, configSchema);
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
export const root = getAsyncLifecycle(() => import('./root.component'), options);

/** Phone-only "Open mobile summary" button at the top of the existing chart summary dashboard. */
export const mobileSummaryLink = getAsyncLifecycle(
  () => import('./patient-summary/mobile-summary-link.extension'),
  options,
);

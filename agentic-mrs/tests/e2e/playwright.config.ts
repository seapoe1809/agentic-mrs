/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { defineConfig } from '@playwright/test';

/**
 * TASK-0017 phone suite. Matrix (docs/design/screens/test-plan.md §0): 360x800 + 390x844, light (g10) + dark (g100),
 * touch, portrait. One worker: specs write to the shared dev server (visits, vitals, queue), so they run in order.
 * Base URL: AGENTICMRS_URL (default http://localhost/openmrs). Synthea data only (make seed-workflow first).
 */
const BASE = (process.env.AGENTICMRS_URL ?? 'http://localhost/openmrs').replace(/\/$/, '');

const viewports = [
  { w: 360, h: 800 },
  { w: 390, h: 844 },
];
const themes = ['light', 'dark'] as const;

export default defineConfig({
  testDir: '..',
  testMatch: ['e2e/specs/**/*.spec.ts', 'a11y/**/*.spec.ts', 'visual/**/*.spec.ts'],
  outputDir: './artifacts/test-results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    ['json', { outputFile: './artifacts/results.json' }],
    ['html', { outputFolder: './artifacts/html', open: 'never' }],
  ],
  use: {
    baseURL: `${BASE}/`,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2,
    locale: 'en-US',
    actionTimeout: 15_000,
    navigationTimeout: 45_000,
  },
  projects: viewports.flatMap(({ w, h }) =>
    themes.map((theme) => ({
      name: `phone-${w}x${h}-${theme}`,
      use: { viewport: { width: w, height: h }, colorScheme: theme === 'dark' ? ('dark' as const) : ('light' as const) },
      metadata: { theme, viewport: `${w}x${h}` },
    })),
  ),
});

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** Jest + React Testing Library. The O3 framework is replaced by its official jest mock. */
module.exports = {
  testEnvironment: 'jsdom',
  roots: ['<rootDir>/src'],
  transform: {
    '^.+\\.(t|j)sx?$': ['@swc/jest', { jsc: { transform: { react: { runtime: 'automatic' } } } }],
  },
  // nostr-tools (TASK-0021) and its @noble/@scure deps ship ES modules only
  transformIgnorePatterns: ['/node_modules/(?!@openmrs|lodash-es|nostr-tools|@noble|@scure)'],
  moduleNameMapper: {
    '^temporal-polyfill/global$': '<rootDir>/__mocks__/empty-module.js',
    '^@openmrs/esm-framework$': '<rootDir>/node_modules/@openmrs/esm-framework/mock-jest.tsx',
    '^@openmrs/esm-framework/src/internal$': '<rootDir>/node_modules/@openmrs/esm-framework/mock-jest.tsx',
    '\\.(s?css)$': 'identity-obj-proxy',
    '^react-i18next$': '<rootDir>/__mocks__/react-i18next.js',
  },
  setupFilesAfterEnv: ['<rootDir>/tools/setup-tests.ts'],
  // BUG-0087 (flaky suite): the longest user-event journeys (order taps, AI note draft, lab flags) take 2.5-3.2 s on an
  // idle machine; with the e2e browser or a second suite on the same CPU they passed jest's 5 s default, and the timed-out
  // test's still-running typing then broke the next test in the file. A budget, not a retry: a hung test still fails.
  testTimeout: 15000,
  testPathIgnorePatterns: ['/node_modules/', '/dist/'],
};

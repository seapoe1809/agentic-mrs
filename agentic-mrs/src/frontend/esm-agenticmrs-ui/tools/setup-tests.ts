/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import '@testing-library/jest-dom';

// App-shell globals that ConfigurableLink / navigate interpolation expect.
window.getOpenmrsSpaBase = () => '/openmrs/spa/';
window.spaBase = '/openmrs/spa';
window.openmrsBase = '/openmrs';

// jsdom lacks the encoding globals and WebCrypto that nostr-tools / @noble use (TASK-0021 messaging): take Node's.
import { TextDecoder as NodeTextDecoder, TextEncoder as NodeTextEncoder } from 'util';
import { webcrypto } from 'crypto';
Object.assign(globalThis, {
  TextEncoder: globalThis.TextEncoder ?? NodeTextEncoder,
  TextDecoder: globalThis.TextDecoder ?? NodeTextDecoder,
});
if (!globalThis.crypto?.getRandomValues) {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
}

// TASK-0049: requests the summary starts early are handed out once and expire; never carry one into the next test.
// Required lazily so a test file's jest.mock of the fetch helpers still applies to it.
afterEach(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('../src/resources/early-fetch').resetEarlyForTests();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('../src/resources/user-names.resource').resetUserNameCache();
  resetSwrDefaultCache();
});

/**
 * BUG-0087 (flaky suite): screens rendered without their own SWRConfig share SWR's module-level default cache for the
 * whole test file. A read left in flight by one test (the framework mock's openmrsFetch never answers) was reused by
 * the next test's same key for SWR's 2 s dedupe window, and cached data leaked forward, so a test's result depended on
 * how fast the previous one ran. Empty the default cache and SWR's in-flight / mutation / preload tables after each test.
 */
function resetSwrDefaultCache() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const swr = require('swr/_internal') as {
    cache: Map<string, unknown>;
    SWRGlobalState: WeakMap<object, Array<Record<string, unknown>>>;
  };
  swr.cache.clear();
  const state = swr.SWRGlobalState.get(swr.cache);
  // [EVENT_REVALIDATORS, MUTATION, FETCH, PRELOAD, ...]: revalidators belong to mounted hooks (unmounted by now)
  for (const table of state?.slice(1, 4) ?? []) {
    for (const key of Object.keys(table)) {
      delete table[key];
    }
  }
}

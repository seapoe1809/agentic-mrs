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

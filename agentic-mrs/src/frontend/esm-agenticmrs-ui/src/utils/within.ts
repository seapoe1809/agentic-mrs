/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** `within` gave up waiting. The request itself may still be running: it says nothing about its result. */
export class TookTooLong extends Error {
  constructor() {
    super('No answer in time');
    this.name = 'TookTooLong';
  }
}

/** The longest a second step (after the confirmed save) may keep the screen or its report waiting. */
export const SECOND_STEP_MS = 4000;

/** The promise's result, or TookTooLong after `ms`. For a second step that must not hold the screen. */
export function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const id = setTimeout(() => reject(new TookTooLong()), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(id));
  });
}

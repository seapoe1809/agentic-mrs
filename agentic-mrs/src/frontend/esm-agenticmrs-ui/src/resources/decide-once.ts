/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { unknownOutcome } from '../utils/client-uuid';
import { within } from '../utils/within';
import { type RawPendingOrder, fetchPendingOrder } from './pending-order.resource';

// BUG-0446: cosign, return and withdraw carry no client uuid, but the request itself says what happened to it. When the
// reply is lost, the request is read again (ADR 0014 "read before resend", as Sign does) and the user is told what is
// true: done, still waiting, decided another way, or not confirmed when that read fails too. Nothing is sent again here.

/** The longest the read-back may take. After that it is "Not confirmed". */
export const READ_BACK_MS = 10_000;

/** The reply was lost and the read-back did not answer: it may be done or not. */
export class DecisionNotConfirmed extends Error {
  constructor() {
    super('Decision not confirmed');
    this.name = 'DecisionNotConfirmed';
  }
}
/** The reply was lost, and the server says the request is as it was: nothing was done. */
export class DecisionNotDone extends Error {
  constructor(readonly status: string) {
    super('Decision not done');
    this.name = 'DecisionNotDone';
  }
}
/** The reply was lost, and the server says the request was decided in another way meanwhile. */
export class DecidedOtherwise extends Error {
  constructor(readonly record: RawPendingOrder) {
    super('Decided otherwise');
    this.name = 'DecidedOtherwise';
  }
}

/** `response` = the server's own answer; `record` = the request read back after a lost reply, already in the wanted state. */
export async function decideOnce<T>(args: {
  path: string | undefined;
  uuid: string;
  /** The status before the tap, and the one it asks for. */
  from: string;
  to: 'COSIGNED' | 'RETURNED' | 'WITHDRAWN';
  post: () => Promise<T>;
}): Promise<{ response: T; record?: undefined } | { response?: undefined; record: RawPendingOrder }> {
  try {
    return { response: await args.post() };
  } catch (e) {
    if (unknownOutcome(e) !== 'transport') {
      throw e; // the server answered: a refusal, with its reason
    }
  }
  let record: RawPendingOrder | undefined;
  try {
    record = await within(fetchPendingOrder(args.path, args.uuid), READ_BACK_MS);
  } catch {
    throw new DecisionNotConfirmed();
  }
  if (record?.status === args.to) {
    return { record };
  }
  if (record?.status === args.from) {
    throw new DecisionNotDone(args.from);
  }
  if (!record?.status) {
    throw new DecisionNotConfirmed();
  }
  throw new DecidedOtherwise(record);
}

type Translate = (k: string, d: string, o?: Record<string, unknown>) => string;

/** What happened after a lost reply, in words; undefined for any other error. */
export function decisionText(e: unknown, action: 'cosign' | 'return' | 'withdraw' | 'clear', t: Translate): string | undefined {
  if (e instanceof DecisionNotConfirmed) {
    return action === 'cosign'
      ? t('cosignNotConfirmed', 'Not confirmed. The server did not answer, so the orders may already be cosigned and active. Try again to check: a second try does not place the orders twice.')
      : action === 'return'
        ? t('cosignReturnNotConfirmed', 'Not confirmed. The server did not answer, so the request may already be returned. Try again to check.')
        : action === 'withdraw'
          ? t('cosignWithdrawNotConfirmed', 'Not confirmed. The server did not answer, so the request may already be withdrawn. Try again to check.')
          : t('cosignClearNotConfirmed', 'Not confirmed. The server did not answer, so the request may already be off your list. Try again to check.');
  }
  if (e instanceof DecisionNotDone) {
    return action === 'cosign'
      ? t('cosignStillWaiting', 'Not cosigned yet. The server did not answer, and the request is still waiting. Try again: a second try does not place the orders twice.')
      : action === 'return'
        ? t('cosignReturnStillWaiting', 'Not returned yet. The request is still waiting for cosign. Try again.')
        : action === 'withdraw'
          ? t('cosignWithdrawStillWaiting', 'Not withdrawn yet. The request is still waiting for cosign. Try again.')
          : t('cosignClearStillThere', 'Not removed. The request is still on your list. Try again.');
  }
  if (e instanceof DecidedOtherwise) {
    const s = e.record.status;
    const word = s === 'COSIGNED' ? t('cosignCosigned', 'Cosigned') : s === 'RETURNED' ? t('cosignReturned', 'Returned') : s === 'WITHDRAWN' ? t('cosignWithdrawn', 'Withdrawn') : t('cosignWaiting', 'Waiting for cosign');
    return t('cosignDecidedOtherwise', 'Not done. This request was decided meanwhile. It is now: {{status}}.', { status: word });
  }
  return undefined;
}

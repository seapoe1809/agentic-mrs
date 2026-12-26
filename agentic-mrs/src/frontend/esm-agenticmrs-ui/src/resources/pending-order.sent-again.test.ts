/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { type RawPendingOrder, mapPendingPage, pageAfterWrite, sentUrl, withoutResent } from './pending-order.resource';

// BUG-0419: the phone's own check and a server >= 1.9.8 (which leaves replaced requests out itself) must say the same.
const row = (uuid: string, over: Partial<RawPendingOrder> = {}): RawPendingOrder =>
  ({ uuid, status: 'PENDING', patient: { uuid: 'p-1', display: 'TEST-1 - Zzsc Example' }, lines: [{ type: 'drugorder', action: 'NEW', name: 'Example' }], ...over }) as RawPendingOrder;
const A = row('a', { status: 'RETURNED', returnReason: 'Dose too high' });
const B = row('b', { previousPendingOrder: 'a' });
const other = row('c', { status: 'RETURNED' });
/** What Tasks shows: rows and count (screens/cosign-lists SentForCosignSection). */
const shown = (results: Array<RawPendingOrder>, totalCount: number) => {
  const p = mapPendingPage({ results, totalCount });
  const rows = withoutResent(p.rows);
  return { uuids: rows.map((r) => r.uuid), total: p.total - (p.rows.length - rows.length) };
};

describe('BUG-0419 the sent list, older and newer server', () => {
  it('sent again: an older server sends the old one too, a newer one does not; same rows, same count', () => {
    expect(shown([B, A, other], 3)).toEqual({ uuids: ['b', 'c'], total: 2 });
    expect(shown([B, other], 2)).toEqual({ uuids: ['b', 'c'], total: 2 });
  });

  it('newer server, more than one page: its count is taken as it is, nothing is subtracted twice', () => {
    expect(shown([B, other], 73)).toEqual({ uuids: ['b', 'c'], total: 73 });
  });

  it('the newer request is decided: a newer server still leaves the old one out; an older one sends it, and it shows', () => {
    expect(shown([other], 1)).toEqual({ uuids: ['c'], total: 1 });
    expect(shown([A, other], 2)).toEqual({ uuids: ['a', 'c'], total: 2 });
  });

  it('right after resending, before any reload: the old one is out and the count did not grow', () => {
    const page = { data: { results: [A, other], totalCount: 2 } };
    const next = pageAfterWrite(sentUrl(undefined), page, B, true)!.data!;
    expect(next.results!.map((r) => r.uuid)).toEqual(['b', 'c']);
    expect(next.totalCount).toBe(2);
    const ref = pageAfterWrite(sentUrl(undefined), page, row('b', { previousPendingOrder: { uuid: 'a' } }), true)!.data!;
    expect(ref.results!.map((r) => r.uuid)).toEqual(['b', 'c']);
    // it replaces nothing, or something that is not on this page: only added
    expect(pageAfterWrite(sentUrl(undefined), page, row('d'), true)!.data).toMatchObject({ totalCount: 3 });
    expect(pageAfterWrite(sentUrl(undefined), page, row('d', { previousPendingOrder: 'zz' }), true)!.data).toMatchObject({ totalCount: 3 });
  });
});

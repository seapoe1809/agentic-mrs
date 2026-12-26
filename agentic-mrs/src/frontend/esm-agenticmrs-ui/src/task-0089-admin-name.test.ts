/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';

// TASK-0089 H24: one name for the person to ask. "clinic admin" = people, access, passwords, ordering and the lists a
// clinic keeps. "system administrator" = only server or installation set-up a clinic admin can't do: the keys below.
const SERVER_SETUP = [
  'admitNotSetUp', 'assistOffBody', 'credErrMissing', 'credErrNotConfigured', 'credErrUnknown', 'credOrderingErrNotConfigured', 'credOrderingErrRefused', 'engineForbidden', 'engineReadOnly',
  'labNotifyNotSetUpNext', 'marNotConfigured', 'marSecondCheckNotOnPhone', 'otErrOtherSetup', 'pwErrLocked', 'staffErrNotConfigured', 'staffErrRefused',
  'staffErrRoleNotAvailable', 'staffErrSaveFailedNext', 'staffNoRoles',
];
/** "administrator" as what a page is for, or an unnamed checker: nobody is told to ask them. */
const NOT_A_REFERRAL = ['credNoAccessNote', 'credStaffAdmin'];

const files = (dir: string): Array<string> =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) && !/\.test\./.test(f) ? [p] : [];
  });
/** Every t('key', 'English words') in the source, and every line of en.json. */
const words: Array<[string, string]> = [
  ...files(__dirname).flatMap((f) =>
    [...readFileSync(f, 'utf8').matchAll(/\bt\(\s*'(\w+)',\s*(['"])((?:\\.|(?!\2)[^\\])*)\2/g)].map((m): [string, string] => [m[1], m[3]]),
  ),
  ...(Object.entries(JSON.parse(readFileSync(join(__dirname, '../translations/en.json'), 'utf8'))) as Array<[string, string]>),
];

describe('H24 one name for the person to ask', () => {
  it('reads the words on screen', () => expect(words.length).toBeGreaterThan(5000));

  it('"system administrator" only for server set-up', () => {
    const wrong = words.filter(([k, w]) => /administrator/i.test(w) && !SERVER_SETUP.includes(k) && !NOT_A_REFERRAL.includes(k));
    expect(wrong).toEqual([]);
  });

  it('no other name: system admin, your admin, billing admin, medical staff office', () => {
    expect(words.filter(([, w]) => /system admin\b|(your|billing|an) admin\b(?! note)|medical staff office/i.test(w) && w !== 'an admin')).toEqual([]);
  });

  it('a lost temporary password and ordering point to the clinic admin', () => {
    const byKey = new Map(words);
    for (const k of ['staffShownOnce', 'staffNoPasswordAgain', 'askAdminReset', 'orderingAskAdmin', 'orderingNoticeTail']) {
      expect(byKey.get(k)).toMatch(/clinic admin/);
    }
  });
});

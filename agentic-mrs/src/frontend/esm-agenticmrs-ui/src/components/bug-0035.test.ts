/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0035 (test plan AX-3 / S-13): the compact patient banner never cuts the name or the ID; they wrap and the
// banner grows (layout itself is checked live by ui-tester's @bug0035). This guards the stylesheet rules.
import fs from 'fs';
import path from 'path';

const scss = fs.readFileSync(path.join(__dirname, 'patient-banner-compact.scss'), 'utf8');
const block = (sel: string) => {
  const m = scss.match(new RegExp(`\\n\\${sel} \\{([^}]*)\\}`));
  if (!m) {
    throw new Error(`no ${sel} block`);
  }
  return m[1];
};

describe('BUG-0035 compact banner: name and ID wrap, never an ellipsis', () => {
  it.each(['.compactName', '.compactMeta'])('%s wraps (no nowrap / ellipsis / hidden overflow)', (sel) => {
    const b = block(sel);
    expect(b).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(b).not.toMatch(/white-space:\s*nowrap/);
    expect(b).not.toMatch(/overflow:\s*hidden/);
    expect(b).toMatch(/overflow-wrap:\s*anywhere/);
  });
  it('the line wraps (chip under the name when it does not fit) and sticky heads follow the measured height', () => {
    expect(block('.compact')).toMatch(/flex-wrap:\s*wrap/);
    expect(scss).toMatch(/--amrs-sticky-top:[^;]*var\(--amrs-banner-h/);
  });
});

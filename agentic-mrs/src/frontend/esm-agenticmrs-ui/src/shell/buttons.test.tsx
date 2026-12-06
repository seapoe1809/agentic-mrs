/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import * as fs from 'fs';
import * as path from 'path';
import { BUTTON_IDS, buttonVisible } from './buttons';
import kb from '../../../../../knowledgebase/ui/buttons.json';

const SRC = path.resolve(__dirname, '..');
function sources(dir: string): Array<string> {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      return e.name === 'design-gallery' ? [] : sources(p);
    }
    return /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) && e.name !== 'buttons.ts'
      ? [fs.readFileSync(p, 'utf8')]
      : [];
  });
}

describe('per-persona buttons (1 shown / 0 hidden)', () => {
  it('code ids == knowledgebase ids, and every id gates a real button', () => {
    expect([...BUTTON_IDS].sort()).toEqual(kb.buttons.map((b) => b.id).sort());
    const code = sources(SRC).join('\n');
    const used = new Set(
      [...code.matchAll(/(?:show|showButton)\('([a-z][A-Za-z]*\.[a-z][A-Za-z]*)'\)/g)].map((m) => m[1]),
    );
    expect(BUTTON_IDS.filter((id) => !used.has(id))).toEqual([]);
  });

  it('superuser / admin: every button is 1 (owner, 2026-12-04)', () => {
    const admin = kb.personas.find((p) => p.id === 'admin')!;
    expect(Object.values(admin.show).every((v) => v === 1)).toBe(true);
    for (const role of ['System Developer', 'Organizational: System Administrator']) {
      expect(BUTTON_IDS.every((id) => buttonVisible(kb, [role], id))).toBe(true);
    }
  });

  it('0 hides; no persona match -> default; several personas -> shown if any has 1; no config -> shown', () => {
    const cfg = {
      default: 1,
      personas: [
        { id: 'nurse', roles: ['Organizational: Nurse'], show: { 'order.sign': 0, 'vitals.save': 1 } },
        { id: 'doctor', roles: ['Organizational: Doctor'], show: { 'order.sign': 1 } },
      ],
    };
    expect(buttonVisible(cfg, ['Organizational: Nurse'], 'order.sign')).toBe(false);
    expect(buttonVisible(cfg, ['Organizational: Nurse'], 'vitals.save')).toBe(true);
    expect(buttonVisible(cfg, ['Organizational: Nurse', 'Organizational: Doctor'], 'order.sign')).toBe(true);
    expect(buttonVisible(cfg, ['Some other role'], 'order.sign')).toBe(true);
    expect(buttonVisible({ ...cfg, default: 0 }, ['Some other role'], 'order.sign')).toBe(false);
    expect(buttonVisible(undefined, [], 'order.sign')).toBe(true);
  });
});

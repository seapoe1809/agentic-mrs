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
import buttonsJson from '../../../../../knowledgebase/ui/buttons.json';

// TASK-0062: the personas come from one file each next to buttons.json (kb-sync builds the config `personas` from them)
const UI = path.resolve(__dirname, '../../../../../knowledgebase/ui');
const PERSONA_FILES = ['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'super_admin'];
const kb = {
  ...buttonsJson,
  personas: PERSONA_FILES.map(
    (f) => JSON.parse(fs.readFileSync(path.join(UI, `${f}.json`), 'utf8')) as { id: string; roles: Array<string>; show: Record<string, number> },
  ),
};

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

  it('TASK-0059: a switch with its own default 0 is hidden for users matching no persona; admin still sees it', () => {
    for (const id of ['queue.create', 'queue.edit', 'queue.retire'] as const) {
      expect(buttonVisible(kb, ['Organizational: Nurse'], id)).toBe(false);
      expect(buttonVisible(kb, [], id)).toBe(false);
      expect(buttonVisible(kb, ['System Developer'], id)).toBe(true);
      // kb-sync output shape (`defaults` map) behaves the same
      expect(buttonVisible({ default: 1, defaults: { [id]: 0 }, personas: [] }, ['Organizational: Nurse'], id)).toBe(false);
    }
    expect(buttonVisible(kb, ['Organizational: Nurse'], 'queue.add')).toBe(true);
    const cfg = { default: 1, defaults: { 'queue.create': 0 }, personas: [{ id: 'n', roles: ['N'], show: {} }] };
    expect(buttonVisible(cfg, ['N'], 'queue.create')).toBe(false);
    expect(buttonVisible({ ...cfg, personas: [{ id: 'n', roles: ['N'], show: { 'queue.create': 1 } }] }, ['N'], 'queue.create')).toBe(true);
  });
});

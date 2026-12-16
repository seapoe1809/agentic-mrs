/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0085 (a physician's first Queue visit opens on Triage: default queue per role from config) and BUG-0086 (200 %
// text: the medicine form grows past the screen; the visit-action dock does not stack). Layout itself is measured live
// by ui-tester; here the rules and structure that make it work are guarded. Synthetic data only.
import fs from 'fs';
import path from 'path';
import React from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import * as queueResource from './resources/queue.resource';
import { lastQueueKey, readLastQueue, roleDefaultQueue } from './resources/queue.resource';
import QueueScreen from './queue/queue.component';
import ActionDock from './components/action-dock.component';
import { ChipPick } from './components/chip-pick.component';
import { configSchema } from './config-schema';
import { ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';
import { testConfig } from './test-utils/fixtures';

jest.mock('./resources/queue.resource', () => {
  const actual = jest.requireActual('./resources/queue.resource');
  return {
    ...actual,
    useQueues: jest.fn(),
    useQueueBoard: jest.fn(),
    useQueueVitals: jest.fn(),
    useRefreshQueue: jest.fn(() => () => Promise.resolve()),
    useUserNames: jest.fn(),
  };
});
jest.mock('./resources/critical-worklist.resource', () => ({
  ...jest.requireActual('./resources/critical-worklist.resource'),
  useCriticalWorklist: jest.fn(() => ({ data: [], error: undefined, isLoading: false, retry: () => undefined })),
}));
const qr = queueResource as jest.Mocked<typeof queueResource>;

// O3 reference metadata names (the config default matches by name)
const queues = [
  { uuid: 'q-tri', name: 'Outpatient Triage', locationUuid: 'loc-a', statuses: [], priorities: [] },
  { uuid: 'q-con', name: 'Outpatient Consultation', locationUuid: 'loc-a', statuses: [], priorities: [] },
];
const role = (display: string) => ({ uuid: `r-${display}`, display });
const schemaDefault = (configSchema as { queue: { defaultQueueByRole: { _default: Array<{ roles: Array<string>; queue: string }> } } })
  .queue.defaultQueueByRole._default;

describe('BUG-0085: default queue per role (config), last-used still wins', () => {
  it('resolves by role name (case-insensitive), queue name or uuid; first matching rule wins', () => {
    expect(roleDefaultQueue(queues, ['Organizational: Doctor'], schemaDefault)).toBe('q-con');
    expect(roleDefaultQueue(queues, ['organizational: nurse'], schemaDefault)).toBe('q-tri');
    expect(roleDefaultQueue(queues, ['Organizational: Registration Clerk'], schemaDefault)).toBeUndefined();
    expect(roleDefaultQueue(queues, [], schemaDefault)).toBeUndefined();
    expect(roleDefaultQueue(queues, ['Organizational: Doctor'], [{ roles: ['Organizational: Doctor'], queue: 'q-tri' }])).toBe('q-tri');
    // a user with both roles: config order decides
    expect(roleDefaultQueue(queues, ['Organizational: Nurse', 'Organizational: Doctor'], schemaDefault)).toBe('q-con');
  });

  it('a rule whose queue is not at this location is skipped; no queues or no rules = no role default', () => {
    const rules = [
      { roles: ['Organizational: Doctor'], queue: 'Ward Rounds' },
      { roles: ['Organizational: Doctor'], queue: 'outpatient consultation' },
    ];
    expect(roleDefaultQueue(queues, ['Organizational: Doctor'], rules)).toBe('q-con');
    expect(roleDefaultQueue(undefined, ['Organizational: Doctor'], rules)).toBeUndefined();
    expect(roleDefaultQueue(queues, ['Organizational: Doctor'], undefined)).toBeUndefined();
  });

  it('the defaults live in config (schema), not in the screen code', () => {
    expect(schemaDefault).toEqual([
      { roles: ['Organizational: Doctor'], queue: 'Outpatient Consultation' },
      { roles: ['Organizational: Nurse'], queue: 'Outpatient Triage' },
    ]);
    const src = fs
      .readFileSync(path.join(__dirname, 'queue', 'queue.component.tsx'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, ''); // code only, not comments
    expect(src).not.toMatch(/Consultation|Triage|Organizational:/);
  });

  describe('Queue screen', () => {
    const config = (over: Record<string, unknown> = {}) =>
      testConfig({
        queue: { defaultQueueUuid: 'q-tri', defaultQueueByRole: schemaDefault, handOff: {}, urgentPriorityNames: ['Urgent'], ...over },
      } as never);
    const signIn = (uuid: string, roles: Array<string>) =>
      (useSession as jest.Mock).mockReturnValue({
        authenticated: true,
        user: { uuid, display: uuid, roles: roles.map(role) },
        sessionLocation: { uuid: 'loc-a', display: 'OPD' },
      });
    const pressed = () =>
      within(screen.getByRole('group', { name: 'Queue' }))
        .getAllByRole('button')
        .filter((b) => b.getAttribute('aria-pressed') === 'true')
        .map((b) => b.textContent);
    const show = () =>
      renderInApp(
        <Routes>
          <Route path="/queue" element={<QueueScreen />} />
        </Routes>,
        '/queue',
      );

    beforeEach(() => {
      window.localStorage.clear();
      (openmrsFetch as jest.Mock).mockReset();
      (openmrsFetch as jest.Mock).mockResolvedValue({ data: { results: [] } });
      (useConfig as jest.Mock).mockReturnValue(config());
      qr.useQueues.mockReturnValue(ok(queues) as never);
      qr.useQueueBoard.mockReturnValue(ok([]) as never);
      qr.useQueueVitals.mockReturnValue(ok({}) as never);
      qr.useUserNames.mockReturnValue(ok({}) as never);
    });

    it('fresh phone, physician: opens on Consultation (Queue -> Call in = 2 taps); nothing is stored yet', () => {
      signIn('u-doc-fresh', ['Organizational: Doctor']);
      show();
      expect(pressed()).toEqual([expect.stringContaining('Outpatient Consultation')]);
      expect(window.localStorage.getItem(lastQueueKey('u-doc-fresh'))).toBeNull();
    });

    it('fresh phone, nurse: opens on Triage; a role with no rule falls back to queue.defaultQueueUuid', () => {
      signIn('u-nurse-fresh', ['Organizational: Nurse']);
      const { unmount } = show();
      expect(pressed()).toEqual([expect.stringContaining('Outpatient Triage')]);
      unmount();
      (useConfig as jest.Mock).mockReturnValue(config({ defaultQueueUuid: 'q-con' }));
      signIn('u-clerk', ['Organizational: Registration Clerk']);
      show();
      expect(pressed()).toEqual([expect.stringContaining('Outpatient Consultation')]);
    });

    it('last-used wins once set; the chips stay and a tap is remembered', async () => {
      signIn('u-doc-back', ['Organizational: Doctor']);
      window.localStorage.setItem(lastQueueKey('u-doc-back'), 'q-tri');
      show();
      expect(pressed()).toEqual([expect.stringContaining('Outpatient Triage')]);
      await userEvent.click(screen.getByRole('button', { name: /Outpatient Consultation/ }));
      expect(pressed()).toEqual([expect.stringContaining('Outpatient Consultation')]);
      expect(readLastQueue('u-doc-back')).toBe('q-con');
    });

    it('a remembered queue that is not at this location falls through to the role default', () => {
      signIn('u-doc-moved', ['Organizational: Doctor']);
      window.localStorage.setItem(lastQueueKey('u-doc-moved'), 'q-elsewhere');
      show();
      expect(pressed()).toEqual([expect.stringContaining('Outpatient Consultation')]);
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0086: 200 % text never makes a form wider than the screen; the dock stacks', () => {
  const read = (rel: string) => fs.readFileSync(path.join(__dirname, rel), 'utf8');
  const block = (scss: string, sel: string) => {
    const m = scss.match(new RegExp(`(?:^|\\n)\\${sel} \\{([\\s\\S]*?)\\n\\}`));
    if (!m) {
      throw new Error(`no ${sel} block`);
    }
    return m[1];
  };

  it('chip picker: one shrinkable column, wrapping chips, and a "More…" picker capped at the row width', () => {
    const scss = read('components/chip-pick.scss');
    const group = block(scss, '.group');
    expect(group).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
    expect(group).toMatch(/min-width:\s*0/); // undoes the fieldset's min-inline-size: min-content
    expect(block(scss, '.row')).toMatch(/flex-wrap:\s*wrap/);
    expect(block(scss, '.chip')).toMatch(/overflow-wrap:\s*break-word/); // BUG-0089: wraps between words, never mid-word
    const more = block(scss, '.more');
    expect(more).toMatch(/min-width:\s*48px/); // explicit: no content-based flex minimum, still a 48 px target
    expect(more).toMatch(/select \{[\s\S]*width:\s*100%[\s\S]*min-width:\s*0[\s\S]*max-width:\s*100%/);
    expect(more).toMatch(/text-overflow:\s*ellipsis/);
  });

  it('the picker is a real <select> inside the chip row (so the CSS above applies), named by the field label', () => {
    renderInApp(
      <ChipPick
        label="Route"
        value=""
        options={[
          { uuid: 'o', display: 'Oral' },
          { uuid: 's', display: 'Subcutaneous injection into the abdominal wall, rotate sites' },
        ]}
        common={[{ uuid: 'o', display: 'Oral' }]}
        onChange={() => undefined}
      />,
    );
    const picker = screen.getByRole('combobox', { name: 'Route' });
    expect(picker.parentElement).toHaveClass('chip', 'more');
    expect(picker.parentElement?.parentElement).toHaveClass('row');
    expect(picker.closest('fieldset')).toHaveClass('group');
  });

  it.each([
    ['chart/chart.scss', ['.form', '.selectWrap', '.immForm', '.immGroup', '.t42aAdmitForm']], // order form, immunizations, admit
    ['patient-summary/summary-edit.scss', ['.form', '.group', '.item']], // allergy / diagnoses sheets
    ['screens/vitals.scss', ['.body']],
    ['screens/screens.scss', ['.factList']], // note facts
    ['kit/kit.scss', ['.stack', '.section', '.fieldWrap']], // register and every kit form
  ])('%s: single-column form grids use minmax(0, 1fr)', (file, sels) => {
    const scss = read(file);
    for (const sel of sels) {
      expect(block(scss, sel)).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
    }
  });

  it('two-column field pairs may shrink (no auto minimum from a field)', () => {
    expect(block(read('chart/chart.scss'), '.pair')).toMatch(/minmax\(0, 1fr\) minmax\(0, 1fr\)/);
    expect(block(read('patient-summary/summary-edit.scss'), '.pair')).toMatch(/minmax\(0, 1fr\) minmax\(0, 1fr\)/);
    expect(block(read('screens/screens.scss'), '.bpRow')).toMatch(/minmax\(0, 1fr\) minmax\(0, 1fr\)/);
    expect(block(read('screens/vitals.scss'), '.stepRow')).toMatch(/minmax\(0, 1fr\) auto/);
  });

  it('dock: a size container around the row; stacks on its own text size (em) and on the rem media query', () => {
    const scss = read('components/action-dock.scss');
    expect(block(scss, '.dock')).toMatch(/container:\s*amrs-dock \/ inline-size/);
    expect(scss).toMatch(/@container amrs-dock \(max-width: \d+(\.\d+)?em\) \{\s*\.row \{\s*flex-direction: column;/);
    expect(scss).toMatch(/@media \(max-width: 21rem\) \{\s*\.row \{\s*flex-direction: column;/);
    const row = block(scss, '.row');
    expect(row).toMatch(/flex-wrap:\s*wrap/);
    // BUG-0089: min-width stays auto (the longest word), capped at the row; a word splits only if wider than the row
    expect(row).toMatch(/overflow-wrap:\s*break-word/);
    expect(row).toMatch(/max-width:\s*100%/);
    expect(row).not.toMatch(/min-width:/);
  });

  it('dock DOM: container > group; buttons keep their order (primary last = bottom when stacked)', () => {
    renderInApp(
      <ActionDock label="Visit actions">
        <button type="button">Record allergies</button>
        <button type="button">Finish visit</button>
        <button type="button">Send to…</button>
      </ActionDock>,
    );
    const group = screen.getByRole('group', { name: 'Visit actions' });
    expect(group).toHaveClass('row');
    expect(group.parentElement).toHaveClass('dock');
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Record allergies',
      'Finish visit',
      'Send to…',
    ]);
  });
});

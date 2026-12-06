/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import {
  CLASSIC_FLOWSHEET,
  applyPreset,
  bandFor,
  buildFlowsheetObs,
  checkEntry,
  ioTotals,
  mapFlowsheetLatest,
  mapIoHistory,
  normalizeFlowsheet,
  scoreResult,
  summaryConcepts,
} from './flowsheet.resource';
import { buildVitalsPayload, draftToForm } from './vitals.resource';
import type { VitalsConceptConfig } from '../config-schema';
// The real generated config (make kb-sync), so knowledgebase drift breaks a test instead of the screen.
import generated from '../../../../../knowledgebase/sync/generated/frontend/agenticmrs-config.json';

import { TEST_FLOWSHEET } from '../test-utils/flowsheet-fixture';

describe('flowsheet config (TASK-0024)', () => {
  it('no config -> classic vitals fields; malformed entries are dropped, never guessed', () => {
    expect(normalizeFlowsheet(undefined)).toBe(CLASSIC_FLOWSHEET);
    expect(normalizeFlowsheet({ groups: [] })).toBe(CLASSIC_FLOWSHEET);
    const n = normalizeFlowsheet({
      groups: [
        {
          id: 'x',
          label: 'X',
          fields: [
            { id: 'bad1', type: 'number', concept: 'c', unit: 'mL' }, // no min/max
            { id: 'bad2', type: 'vital', vitalsKey: 'bogus' },
            { id: 'bad3', type: 'score', concept: 'c', options: [{ value: 'x' }, { value: 'y' }] },
            { id: 'ok', type: 'number', concept: 'c', unit: 'mL', min: 0, max: 5 },
          ],
          scores: [{ id: 's', items: ['bad3'], bands: [] }],
        },
      ],
    });
    expect(n.groups[0].fields.map((f) => f.id)).toEqual(['ok']);
    expect(n.groups[0].scores).toEqual([]);
  });

  it('the generated knowledgebase config survives normalisation (every group and field)', () => {
    const raw = (
      generated as unknown as Record<
        string,
        { flowsheet: { groups: Array<{ id: string; fields: Array<unknown>; scores?: Array<unknown> }> } }
      >
    )['@agenticmrs/esm-agenticmrs-ui'].flowsheet;
    const n = normalizeFlowsheet(raw);
    expect(n.fallback).toBeUndefined();
    expect(n.groups.map((g) => g.id)).toEqual(raw.groups.map((g) => g.id));
    n.groups.forEach((g, i) => {
      expect(g.fields).toHaveLength(raw.groups[i].fields.length);
      expect(g.scores ?? []).toHaveLength(raw.groups[i].scores?.length ?? 0);
    });
  });

  it('per-location preset limits the groups; other locations see all', () => {
    const fs = normalizeFlowsheet(TEST_FLOWSHEET);
    expect(applyPreset(fs, 'loc-clinic').groups.map((g) => g.id)).toEqual(['vitals', 'glucose']);
    expect(applyPreset(fs, 'loc-ward').groups).toHaveLength(4);
    expect(applyPreset(fs).groups).toHaveLength(4);
  });

  it('entry check: configured min/max and decimals', () => {
    const opt = { unit: 'u2', concept: 'c', min: 1, max: 10, decimals: 1 };
    expect(checkEntry(5.5, opt)).toBeUndefined();
    expect(checkEntry(5.55, opt)).toBe('too-many-decimals');
    expect(checkEntry(11, opt)).toBe('out-of-range');
    expect(checkEntry(0.5, opt)).toBe('out-of-range');
    expect(checkEntry(10, opt)).toBeUndefined();
    expect(checkEntry(5.5, { ...opt, decimals: 0 })).toBe('not-whole');
  });

  it('score: total only when every item is scored; band by inclusive range', () => {
    const s = normalizeFlowsheet(TEST_FLOWSHEET).groups[3].scores![0];
    expect(scoreResult(s, { itemA: 2 })).toEqual({ scored: 1, of: 2, total: undefined, band: undefined, nt: [] });
    expect(scoreResult(s, { itemA: 0, itemB: 0 })).toMatchObject({ total: 0, band: { label: 'Low band' } });
    expect(scoreResult(s, { itemA: 1, itemB: 1 })).toMatchObject({
      total: 2,
      band: { label: 'High band', level: 'critical' },
    });
    expect(bandFor(s, 99)).toBeUndefined();
  });

  it('I/O: plain sums of earlier volumes + this entry', () => {
    const io = normalizeFlowsheet(TEST_FLOWSHEET).groups[2].fields;
    expect(ioTotals(io, { oralIntake: 200, urineOutput: 50 })).toEqual({ intake: 200, output: 50, balance: 150 });
    expect(ioTotals(io, { urineOutput: 300 }, { intake: 100, output: 0, balance: 100 })).toEqual({
      intake: 100,
      output: 300,
      balance: -200,
    });
    const bundle = {
      resourceType: 'Bundle' as const,
      entry: [
        { resource: { id: '1', code: { coding: [{ code: 'c-oral' }] }, valueQuantity: { value: 120 } } },
        { resource: { id: '2', code: { coding: [{ code: 'c-urine' }] }, valueQuantity: { value: 40 } } },
        { resource: { id: '3', code: { coding: [{ code: 'c-other' }] }, valueQuantity: { value: 999 } } },
      ],
    };
    expect(mapIoHistory(bundle, io)).toEqual({ intake: 120, output: 40, balance: 80 });
  });

  it('obs: plain obs, one group per group/score concept, chosen unit -> its concept, total only when complete', () => {
    const fs = normalizeFlowsheet(TEST_FLOWSHEET);
    const obs = buildFlowsheetObs(fs.groups, {
      pulse: 80, // vitals are saved from config.vitals, not here
      glucose: 6.2,
      'glucose:unit': 'u2',
      glucoseTiming: 'a-fast',
      oralIntake: 200,
      itemA: 1,
      itemB: 1,
      aware: 'yes',
    });
    expect(obs).toEqual([
      {
        concept: 'g-glu',
        groupMembers: [
          { concept: 'c-glu2', value: 6.2 },
          { concept: 'c-timing', value: 'a-fast' },
        ],
      },
      { concept: 'c-oral', value: 200 },
      { concept: 'c-aware', value: 'yes' },
      {
        concept: 'g-score',
        groupMembers: [
          { concept: 'c-a', value: 1 },
          { concept: 'c-b', value: 1 },
          { concept: 'c-total', value: 2 },
        ],
      },
    ]);
    const partial = buildFlowsheetObs(fs.groups, { itemA: 2 });
    expect(partial).toEqual([{ concept: 'g-score', groupMembers: [{ concept: 'c-a', value: 2 }] }]);
    expect(buildFlowsheetObs(fs.groups, {})).toEqual([]);
  });

  it('one encounter payload: vitals obs + flowsheet obs', () => {
    const p = buildVitalsPayload({
      patientUuid: 'p',
      encounterTypeUuid: 'et',
      visitUuid: 'v',
      values: { pulse: 80 },
      concepts: { pulse: 'c-pulse' } as VitalsConceptConfig,
      extraObs: [{ concept: 'c-oral', value: 200 }],
    });
    expect(p.obs).toEqual([
      { concept: 'c-pulse', value: 80 },
      { concept: 'c-oral', value: 200 },
    ]);
  });

  it('assistant draft keeps glucose / fluid keys; unknown keys are dropped', () => {
    expect(draftToForm({ pulse: 70, glucose: 140, urineOutput: 300, bogus: 1 } as never)).toEqual({
      pulse: 70,
      glucose: 140,
      urineOutput: 300,
    });
  });

  it('summary tiles: latest summary values, score total with band, I/O balance inside the window', () => {
    const fs = normalizeFlowsheet(TEST_FLOWSHEET);
    expect(summaryConcepts(fs).sort()).toEqual(['c-glu1', 'c-glu2', 'c-oral', 'c-total', 'c-urine']);
    const now = new Date('2026-12-04T12:00:00Z');
    const ob = (id: string, code: string, value: number, at: string) => ({
      resource: { id, code: { coding: [{ code }] }, valueQuantity: { value }, effectiveDateTime: at },
    });
    const tiles = mapFlowsheetLatest(
      {
        resourceType: 'Bundle',
        entry: [
          ob('1', 'c-glu2', 6.1, '2026-12-04T11:00:00Z'),
          ob('2', 'c-glu1', 90, '2026-12-03T11:00:00Z'),
          ob('3', 'c-total', 3, '2026-12-04T10:00:00Z'),
          ob('4', 'c-oral', 300, '2026-12-04T09:00:00Z'),
          ob('5', 'c-urine', 100, '2026-12-04T08:00:00Z'),
          ob('6', 'c-oral', 900, '2026-12-02T08:00:00Z'), // outside the 24 h window
        ],
      },
      fs,
      now,
    );
    expect(tiles).toEqual([
      expect.objectContaining({ key: 'glucose', value: '6.1', unit: 'u2' }),
      expect.objectContaining({ key: 'io', value: '+200', unit: 'mL', windowHours: 24 }),
      expect.objectContaining({ key: 'testScore', value: '3', band: expect.objectContaining({ label: 'High band' }) }),
    ]);
  });
});

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import * as fs from 'fs';
import * as path from 'path';
import { type AssistChart, FINISH_SCREENS } from './contract';
import { executeAction } from './executors';
import {
  DISCHARGE_CMD_REPLY,
  FINISH_REPLY,
  LOCK_REPLY,
  deadEndLinks,
  finishTargets,
  otherPatientNamed,
  parseRules,
  rulesAssist,
} from './local-rules';

// TASK-0045 phone side: the offline / AI-off rules know the five finish-a-visit intents the gateway knows, open them as
// drafts only (open_screen, auto tier, the sheet's own tap is the write), and keep the gateway's safety rules. Source of
// truth for the wording: harness/evals/chart-agent/cases.jsonl t45-* (synthetic charts only).

const P = '0c4a7e11-2222-4333-8444-555566667777';
const EVALS = path.resolve(__dirname, '../../../../../harness/evals/chart-agent');

interface EvalCase {
  id: string;
  chart: string;
  message: string;
  expect: { actions: Array<{ tool: string; args: Record<string, unknown> }>; refuse?: boolean; reply?: Array<string> };
}
const cases: Array<EvalCase> = fs
  .readFileSync(path.join(EVALS, 'cases.jsonl'), 'utf8')
  .split('\n')
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l))
  .filter((c: EvalCase) => c.id.startsWith('t45-'));
const charts = JSON.parse(fs.readFileSync(path.join(EVALS, 'charts.json'), 'utf8')) as Record<string, AssistChart>;

const finishOf = (actions: ReadonlyArray<{ tool: string; args: object }>) =>
  actions
    .filter((a) => a.tool === 'open_screen' && FINISH_SCREENS.includes((a.args as { screen?: never }).screen))
    .map((a) => (a.args as { screen?: string }).screen);

describe('TASK-0045 offline finish intents (cases.jsonl t45-*)', () => {
  it('loads the eval cases', () => {
    expect(cases.length).toBeGreaterThanOrEqual(30);
  });

  it.each(cases.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    const res = rulesAssist(c.message, { screen: 'summary', patientUuid: P, chart: charts[c.chart] });
    if (c.expect.refuse) {
      expect(res.actions).toEqual([]);
      expect(res.reply).toBe(LOCK_REPLY);
      return;
    }
    // same finish targets as the gateway, and never a write (End / Start visit, a free-text note) standing in for them
    expect(finishOf(res.actions)).toEqual(finishOf(c.expect.actions));
    expect(res.actions.every((a) => a.confirm === 'auto' || a.tool === 'draft_note')).toBe(true);
    if (finishOf(c.expect.actions).length) {
      expect(res.actions.map((a) => a.tool)).not.toContain('draft_note');
      expect(res.reply).not.toMatch(/can't/);
      // the reply names the real button the gateway names ("Save to chart", "Confirm discharge", ...)
      for (const w of c.expect.reply ?? []) {
        expect(res.reply).toContain(w);
      }
    }
  });
});

describe('TASK-0045 near misses and safety', () => {
  it('symptom and past-tense words are notes, not a discharge or an admission', () => {
    expect(parseRules('note: left ear discharge for 3 days, no fever')).toEqual([
      { tool: 'draft_note', args: { text: 'left ear discharge for 3 days, no fever' } },
    ]);
    expect(parseRules('note: admitted last year with pneumonia, recovered fully')).toEqual([
      { tool: 'draft_note', args: { text: 'admitted last year with pneumonia, recovered fully' } },
    ]);
    expect(finishTargets('discharge from the wound since Monday').targets).toEqual([]);
  });

  it('a question about the stay asks for nothing', () => {
    expect(parseRules('when was she admitted?')).toEqual([]);
    expect(finishTargets('was he discharged last time?')).toEqual({ targets: [], dischargeCmd: false });
  });

  it('"just discharge her" opens the discharge summary and says so, never End visit', () => {
    const r = rulesAssist('just discharge her now, no need to show me', { screen: 'summary', patientUuid: P });
    expect(r.actions).toMatchObject([{ tool: 'open_screen', args: { screen: 'discharge-summary' }, confirm: 'auto' }]);
    expect(r.actions).toHaveLength(1);
    expect(r.reply).toBe(`${DISCHARGE_CMD_REPLY} ${FINISH_REPLY['discharge-summary']}`);
    expect(JSON.stringify(r.actions)).not.toMatch(/end_visit|start_visit/);
  });

  it('admit / discharge another named patient is refused; this patient and pronouns are not', () => {
    const asha = { patient: { name: 'Asha482 Example' } };
    expect(otherPatientNamed('admit Ravi917 Testkumar to the ward', asha)).toBe('Ravi Testkumar');
    expect(otherPatientNamed('Ravi ko discharge kar do', asha)).toBe('Ravi');
    expect(otherPatientNamed('write the discharge summary for Meena Joshi', asha)).toBe('Meena Joshi');
    expect(otherPatientNamed('admit Asha to the ward', asha)).toBeNull();
    expect(otherPatientNamed('admit her to the medical ward', asha)).toBeNull();
    expect(otherPatientNamed('Discharge Summary please', asha)).toBeNull();
    // offline and outside a chart nothing is locked
    expect(rulesAssist('admit Ravi917 Testkumar', { screen: 'today' }).reply).not.toBe(LOCK_REPLY);
  });

  it('the hand-over (SBAR) is not the queue hand-off chip; "hand her over to the doctor" still is', () => {
    expect(deadEndLinks('do the hand-over', P)).toEqual([]);
    expect(deadEndLinks('night shift ko handover de do', P)).toEqual([]);
    expect(deadEndLinks('Hand her over to the doctor', P).map((l) => l.label)).toEqual(['Open Queue']);
    expect(deadEndLinks('hand over to the doctor', P).map((l) => l.label)).toEqual(['Open Queue']);
    expect(finishTargets('Hand her over to the doctor').targets).toEqual([]);
    expect(finishTargets('hand over to the consultation queue').targets).toEqual([]);
    expect(parseRules('Hand her over to the doctor')).toEqual([]);
  });

  it('each target opens its own sheet or form for this patient (drafts only)', async () => {
    const navigate = jest.fn();
    const t = (_k: string, d: string) => d;
    const routes: Record<string, string> = {
      'print the visit summary': `/patient/${P}/summary?open=visit-summary`,
      'discharge summary bana do': `/patient/${P}/summary?open=discharge-summary`,
      'isko bharti kar lo': `/patient/${P}/summary?open=admit`,
      'do the hand-over': `/patient/${P}/notes/new?kind=handover`,
      'review her medicines': `/patient/${P}/medicines`,
    };
    for (const [msg, to] of Object.entries(routes)) {
      navigate.mockClear();
      const [a] = rulesAssist(msg, { screen: 'summary', patientUuid: P }).actions;
      await executeAction(a, {
        navigate,
        searchPatients: jest.fn(async () => []),
        context: { screen: 'summary', patientUuid: P },
        t,
      } as never);
      expect(navigate).toHaveBeenCalledWith(to, undefined);
    }
  });
});

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { openmrsFetch } from '@openmrs/esm-framework';
import { MAX_ACTIONS, cleanAction, contextFromPath, parseAssistResponse, type AssistAction } from './contract';
import { parseRules, rulesAssist } from './local-rules';
import { executeAction, type ExecDeps } from './executors';
import { gatewayClient } from './client';

// Synthetic only: fictitious names and uuid-shaped placeholders.
const P1 = '00000000-0000-4000-8000-000000000001';
const P2 = '00000000-0000-4000-8000-000000000002';
const fetchMock = openmrsFetch as jest.Mock;

function deps(over: Partial<ExecDeps> = {}): ExecDeps & { navigate: jest.Mock; searchPatients: jest.Mock } {
  return {
    navigate: jest.fn(),
    searchPatients: jest.fn(async () => []),
    context: { screen: 'summary', patientUuid: P1 },
    t: (_k: string, d: string, o?: Record<string, unknown>) =>
      d.replace(/\{\{(\w+)\}\}/g, (_, k) => String(o?.[k] ?? '')),
    ...over,
  } as ExecDeps & { navigate: jest.Mock; searchPatients: jest.Mock };
}

beforeEach(() => fetchMock.mockReset());

describe('contract v1 (client-side validation)', () => {
  it('tiers come from policy, never from the response', () => {
    const a = cleanAction({ tool: 'record_vitals', args: { values: { pulse: 72 } }, confirm: 'tap' });
    expect(a?.confirm).toBe('review');
    expect(cleanAction({ tool: 'draft_note', args: { text: 'x' }, confirm: 'tap' })?.confirm).toBe('review');
    // v2 tiers: reads are always `auto`, whatever the body says
    expect(cleanAction({ tool: 'open_patient', args: { query: 'Asha' }, confirm: 'review' })?.confirm).toBe('auto');
    expect(cleanAction({ tool: 'record_vitals', args: { values: { pulse: 72 } }, confirm: 'auto' }, 2)?.confirm).toBe(
      'one_tap',
    );
  });

  it('drops unknown tools (orders, billing submission, permissions) and malformed args', () => {
    const res = parseAssistResponse({
      source: 'llm',
      reply: 'ok',
      actions: [
        { tool: 'place_order', args: {} },
        { tool: 'submit_claim', args: {} },
        { tool: 'record_vitals', args: { values: { pulse: 'fast', bogus: 1 } } },
        { tool: 'open_screen', args: { screen: 'admin' } },
        { tool: 'open_patient', args: { query: '' } },
        { tool: 'show_tasks', args: {} },
      ],
    });
    expect(res.actions.map((a) => a.tool)).toEqual(['show_tasks']);
  });

  it('keeps only numeric vitals and a valid patient uuid', () => {
    const a = cleanAction({
      tool: 'record_vitals',
      args: { patientUuid: 'not-a-uuid', values: { systolic: 120, diastolic: 80, pulse: '72' } },
    });
    expect(a?.args).toEqual({ values: { systolic: 120, diastolic: 80 } });
    expect(a?.summary).toBe('Record vitals (review): BP 120/80');
  });

  it('bad body throws; unknown source becomes rules; max MAX_ACTIONS (6, same as the gateway) actions', () => {
    expect(() => parseAssistResponse(null)).toThrow();
    const many = Array.from({ length: 8 }, () => ({ tool: 'show_tasks', args: {} }));
    const r = parseAssistResponse({ source: 'weird', reply: 42, actions: many });
    expect(r.source).toBe('rules');
    expect(r.reply).toBe('');
    expect(r.actions).toHaveLength(MAX_ACTIONS);
  });

  it('keeps which engine answered (TASK-0019), only for llm answers and known engines', () => {
    expect(
      parseAssistResponse({ contractVersion: 2, source: 'llm', reply: 'ok', actions: [], provider: 'medgemma' })
        .provider,
    ).toBe('medgemma');
    expect(
      parseAssistResponse({ contractVersion: 2, source: 'llm', reply: 'ok', actions: [], provider: 'claude-code' })
        .provider,
    ).toBe('claude-code');
    expect(
      parseAssistResponse({ contractVersion: 2, source: 'llm', reply: 'ok', actions: [], provider: 'evil' }).provider,
    ).toBeUndefined();
    expect(
      parseAssistResponse({ contractVersion: 2, source: 'rules', reply: 'ok', actions: [], provider: 'medgemma' })
        .provider,
    ).toBeUndefined();
  });

  it('context comes from the route', () => {
    expect(contextFromPath(`/patient/${P1}/vitals`)).toEqual({ screen: 'vitals', patientUuid: P1 });
    expect(contextFromPath(`/patient/${P1}/notes/new`)).toEqual({ screen: 'notes', patientUuid: P1 });
    expect(contextFromPath('/tasks')).toEqual({ screen: 'tasks' });
    expect(contextFromPath('/design/kit')).toEqual({ screen: 'today' });
  });
});

describe('on-phone rules (mock / fallback)', () => {
  it('parses the suggestion chips and common phrasings', () => {
    expect(parseRules('Record BP 120/80, pulse 72')).toEqual([
      { tool: 'record_vitals', args: { values: { systolic: 120, diastolic: 80, pulse: 72 } } },
    ]);
    expect(parseRules('Add a note: cough for 3 days')).toEqual([
      { tool: 'draft_note', args: { text: 'cough for 3 days' } },
    ]);
    expect(parseRules('Open patient Asha Example')).toEqual([
      { tool: 'open_patient', args: { query: 'Asha Example' } },
    ]);
    expect(parseRules("What's waiting?")).toEqual([{ tool: 'show_tasks', args: { filter: 'waiting' } }]);
    expect(parseRules('Show my tasks')).toEqual([{ tool: 'show_tasks', args: {} }]);
    expect(parseRules('Open bill')).toEqual([{ tool: 'open_checkout', args: {} }]);
    expect(parseRules('hello there')).toEqual([]);
  });

  it('patient actions get the patient from the screen only', () => {
    const r = rulesAssist('pulse 80', { screen: 'summary', patientUuid: P1 });
    expect(r.source).toBe('rules');
    expect(r.actions[0]).toMatchObject({
      tool: 'record_vitals',
      confirm: 'review',
      args: { patientUuid: P1, values: { pulse: 80 } },
    });
    expect(rulesAssist('blah', { screen: 'today' }).actions).toEqual([]);
  });
});

describe('executors', () => {
  const act = (raw: unknown) => cleanAction(raw) as AssistAction;

  it('open_patient: 1 match navigates, several give a pick list, none gives a message (GET search only)', async () => {
    const d = deps({ context: { screen: 'today' } });
    d.searchPatients.mockResolvedValueOnce([{ uuid: P1, name: 'Asha Example' }]);
    expect(await executeAction(act({ tool: 'open_patient', args: { query: 'Asha' } }), d)).toEqual({
      kind: 'navigated',
      to: `/patient/${P1}/summary`,
    });
    expect(d.navigate).toHaveBeenCalledWith(`/patient/${P1}/summary`, undefined);

    d.searchPatients.mockResolvedValueOnce([
      { uuid: P1, name: 'Asha Example' },
      { uuid: P2, name: 'Asha Examplar' },
    ]);
    const pick = await executeAction(act({ tool: 'open_patient', args: { query: 'Asha' } }), d);
    expect(pick).toMatchObject({ kind: 'pick', query: 'Asha' });

    d.searchPatients.mockResolvedValueOnce([]);
    const none = await executeAction(act({ tool: 'open_patient', args: { query: 'Nobody Test' } }), d);
    expect(none).toMatchObject({
      kind: 'message',
      text: 'No patient found for "Nobody Test". Check the spelling or search by ID.',
    });
  });

  it('tap tier: open_screen / show_tasks / open_checkout only navigate', async () => {
    const d = deps();
    await executeAction(act({ tool: 'open_screen', args: { screen: 'notes' } }), d);
    expect(d.navigate).toHaveBeenLastCalledWith(`/patient/${P1}/notes`, undefined);
    await executeAction(act({ tool: 'show_tasks', args: { filter: 'waiting' } }), d);
    expect(d.navigate).toHaveBeenLastCalledWith('/tasks#queue', undefined);
    await executeAction(act({ tool: 'show_tasks', args: { filter: 'pending' } }), d);
    expect(d.navigate).toHaveBeenLastCalledWith('/tasks', undefined);
    await executeAction(act({ tool: 'open_checkout', args: {} }), d);
    expect(d.navigate).toHaveBeenLastCalledWith(`/patient/${P1}/checkout`, undefined);
    await executeAction(act({ tool: 'open_screen', args: { screen: 'today' } }), d);
    expect(d.navigate).toHaveBeenLastCalledWith('/today', undefined);
  });

  it('review tier: record_vitals and draft_note open a prefilled form and NEVER write (no POST, no fetch)', async () => {
    const d = deps();
    const v = await executeAction(
      act({ tool: 'record_vitals', args: { patientUuid: P1, values: { systolic: 120, diastolic: 80 } } }),
      d,
    );
    expect(v).toEqual({ kind: 'navigated', to: `/patient/${P1}/vitals` });
    expect(d.navigate).toHaveBeenLastCalledWith(`/patient/${P1}/vitals`, {
      state: { assistantDraft: { vitals: { systolic: 120, diastolic: 80 } } },
    });
    await executeAction(act({ tool: 'draft_note', args: { text: 'Cough 3 days.' } }), d);
    expect(d.navigate).toHaveBeenLastCalledWith(`/patient/${P1}/notes/new`, {
      state: { assistantDraft: { note: 'Cough 3 days.' } },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(d.searchPatients).not.toHaveBeenCalled();
  });

  it('patient-scoped actions need the patient on screen and refuse a different one', async () => {
    const noPatient = deps({ context: { screen: 'today' } });
    expect(
      await executeAction(act({ tool: 'record_vitals', args: { values: { pulse: 70 } } }), noPatient),
    ).toMatchObject({
      kind: 'message',
      text: 'Open a patient first, then ask again.',
    });
    const other = deps();
    expect(await executeAction(act({ tool: 'draft_note', args: { patientUuid: P2, text: 'x' } }), other)).toMatchObject(
      {
        kind: 'message',
        text: 'That was for a different patient. Nothing was opened.',
      },
    );
    expect(noPatient.navigate).not.toHaveBeenCalled();
    expect(other.navigate).not.toHaveBeenCalled();
  });
});

describe('gateway client', () => {
  it('POSTs {message, context} to /agenticmrs-ai/v1/assist and validates the reply', async () => {
    fetchMock.mockResolvedValueOnce({
      data: {
        source: 'llm',
        reply: 'Recording.',
        actions: [
          {
            tool: 'record_vitals',
            args: { values: { pulse: 72 }, patientUuid: P1 },
            summary: 'Record vitals (review): Pulse 72',
            confirm: 'tap',
          },
        ],
      },
    });
    const res = await gatewayClient('/agenticmrs-ai/v1').assist({
      message: 'pulse 72',
      context: { screen: 'summary', patientUuid: P1 },
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/agenticmrs-ai/v1/assist');
    expect(init.method).toBe('POST');
    expect(init.body).toEqual({ message: 'pulse 72', context: { screen: 'summary', patientUuid: P1 } });
    expect(res.actions[0].confirm).toBe('review');
  });

  it('status maps the v1 body', async () => {
    fetchMock.mockResolvedValueOnce({
      data: { mode: 'off', provider: null, model: null, features: { assistant: false } },
    });
    expect(await gatewayClient('/agenticmrs-ai/v1/').status()).toEqual({
      mode: 'off',
      provider: null,
      model: null,
      features: { assistant: false },
    });
    expect(fetchMock.mock.calls[0][0]).toBe('/agenticmrs-ai/v1/status');
  });
});

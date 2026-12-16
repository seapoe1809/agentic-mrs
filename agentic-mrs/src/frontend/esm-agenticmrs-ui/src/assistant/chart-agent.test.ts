/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { openmrsFetch } from '@openmrs/esm-framework';
import { cleanAction, contextFromPath, parseAssistResponse } from './contract';
import { executeAction } from './executors';
import { chartAllows } from './scope-lock';
import { buildAssistChart } from './chart-context';
import { gatewayClient } from './client';

// TASK-0037 chart agent, phone side: new chart tools are proposals (never auto, never written from here), they open the
// chart's own form/screen, results filters, and the chart summary goes with the message. Synthetic data only.

const P = '0c4a7e11-2222-4333-8444-555566667777';
const ORDER = '7d1e0001-aaaa-4bbb-8ccc-000000000001';
const fetchMock = openmrsFetch as jest.Mock;
const t = (_k: string, d: string, o?: Record<string, unknown>) =>
  d.replace(/\{\{(\w+)\}\}/g, (_, k) => String(o?.[k] ?? ''));

function deps() {
  const navigate = jest.fn();
  return {
    navigate,
    searchPatients: jest.fn(async () => []),
    context: { screen: 'summary' as const, patientUuid: P },
    t,
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = jest.fn() as unknown as typeof fetch;
});

describe('contract: chart tools', () => {
  it('change_medication / add_allergy / episodes are writes: never auto', () => {
    for (const raw of [
      { tool: 'change_medication', args: { name: 'Metformin', change: 'renew', orderUuid: ORDER } },
      { tool: 'add_allergy', args: { allergen: 'sulfa', severity: 'mild' } },
      { tool: 'start_episode', args: {} },
      { tool: 'end_episode', args: {} },
    ]) {
      expect(cleanAction({ ...raw, confirm: 'auto' }, 2)?.confirm).toBe('one_tap');
    }
  });

  it('drops a bad change / severity / order id, keeps the alert text', () => {
    expect(cleanAction({ tool: 'change_medication', args: { name: 'x', change: 'dispense' } }, 2)).toBeNull();
    const a = cleanAction(
      {
        tool: 'change_medication',
        args: { name: 'Metformin', change: 'renew', orderUuid: 'nope', dose: 5 },
        alert: 'allergic to X',
      },
      2,
    );
    expect(a?.args).toEqual({ name: 'Metformin', change: 'renew' });
    expect(a?.alert).toBe('allergic to X');
    expect(cleanAction({ tool: 'add_allergy', args: { allergen: 'latex', severity: 'deadly' } }, 2)?.args).toEqual({
      allergen: 'latex',
    });
  });

  it('open_screen keeps a results filter only', () => {
    expect(cleanAction({ tool: 'open_screen', args: { screen: 'results', filter: 'new' } }, 2)?.args).toEqual({
      screen: 'results',
      filter: 'new',
    });
    expect(cleanAction({ tool: 'open_screen', args: { screen: 'notes', filter: 'new' } }, 2)?.args).toEqual({
      screen: 'notes',
    });
  });

  it('chart lists are patient screens (lock allows them; app-wide lists stay refused)', () => {
    expect(contextFromPath(`/patient/${P}/allergies`)).toEqual({ screen: 'allergies', patientUuid: P });
    const open = (screen: string) =>
      parseAssistResponse({
        contractVersion: 2,
        source: 'llm',
        reply: '',
        actions: [{ tool: 'open_screen', args: { screen } }],
      }).actions[0];
    expect(chartAllows(open('medicines'), P)).toBe(true);
    expect(chartAllows(open('queue'), P)).toBe(false);
    const renew = cleanAction(
      { tool: 'change_medication', args: { name: 'Metformin', change: 'renew', patientUuid: P } },
      2,
    )!;
    expect(chartAllows(renew, P)).toBe(true);
  });
});

describe('executors: chart tools never write', () => {
  it('renew / change dose open the order form on THE active order; stop opens Medicines', async () => {
    const d = deps();
    await executeAction(
      cleanAction({ tool: 'change_medication', args: { name: 'Metformin', change: 'renew', orderUuid: ORDER } }, 2)!,
      d,
    );
    expect(d.navigate).toHaveBeenLastCalledWith(`/patient/${P}/orders/new?renew=${ORDER}`, expect.anything());
    await executeAction(
      cleanAction(
        { tool: 'change_medication', args: { name: 'Metformin', change: 'change_dose', dose: 1000, orderUuid: ORDER } },
        2,
      )!,
      d,
    );
    expect(d.navigate).toHaveBeenLastCalledWith(`/patient/${P}/orders/new?change=${ORDER}`, expect.anything());
    await executeAction(
      cleanAction({ tool: 'change_medication', args: { name: 'Metformin', change: 'stop', orderUuid: ORDER } }, 2)!,
      d,
    );
    expect(d.navigate).toHaveBeenLastCalledWith(`/patient/${P}/medicines`, expect.anything());
    await executeAction(cleanAction({ tool: 'add_allergy', args: { allergen: 'sulfa' } }, 2)!, d);
    expect(d.navigate).toHaveBeenLastCalledWith(`/patient/${P}/allergies`, {
      state: { assistantDraft: { allergy: { allergen: 'sulfa' } } },
    });
    await executeAction(cleanAction({ tool: 'open_screen', args: { screen: 'results', filter: 'flagged' } }, 2)!, d);
    expect(d.navigate).toHaveBeenLastCalledWith(`/patient/${P}/results?flagged=1`, undefined);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('chart summary', () => {
  it('maps the chart; a list that did not load is left out', () => {
    const c = buildAssistChart({
      name: 'Asha482 Example',
      allergies: [
        { id: 'a', allergen: 'Penicillin', reactions: ['anaphylaxis'], severity: 'severe', highCriticality: true },
      ],
      medications: { active: [{ id: ORDER, name: 'Metformin', dose: '500 mg', highAlert: false }], everRecorded: true },
      labs: [
        {
          id: 'o',
          name: 'Potassium',
          value: '5.8',
          unit: 'mmol/L',
          interpretationCode: 'H',
          effective: '2026-12-01T08:00:00Z',
        },
      ],
      visit: null,
    });
    expect(c).toEqual({
      patient: { name: 'Asha482 Example' },
      allergies: [{ allergen: 'Penicillin', severity: 'severe', reactions: ['anaphylaxis'] }],
      medications: [{ name: 'Metformin', dose: '500 mg', id: ORDER }],
      labs: [{ test: 'Potassium', value: '5.8', unit: 'mmol/L', flag: 'high', date: '2026-12-01' }],
      visit: null,
    });
  });

  it('is sent with locked:true only inside a chart', async () => {
    fetchMock.mockResolvedValue({ data: { contractVersion: 2, source: 'llm', reply: 'ok', actions: [] } });
    const c = gatewayClient('/agenticmrs-ai/v1');
    await c.assist({
      message: 'any allergies?',
      context: { screen: 'summary', patientUuid: P, chart: { allergies: [] } },
    });
    expect(fetchMock.mock.calls[0][1].body.context).toEqual({
      screen: 'summary',
      patientUuid: P,
      chart: { allergies: [] },
      locked: true,
    });
    await c.assist({ message: 'tasks', context: { screen: 'today', chart: { allergies: [] } } });
    expect(fetchMock.mock.calls[1][1].body.context).toEqual({ screen: 'today' });
  });
});

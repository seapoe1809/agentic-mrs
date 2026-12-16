/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { openmrsFetch } from '@openmrs/esm-framework';
import { cleanAction, parseAssistResponse } from './contract';
import { executeAction } from './executors';

// TASK-0020 assistant tools: review_labs (read, auto), draft_clinical_note and draft_order (writes: never auto, never
// posted by the assistant; the form's own Save note / Sign order tap is the only write). Synthetic data only.

const P = '0a1b2c3d-1111-4222-8333-444455556666';
const fetchMock = openmrsFetch as jest.Mock;
const t = (_k: string, d: string, o?: Record<string, unknown>) =>
  d.replace(/\{\{(\w+)\}\}/g, (_, k) => String(o?.[k] ?? ''));

function deps() {
  const navigate = jest.fn();
  const searchPatients = jest.fn(async () => []);
  return { navigate, searchPatients, context: { screen: 'summary' as const, patientUuid: P }, t };
}

beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = jest.fn() as unknown as typeof fetch;
});

describe('contract: clinician tools', () => {
  it('review_labs is a read (auto) whatever the server proposes', () => {
    expect(cleanAction({ tool: 'review_labs', args: {}, confirm: 'one_tap' }, 2)).toMatchObject({
      tool: 'review_labs',
      confirm: 'auto',
    });
  });

  it('draft_clinical_note: known sections only, at least one; never auto', () => {
    const a = cleanAction(
      { tool: 'draft_clinical_note', args: { subjective: ' cough ', assessment: 'URTI', extra: 'x' }, confirm: 'auto' },
      2,
    );
    expect(a).toMatchObject({
      tool: 'draft_clinical_note',
      confirm: 'one_tap',
      args: { subjective: 'cough', assessment: 'URTI' },
    });
    expect(a!.args).not.toHaveProperty('extra');
    expect(cleanAction({ tool: 'draft_clinical_note', args: { foo: 'x' } }, 2)).toBeNull();
  });

  it('draft_order: kind + name required, drug fields dropped on lab orders, numbers positive; never auto', () => {
    expect(
      cleanAction(
        { tool: 'draft_order', args: { kind: 'lab', name: 'CBC', urgency: 'STAT', dose: 5 }, confirm: 'auto' },
        2,
      ),
    ).toMatchObject({
      confirm: 'one_tap',
      args: { kind: 'lab', name: 'CBC', urgency: 'stat' },
    });
    expect(
      cleanAction({ tool: 'draft_order', args: { kind: 'lab', name: 'CBC', dose: 5 } }, 2)!.args,
    ).not.toHaveProperty('dose');
    expect(
      cleanAction({ tool: 'draft_order', args: { kind: 'drug', name: 'amoxicillin', dose: -1, frequency: 'tds' } }, 2)!
        .args,
    ).toEqual({ kind: 'drug', name: 'amoxicillin', frequency: 'tds' });
    expect(cleanAction({ tool: 'draft_order', args: { kind: 'imaging', name: 'CXR' } }, 2)).toBeNull();
    expect(cleanAction({ tool: 'draft_order', args: { kind: 'lab' } }, 2)).toBeNull();
    const r = parseAssistResponse({
      contractVersion: 2,
      source: 'llm',
      reply: 'ok',
      actions: [
        {
          id: 'a1',
          tool: 'draft_order',
          args: { kind: 'drug', name: 'amoxicillin', dose: 500, doseUnit: 'mg' },
          confirm: 'review',
        },
      ],
    });
    expect(r.actions[0]).toMatchObject({ confirm: 'review', summary: expect.any(String) });
  });
});

describe('executors: nothing is written before the human tap', () => {
  it('review_labs opens the results screen on "Flagged only" (GET screen, no request from the executor)', async () => {
    const d = deps();
    const a = cleanAction({ tool: 'review_labs', args: {} }, 2)!;
    expect(await executeAction(a, d)).toEqual({ kind: 'navigated', to: `/patient/${P}/results?flagged=1` });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('draft_clinical_note opens the note form prefilled; no POST (the Save note tap is the write)', async () => {
    const d = deps();
    const a = cleanAction({ tool: 'draft_clinical_note', args: { subjective: 'Cough', plan: 'Fluids' } }, 2)!;
    expect(await executeAction(a, d)).toEqual({ kind: 'navigated', to: `/patient/${P}/notes/new` });
    expect(d.navigate).toHaveBeenCalledWith(`/patient/${P}/notes/new`, {
      state: { assistantDraft: { clinicalNote: { subjective: 'Cough', plan: 'Fluids' } } },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('draft_order opens the order form with the words; no POST (the Sign order tap is the write), even at one_tap', async () => {
    const d = deps();
    const a = cleanAction(
      { tool: 'draft_order', args: { kind: 'lab', name: 'CBC', urgency: 'stat' }, confirm: 'one_tap' },
      2,
    )!;
    expect(a.confirm).toBe('one_tap');
    expect(await executeAction(a, d)).toEqual({ kind: 'navigated', to: `/patient/${P}/orders/new` });
    expect(d.navigate).toHaveBeenCalledWith(`/patient/${P}/orders/new`, {
      state: { assistantDraft: { order: { kind: 'lab', name: 'CBC', urgency: 'stat' } } },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('patient-scoped: refuses a different patient and needs an open patient', async () => {
    const d = deps();
    const other = cleanAction(
      { tool: 'draft_order', args: { kind: 'lab', name: 'CBC', patientUuid: '0a1b2c3d-9999-4222-8333-444455556666' } },
      2,
    )!;
    expect(await executeAction(other, d)).toMatchObject({ kind: 'message' });
    const none = { ...d, context: { screen: 'today' as const } };
    expect(await executeAction(cleanAction({ tool: 'review_labs', args: {} }, 2)!, none)).toMatchObject({
      kind: 'message',
    });
    expect(d.navigate).not.toHaveBeenCalled();
  });
});

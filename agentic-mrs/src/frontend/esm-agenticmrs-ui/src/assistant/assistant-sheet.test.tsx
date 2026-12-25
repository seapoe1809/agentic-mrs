/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { SWRConfig } from 'swr';
import AppShell from '../shell/app-shell.component';
import { uiStore } from './assistant-store';
import { onLabel } from './assistant-sheet.component';
import { AssistantDepsContext, type AssistantClient, type AssistantDeps, mockClient } from './client';
import type { AssistResponse } from './contract';
import { renderInApp } from '../test-utils/render';
import { setOnline, testConfig } from '../test-utils/fixtures';

// Synthetic only.
const P1 = '00000000-0000-4000-8000-000000000001';
const fetchMock = openmrsFetch as jest.Mock;

/** reply = raw gateway JSON (fixtures include v1 wire shapes, e.g. confirm 'tap', no contractVersion). */
function client(reply: { [K in keyof AssistResponse]?: unknown } | Error, status: Awaited<ReturnType<AssistantClient['status']>> | Error = { mode: 'local', features: { assistant: true } }) {
  return {
    kind: 'gateway' as const,
    status: jest.fn(async () => {
      if (status instanceof Error) {
        throw status;
      }
      return status;
    }),
    assist: jest.fn(async () => {
      if (reply instanceof Error) {
        throw reply;
      }
      return reply as AssistResponse;
    }),
  };
}

async function setup(deps: Partial<AssistantDeps>, route = '/today') {
  const ui = (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AssistantDepsContext.Provider value={deps}>
        <AppShell title="Screen" back={route.startsWith('/patient') ? { label: 'Back', to: '/patients' } : undefined}>
          x
        </AppShell>
      </AssistantDepsContext.Provider>
    </SWRConfig>
  );
  renderInApp(ui, route);
  act(() => uiStore.openAssistant());
  const dialog = await screen.findByRole('dialog', { name: 'Assistant' });
  // the sheet moves focus to itself 30 ms after opening (kit Sheet); type after that, like a person would
  await act(() => new Promise((r) => setTimeout(r, 60)));
  return dialog;
}

beforeEach(() => {
  uiStore.reset();
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin', person: { display: 'Nurse Sample' } } });
  (usePatient as jest.Mock).mockReturnValue({ patient: { name: [{ given: ['Asha'], family: 'Example' }] }, isLoading: false, error: null });
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ routes: {} }) })) as unknown as typeof fetch;
});

describe('Assistant sheet', () => {
  // TASK-0081: no mic without a recorder + gateway transcribe (jsdom has neither); the "coming soon" line is gone
  it('app context: chips, 16 px input, no mic and no "Voice coming soon" here', async () => {
    const dialog = await setup({ client: client({ source: 'llm', reply: '', actions: [] }), fallback: null });
    for (const c of ['Open patient Asha Example', "What's waiting?", 'Show my tasks']) {
      expect(within(dialog).getByRole('button', { name: c })).toBeInTheDocument();
    }
    expect(within(dialog).queryByRole('button', { name: /Voice input|Speak instead of typing/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/Voice coming soon/)).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText('Ask the assistant')).toBeInTheDocument();
    expect(await within(dialog).findByText(/AI on/)).toBeInTheDocument();
  });

  it('patient context: patient name as context and patient chips; "Add a note…" fills the input', async () => {
    const dialog = await setup({ client: client({ source: 'llm', reply: '', actions: [] }) }, `/patient/${P1}/summary`);
    expect(within(dialog).getByText('Asha Example')).toBeInTheDocument();
    // TASK-0038 #2: no numbers in any chip; "Record vitals" opens the form
    expect(within(dialog).getByRole('button', { name: 'Record vitals' })).toBeInTheDocument();
    expect(within(dialog).getAllByRole('button').filter((b) => b.className.includes('chip') && /\d/.test(b.textContent ?? ''))).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add a note…' }));
    expect(within(dialog).getByLabelText('Ask the assistant')).toHaveValue('Add a note: ');
  });

  it('sends {message, context}, shows thinking, then the reply with "AI-generated" and a tap card that navigates', async () => {
    let resolve!: (r: AssistResponse) => void;
    const c = client({ source: 'llm', reply: '', actions: [] });
    c.assist.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    const dialog = await setup({ client: c, searchPatients: jest.fn(async () => [{ uuid: P1, name: 'Asha Example' }]) });
    await userEvent.type(within(dialog).getByLabelText('Ask the assistant'), 'open patient asha{Enter}');
    expect(c.assist).toHaveBeenCalledWith({ message: 'open patient asha', context: { screen: 'today' } });
    expect(within(dialog).getByRole('status', { name: 'Thinking…' })).toBeInTheDocument();
    act(() =>
      resolve({ source: 'llm', reply: 'Opening.', actions: [{ tool: 'open_patient', args: { query: 'asha' }, summary: 'Open patient: asha', confirm: 'tap' }] } as unknown as AssistResponse), // v1 wire fixture
    );
    expect(await within(dialog).findByText('Opening.')).toBeInTheDocument();
    expect(within(dialog).getByText('AI-generated')).toBeInTheDocument();
    const card = within(dialog).getByRole('group', { name: 'Open patient: asha' });
    expect(card).toHaveAttribute('data-tier', 'tap');
    await userEvent.click(within(card).getByRole('button', { name: 'Open patient' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P1}/summary`));
    expect(screen.queryByRole('dialog', { name: 'Assistant' })).not.toBeInTheDocument();
  });

  it('open_patient with several matches shows a pick list; none shows a message', async () => {
    const search = jest
      .fn()
      .mockResolvedValueOnce([
        { uuid: P1, name: 'Asha Example', identifier: 'TEST-1' },
        { uuid: 'p2', name: 'Asha Examplar', identifier: 'TEST-2' },
      ])
      .mockResolvedValueOnce([]);
    const c = client({ source: 'rules', reply: 'Found.', actions: [{ tool: 'open_patient', args: { query: 'asha' }, summary: 'Open patient: asha', confirm: 'tap' }] });
    const dialog = await setup({ client: c, searchPatients: search });
    await userEvent.type(within(dialog).getByLabelText('Ask the assistant'), 'asha{Enter}');
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Open patient' }));
    expect(await within(dialog).findByRole('list', { name: 'Matching patients' })).toBeInTheDocument();
    expect(within(dialog).getByText('Rules')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Open patient' }));
    expect(await within(dialog).findByText(/No patient found for "asha"/)).toBeInTheDocument();
  });

  it('review card opens the prefilled vitals form, marked review tier, and nothing is POSTed', async () => {
    const c = client({
      source: 'llm',
      reply: 'Draft ready.',
      actions: [{ tool: 'record_vitals', args: { patientUuid: P1, values: { systolic: 120, diastolic: 80 } }, summary: 'Record vitals (review): BP 120/80', confirm: 'review' }],
    });
    const dialog = await setup({ client: c }, `/patient/${P1}/summary`);
    await userEvent.type(within(dialog).getByLabelText('Ask the assistant'), 'bp 120/80{Enter}');
    const card = await within(dialog).findByRole('group', { name: 'Record vitals (review): BP 120/80' });
    expect(card).toHaveAttribute('data-tier', 'review');
    expect(within(card).getByText('Draft · opens for review')).toBeInTheDocument();
    await userEvent.click(within(card).getByRole('button', { name: 'Review vitals' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P1}/vitals`));
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  });

  it('a patient card from another patient is not runnable', async () => {
    uiStore.addMessage({
      role: 'assistant',
      text: 'Draft.',
      source: 'llm',
      patientUuid: 'someone-else',
      actions: [{ tool: 'draft_note', args: { text: 'x' }, summary: 'Draft note (review): x', confirm: 'review' }] as unknown as AssistResponse['actions'], // v1 fixture
    });
    const dialog = await setup({ client: client({ source: 'llm', reply: '', actions: [] }) }, `/patient/${P1}/notes`);
    const card = within(dialog).getByRole('group', { name: 'Draft note (review): x' });
    expect(within(card).queryByRole('button')).not.toBeInTheDocument();
    expect(within(card).getByText('This was for another screen or patient.')).toBeInTheDocument();
  });

  it('gateway off: neutral alert, rules still answer (source "off")', async () => {
    const c = client({ source: 'off', reply: 'AI assistant is off. Here is what I found.', actions: [{ tool: 'show_tasks', args: {}, summary: 'Show my tasks', confirm: 'tap' }] }, { mode: 'off', features: { assistant: false } });
    const dialog = await setup({ client: c });
    expect(await within(dialog).findByText('AI is off.')).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Ask the assistant'), 'tasks{Enter}');
    expect(await within(dialog).findByText('AI off · Rules')).toBeInTheDocument();
    expect(within(dialog).queryByText('AI-generated')).not.toBeInTheDocument();
  });

  it('gateway error: alert, then the on-phone rules answer as a fallback', async () => {
    const dialog = await setup({ client: client(new Error('502'), new Error('502')), fallback: mockClient(0) });
    expect(await within(dialog).findByText("The assistant service isn't answering.")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Show my tasks' }));
    expect(await within(dialog).findByText('Rules on this phone')).toBeInTheDocument();
    expect(within(dialog).getByRole('group', { name: 'Show my tasks' })).toBeInTheDocument();
  });

  it('gateway error without fallback: says what to do next', async () => {
    const dialog = await setup({ client: client(new Error('502')), fallback: null });
    await userEvent.type(within(dialog).getByLabelText('Ask the assistant'), 'hello{Enter}');
    expect(await within(dialog).findByText("The assistant didn't answer. Try again, or use the menu and buttons.")).toBeInTheDocument();
  });

  it('offline: info alert and the input is disabled', async () => {
    setOnline(false);
    const dialog = await setup({ client: client({ source: 'llm', reply: '', actions: [] }) });
    expect(within(dialog).getByText('Offline. The assistant needs a connection. Other screens still work.')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Ask the assistant')).toBeDisabled();
    setOnline(true);
  });
});

describe('status label comes from /v1/status (never assumed local)', () => {
  const t = (_k: string, d: string) => d;
  it('local, Claude Code (cloud, dev), other cloud, unknown', () => {
    expect(onLabel({ mode: 'local', provider: 'local', model: 'gemma3:latest', features: { assistant: true } }, t)).toBe('AI on · runs in the clinic');
    expect(onLabel({ mode: 'cloud', provider: 'cloud', model: 'claude-code', features: { assistant: true } }, t)).toBe('AI on · Claude (cloud) · dev only');
    expect(onLabel({ mode: 'cloud', provider: 'cloud', model: 'other', features: { assistant: true } }, t)).toBe('AI on · cloud');
    expect(onLabel({ mode: 'hybrid', provider: null, model: null, features: { assistant: true } }, t)).toBe('AI on');
  });

  it('the sheet shows the Claude cloud label when the gateway reports it', async () => {
    const dialog = await setup({ client: client({ source: 'llm', reply: '', actions: [] }, { mode: 'cloud', provider: 'cloud', model: 'claude-code', features: { assistant: true } }) });
    expect(await within(dialog).findByText(/Claude \(cloud\) · dev only/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/runs in the clinic/)).not.toBeInTheDocument();
  });
});


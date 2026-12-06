/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { SettingsView, useEngineSettings } from './settings.component';
import { MoreView } from './more.component';
import { type EngineSettings, SettingsError, engineSettingsClient, mockEngineSettingsClient, parseEngineSettings } from '../assistant/settings-client';
import { failed, loading, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';

const fetchMock = openmrsFetch as jest.Mock;

const body = (over: Record<string, unknown> = {}) => ({
  engine: 'auto',
  default: 'auto',
  saved: false,
  updatedAt: null,
  canEdit: true,
  mode: 'cloud',
  assistantEnabled: true,
  order: ['claude-code', 'medgemma', 'rules'],
  choices: [
    { id: 'medgemma', available: true },
    { id: 'claude-code', available: true },
    { id: 'auto', available: true },
  ],
  engines: [
    { id: 'medgemma', provider: 'local', model: 'medgemma2:latest', local: true, devOnly: false, status: 'ready', latencyMs: 4 },
    { id: 'claude-code', provider: 'cloud', model: 'claude-code', local: false, devOnly: true, status: 'unreachable', lastCall: { ok: false, reason: 'timeout' } },
  ],
  ...over,
});

beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin', person: { display: 'Nurse Sample' } } });
});

describe('Settings: assistant engine', () => {
  const view = (s: EngineSettings | null, onChoose = jest.fn(async () => undefined)) => {
    renderInApp(<SettingsView settings={s ? ok(s) : loading()} onChoose={onChoose} onRefresh={jest.fn()} />, '/settings');
    return onChoose;
  };

  it('radio group with the three engines, current one checked, status badge per engine (icon + word)', async () => {
    const onChoose = view(parseEngineSettings(body()));
    const group = screen.getByRole('radiogroup', { name: 'Assistant engine' });
    expect(group).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.getByRole('radio', { name: 'Auto' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'MedGemma — on this computer' })).toHaveTextContent('Reachable');
    expect(screen.getByRole('radio', { name: 'MedGemma — on this computer' })).toHaveTextContent('medgemma2:latest');
    expect(screen.getByRole('radio', { name: 'Claude Code — dev only' })).toHaveTextContent('Not reachable');
    expect(screen.getByRole('radio', { name: 'Claude Code — dev only' })).toHaveTextContent('Last try was too slow');
    expect(screen.getByText(/Tried in this order: Claude Code → MedGemma → simple rules/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'MedGemma — on this computer' }));
    expect(onChoose).toHaveBeenCalledWith('medgemma');
  });

  it('read-only for non-admins: says so and never saves', async () => {
    const onChoose = view(parseEngineSettings(body({ canEdit: false })));
    expect(screen.getByText('Only a system administrator can change this.')).toBeInTheDocument();
    expect(screen.getByRole('radiogroup')).toHaveAttribute('aria-readonly', 'true');
    await userEvent.click(screen.getByRole('radio', { name: 'MedGemma — on this computer' }));
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('an engine off on this server cannot be picked', async () => {
    const s = body({ choices: [{ id: 'claude-code', available: false }], engines: [{ id: 'claude-code', status: 'disabled' }] });
    const onChoose = view(parseEngineSettings(s));
    expect(screen.getByRole('radio', { name: 'Claude Code — dev only' })).toHaveTextContent('Off on this server');
    await userEvent.click(screen.getByRole('radio', { name: 'Claude Code — dev only' }));
    expect(onChoose).not.toHaveBeenCalled();
  });

  it('loading skeleton; error with Try again', async () => {
    view(null);
    expect(screen.getByRole('status', { name: 'Loading assistant engines' })).toBeInTheDocument();
    const retry = jest.fn();
    renderInApp(<SettingsView settings={{ ...failed<EngineSettings>(), retry }} onChoose={jest.fn()} onRefresh={jest.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: /Try again/ }));
    expect(retry).toHaveBeenCalled();
  });

  it('hook: loads, saves and shows the server answer (mock gateway)', async () => {
    const client = mockEngineSettingsClient();
    const { result } = renderHook(() => useEngineSettings(client));
    await waitFor(() => expect(result.current.settings.data?.engine).toBe('auto'));
    await act(() => result.current.choose('medgemma'));
    expect(result.current.settings.data).toMatchObject({ engine: 'medgemma', saved: true, order: ['medgemma', 'rules'] });
    await expect(mockEngineSettingsClient({ canEdit: false }).set('medgemma')).rejects.toEqual(new SettingsError(403));
  });
});

describe('settings client', () => {
  it('validates the body: unknown engine throws, junk engines and statuses dropped', () => {
    expect(() => parseEngineSettings({ engine: 'gpt' })).toThrow();
    expect(() => parseEngineSettings(null)).toThrow();
    const s = parseEngineSettings(body({ engines: [{ id: 'auto' }, { id: 'medgemma', status: 'weird', model: 'x'.repeat(500) }, { id: 'other' }] }));
    expect(s.engines).toEqual([{ id: 'medgemma', model: null, local: false, devOnly: false, status: 'unknown' }]);
    expect(s.available).toEqual({ medgemma: true, 'claude-code': true, auto: true });
  });

  it('GET /settings (refresh=1 on demand) and PUT {engine}; HTTP errors keep their status', async () => {
    fetchMock.mockResolvedValue({ data: body() });
    const c = engineSettingsClient('/agenticmrs-ai/v1/');
    expect((await c.get()).engine).toBe('auto');
    expect(fetchMock.mock.calls[0][0]).toBe('/agenticmrs-ai/v1/settings');
    await c.get(true);
    expect(fetchMock.mock.calls[1][0]).toBe('/agenticmrs-ai/v1/settings?refresh=1');
    fetchMock.mockResolvedValueOnce({ data: body({ engine: 'medgemma' }) });
    expect((await c.set('medgemma')).engine).toBe('medgemma');
    expect(fetchMock.mock.calls[2][1]).toMatchObject({ method: 'PUT', body: { engine: 'medgemma' } });
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 403 } }));
    await expect(c.set('claude-code')).rejects.toEqual(new SettingsError(403));
  });
});

describe('More → Settings', () => {
  it('More has a Settings row that opens /settings', async () => {
    renderInApp(<MoreView userName="Nurse Sample" locations={ok([])} onPickLocation={jest.fn()} onSignOut={jest.fn()} />, '/more');
    await userEvent.click(screen.getByRole('button', { name: /Settings/ }));
    expect(screen.getByTestId('location')).toHaveTextContent('/settings');
  });
});

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ExtensionSlot } from '@openmrs/esm-framework';
import { FormFillView, type FormFillViewProps, type FormEngineSlotState, FormsView, type FormsViewProps } from './forms.component';
import { type FormRow, lastFilledByForm, mapForms, withLastFilled } from '../resources/forms.resource';
import { failed, loading, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';

const patient = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] };
const visit = { uuid: 'v1', type: 'Facility Visit', started: '2026-12-05T09:00:00.000+0000' };
const SCHEMA = [{ name: 'JSON schema', dataType: 'AmpathJsonSchema' }];

const rest = {
  results: [
    { uuid: 'f-soap', name: 'Structured SOAP note', published: true, retired: false, version: '1.1', encounterType: { name: 'Consultation' }, resources: SCHEMA },
    { uuid: 'f-draft', name: 'Draft form', published: false, retired: false, encounterType: { name: 'Consultation' }, resources: SCHEMA },
    { uuid: 'f-old', name: 'Old form', published: true, retired: true, encounterType: { name: 'Consultation' }, resources: SCHEMA },
    { uuid: 'f-comp', name: 'Vitals component', published: true, retired: false, encounterType: { name: 'Vitals' }, resources: SCHEMA },
    { uuid: 'f-html', name: 'HTML intake', published: true, retired: false, encounterType: { name: 'Consultation' }, resources: [{ name: 'uiResource', dataType: 'org.openmrs.customdatatype.datatype.FreeTextDatatype' }] },
    { uuid: 'f-hiv', name: 'HIV care', published: true, retired: false, encounterType: { name: 'HIV', editPrivilege: { display: 'Edit HIV Encounters' } }, resources: SCHEMA },
    { uuid: 'f-covid', name: 'Covid 19', published: true, retired: false, encounterType: { name: 'Consultation' }, resources: SCHEMA },
  ],
};

describe('forms resource (TASK-0026 P6)', () => {
  it('desktop rules: published, not retired, not a component; O3 JSON schema only; encounter-type edit privilege; A→Z', () => {
    const nurse = { privileges: [{ display: 'Get Patients' }], roles: [{ display: 'Nurse' }] };
    expect(mapForms(rest, nurse).map((f) => f.uuid)).toEqual(['f-covid', 'f-soap']);
    const hivNurse = { privileges: [{ display: 'Edit HIV Encounters' }], roles: [] };
    expect(mapForms(rest, hivNurse).map((f) => f.name)).toEqual(['Covid 19', 'HIV care', 'Structured SOAP note']);
    const dev = { privileges: [], roles: [{ display: 'System Developer' }] };
    expect(mapForms(rest, dev)).toHaveLength(3);
    expect(mapForms(rest, dev)[2]).toEqual({ uuid: 'f-soap', name: 'Structured SOAP note', version: '1.1', encounterType: 'Consultation' });
    expect(mapForms(undefined, dev)).toEqual([]);
  });

  it('last filled = newest non-voided encounter per form', () => {
    const last = lastFilledByForm({
      results: [
        { uuid: 'e1', encounterDatetime: '2026-11-01T10:00:00.000+0000', form: { uuid: 'f-soap' } },
        { uuid: 'e2', encounterDatetime: '2026-12-01T10:00:00.000+0000', form: { uuid: 'f-soap' } },
        { uuid: 'e3', encounterDatetime: '2026-12-04T10:00:00.000+0000', form: { uuid: 'f-soap' }, voided: true },
        { uuid: 'e4', encounterDatetime: '2026-12-02T10:00:00.000+0000', form: null },
      ],
    });
    expect(last).toEqual({ 'f-soap': '2026-12-01T10:00:00.000+0000' });
    const rows: Array<FormRow> = [{ uuid: 'f-soap', name: 'SOAP' }, { uuid: 'f-x', name: 'X' }];
    expect(withLastFilled(rows, last)).toEqual([{ uuid: 'f-soap', name: 'SOAP', lastFilled: '2026-12-01T10:00:00.000+0000' }, { uuid: 'f-x', name: 'X' }]);
  });
});

const forms: Array<FormRow> = [
  { uuid: 'f-covid', name: 'Covid 19', encounterType: 'Consultation' },
  { uuid: 'f-soap', name: 'Structured SOAP note', encounterType: 'Consultation', lastFilled: '2026-12-01T10:00:00.000+0000' },
];

function setupList(over: Partial<FormsViewProps> = {}) {
  const props: FormsViewProps = {
    patientUuid: 'p1',
    patient,
    activeVisit: visit,
    forms: ok(forms),
    online: true,
    canFill: true,
    onOpen: jest.fn(),
    ...over,
  };
  return { props, ...renderInApp(<FormsView {...props} />, '/patient/p1/forms') };
}

describe('Clinical forms list (TASK-0026 P6)', () => {
  it('lists the forms with last filled; one tap opens a form', async () => {
    const { props } = setupList();
    expect(screen.getByRole('heading', { level: 1, name: 'Clinical forms' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fill Covid 19. Not filled yet' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Fill Structured SOAP note\. Last filled/ }));
    expect(props.onOpen).toHaveBeenCalledWith(forms[1]);
    expect(screen.queryByText('No active visit')).not.toBeInTheDocument();
  });

  it('loading, empty, error + retry, no visit, persona 0 (read only)', async () => {
    const a = setupList({ forms: loading() });
    expect(screen.getByLabelText('Loading forms')).toBeInTheDocument();
    a.unmount();
    const b = setupList({ forms: ok([]) });
    expect(screen.getByText(/No clinical forms are set up for you/)).toBeInTheDocument();
    b.unmount();
    const retry = jest.fn();
    const c = setupList({ forms: { ...failed(), retry } });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
    c.unmount();
    const d = setupList({ activeVisit: null });
    expect(screen.getByText('No active visit')).toBeInTheDocument();
    expect(screen.getByText('Forms are saved to the current visit. Start a visit, then fill the form.')).toBeInTheDocument();
    d.unmount();
    setupList({ canFill: false, activeVisit: null });
    expect(screen.queryByRole('button', { name: /^Fill / })).not.toBeInTheDocument();
    expect(screen.getByText('Covid 19')).toBeInTheDocument();
    expect(screen.getByText(/can't fill forms on the phone/)).toBeInTheDocument();
    expect(screen.queryByText('No active visit')).not.toBeInTheDocument();
  });
});

const slot = ExtensionSlot as unknown as jest.Mock;
const lastState = () => slot.mock.calls[slot.mock.calls.length - 1][0].state as FormEngineSlotState;

function setupFill(over: Partial<FormFillViewProps> = {}) {
  const props: FormFillViewProps = {
    patientUuid: 'p1',
    patient,
    formUuid: 'f-soap',
    formName: 'Structured SOAP note',
    activeVisit: visit,
    online: true,
    canFill: true,
    onSaved: jest.fn(),
    onLeave: jest.fn(),
    ...over,
  };
  const r = renderInApp(<FormFillView {...props} />, '/patient/p1/forms/f-soap');
  const rerender = (ui: React.ReactElement) => r.rerender(<MemoryRouter initialEntries={['/patient/p1/forms/f-soap']}>{ui}</MemoryRouter>);
  return { props, ...r, rerender };
}

describe('Fill a clinical form: the server form engine hosted on the phone (TASK-0026 P6)', () => {
  beforeEach(() => slot.mockClear());

  it('mounts the form engine extension with the form, patient and active visit; the phone banner replaces the engine one', () => {
    setupFill();
    expect(screen.getByRole('heading', { level: 1, name: 'Structured SOAP note' })).toBeInTheDocument();
    expect(slot).toHaveBeenCalled();
    expect(slot.mock.calls[0][0].name).toBe('form-widget-slot');
    expect(lastState()).toMatchObject({
      formUuid: 'f-soap',
      patientUuid: 'p1',
      visitUuid: 'v1',
      visit: { uuid: 'v1', startDatetime: visit.started },
      encounterUuid: '',
      hidePatientBanner: true,
      additionalProps: { mode: 'enter' },
    });
  });

  it('saved by the engine: toast callback with the form name, back to the list; the phone itself writes nothing', () => {
    const { props } = setupFill();
    act(() => {
      lastState().closeWorkspaceWithSavedChanges();
      lastState().handlePostResponse({ uuid: 'enc-1' });
    });
    expect(props.onLeave).toHaveBeenCalledTimes(1);
    expect(props.onSaved).toHaveBeenCalledWith('Structured SOAP note');
  });

  it('Cancel / Back with answers asks first; Keep editing stays; Discard leaves. Unchanged form leaves at once', async () => {
    const { props } = setupFill();
    act(() => lastState().closeWorkspace());
    expect(props.onLeave).toHaveBeenCalledTimes(1);
    act(() => lastState().setHasUnsavedChanges(true));
    act(() => lastState().closeWorkspace());
    let ask = screen.getByRole('dialog', { name: 'Discard this form?' });
    expect(within(ask).getByText('Your answers in Structured SOAP note are not saved.')).toBeInTheDocument();
    await userEvent.click(within(ask).getByRole('button', { name: 'Keep editing' }));
    expect(props.onLeave).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Back to forms' }));
    ask = screen.getByRole('dialog', { name: 'Discard this form?' });
    await userEvent.click(within(ask).getByRole('button', { name: 'Discard' }));
    expect(props.onLeave).toHaveBeenCalledTimes(2);
    // the engine's own "discard" close does not ask twice
    act(() => lastState().setHasUnsavedChanges(true));
    act(() => lastState().closeWorkspace({ discardUnsavedChanges: true }));
    expect(props.onLeave).toHaveBeenCalledTimes(3);
  });

  it('keeps one slot state while re-rendering (the engine is not reset mid-entry)', () => {
    const { props, rerender } = setupFill();
    const first = lastState();
    rerender(<FormFillView {...props} onSaved={jest.fn()} />);
    expect(lastState()).toBe(first);
  });

  it('offline before opening: says so and does not mount the engine; going offline later keeps the answers', () => {
    const { props, rerender } = setupFill({ online: false });
    expect(screen.getByText('Offline. Connect to open the form. Forms are filled and saved online.')).toBeInTheDocument();
    expect(slot).not.toHaveBeenCalled();
    rerender(<FormFillView {...props} online />);
    expect(slot).toHaveBeenCalled();
    rerender(<FormFillView {...props} online={false} />);
    expect(screen.getByTestId('form-engine-host')).toBeInTheDocument();
    expect(screen.getByText('Offline. Your answers stay here. Saving needs a connection.')).toBeInTheDocument(); // BUG-0059 wording
  });

  it('no visit → Start visit; visit loading / failed; persona 0; no engine in any of these', async () => {
    const a = setupFill({ activeVisit: null });
    expect(screen.getByText('No active visit')).toBeInTheDocument();
    a.unmount();
    const b = setupFill({ activeVisit: undefined });
    expect(screen.getByLabelText('Loading the visit')).toBeInTheDocument();
    b.unmount();
    const retry = jest.fn();
    const c = setupFill({ activeVisit: undefined, visitRetry: retry });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
    c.unmount();
    setupFill({ canFill: false });
    expect(screen.getByText(/Your account can't fill forms on the phone/)).toBeInTheDocument();
    expect(slot).not.toHaveBeenCalled();
  });
});

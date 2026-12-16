/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0101 (jsdom part; the real single-spa part is bug-0100-0101-single-spa.test.tsx): Escape inside a sheet that was
// opened from inside another sheet closes only the inner one; a sheet nested in another that opens in the same commit
// still ranks above it for system Back; the ward's patient sheet reopens without the old discharge summary on top.
// VERIFY12 (b): a cold chart link sends its Patient read early and the framework's usePatient takes it over (one call).
// Synthetic data only.
import React, { useState } from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import useSWR, { SWRConfig } from 'swr';
import { getSessionStore, openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { Sheet } from './kit/overlays.component';
import { closeTopOverlay, resetBackClosersForTests } from './hooks/useLeaveGuard';
import { WardView, type WardViewProps } from './screens/ward.component';
import { mapAdmissions, mapBeds, mapDispositionAnswers, mapEmrConfig, mapWards } from './resources/ward.resource';
import { chartPatientOf, preloadChartPatient } from './resources/patient-preload';
import { ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';
import { testConfig } from './test-utils/fixtures';

const fetchMock = openmrsFetch as jest.Mock;
type Store = { getState: () => unknown; setState: (s: unknown) => void };
const sessionStore = () => (getSessionStore as unknown as () => Store)();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation((url: string) => {
    if (url.includes('/visit/v1?')) {
      return Promise.resolve({ data: { uuid: 'v1', startDatetime: '2026-12-07T18:30:00.000+0000', encounters: [] } });
    }
    return Promise.resolve({ data: { results: [] } });
  });
  resetBackClosersForTests();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, currentProvider: { uuid: 'prov' }, sessionLocation: { uuid: 'loc' }, user: { display: 'admin' } });
  (useConfig as jest.Mock).mockReturnValue({
    ...testConfig(),
    orders: { careSettingUuid: 'cs', drugOrderTypeUuid: 'drug' },
    visitNote: { encounterTypeUuid: 'vn', noteConceptUuid: 'note', encounterRoleUuid: 'role', formUuid: '', listLimit: 20 },
  });
});

function Nested({ together = false }: { together?: boolean }) {
  const [outer, setOuter] = useState(false);
  const [inner, setInner] = useState(false);
  return (
    <>
      <button type="button" onClick={() => (setOuter(true), together && setInner(true))}>
        Open
      </button>
      <Sheet open={outer} onClose={() => setOuter(false)} title="Outer">
        <button type="button" onClick={() => setInner(true)}>
          Open inner
        </button>
        <Sheet open={inner} onClose={() => setInner(false)} title="Inner">
          <input aria-label="Text" />
        </Sheet>
      </Sheet>
    </>
  );
}

describe('BUG-0101: nested sheets (kit)', () => {
  it('Escape inside the inner sheet closes only the inner sheet; Escape in the outer one closes it', async () => {
    render(<Nested />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await userEvent.click(screen.getByRole('button', { name: 'Open inner' }));
    fireEvent.keyDown(screen.getByLabelText('Text'), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Inner' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Outer' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Open inner' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Outer' })).not.toBeInTheDocument();
  });

  it('opened in the same commit, the inner sheet is still the top one for system Back (closes first)', async () => {
    render(<Nested together />);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(screen.getByRole('dialog', { name: 'Inner' })).toBeInTheDocument();
    act(() => {
      closeTopOverlay();
    });
    expect(screen.queryByRole('dialog', { name: 'Inner' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Outer' })).toBeInTheDocument();
    act(() => {
      closeTopOverlay();
    });
    expect(screen.queryByRole('dialog', { name: 'Outer' })).not.toBeInTheDocument();
  });
});

const wards = mapWards({ results: [{ ward: { uuid: 'w1', display: 'Ward 1' }, totalBeds: 0, occupiedBeds: 1 }] });
const inpatients = mapAdmissions({
  results: [
    {
      visit: { uuid: 'v1' },
      patient: { uuid: 'p1', display: 'TEST-1 - Asha Example' },
      currentInpatientLocation: { uuid: 'w1', display: 'Ward 1' },
      encounterAssigningToCurrentInpatientLocation: { encounterDatetime: '2026-12-07T18:30:00.000+0000' },
    },
  ],
});

const adtConfig = {
  ...mapEmrConfig({
    admissionEncounterType: { uuid: 'adm' },
    transferWithinHospitalEncounterType: { uuid: 'xfer' },
    exitFromInpatientEncounterType: { uuid: 'dis' },
    transferRequestEncounterType: { uuid: 'treq' },
    clinicianEncounterRole: { uuid: 'role' },
    dispositions: [
      { type: 'ADMIT', conceptCode: 'CIEL:168619' },
      { type: 'TRANSFER', conceptCode: 'CIEL:167731' },
    ],
    dispositionDescriptor: {
      dispositionSetConcept: { uuid: 'set' },
      dispositionConcept: { uuid: 'disp' },
      internalTransferLocationConcept: { uuid: 'loc' },
      admissionLocationConcept: { uuid: 'admloc' },
    },
  }),
  dispositionUuids: mapDispositionAnswers({ answers: [{ uuid: 'ans-admit', mappings: [{ display: 'CIEL: 168619' }] }] }),
};

function ward(over: Partial<WardViewProps> = {}) {
  const props: WardViewProps = {
    ward: wards[0],
    wards: ok(wards),
    inpatients: ok(inpatients),
    requests: ok([]),
    beds: ok(mapBeds({ bedLayouts: [] })),
    showBeds: false,
    config: ok(adtConfig),
    online: true,
    can: { admit: true, transfer: true, discharge: true, finishVisit: true },
    onAdmit: jest.fn(() => Promise.resolve()),
    onTransfer: jest.fn(() => Promise.resolve()),
    onDischarge: jest.fn(() => Promise.resolve()),
    roundFacts: () => ({ loading: false, allergyStatus: 'none', allergies: [], critical: [], problems: [] }) as never,
    dischargeChecks: () => ({ summarySavedAt: null, pending: 0, critical: 0, medsReviewedToday: true }),
    now: new Date('2026-12-10T12:00:00Z'),
    ...over,
  };
  return renderInApp(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <WardView {...props} />
    </SWRConfig>,
    '/ward/w1',
  );
}

async function wardSummaryWithCourse() {
  await userEvent.click(screen.getByRole('button', { name: /Open Asha Example/ }));
  const sheet = screen.getByRole('dialog', { name: 'Asha Example' });
  await userEvent.click(within(sheet).getByRole('button', { name: 'Discharge' }));
  await userEvent.click(within(sheet).getByTestId('discharge-summary-open'));
  const course = await screen.findByRole('textbox', { name: /Course in hospital/ });
  await userEvent.type(course, 'Stable.');
  return course;
}

describe('BUG-0101: ward -> Discharge -> Discharge summary', () => {
  it('Escape with a typed course asks; the ward patient sheet and the text stay', async () => {
    ward();
    const course = await wardSummaryWithCourse();
    fireEvent.keyDown(course, { key: 'Escape' });
    const ask = await screen.findByRole('dialog', { name: 'Discard the hospital course?' });
    expect(screen.getByRole('dialog', { name: 'Asha Example' })).toBeInTheDocument();
    // Escape on the prompt = Keep editing; it does not reach the ward sheet either
    fireEvent.keyDown(within(ask).getByRole('button', { name: 'Keep editing' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard the hospital course?' })).not.toBeInTheDocument());
    expect(screen.getByRole('dialog', { name: 'Asha Example' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: /Course in hospital/ })).toHaveValue('Stable.');
  });

  it('system Back (top overlay) with a typed course asks first, not the ward sheet', async () => {
    ward();
    await wardSummaryWithCourse();
    act(() => {
      closeTopOverlay();
    });
    expect(await screen.findByRole('dialog', { name: 'Discard the hospital course?' })).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Asha Example' })).toBeInTheDocument();
  });

  it('the patient sheet closed while the summary was up reopens without the summary on top', async () => {
    ward();
    await userEvent.click(screen.getByRole('button', { name: /Open Asha Example/ }));
    const sheet = screen.getByRole('dialog', { name: 'Asha Example' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Discharge' }));
    await userEvent.click(within(sheet).getByTestId('discharge-summary-open'));
    expect(await screen.findByRole('dialog', { name: 'Discharge summary' })).toBeInTheDocument();
    // nothing typed: the ward sheet's own close (e.g. its X) takes both away
    fireEvent.click(within(sheet).getAllByRole('button', { name: 'Close' })[0]);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Asha Example' })).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: /Open Asha Example/ }));
    expect(screen.getByRole('dialog', { name: 'Asha Example' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Discharge summary' })).not.toBeInTheDocument();
  });
});

describe('VERIFY12 (b): the Patient read of a cold chart link starts with the app code', () => {
  const U = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const signedIn = () => sessionStore().setState({ loaded: true, session: { authenticated: true } });

  it('chart paths only', () => {
    expect(chartPatientOf('/openmrs/spa/agenticmrs/patient/abc/summary')).toBe('abc');
    expect(chartPatientOf('/openmrs/spa/agenticmrs/patient/abc/notes/new')).toBe('abc');
    expect(chartPatientOf('/openmrs/spa/agenticmrs/patients')).toBeNull();
    expect(preloadChartPatient('/openmrs/spa/agenticmrs/today')).toBeNull();
  });

  it('signed in: one FHIR Patient read (high priority), and the usePatient key takes it over instead of asking again', async () => {
    signedIn();
    fetchMock.mockResolvedValue({ data: { resourceType: 'Patient', id: U(1), name: [{ given: ['Asha'], family: 'Example' }] } });
    expect(preloadChartPatient(`/openmrs/spa/agenticmrs/patient/${U(1)}/summary`)).not.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`/ws/fhir2/R4/Patient/${U(1)}`);
    expect(fetchMock.mock.calls[0][1]).toEqual(expect.objectContaining({ priority: 'high' }));
    // the framework's usePatient: useSWR(['patient', uuid], () => fetchCurrentPatient(uuid, {}))
    const own = jest.fn(() => Promise.resolve(null));
    const { result } = renderHook(() => useSWR(['patient', U(1)], own));
    await waitFor(() => expect(result.current.data).toEqual(expect.objectContaining({ id: U(1) })));
    expect(own).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('session not known yet: waits; signed out: nothing is sent; cancelled (the shell mounts first): nothing is sent', () => {
    sessionStore().setState({ loaded: false, session: null });
    const cancel = preloadChartPatient(`/openmrs/spa/agenticmrs/patient/${U(2)}/summary`);
    expect(fetchMock).not.toHaveBeenCalled();
    sessionStore().setState({ loaded: true, session: { authenticated: false } });
    expect(fetchMock).not.toHaveBeenCalled();
    cancel?.();
    sessionStore().setState({ loaded: false, session: null });
    const cancel2 = preloadChartPatient(`/openmrs/spa/agenticmrs/patient/${U(3)}/summary`);
    cancel2?.();
    signedIn();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('session arrives signed in after the call: sent then', () => {
    sessionStore().setState({ loaded: false, session: null });
    preloadChartPatient(`/openmrs/spa/agenticmrs/patient/${U(4)}/summary`);
    expect(fetchMock).not.toHaveBeenCalled();
    signedIn();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    signedIn();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

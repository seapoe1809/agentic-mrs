/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0057 (humanizer handoff): reads refused for the user's role show "Not available for your role." (no Try again,
// no "didn't load"); a real load failure keeps its error; "Recorded by" names skip GET /user without Get Users.
import React from 'react';
import { render, renderHook, screen, waitFor } from '@testing-library/react';
import { openmrsFetch } from '@openmrs/esm-framework';
import MedicationsSection from './patient-summary/medications-section.component';
import VitalsSection from './patient-summary/vitals-section.component';
import ConditionsSection from './patient-summary/conditions-section.component';
import SafetyStrip from './patient-summary/safety-strip.component';
import { PATIENT_UUID, tracked } from './test-utils/fixtures';
import { useUserPersonNames, resetUserNameCache } from './resources/user-names.resource';
import { useSession } from './utils/server-text';
import type { ConditionSummary, MedicationSummary, VitalsSummary } from './resources/patient-summary.resource';

jest.mock('./utils/server-text', () => ({ ...jest.requireActual('./utils/server-text'), useSession: jest.fn() }));

const chart = '${openmrsSpaBase}patient/${patientUuid}/chart';
const rest403 = { response: { status: 403 } } as never;
const fhirPrivilege = { response: { status: 500 }, responseBody: { issue: [{ diagnostics: 'Privileges required: Get Observations' }] } } as never;
const NOT_FOR_ROLE = 'Not available for your role.';

describe('TASK-0057 summary sections refused for the role', () => {
  it('medicines, vitals, problems: one line, no Try again; a real failure keeps "didn\'t load"', () => {
    const { unmount } = render(<MedicationsSection result={tracked<MedicationSummary>({ error: fhirPrivilege })} patientUuid={PATIENT_UUID} chartBasePath={chart} />);
    expect(screen.getByText(NOT_FOR_ROLE)).toBeInTheDocument();
    expect(screen.queryByText("Medicines didn't load. Try again.")).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: /Active medicines/ })).toBeInTheDocument();
    unmount();
    const v = render(<VitalsSection result={tracked<VitalsSummary>({ error: rest403 })} criticalCodes={['HH', 'LL']} staleHours={24} unitLabels={{}} />);
    expect(screen.getByText(NOT_FOR_ROLE)).toBeInTheDocument();
    v.unmount();
    const c = render(<ConditionsSection result={tracked<ConditionSummary>({ error: rest403 })} patientUuid={PATIENT_UUID} chartBasePath={chart} />);
    expect(screen.getByText(NOT_FOR_ROLE)).toBeInTheDocument();
    c.unmount();
    // 401 is an ended sign-in, not a role limit: the normal error with Try again
    render(<MedicationsSection result={tracked<MedicationSummary>({ error: { response: { status: 401 } } as never })} patientUuid={PATIENT_UUID} chartBasePath={chart} />);
    expect(screen.getByText("Medicines didn't load. Try again.")).toBeInTheDocument();
    expect(screen.queryByText(NOT_FOR_ROLE)).not.toBeInTheDocument();
  });

  it('safety strip: all refused = plain role line (no blocking error); refused + real failure = blocking error', () => {
    const base = { patientUuid: PATIENT_UUID, chartBasePath: chart, criticalCodes: ['HH', 'LL'] };
    const { unmount } = render(
      <SafetyStrip {...base} allergies={tracked({ error: fhirPrivilege })} criticalResults={tracked({ error: fhirPrivilege })} flags={tracked({ error: rest403 })} />,
    );
    expect(screen.getByText('Allergies and alerts are not available for your role. Ask a clinician if you need them.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Safety alerts' })).toBeInTheDocument();
    unmount();
    render(<SafetyStrip {...base} allergies={tracked({ error: fhirPrivilege })} criticalResults={tracked({ error: new Error('x') })} flags={tracked({ data: [] })} />);
    expect(screen.getByText("Allergies and alerts didn't load. Don't rely on this screen until they do. Try again.")).toBeInTheDocument();
  });
});

describe('TASK-0057 "Recorded by" names (SEC-1220)', () => {
  beforeEach(() => {
    resetUserNameCache();
    (openmrsFetch as jest.Mock).mockReset();
  });

  it('no Get Users in the session: no GET /user, no names (callers show the login name)', () => {
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { privileges: [{ display: 'Get Patients' }], roles: [] } });
    const { result } = renderHook(() => useUserPersonNames(['u-1', 'u-2']));
    expect(result.current).toEqual({});
    expect(openmrsFetch).not.toHaveBeenCalled();
  });

  it('with Get Users (admin): looks the names up as before', async () => {
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { privileges: [{ display: 'Get Users' }], roles: [] } });
    (openmrsFetch as jest.Mock).mockResolvedValue({ data: { person: { display: 'Test Labtech Persona' } } });
    const { result } = renderHook(() => useUserPersonNames(['u-1']));
    await waitFor(() => expect(result.current).toEqual({ 'u-1': 'Test Labtech Persona' }));
    expect((openmrsFetch as jest.Mock).mock.calls[0][0]).toContain('/user/u-1');
  });
});

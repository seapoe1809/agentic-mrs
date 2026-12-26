/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * VERIFY14 S4 copy (docs/design/copy-guide.md §3.1 / §3.5): Add diagnoses and Stop medicine said their plain success
 * text ("Diagnosis saved." / "Medicine stopped.") after a Try again whose first try had already reached the server.
 * Like every other TASK-0052 save they now say "Saved. It reached the server the first time." then. Synthetic data only.
 */
import React from 'react';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { resetCurrencyForTests } from './resources/list-currency';
import { renderInApp } from './test-utils/render';
import { testConfig } from './test-utils/fixtures';
import { showToast } from './kit/overlays.component';
import { conditionsOutcome } from './resources/conditions.resource';
import { discontinueOrderOnce } from './resources/orders.resource';
import { splitMedicines } from './resources/medicines-history.resource';
import MedicinesScreen from './chart/medicines.component';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));
jest.mock('./resources/revalidate', () => ({ ...jest.requireActual('./resources/revalidate'), useRevalidatePatient: () => async () => undefined }));
jest.mock('./resources/orders.resource', () => ({ ...jest.requireActual('./resources/orders.resource'), discontinueOrderOnce: jest.fn() }));
jest.mock('./chart/order-blocker', () => ({ useOrderBlocker: () => undefined }));
jest.mock('./resources/patient-summary.resource', () => ({
  ...jest.requireActual('./resources/patient-summary.resource'),
  useActiveVisit: () => ({ data: { uuid: 'v-1' }, isLoading: false }),
}));
const mockRows = { current: [] as ReturnType<typeof splitMedicines> };
jest.mock('./resources/medicines-history.resource', () => ({
  ...jest.requireActual('./resources/medicines-history.resource'),
  useMedicineHistory: () => jest.requireActual('./design-gallery/fixtures').ok(mockRows.current),
}));

const P = '00000000-0000-4000-8000-0000000000d1';
const toast = showToast as jest.Mock;
const stop = discontinueOrderOnce as jest.Mock;

describe('conditionsOutcome', () => {
  const row = (outcome?: 'saved' | 'already-saved') => ({ input: { concept: 'c' } as never, uuid: 'u', ...(outcome ? { outcome } : {}) });
  it('already-saved only when every saved row was found from an earlier try', () => {
    expect(conditionsOutcome({ saved: [row('already-saved')] })).toBe('already-saved');
    expect(conditionsOutcome({ saved: [row('already-saved'), row('already-saved')] })).toBe('already-saved');
    expect(conditionsOutcome({ saved: [row('already-saved'), row('saved')] })).toBe('saved');
    expect(conditionsOutcome({ saved: [row()] })).toBe('saved');
    expect(conditionsOutcome({ saved: [] })).toBe('saved');
  });
});

describe('Medicines screen Stop: the toast follows the save outcome', () => {
  beforeEach(() => {
    toast.mockClear();
    resetCurrencyForTests();
    stop.mockReset();
    (openmrsFetch as jest.Mock).mockReset();
    // TASK-0074: the MAR due list answers 404 here, as on a server without episodes 1.7.0 (no Due segment)
    (openmrsFetch as jest.Mock).mockImplementation((url: string) =>
      url.includes('/agenticmrs/mar') ? Promise.reject({ response: { status: 404 } }) : Promise.resolve({ data: { results: [] } }),
    );
    (useConfig as jest.Mock).mockReturnValue(testConfig());
    (useSession as jest.Mock).mockReturnValue({
      authenticated: true,
      user: { display: 'admin', roles: [] },
      sessionLocation: { uuid: 'loc-1' },
      currentProvider: { uuid: 'prov-1' },
    });
    (usePatient as jest.Mock).mockReturnValue({ patient: { id: P, name: [{ given: ['Test'], family: 'Copy' }], gender: 'female', birthDate: '1990-01-01' }, isLoading: false });
    jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
    mockRows.current = splitMedicines([
      {
        uuid: 'o-met',
        type: 'drugorder',
        action: 'NEW',
        concept: { uuid: 'c-met', display: 'Metformin' },
        drug: { uuid: 'dr-met', display: 'Metformin 500 mg' },
        dose: 500,
        doseUnits: { uuid: 'u-mg', display: 'Milligram' },
        route: { uuid: 'r-oral', display: 'Oral' },
        frequency: { uuid: 'f-bd', display: 'Twice daily' },
        urgency: 'ROUTINE',
        dateActivated: '2026-12-01T08:00:00.000+0000',
        dateStopped: null,
        autoExpireDate: null,
      } as never,
    ]);
  });

  async function stopMetformin() {
    renderInApp(<MedicinesScreen patientUuid={P} />, `/patient/${P}/medicines`);
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Metformin 500 mg' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop Metformin 500 mg' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Stop medicine' }));
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
  }

  it('first try: "Medicine stopped."', async () => {
    stop.mockResolvedValue({ outcome: 'saved' });
    await stopMetformin();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Medicine stopped.'));
  });

  it('a Try again that finds the first stop: "Saved. It reached the server the first time."', async () => {
    stop.mockResolvedValue({ outcome: 'already-saved' });
    await stopMetformin();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved. It reached the server the first time.'));
    expect(toast).not.toHaveBeenCalledWith('Medicine stopped.');
  });
});

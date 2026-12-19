/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { RecordsView } from './chart/records.component';
import { AttachmentList } from './notes-ai/attachments.component';
import { failed } from './design-gallery/fixtures';
import type { AttachmentItem } from './resources/attachments.resource';
import type { TrackedResult } from './resources/use-tracked-swr';

// TASK-0064 v5: a role that may open Records but not read clinical obs gets the list read (GET /attachment: View
// Attachments + Get Observations + Get Encounters) refused. Since v6 the front desk holds Get Observations (BUG-0228), so
// its list loads (shell/button-privileges.test.ts); this keeps the "Not available for your role." handling for any role
// without it. Synthetic data only.

const fetchMock = openmrsFetch as jest.Mock;
const P1 = 'patient-uuid-1';
const privilegeError = (status: number): TrackedResult<Array<AttachmentItem>> => ({
  data: undefined,
  error: Object.assign(new Error('fixture error'), {
    response: { status },
    responseBody: { error: { message: 'Privileges required: Get Observations' } },
  }),
  isLoading: false,
  savedAt: undefined,
  retry: () => undefined,
});

beforeEach(() => fetchMock.mockReset());

describe('TASK-0064 Records for a role without the list read: list not readable, upload still works', () => {
  it('a refused list read says "Not available for your role." (no error, no Try again, no "tap a record" hint)', () => {
    renderInApp(
      <RecordsView patientUuid={P1} records={privilegeError(403)} online can={{ add: true, delete: false }} onDelete={jest.fn()} onUploaded={jest.fn()} />,
    );
    expect(screen.getByText('Not available for your role.')).toBeInTheDocument();
    expect(screen.queryByText("Records didn't load. Try again.")).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.queryByText('Newest first. Tap a record to open it here.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add record' })).toBeEnabled();
  });

  it('a privilege error wrapped in a 500 is also "Not available"; any other failure keeps the error with Try again', () => {
    const { unmount } = renderInApp(<AttachmentList result={privilegeError(500)} />);
    expect(screen.getByText('Not available for your role.')).toBeInTheDocument();
    unmount();
    renderInApp(<AttachmentList result={failed(500)} />);
    expect(screen.getByText("Records didn't load. Try again.")).toBeInTheDocument();
    expect(screen.queryByText('Not available for your role.')).not.toBeInTheDocument();
  });

  it('Add record -> pick a PDF -> Upload posts /attachment and confirms with a toast', async () => {
    fetchMock.mockResolvedValue({ data: { uuid: 'att-1' } });
    const onUploaded = jest.fn().mockResolvedValue(undefined);
    renderInApp(
      <RecordsView patientUuid={P1} records={privilegeError(403)} online can={{ add: true, delete: false }} onDelete={jest.fn()} onUploaded={onUploaded} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Add record' }));
    await userEvent.upload(screen.getByTestId('attach-file'), new File(['%PDF'], 'id-card.pdf', { type: 'application/pdf' }));
    await waitFor(() => expect(screen.getByText(/id-card\.pdf/)).toBeInTheDocument());
    await userEvent.type(screen.getByLabelText('Description'), 'Insurance card');
    await userEvent.click(screen.getByRole('button', { name: 'Upload' }));
    await waitFor(() => expect(onUploaded).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe('/ws/rest/v1/attachment');
    expect(await screen.findByText('Record added to the patient.')).toBeInTheDocument();
  });
});

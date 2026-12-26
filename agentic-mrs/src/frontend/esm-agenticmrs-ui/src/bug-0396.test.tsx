/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { ok } from './design-gallery/fixtures';
import { type AddStaffReply, type CheckIssue, type CredConfig, type StaffPersona, CredError, addStaff } from './resources/credentialing.resource';
import { type AddStaffApi, AddStaffSheet } from './credentialing/add-staff.component';
import { ApplicationSheet, type CredApi, IssueList, ReferenceSheet, SaveRefusedNote } from './credentialing/credential-sheets.component';
import { issueText } from './credentialing/shared.component';

// BUG-0396: a code the phone does not know showed the server's own text (core's privilege list), and the alert was above
// the fold. FICTITIOUS staff only.

const fetchMock = openmrsFetch as jest.Mock;
const t = (_k: string, d: string, o?: Record<string, unknown>) => d.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(o?.[k]));
const CORE = '[You must have the following privileges in order to assign them: Add Allergies, Add Encounters, Add Observations, App: x]';
const UNKNOWN = "The server didn't accept this. Check the details and try again. If it happens again, ask your system administrator.";
const REFUSED = "The staff member wasn't added. The server didn't accept it. Check the details and try again. If it happens again, ask your system administrator.";
const PERSONAS: Array<StaffPersona> = [{ key: 'nurse', role: { uuid: 'r-n', display: 'Organizational: Nurse' }, category: 'Nurse' }];
const ADDED = { created: true, warnings: [] } as unknown as AddStaffReply;

/** The refusal exactly as the live server answers it (400, globalErrors[0].code = agenticmrs.error). */
const liveRefusal = () => ({
  response: { status: 400 },
  responseBody: { error: { message: '[Invalid Submission]', code: 'webservices.rest.error.invalid.submission', globalErrors: [{ code: 'agenticmrs.error', message: CORE }], fieldErrors: {} } },
});

const scrolled = jest.fn();
beforeEach(() => {
  fetchMock.mockReset();
  scrolled.mockReset();
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled(this);
  };
});
afterEach(() => {
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

function sheet(add: jest.Mock) {
  const onAdded = jest.fn();
  const api = { suggest: jest.fn(async () => 'test.zzstaff'), add } as unknown as AddStaffApi;
  renderInApp(<AddStaffSheet open onClose={jest.fn()} personas={ok(PERSONAS)} api={api} onAdded={onAdded} />, '/settings/credentialing');
  return { onAdded };
}
async function fillAndSave() {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('First name'), 'Zzstaff');
  await user.type(screen.getByLabelText('Last name'), 'Test');
  await user.type(screen.getByLabelText('Staff ID'), 'TEST-0396');
  await user.click(screen.getByRole('button', { name: 'Nurse' }));
  await user.click(screen.getByRole('button', { name: 'Add staff member' }));
  return user;
}

describe('BUG-0396 issueText never shows the server text', () => {
  it('an unknown code: one fixed line, or the words the caller gives', () => {
    expect(issueText({ code: 'agenticmrs.error', message: CORE }, t)).toBe(UNKNOWN);
    expect(issueText({ code: 'agenticmrs.error', message: CORE }, t, 'Mine.')).toBe('Mine.');
    expect(issueText({ code: 'constructor', message: CORE }, t)).toBe(UNKNOWN);
  });

  it('every code the 1.9.4 server can send without its own words before now reads as a sentence, never the message', () => {
    const cases: Array<[CheckIssue, string]> = [
      [{ code: 'invalid' }, 'Something in the form is not right. Check it and try again.'],
      [{ code: 'invalid', field: 'refereeName' }, 'Enter the referee’s name.'],
      [{ code: 'invalid', field: 'receivedOn' }, 'This date cannot be in the future.'],
      [{ code: 'invalid', field: 'jurisdiction' }, 'Enter the state or country that issued it.'],
      [{ code: 'invalid', field: 'expiresOn' }, 'This type has no expiry date. Clear the date.'],
      [{ code: 'invalid', field: 'uuid' }, 'This record was removed. Close and reload.'],
      [{ code: 'tooLong', field: 'notes' }, 'This text is too long. Make it shorter.'],
      [{ code: 'unknownStatus' }, 'Choose the status.'],
      [{ code: 'unknownVerificationMethod' }, 'Choose how it was verified.'],
      [{ code: 'providerChange' }, 'This record belongs to another staff member. Close and reload.'],
    ];
    for (const [i, words] of cases) {
      expect(issueText({ ...i, message: 'raw server words' }, t)).toBe(words);
    }
  });

  it('the issue list (errors and warnings) and the note next to Save', () => {
    renderInApp(
      <>
        <IssueList errors={[{ code: 'agenticmrs.error', message: CORE }]} warnings={[{ code: 'newWarning', message: CORE }]} />
        <SaveRefusedNote errors={[{ code: 'agenticmrs.error', message: CORE }]} />
      </>,
    );
    expect(screen.getAllByText(UNKNOWN)).toHaveLength(2);
    expect(screen.getByTestId('save-refused')).toHaveTextContent(`Not saved. ${UNKNOWN}`);
    expect(document.body).not.toHaveTextContent(/privileges in order/);
  });
});

describe("BUG-0396 the phone's own refusal words still read as before (they used the same message field)", () => {
  const config = {
    configured: true,
    types: [],
    applicationKinds: [{ id: 'hospital', label: 'Hospital' }],
    applicationStatuses: ['draft'],
    documents: { maxBytes: 10_485_760, mimeTypes: ['application/pdf'] },
  } as unknown as CredConfig;
  const base = { open: true, onClose: jest.fn(), providerUuid: 'p1', providerName: 'Test Nurse', config, onSaved: jest.fn() };

  it('nothing chosen / no name', async () => {
    const user = userEvent.setup();
    const { unmount } = renderInApp(<ApplicationSheet {...base} api={{} as CredApi} />);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    // TASK-0089 H12: at the top AND next to Save
    expect(screen.getAllByRole('alert')).toHaveLength(2);
    screen.getAllByRole('alert').forEach((a) => expect(a).toHaveTextContent('Choose what the application is for.'));
    expect(screen.getByTestId('save-refused')).toHaveTextContent('Not saved. Choose what the application is for.');
    unmount();
    renderInApp(<ReferenceSheet {...base} api={{} as CredApi} />);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getAllByRole('alert')).toHaveLength(2);
    expect(screen.getByTestId('save-refused')).toHaveTextContent('Not saved. Enter the referee’s name.');
  });

  it.each([
    [new CredError('failed', [], 500), 'Check the connection and try again.'], // BUG-0475 item 3: a 500; without any answer it is "Not confirmed" (task-0089.test)
    // BUG-0434: "Not saved." once, not "Not saved. Didn't save."
    [new CredError('forbidden'), 'Only a credentialing admin can change this.'],
    [new CredError('notFound'), 'This record was removed. Close and reload.'],
    [new CredError('signIn'), 'Sign in again, then press Save.'],
    [new CredError('invalid', [{ code: 'agenticmrs.error', message: CORE }], 400), UNKNOWN],
  ])('a refused save (%#)', async (error, words) => {
    const user = userEvent.setup();
    renderInApp(<ReferenceSheet {...base} api={{ saveReference: jest.fn().mockRejectedValue(error) } as unknown as CredApi} />);
    await user.type(screen.getByLabelText('Referee name'), 'Test Referee');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByTestId('save-refused')).toHaveTextContent(`Not saved. ${words}`);
    screen.getAllByRole('alert').forEach((a) => expect(a).toHaveTextContent(words));
  });
});

describe('BUG-0396 Add staff member: a failed save is plain, in view and focused', () => {
  it('the live refusal (agenticmrs.error through the real resource)', async () => {
    fetchMock.mockRejectedValue(liveRefusal());
    sheet(jest.fn(addStaff));
    await fillAndSave();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(REFUSED);
    expect(document.body).not.toHaveTextContent(/Add Allergies|privileges/);
    await waitFor(() => expect(alert).toHaveFocus());
    expect(scrolled).toHaveBeenCalledWith(alert);
    expect(screen.getByLabelText('Staff ID')).toHaveValue('TEST-0396');
  });

  it('no answer, and again on the second failure', async () => {
    sheet(jest.fn().mockRejectedValue(new CredError('failed')));
    const user = await fillAndSave();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
    expect(screen.getByRole('alert')).toHaveTextContent('Not confirmed. The server did not answer, so they may already be added.'); // BUG-0475 item 3
    await user.click(screen.getByRole('button', { name: 'Add staff member' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
    expect(scrolled).toHaveBeenCalledTimes(2);
  });

  it('saveFailed: focused too, and Try again still sends the same client uuid', async () => {
    const add = jest.fn().mockRejectedValueOnce(new CredError('invalid', [{ code: 'saveFailed', message: 'server log words' }], 400)).mockResolvedValueOnce(ADDED);
    const { onAdded } = sheet(add);
    const user = await fillAndSave();
    const alert = await screen.findByRole('alert', { name: "The staff member wasn't added. Nothing was saved." });
    await waitFor(() => expect(alert).toHaveFocus());
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    expect(add.mock.calls[1][0]).toEqual(add.mock.calls[0][0]);
  });

  it('possible duplicate: focused', async () => {
    sheet(jest.fn().mockRejectedValue(new CredError('invalid', [{ code: 'possibleDuplicate', message: 'x' }], 400, { duplicates: [] })));
    await fillAndSave();
    await waitFor(() => expect(screen.getByRole('alert', { name: 'This person may already be here' })).toHaveFocus());
  });

  it('signed out: the words show, but the focus is left to the sign-in sheet', async () => {
    sheet(jest.fn().mockRejectedValue(new CredError('signIn')));
    await fillAndSave();
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign in again, then tap Add staff member again.');
    expect(screen.getByRole('alert')).not.toHaveFocus();
  });

  it("the phone's own checks: focus on the first field to fix", async () => {
    sheet(jest.fn());
    await userEvent.click(screen.getByRole('button', { name: 'Add staff member' }));
    expect(screen.getByLabelText('First name')).toHaveFocus();
  });
});

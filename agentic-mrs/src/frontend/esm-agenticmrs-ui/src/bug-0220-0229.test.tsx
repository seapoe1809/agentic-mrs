/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// ui-tester VERIFY25 phone-side bugs (v5 roles): BUG-0220 "added but not linked yet" flash, BUG-0221 same-day program
// completion, BUG-0223 "Add as a person" without Add People, BUG-0225 no order entry for sign = cosign personas until
// cycle 4, BUG-0226 instructions.open gated by its read privileges, BUG-0227 role refusals = "Not available for your
// role.", BUG-0229 ListRow trailing on rows that can't be tapped. Synthetic data only; personas from knowledgebase/ui.
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { useShowButton } from './shell/buttons';
import { screenAllowed } from './shell/role-gate.component';
import { COSIGN_BUILT, COSIGN_ENTRY_IDS, DIRECT_ORDER_WRITE_IDS, ORDER_ENTRY_IDS, orderEntry, policyAllowsButton, resolvePersonaPolicy } from './shell/persona-policy';
import { BUTTON_PRIVILEGES, PERSON_ADD, READ_PRIVILEGES, personAddAllowed, readAllowed } from './shell/button-privileges';
import { cardAllowed } from './assistant/assistant-sheet.component';
import type { AssistAction } from './assistant/contract';
import { FamilySectionView, LinkFamilySheet } from './patient-summary/family-section.component';
import { List, ListRow } from './kit/collections.component';
import { CompleteSheet } from './chart/programs.component';
import { COMPLETED_BEFORE_ENROLLED, completionDateFor, type EnrolmentRow } from './resources/programs.resource';
import { SectionError } from './components/section.component';
import { NOT_FOR_ROLE, isPermissionDenied } from './utils/errors';
import { ForThePatientButton } from './chart/patient-instructions.component';
import { TodayView } from './screens/today.component';
import { usePendingBills } from './resources/today.resource';
import { useCriticalWorklist } from './resources/critical-worklist.resource';
import { fixtureToday, ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';
import { testConfig } from './test-utils/fixtures';

const UI = path.resolve(__dirname, '../../../../knowledgebase/ui');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(UI, f), 'utf8'));
const FILES = ['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'super_admin'];
type PersonaFile = { id: string; roles: Array<string>; show: Record<string, number>; order_policy: unknown; note_policy: unknown };
const files: Array<PersonaFile> = FILES.map((f) => readJson(`${f}.json`));
const buttons = readJson('buttons.json');
const KB_CFG = {
  default: buttons.default,
  defaults: Object.fromEntries(
    buttons.buttons.filter((b: { default?: number }) => b.default === 0 || b.default === 1).map((b: { id: string; default: number }) => [b.id, b.default]),
  ),
  personas: files.map((p) => ({ id: p.id, roles: p.roles, show: p.show, order_policy: p.order_policy, note_policy: p.note_policy })),
};
const ROLE = {
  doctor: 'Organizational: Doctor',
  nurse: 'Organizational: Nurse',
  pharmacist: 'Organizational: Pharmacist',
  clerk: 'Organizational: Registration Clerk',
};
const user = (roles: Array<string>, privileges?: Array<string>) => ({
  display: 'u',
  person: { display: 'Test User' },
  roles: roles.map((display) => ({ display })),
  ...(privileges ? { privileges: privileges.map((display) => ({ display })) } : {}),
});
const useAs = (roles: Array<string>, privileges?: Array<string>) => {
  (useConfig as jest.Mock).mockReturnValue({ ...testConfig(), buttons: KB_CFG });
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: user(roles, privileges), sessionLocation: { uuid: 'l1', display: 'OPD Block A' } });
};
afterEach(() => {
  (useConfig as jest.Mock).mockReset();
  (useSession as jest.Mock).mockReset();
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0225: sign = cosign personas get no order entry point until cycle 4 (persona policy, one place)', () => {
  const ORDER_SWITCHES = ['order.new', 'medicine.add', 'order.sign', 'referral.save'] as const;

  it('the nurse file says sign = cosign; cycle 4 (TASK-0070) is built, so order entry means Send for cosign; Sign / Stop / Save referral stay hidden', () => {
    expect(COSIGN_BUILT).toBe(true);
    const policy = resolvePersonaPolicy(KB_CFG, [ROLE.nurse]);
    expect({ sign: policy.sign, entry: orderEntry(policy) }).toEqual({ sign: 'cosign', entry: 'cosign' });
    for (const id of ORDER_ENTRY_IDS) {
      expect([id, policyAllowsButton(policy, id)]).toEqual([id, COSIGN_ENTRY_IDS.includes(id)]);
    }
    for (const id of DIRECT_ORDER_WRITE_IDS) {
      expect(policyAllowsButton(policy, id)).toBe(false);
    }
    // the dispensing and note buttons are not order entry points
    expect(policyAllowsButton(policy, 'dispense.pause')).toBe(true);
    expect(policyAllowsButton(policy, 'note.write')).toBe(true);
    // before cycle 4 (flag off) the same policy meant no order entry at all
    expect(orderEntry(policy, false)).toBe('none');
    expect(orderEntry(resolvePersonaPolicy(KB_CFG, [ROLE.doctor]))).toBe('sign');
    expect(orderEntry(resolvePersonaPolicy(KB_CFG, [ROLE.pharmacist]))).toBe('sign');
    expect(orderEntry({ sign: 'none' }, true)).toBe('none');
  });

  it('useShowButton: the nurse without the submit privilege / module (TASK-0070) sees no New order, Add medicine, Sign or referral; doctor and a doctor + nurse login keep them', () => {
    useAs([ROLE.nurse]);
    const show = renderHook(() => useShowButton()).result.current;
    expect(ORDER_SWITCHES.filter((id) => show(id))).toEqual([]);
    expect(screenAllowed(show, 'newOrder')).toBe(false);
    useAs([ROLE.pharmacist]);
    const pharm = renderHook(() => useShowButton()).result.current;
    expect(['dispense.dispense', 'dispense.pause', 'dispense.close'].map((id) => pharm(id as never))).toEqual([true, true, true]);
    for (const roles of [[ROLE.doctor], [ROLE.doctor, ROLE.nurse]]) {
      useAs(roles);
      const s = renderHook(() => useShowButton()).result.current;
      expect({ roles, newOrder: s('order.new'), add: s('medicine.add'), sign: s('order.sign') }).toEqual({ roles, newOrder: true, add: true, sign: true });
      expect(screenAllowed(s, 'newOrder')).toBe(true);
    }
  });

  it('assistant order cards (draft_order, renew / change dose) follow the same switches and the order types; reads are untouched', () => {
    const lab = { tool: 'draft_order', args: { kind: 'lab', name: 'CBC' } } as unknown as AssistAction;
    const drug = { tool: 'draft_order', args: { kind: 'drug', name: 'Paracetamol' } } as unknown as AssistAction;
    const renew = { tool: 'change_medication', args: { change: 'renew', name: 'Paracetamol' } } as unknown as AssistAction;
    const read = { tool: 'review_labs', args: {} } as unknown as AssistAction;
    for (const [roles, want] of [
      [[ROLE.nurse], [false, false, false]],
      // TASK-0067: the pharmacist orders medicines (drug draft, renew) but not tests
      [[ROLE.pharmacist], [false, true, true]],
      [[ROLE.doctor], [true, true, true]],
    ] as Array<[Array<string>, Array<boolean>]>) {
      useAs(roles);
      const show = renderHook(() => useShowButton()).result.current;
      const policy = resolvePersonaPolicy(KB_CFG, roles);
      expect({ roles, cards: [lab, drug, renew].map((a) => cardAllowed(a, show, policy)) }).toEqual({ roles, cards: want });
      expect(cardAllowed(read, show, policy)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0223: "Add as a person" only for a session with Add People', () => {
  const sheet = (onCreatePerson?: () => Promise<{ uuid: string; name: string }>) =>
    render(
      <LinkFamilySheet
        open
        onClose={() => undefined}
        patientUuid="p-1"
        patientName="Asha Example"
        online
        types={ok([{ uuid: 't-sib', aIsToB: 'Sibling', bIsToA: 'Sibling' }])}
        linked={[]}
        useSearch={() => ok([])}
        onLink={() => Promise.resolve()}
        onCreatePerson={onCreatePerson}
      />,
    );

  it('personAddAllowed: Add People (+ Get People) needed; unknown privileges and System Developer pass', () => {
    expect(PERSON_ADD).toEqual(['Add People', 'Get People']);
    expect(personAddAllowed(user([ROLE.doctor], ['Add Relationships', 'Get People']))).toBe(false);
    expect(personAddAllowed(user([ROLE.clerk], ['Add People', 'Get People', 'Add Relationships']))).toBe(true);
    expect(personAddAllowed(user([ROLE.doctor]))).toBe(true);
    expect(personAddAllowed(user(['System Developer'], []))).toBe(true);
    // the family.link switch itself stays (linking someone already in the record)
    expect(BUTTON_PRIVILEGES['family.link']).toEqual([['Add Relationships', 'Get People']]);
  });

  it('without a create handler the sheet offers no "Add as a person" and says only patients can be linked, before any typing', () => {
    sheet();
    expect(screen.queryByRole('button', { name: /Add as a person/ })).not.toBeInTheDocument();
    expect(screen.getByText('Only people registered as patients here can be linked.')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0220: the "added but not linked yet" warning shows only after the link really failed', () => {
  it('while the link is in flight: Saving… only; on failure: the warning; the retry links the same person', async () => {
    let resolveLink: () => void = () => undefined;
    const onLink = jest
      .fn()
      .mockImplementationOnce(() => new Promise<void>((res) => (resolveLink = res)))
      .mockRejectedValueOnce({ response: { status: 500 } })
      .mockResolvedValueOnce(undefined);
    const onCreatePerson = jest.fn(() => Promise.resolve({ uuid: 'new-p', name: 'Ola Test' }));
    const onClose = jest.fn();
    const { rerender } = render(
      <LinkFamilySheet
        open
        onClose={onClose}
        patientUuid="p-1"
        patientName="Asha Example"
        online
        types={ok([{ uuid: 't-sib', aIsToB: 'Sibling', bIsToA: 'Sibling' }])}
        linked={[]}
        useSearch={() => ok([])}
        onLink={onLink}
        onCreatePerson={onCreatePerson}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /Add as a person/ }));
    const dlg = await screen.findByRole('dialog', { name: 'Add a relative who is not a patient' });
    await userEvent.type(within(dlg).getByLabelText('First name'), 'Ola');
    await userEvent.type(within(dlg).getByLabelText('Family name'), 'Test');
    await userEvent.click(within(dlg).getByRole('radio', { name: 'Female' }));
    await userEvent.click(within(dlg).getByRole('radio', { name: 'Sibling' }));
    await userEvent.click(within(dlg).getByRole('button', { name: 'Add and link' }));
    await waitFor(() => expect(onLink).toHaveBeenCalledTimes(1));
    // person created, link still saving: no warning (the live flash)
    expect(within(dlg).getByRole('button', { name: 'Saving…' })).toBeInTheDocument();
    expect(within(dlg).queryByText(/was added but not linked yet/)).not.toBeInTheDocument();
    resolveLink();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(within(dlg).queryByText(/was added but not linked yet/)).not.toBeInTheDocument();
    // a second sheet whose link fails: the warning appears once the failure is known
    rerender(<div />);
    render(
      <LinkFamilySheet
        open
        onClose={onClose}
        patientUuid="p-1"
        patientName="Asha Example"
        online
        types={ok([{ uuid: 't-sib', aIsToB: 'Sibling', bIsToA: 'Sibling' }])}
        linked={[]}
        useSearch={() => ok([])}
        onLink={onLink}
        onCreatePerson={onCreatePerson}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: /Add as a person/ }));
    const dlg2 = await screen.findByRole('dialog', { name: 'Add a relative who is not a patient' });
    await userEvent.type(within(dlg2).getByLabelText('First name'), 'Ola');
    await userEvent.type(within(dlg2).getByLabelText('Family name'), 'Test');
    await userEvent.click(within(dlg2).getByRole('radio', { name: 'Female' }));
    await userEvent.click(within(dlg2).getByRole('radio', { name: 'Sibling' }));
    await userEvent.click(within(dlg2).getByRole('button', { name: 'Add and link' }));
    expect(await within(dlg2).findByText('Ola Test was added but not linked yet. Tap Add and link again.')).toBeInTheDocument();
    await userEvent.click(within(dlg2).getByRole('button', { name: 'Add and link' }));
    await waitFor(() => expect(onLink).toHaveBeenCalledTimes(3));
    expect(onCreatePerson).toHaveBeenCalledTimes(2); // one per sheet, never a second person on the retry
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0229: a row that cannot be tapped keeps its trailing action (Family: Unlink a non-patient relative)', () => {
  it('ListRow without onClick / href renders trailing', async () => {
    const onUnlink = jest.fn();
    render(
      <List label="Rows">
        <ListRow title="Plain row" trailing={<button onClick={onUnlink}>Unlink</button>} />
      </List>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Unlink' }));
    expect(onUnlink).toHaveBeenCalled();
  });

  it('Family: a relative who is not a patient gets Unlink and no "· y" for a missing age', async () => {
    const onUnlink = jest.fn(() => Promise.resolve());
    render(
      <FamilySectionView
        patientName="Asha Example"
        family={ok([
          { uuid: 'rel-1', relation: 'Sibling', typeUuid: 't-sib', person: { uuid: 'per-1', name: 'Ola Test', gender: 'F', age: null as unknown as number, isPatient: false } },
          { uuid: 'rel-2', relation: 'Parent', typeUuid: 't-par', person: { uuid: 'per-2', name: 'Ravi Sample', gender: 'M', age: 62, isPatient: true } },
        ])}
        online
        canLink
        canUnlink
        onOpen={() => undefined}
        onAdd={() => undefined}
        onUnlink={onUnlink}
      />,
    );
    expect(screen.getByRole('button', { name: 'Unlink Ola Test' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unlink Ravi Sample' })).toBeInTheDocument();
    expect(screen.queryByText('F · y')).not.toBeInTheDocument();
    expect(screen.getByText('F')).toBeInTheDocument();
    expect(screen.getByText('M · 62 y')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0221: completing a program on its enrolment day', () => {
  const NOW = new Date('2026-12-19T02:54:06.000Z');

  it('completionDateFor: same day today = now (1 min back), never before the enrolment; past same day = the enrolment time; later day = the day', () => {
    expect(completionDateFor('2026-12-19', '2026-12-19T02:53:06.000+0000', NOW, '2026-12-19')).toBe('2026-12-19T02:53:06.000+0000');
    expect(completionDateFor('2026-12-19', '2026-12-19T01:00:00.000+0000', NOW, '2026-12-19')).toBe('2026-12-19T02:53:06.000+0000');
    expect(completionDateFor('2026-12-19', '2026-12-19T02:54:00.000+0000', NOW, '2026-12-19')).toBe('2026-12-19T02:54:00.000+0000');
    expect(completionDateFor('2026-12-10', '2026-12-10T09:30:00.000+0000', NOW, '2026-12-19')).toBe('2026-12-10T09:30:00.000+0000');
    expect(completionDateFor('2026-12-19', '2026-12-10T09:30:00.000+0000', NOW, '2026-12-19')).toBe('2026-12-19');
    expect(completionDateFor('2026-12-19', undefined, NOW, '2026-12-19')).toBe('2026-12-19');
    expect(completionDateFor('2026-12-19', '2026-12-19', NOW, '2026-12-19')).toBe('2026-12-19');
  });

  it('the server refusal "completion before enrolment" reads as a plain sentence, never "The server said: Invalid Submission"', async () => {
    const enrolment: EnrolmentRow = { uuid: 'e1', programUuid: 'pg', program: 'NCD care', enrolled: '2026-12-19T02:53:06.000+0000', current: [], workflows: [] };
    const refusal = {
      response: { status: 400 },
      responseBody: { error: { message: 'Invalid Submission', globalErrors: [], fieldErrors: { dateCompleted: [{ code: COMPLETED_BEFORE_ENROLLED, message: 'Enrolled Date should be before completion Date' }] } } },
    };
    const onComplete = jest.fn(() => Promise.reject(refusal));
    render(<CompleteSheet enrolment={enrolment} onClose={() => undefined} online onComplete={onComplete} now={NOW} />);
    await userEvent.click(screen.getByRole('button', { name: 'Complete program' }));
    expect(await screen.findByText("Not saved. The completion date can't be before the enrolment date. Choose the enrolment day or later.")).toBeInTheDocument();
    expect(screen.queryByText(/Invalid Submission/)).not.toBeInTheDocument();
    expect(onComplete).toHaveBeenCalledWith(enrolment, '2026-12-19');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0227: a read refused for the role says "Not available for your role.", never "didn\'t load"', () => {
  const err = (status: number, body?: unknown) => Object.assign(new Error('x'), { response: { status }, responseBody: body });

  it('isPermissionDenied: 403, FHIR 500 "Privileges required", REST 400 wrapping it in error.detail; not 401 or a plain 500', () => {
    expect(isPermissionDenied(err(403))).toBe(true);
    expect(isPermissionDenied(err(500, { issue: [{ diagnostics: 'Privileges required: Get Orders' }] }))).toBe(true);
    expect(isPermissionDenied(err(400, { error: { message: 'Invalid Submission', detail: 'org.openmrs.api.APIAuthenticationException: Privileges required: Get Care Settings' } }))).toBe(true);
    expect(isPermissionDenied(err(401))).toBe(false);
    expect(isPermissionDenied(err(500, { error: { message: 'Server error' } }))).toBe(false);
    expect(isPermissionDenied(NOT_FOR_ROLE)).toBe(true);
  });

  it('SectionError (the shared loader line): refusal = one grey line, no Try again; other errors unchanged', () => {
    const { unmount } = render(<SectionError message="Care plans didn't load. Try again." onRetry={() => undefined} error={err(403)} />);
    expect(screen.getByText('Not available for your role.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    unmount();
    render(<SectionError message="Orders didn't load. Try again." onRetry={() => undefined} error={err(500)} />);
    expect(screen.getByText("Orders didn't load. Try again.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('Today: "To bill" and "Critical results" refused = "Not available for your role." (no "didn\'t load", nothing to tap)', () => {
    const now = new Date('2026-12-19T09:00:00Z');
    const fx = fixtureToday(now);
    const refused = { data: undefined, error: NOT_FOR_ROLE, isLoading: false, savedAt: undefined, retry: () => undefined };
    renderInApp(
      <TodayView
        visits={ok(fx.visits)}
        queue={ok(fx.queue)}
        history={ok(fx.history)}
        bills={refused}
        critical={refused}
        criticalSource={undefined}
        statusNames={{ waiting: ['Waiting'], consult: ['In Service'] }}
        now={now}
      />,
    );
    expect(screen.queryByText("didn't load")).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'To bill: not available for your role.' })).toHaveTextContent('Not available for your role.');
    expect(screen.getByRole('group', { name: 'Critical results: not available for your role.' })).toHaveTextContent('Not available for your role.');
  });

  it('usePendingBills / useCriticalWorklist: no request for a session without View Cashier Bills / Get Observations', () => {
    const fetchMock = openmrsFetch as jest.Mock;
    fetchMock.mockClear();
    useAs([ROLE.doctor], ['Get Patients', 'Get Visits']);
    const bills = renderHook(() => usePendingBills()).result.current;
    const crit = renderHook(() => useCriticalWorklist()).result.current;
    expect(bills.error).toBe(NOT_FOR_ROLE);
    expect(crit.error).toBe(NOT_FOR_ROLE);
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.filter((u) => /billing\/bill|criticalresult/.test(u))).toEqual([]);
    expect(READ_PRIVILEGES['bills.pending']).toEqual([['View Cashier Bills']]);
    expect(READ_PRIVILEGES['results.critical']).toEqual([['Get Observations']]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0226: "For the patient" (instructions.open) is gated by its read privileges, on purpose', () => {
  it('readAllowed: clerk (no Get Orders / Get Care Settings) no; doctor yes; unknown privileges yes', () => {
    expect(READ_PRIVILEGES['instructions.open']).toEqual([['Get Orders', 'Get Care Settings']]);
    expect(readAllowed(user([ROLE.clerk], ['Get Patients', 'Get Observations', 'Get People']), 'instructions.open')).toBe(false);
    expect(readAllowed(user([ROLE.doctor], ['Get Orders', 'Get Care Settings']), 'instructions.open')).toBe(true);
    expect(readAllowed(user([ROLE.doctor]), 'instructions.open')).toBe(true);
  });

  it('ForThePatientButton renders nothing for the clerk session and the button for the doctor', () => {
    useAs([ROLE.clerk], ['Get Patients', 'Get Observations']);
    const { unmount } = render(<ForThePatientButton onClick={() => undefined} />);
    expect(screen.queryByRole('button', { name: /For the patient/ })).not.toBeInTheDocument();
    unmount();
    useAs([ROLE.doctor], ['Get Orders', 'Get Care Settings']);
    render(<ForThePatientButton onClick={() => undefined} />);
    expect(screen.getByRole('button', { name: /For the patient/ })).toBeInTheDocument();
  });

  it('the catalogue entry carries the same read privileges', () => {
    const entry = buttons.catalogue.find((c: { id: string }) => c.id === 'instructions.open');
    expect(entry.privileges).toEqual([['Get Orders', 'Get Care Settings']]);
    expect(entry.gated).toBe(false);
  });
});

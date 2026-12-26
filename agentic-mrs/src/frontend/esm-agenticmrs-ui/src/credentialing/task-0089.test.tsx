/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0089 lane C: humanizer findings H3, H10, H11, H12, H14, H15, H17, H19, H20, H22, H25 and the H26 credentialing
// rows. FICTITIOUS staff only (TEST- ids, example.org addresses); the temporary password is a made-up test string.
import fs from 'fs';
import path from 'path';
import React from 'react';
import { ClientUuidError } from '../utils/client-uuid';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from '../test-utils/render';
import { ok } from '../design-gallery/fixtures';
import clerk from '../../../../../knowledgebase/ui/clerk.json';
import credentialer from '../../../../../knowledgebase/ui/credentialer.json';
import doctor from '../../../../../knowledgebase/ui/doctor.json';
import labTech from '../../../../../knowledgebase/ui/lab_tech.json';
import nurse from '../../../../../knowledgebase/ui/nurse.json';
import {
  type AddStaffReply,
  type AlertItem,
  type CredConfig,
  type CredDocument,
  type Credential,
  type ExtractReply,
  type ProviderDetail,
  type Reference,
  type StaffPersona,
  CredError,
  MANAGE_CREDENTIALS,
  VIEW_CREDENTIALS,
  buildMailto,
  credBase,
  readMailto,
} from '../resources/credentialing.resource';
import { type AddStaffApi, AddStaffSheet, NewLoginSheet } from './add-staff.component';
import CredentialingHomeScreen, { CredentialingHomeView, type OpenRecord } from './credentialing-home.component';
import { ApplicationSheet, type CredApi, CredentialSheet, ReferenceSheet, VoidSheet } from './credential-sheets.component';
import { changeLine } from './history-sheet.component';
import { NEW_STAFF_REASON, roleOrdering } from './role-ordering';
import { alertLevelChip, alertSentence, recordStatusChip, staffStatusChip } from './shared.component';
import StaffDetailScreen, { DocumentSheet, type RefApi, StaffDetailView } from './staff-detail.component';

const fetchMock = openmrsFetch as jest.Mock;
const sessionMock = useSession as jest.Mock;
const configMock = useConfig as jest.Mock;
const BUTTONS = { personas: [doctor, nurse, labTech, clerk, credentialer] };
const TEMP = 'Tmp-Test-7Qx9-Zz';
const t = (_k: string, d: string, o?: Record<string, unknown>) => d.replace(/\{\{(\w+)\}\}/g, (_m, n) => String(o?.[n]));

const CONFIG: CredConfig = {
  configured: true,
  types: [
    { id: 'medical_licence', label: 'State medical licence', providerSummary: 'licence', numberCheck: 'none', jurisdiction: 'required', expires: 'required' },
    { id: 'dea', label: 'DEA registration', numberCheck: 'dea', jurisdiction: 'required', expires: 'required', schedules: true },
    { id: 'bls', label: 'BLS certification', numberCheck: 'none', jurisdiction: 'none', expires: 'required' },
  ],
  statuses: ['active', 'pending', 'expired', 'suspended', 'revoked'],
  verificationMethods: [],
  deaSchedules: ['2', '3', '4'],
  applicationKinds: [{ id: 'recredentialing', label: 'Recredentialing' }],
  applicationStatuses: ['draft', 'submitted'],
  referenceStatuses: ['not_requested', 'requested', 'received', 'declined'],
  documents: { maxBytes: 10_485_760, mimeTypes: ['application/pdf', 'image/jpeg', 'image/png'] },
};
const P2 = { uuid: 'prov-0002', display: 'Test Doctor-Two', identifier: 'TEST-DR-0002' };
const LIC: Credential = { uuid: 'c-lic', type: 'medical_licence', typeLabel: 'State medical licence', number: 'TEST-MED-2', jurisdiction: 'TS', expiresOn: '2027-01-15', status: 'active', effectiveStatus: 'active', daysLeft: 21, alertLevel: '30' };
const BLS: Credential = { uuid: 'c-bls', type: 'bls', typeLabel: 'BLS certification', expiresOn: '2026-12-15', status: 'active', effectiveStatus: 'expired', daysLeft: -10, alertLevel: 'expired', verifiedOn: '2025-12-15' };
const APP = { uuid: 'app-1', kind: 'recredentialing', kindLabel: 'Recredentialing', status: 'submitted', nextDueOn: '2026-12-20', daysLeft: -5, alertLevel: 'expired' as const };
const REF: Reference = { uuid: 'ref-1', refereeName: 'Test Referee-One', refereeEmail: 'referee.one@example.org', status: 'requested', requestedOn: '2026-12-20' };
const detailOf = (over: Partial<ProviderDetail> = {}): ProviderDetail => ({ provider: P2, summary: {}, credentials: [], applications: [], references: [], documents: [], ...over });

const fakeApi = (over: Partial<Record<keyof CredApi, unknown>> = {}) =>
  ({
    check: jest.fn(async () => ({ errors: [], warnings: [] })),
    saveCredential: jest.fn(async () => ({ uuid: 'saved' })),
    saveApplication: jest.fn(async () => ({ uuid: 'saved' })),
    saveReference: jest.fn(async () => ({ uuid: 'saved' })),
    upload: jest.fn(async () => ({ uuid: 'doc-new' })),
    saveExtraction: jest.fn(async () => ({})),
    extract: jest.fn(),
    voidRecord: jest.fn(async () => undefined),
    ...over,
  }) as unknown as { [K in keyof CredApi]: CredApi[K] & jest.Mock };
const HREF = buildMailto('referee.one@example.org', 'Reference & letter for Test Doctor-Two', 'Dear Test Referee-One,\n\n100% fine + signed?\nThanks');
const fakeRefs = (over: Partial<Record<keyof RefApi, unknown>> = {}) =>
  ({
    getMailto: jest.fn(async () => ({ href: HREF, replyToMissing: false })),
    markRequested: jest.fn(async () => ({})),
    upload: jest.fn(async () => ({ uuid: 'd' })),
    saveReference: jest.fn(async () => ({})),
    fetchBlob: jest.fn(),
    ...over,
  }) as unknown as { [K in keyof RefApi]: RefApi[K] & jest.Mock };

function staffPage(over: Partial<ProviderDetail>, props: Partial<React.ComponentProps<typeof StaffDetailView>> = {}) {
  const refs = fakeRefs();
  const onChanged = jest.fn();
  renderInApp(
    <StaffDetailView detail={ok(detailOf(over))} config={ok(CONFIG)} canManage extractFeature="off" api={fakeApi()} refs={refs} openUrl={jest.fn()} onChanged={onChanged} {...props} />,
    '/settings/credentialing/prov-0002',
  );
  return { refs, onChanged };
}
const setClipboard = (value: unknown) => Object.defineProperty(window.navigator, 'clipboard', { value, configurable: true });

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: {} });
  configMock.mockReset();
  configMock.mockReturnValue({ buttons: BUTTONS });
  sessionMock.mockReturnValue({
    authenticated: true,
    user: { uuid: 'u-crd', display: 'credentialer', privileges: [VIEW_CREDENTIALS, MANAGE_CREDENTIALS].map((p) => ({ display: p, name: p })), roles: [] },
  });
});

const reply = (persona = 'doctor', temporaryPassword: string | null = TEMP): AddStaffReply => ({
  provider: { uuid: 'prov-new', display: 'Test ZZNew' },
  account: { uuid: 'user-new', username: 'test.zznew', persona, temporaryPassword },
  ordering: { canOrder: false, state: 'not_credentialed', privileges: 'not_credentialed' },
  created: true,
  warnings: [],
});

// ---------------------------------------------------------------------------------------------------------------
describe('H3 the one-time password is not lost by accident', () => {
  const ASK = 'Close without the password?';
  // jsdom has no PointerEvent: without it fireEvent drops clientY / pointerId (as in bug-0123 test)
  const had = (window as { PointerEvent?: unknown }).PointerEvent;
  beforeAll(() => {
    class TestPointerEvent extends MouseEvent {
      pointerId: number;
      constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 0;
      }
    }
    (window as { PointerEvent?: unknown }).PointerEvent = had ?? TestPointerEvent;
  });
  afterAll(() => {
    (window as { PointerEvent?: unknown }).PointerEvent = had;
  });
  const swipe = () => {
    const head = screen.getByRole('heading', { name: 'Test ZZNew is added' }).closest('[class*="sheetHead"]') as HTMLElement;
    fireEvent.pointerDown(head, { clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(head, { clientY: 600, pointerId: 1 });
    fireEvent.pointerUp(head, { clientY: 600, pointerId: 1 });
  };
  const ways: Array<[string, () => unknown]> = [
    ['X', () => userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))],
    ['a tap outside', () => userEvent.click(screen.getByTestId('sheet-scrim'))],
    ['Escape', () => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })],
    ['a swipe down', swipe],
    ['phone Back', () => window.history.back()],
  ];

  it.each(ways)('%s asks first and keeps the password on screen; Keep goes back to it', async (_n, close) => {
    // two real history entries, so Back has somewhere to go
    window.history.pushState({ idx: 0 }, '', '/settings');
    window.history.pushState({ idx: 1 }, '', '/settings/here');
    const onDone = jest.fn();
    renderInApp(<NewLoginSheet reply={reply()} onDone={onDone} />, '/settings/credentialing');
    await close();
    const ask = await screen.findByRole('dialog', { name: ASK });
    expect(ask).toHaveTextContent("It can't be shown again. Copy it or write it down first.");
    expect(onDone).not.toHaveBeenCalled();
    await userEvent.click(within(ask).getByRole('button', { name: 'Keep it open' }));
    expect(screen.queryByRole('dialog', { name: ASK })).not.toBeInTheDocument();
    expect(screen.getByText(TEMP)).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('confirming closes it; Done closes at once without a question', async () => {
    const onDone = jest.fn();
    const v = renderInApp(<NewLoginSheet reply={reply()} onDone={onDone} />, '/settings/credentialing');
    await userEvent.click(screen.getByTestId('sheet-scrim'));
    await userEvent.click(within(await screen.findByRole('dialog', { name: ASK })).getByRole('button', { name: 'Close without the password' }));
    expect(onDone).toHaveBeenCalledTimes(1);
    v.unmount();
    renderInApp(<NewLoginSheet reply={reply()} onDone={onDone} />, '/settings/credentialing');
    await userEvent.click(screen.getByRole('button', { name: 'Done, open their page' }));
    expect(onDone).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog', { name: ASK })).not.toBeInTheDocument();
  });

  it('no password was issued: nothing to lose, no question', async () => {
    const onDone = jest.fn();
    renderInApp(<NewLoginSheet reply={reply('doctor', null)} onDone={onDone} />, '/settings/credentialing');
    await userEvent.click(screen.getByTestId('sheet-scrim'));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: ASK })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
const PERSONAS: Array<StaffPersona> = [doctor, nurse, clerk].map((p) => ({ key: p.id, role: { uuid: `r-${p.id}`, display: p.roles[0] }, category: p.id }));
const CAN_ORDER_LATER = /They can’t order until you mark them credentialed/;
const NO_ORDERS = /This role doesn’t place orders/;

function addSheet(add: jest.Mock, over: Partial<React.ComponentProps<typeof AddStaffSheet>> = {}) {
  const props = { onClose: jest.fn(), onAdded: jest.fn(), onOpenPerson: jest.fn(), ...over };
  const api = { suggest: jest.fn(async () => null), add } as unknown as AddStaffApi;
  renderInApp(<AddStaffSheet open personas={ok(PERSONAS)} api={api} {...props} />, '/settings/credentialing');
  return props;
}
async function fillAdd(role = 'doctor') {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('First name'), 'Test');
  await user.type(screen.getByLabelText('Last name'), 'ZZNew');
  await user.type(screen.getByLabelText('Staff ID'), 'TEST-1');
  await user.click(screen.getByRole('button', { name: role }));
  await user.click(screen.getByRole('button', { name: 'Add staff member' }));
  return user;
}

describe('H3 / H19 Add staff member sheet', () => {
  it('while the save is on its way the sheet stays, so the reply with the password is not dropped', async () => {
    let answer: (r: AddStaffReply) => void = () => undefined;
    const p = addSheet(jest.fn(() => new Promise<AddStaffReply>((r) => (answer = r))));
    const user = await fillAdd();
    await user.click(screen.getByTestId('sheet-scrim'));
    expect(p.onClose).not.toHaveBeenCalled();
    answer(reply());
    await waitFor(() => expect(p.onAdded).toHaveBeenCalledWith(expect.objectContaining({ account: expect.objectContaining({ temporaryPassword: TEMP }) })));
  });

  const refusal = () =>
    jest.fn().mockRejectedValue(
      new CredError('invalid', [{ code: 'possibleDuplicate' }], 400, {
        duplicates: [
          { provider: { uuid: 'p-here', display: 'Test ZZNew', identifier: 'TEST-7' }, active: true },
          { provider: { uuid: 'p-gone', display: 'Test ZZNew', identifier: 'TEST-8' }, birthdate: '1985-04-12', active: false },
        ],
      }),
    );

  it('a match opens that person, only after the discard question', async () => {
    const p = addSheet(refusal());
    const user = await fillAdd();
    const list = await screen.findByRole('list', { name: 'Possible matches' });
    const rows = within(list).getAllByRole('button');
    expect(rows[0]).toHaveTextContent('TEST-7 · Working here');
    expect(rows[0]).not.toHaveTextContent('reactivate');
    expect(rows[1]).toHaveTextContent('TEST-8 · born 12 Apr 1985 · Deactivated');
    expect(rows[1]).toHaveTextContent('They were deactivated. You may only need to reactivate them.');
    await user.click(rows[1]);
    const ask = await screen.findByRole('dialog', { name: 'Discard what you entered?' });
    expect(p.onOpenPerson).not.toHaveBeenCalled();
    await user.click(within(ask).getByRole('button', { name: 'Keep editing' }));
    expect(p.onOpenPerson).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Staff ID')).toHaveValue('TEST-1');
    await user.click(rows[1]);
    await user.click(within(await screen.findByRole('dialog', { name: 'Discard what you entered?' })).getByRole('button', { name: 'Discard' }));
    expect(p.onOpenPerson).toHaveBeenCalledWith('p-gone');
    expect(p.onClose).not.toHaveBeenCalled();
  });

  it('H20: the ordering line follows the chosen role; no role yet or an unknown role keeps the general line', async () => {
    addSheet(jest.fn());
    expect(screen.getByText(CAN_ORDER_LATER)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'clerk' }));
    expect(screen.getByText(NO_ORDERS)).toBeInTheDocument();
    expect(screen.queryByText(CAN_ORDER_LATER)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'nurse' })); // sends orders for cosign
    expect(screen.getByText(CAN_ORDER_LATER)).toBeInTheDocument();
  });
});

describe('H20 roles that place no orders', () => {
  it('read from the persona files; anything unclear is unknown', () => {
    expect(['doctor', 'nurse', 'lab_tech', 'clerk', 'credentialer'].map((k) => roleOrdering(BUTTONS, k))).toEqual(['orders', 'orders', 'none', 'none', 'none']);
    expect(roleOrdering(BUTTONS, 'porter')).toBe('unknown');
    expect(roleOrdering(BUTTONS, undefined)).toBe('unknown');
    expect(roleOrdering(undefined, 'clerk')).toBe('unknown');
    expect(roleOrdering({ personas: [{ id: 'clerk' }] }, 'clerk')).toBe('unknown');
  });

  it('new login sheet and the new person page say it too; unknown keeps the line of before', () => {
    const v = renderInApp(<NewLoginSheet reply={reply('clerk')} onDone={jest.fn()} />, '/');
    expect(screen.getByText(NO_ORDERS)).toBeInTheDocument();
    expect(screen.queryByText(/Ordering: Not credentialed/)).not.toBeInTheDocument();
    v.unmount();
    const w = renderInApp(<NewLoginSheet reply={reply('porter')} onDone={jest.fn()} />, '/');
    expect(screen.getByText(/Ordering: Not credentialed/)).toBeInTheDocument();
    w.unmount();
    staffPage({}, { justAdded: true, persona: 'clerk' });
    expect(within(screen.getByRole('region', { name: 'Next: credentials and documents' })).getByText(NO_ORDERS)).toBeInTheDocument();
  });

  it('new person page without a known role: the general line', () => {
    staffPage({}, { justAdded: true });
    expect(screen.getByText(/can’t order yet/)).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
const alertItem = (over: Partial<AlertItem>): AlertItem => ({ kind: 'application', level: 'expired', daysLeft: -5, dueOn: '2026-12-20', provider: P2, record: { uuid: 'app-1', label: 'Recredentialing' }, ...over });

describe('H10 overdue applications', () => {
  it('sentences: one-day forms and "Overdue", never "Expired", for an application', () => {
    const say = (daysLeft: number) => alertSentence(alertItem({ daysLeft }), t);
    expect(say(-5)).toBe('Recredentialing for Test Doctor-Two was due 5 days ago.');
    expect(say(-1)).toBe('Recredentialing for Test Doctor-Two was due yesterday.');
    expect(say(0)).toBe('Recredentialing for Test Doctor-Two is due today.');
    expect(say(1)).toBe('Recredentialing for Test Doctor-Two is due tomorrow.');
    expect(say(2)).toBe('Recredentialing for Test Doctor-Two is due in 2 days.');
    expect(alertLevelChip('expired', t, 'application')).toEqual({ level: 'critical', text: 'Overdue' });
    expect(alertLevelChip('expired', t)).toEqual({ level: 'critical', text: 'Expired' });
  });

  it('home: chip, count line and staff row', () => {
    const results = [alertItem({}), alertItem({ kind: 'credential', daysLeft: -10, record: { uuid: 'c-bls', label: 'BLS certification' } })];
    renderInApp(
      <CredentialingHomeView
        alerts={ok({ counts: { expired: 2, d30: 0, d60: 0, d90: 0, total: 2 }, results })}
        providers={ok([{ provider: P2, status: 'active', nextDue: { date: '2026-12-20', daysLeft: -5, kind: 'application', label: 'Recredentialing' }, alertLevel: 'expired' }])}
        onOpen={jest.fn()}
      />,
    );
    const rows = within(screen.getByRole('list', { name: 'Due for renewal' })).getAllByRole('button');
    expect(within(rows[0]).getByText('Overdue')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Expired')).toBeInTheDocument();
    expect(screen.getByText('1 expired · 1 application overdue.')).toBeInTheDocument();
    const staff = within(screen.getByRole('list', { name: 'Staff' })).getByRole('button');
    expect(within(staff).getByText('Overdue')).toBeInTheDocument();
    expect(within(staff).queryByText('Expired')).not.toBeInTheDocument();
  });

  it('person banner: only the parts that are not zero', () => {
    staffPage({ credentials: [LIC, BLS], applications: [APP] });
    expect(screen.getByText('1 expired, 1 application overdue, 1 due soon. Renew or update them.')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Applications' })).getByText('Overdue')).toBeInTheDocument();
  });

  it('person banner: an overdue application alone, two of them, due soon only, nothing', () => {
    const banner = (over: Partial<ProviderDetail>) => {
      cleanup();
      staffPage(over);
    };
    banner({ applications: [APP] });
    expect(screen.getByText('1 application overdue. Renew or update them.')).toBeInTheDocument();
    banner({ applications: [APP, { ...APP, uuid: 'app-2' }] });
    expect(screen.getByText('2 applications overdue. Renew or update them.')).toBeInTheDocument();
    banner({ credentials: [LIC] });
    expect(screen.getByText('1 due soon. Start the renewal.')).toBeInTheDocument();
    banner({});
    expect(screen.queryByText(/due soon|overdue|Renew or update/)).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('H11 a renewal alert opens its record', () => {
  const LicRecord: OpenRecord = { kind: 'credential', uuid: 'c-lic' };
  const both = { credentials: [LIC], applications: [APP] };

  it('opens the edit sheet with Scan document; an application opens its own sheet', () => {
    const used = jest.fn();
    staffPage(both, { openRecord: LicRecord, onRecordOpened: used });
    const dialog = screen.getByRole('dialog', { name: 'Edit State medical licence' });
    expect(within(dialog).getByRole('button', { name: 'Scan document' })).toBeInTheDocument();
    expect(used).toHaveBeenCalledTimes(1);
    cleanup();
    staffPage(both, { openRecord: { kind: 'application', uuid: 'app-1' } });
    expect(screen.getByRole('dialog', { name: 'Edit application' })).toBeInTheDocument();
  });

  it('a record that is gone, or a user who may only read: the person page, no sheet', () => {
    staffPage(both, { openRecord: { kind: 'credential', uuid: 'c-removed' } });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^Licences/ })).toBeInTheDocument();
    cleanup();
    staffPage(both, { openRecord: LicRecord, canManage: false });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^Licences/ })).toBeInTheDocument();
  });

  it('through the real screens: alert tap = the sheet; closed, it does not open again on the same entry', async () => {
    fetchMock.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u.startsWith(`${credBase}/alerts`)) {
        return { data: { counts: { expired: 0, d30: 1, d60: 0, d90: 0, total: 1 }, results: [alertItem({ kind: 'credential', level: '30', daysLeft: 21, record: { uuid: 'c-lic', label: 'State medical licence' } })] } };
      }
      if (u === `${credBase}/config`) {
        return { data: CONFIG };
      }
      if (u === `${credBase}/provider/prov-0002`) {
        return { data: detailOf(both) };
      }
      return { data: { results: [] } };
    });
    const Staff = () => <StaffDetailScreen providerUuid={useParams().uuid!} />;
    const Probe = () => {
      const { pathname, state } = useLocation();
      const navigate = useNavigate();
      return (
        <>
          <output data-testid="at">{`${pathname} ${JSON.stringify(state)}`}</output>
          <button type="button" onClick={() => navigate('/elsewhere')}>
            go
          </button>
          <button type="button" onClick={() => navigate(-1)}>
            back
          </button>
        </>
      );
    };
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <MemoryRouter initialEntries={['/settings/credentialing']}>
          <Routes>
            <Route path="/settings/credentialing" element={<CredentialingHomeScreen />} />
            <Route path="/settings/credentialing/:uuid" element={<Staff />} />
            <Route path="/elsewhere" element={<p>elsewhere</p>} />
          </Routes>
          <Probe />
        </MemoryRouter>
      </SWRConfig>,
    );
    await userEvent.click(await screen.findByRole('button', { name: /State medical licence for Test Doctor-Two expires in 21 days/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit State medical licence' });
    expect(screen.getByTestId('at')).toHaveTextContent('/settings/credentialing/prov-0002 {}');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getByRole('button', { name: 'go' }));
    expect(screen.getByText('elsewhere')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'back' }));
    expect(await screen.findByRole('heading', { name: /^Licences/ })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('H12 a refused save is said next to Save', () => {
  const base = { open: true, onClose: jest.fn(), providerUuid: 'p1', providerName: 'Test', config: CONFIG, onSaved: jest.fn() };
  const two = new CredError('invalid', [{ code: 'decisionBeforeSubmit', field: 'decisionOn' }, { code: 'invalid', field: 'submittedOn' }], 400);

  it('application: several problems are counted; the note sits in the footer', async () => {
    const existing = { uuid: 'a', kind: 'recredentialing', status: 'draft' };
    renderInApp(<ApplicationSheet {...base} existing={existing} api={fakeApi({ saveApplication: jest.fn().mockRejectedValue(two) })} />);
    expect(screen.queryByTestId('save-refused')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const note = await screen.findByTestId('save-refused');
    expect(note).toHaveTextContent('Not saved. Fix the 2 problems listed at the top, then press Save.');
    expect(note.closest('[data-sheet-foot="true"]')).toContainElement(screen.getByRole('button', { name: 'Save' }));
  });

  it('reference: a bad email is in the list at the top as well, so "listed at the top" is true', async () => {
    renderInApp(<ReferenceSheet {...base} api={fakeApi()} />);
    await userEvent.type(screen.getByLabelText('Referee name'), 'Test Referee');
    await userEvent.type(screen.getByLabelText('Email'), 'nope');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByTestId('save-refused')).toHaveTextContent("Not saved. This email address doesn't look right.");
    expect(screen.getByText('Fix this before saving:').closest('[role="alert"]')).toHaveTextContent("This email address doesn't look right.");
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('H14 Undo after a scan', () => {
  const READ: ExtractReply = {
    readable: true,
    fields: { doc_type: 'licence', number: 'AI-NUMBER', issuing_authority: 'AI Board', jurisdiction: 'TS', expires_on: '2029-01-31' },
    confidence: { number: 0.95, issuing_authority: 0.4, jurisdiction: 0.9, expires_on: 0.9 },
  };
  const existing: Credential = { ...LIC, issuingAuthority: 'Old Board' };
  const file = (name = 'a.pdf') => new File(['%PDF-1.4'], name, { type: 'application/pdf' });
  const scan = (name?: string) => fireEvent.change(screen.getByLabelText('Document file'), { target: { files: [file(name)] } });
  const open = (api: ReturnType<typeof fakeApi>, over: Partial<React.ComponentProps<typeof CredentialSheet>> = {}) =>
    renderInApp(<CredentialSheet open onClose={jest.fn()} providerUuid="p1" providerName="Test" config={CONFIG} existing={existing} extractFeature="on" api={api} onSaved={jest.fn()} {...over} />);
  const read = (reply2: ExtractReply = READ) => ({ kind: 'read' as const, reply: reply2 });

  it('says the old value and puts back exactly that field; the others stay; nothing is saved', async () => {
    const api = fakeApi({ extract: jest.fn(async () => read()) });
    open(api);
    scan();
    await waitFor(() => expect(screen.getByLabelText('Number')).toHaveValue('AI-NUMBER'));
    expect(screen.getByText('Suggested. Was TEST-MED-2.')).toBeInTheDocument();
    expect(screen.getByText('Suggested. Was 15 Jan 2027.')).toBeInTheDocument();
    expect(screen.getByText('Suggested, not sure — check it carefully. Was Old Board.')).toBeInTheDocument();
    // the same value as before (TS): nothing was replaced, so no Undo
    expect(screen.queryByRole('button', { name: 'Undo State or country' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Undo Number' }));
    expect(screen.getByLabelText('Number')).toHaveValue('TEST-MED-2');
    expect(screen.getByLabelText('Issued by')).toHaveValue('AI Board');
    expect(screen.getByLabelText('Expires on')).toHaveValue('2029-01-31');
    expect(screen.queryByRole('button', { name: 'Undo Number' })).not.toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveFocus();
    expect(api.saveCredential).not.toHaveBeenCalled();
    expect(api.saveExtraction).not.toHaveBeenCalled();
    // Save sends the undone value, and the undone suggestion is not reported as kept
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveExtraction).toHaveBeenCalled());
    expect(api.saveCredential.mock.calls[0][0]).toEqual(expect.objectContaining({ number: 'TEST-MED-2', issuingAuthority: 'AI Board' }));
    expect(api.saveExtraction.mock.calls[0][1].fields).not.toHaveProperty('number');
  });

  it('an empty field has no Undo; a field the check refuses still has it, and its error goes with it', async () => {
    const api = fakeApi({ extract: jest.fn(async () => read()), check: jest.fn(async () => ({ errors: [{ code: 'numberRequired', field: 'number' }], warnings: [] })) });
    open(api, { existing: { ...LIC, issuingAuthority: null } });
    scan();
    const undo = await screen.findByRole('button', { name: 'Undo Number' });
    await waitFor(() => expect(screen.getByLabelText('Number')).toHaveAttribute('aria-invalid', 'true'));
    expect(screen.queryByRole('button', { name: 'Undo Issued by' })).not.toBeInTheDocument();
    expect(screen.getByText('Was TEST-MED-2.')).toBeInTheDocument();
    await userEvent.click(undo);
    expect(screen.getByLabelText('Number')).toHaveValue('TEST-MED-2');
    expect(screen.getByLabelText('Number')).not.toHaveAttribute('aria-invalid');
  });

  it('wrong document removed: Undo still there; a second document keeps the first typed value', async () => {
    const second = { ...READ, fields: { ...READ.fields, number: 'AI-SECOND' } };
    const api = fakeApi({ extract: jest.fn().mockResolvedValueOnce(read()).mockResolvedValueOnce(read(second)) });
    open(api);
    scan('wrong.pdf');
    await waitFor(() => expect(screen.getByLabelText('Number')).toHaveValue('AI-NUMBER'));
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(screen.getByText('Was TEST-MED-2.')).toBeInTheDocument();
    scan('right.pdf');
    await waitFor(() => expect(screen.getByLabelText('Number')).toHaveValue('AI-SECOND'));
    await userEvent.click(screen.getByRole('button', { name: 'Undo Number' }));
    expect(screen.getByLabelText('Number')).toHaveValue('TEST-MED-2');
  });

  it('typed while the document is being read: that is the earlier value; text in other fields is kept', async () => {
    let answer: (r: unknown) => void = () => undefined;
    const api = fakeApi({ extract: jest.fn(() => new Promise((r) => (answer = r))) });
    open(api);
    scan();
    await userEvent.clear(screen.getByLabelText('Number'));
    await userEvent.type(screen.getByLabelText('Number'), 'TYPED');
    await userEvent.type(screen.getByLabelText('Notes'), 'keep me');
    answer(read());
    await waitFor(() => expect(screen.getByLabelText('Number')).toHaveValue('AI-NUMBER'));
    expect(screen.getByLabelText('Notes')).toHaveValue('keep me');
    await userEvent.click(screen.getByRole('button', { name: 'Undo Number' }));
    expect(screen.getByLabelText('Number')).toHaveValue('TYPED');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('H15 the reference email can be copied', () => {
  const TEXT = 'To: referee.one@example.org\nSubject: Reference & letter for Test Doctor-Two\n\nDear Test Referee-One,\n\n100% fine + signed?\nThanks';
  const ask = async () => {
    staffPage({ references: [{ ...REF, status: 'not_requested' }] });
    await userEvent.click(screen.getByRole('button', { name: 'Request reference from Test Referee-One' }));
    return screen.findByRole('dialog', { name: 'Did you send it?' });
  };

  it('readMailto is the reverse of the link; an unreadable link gives nothing', () => {
    expect(readMailto(HREF)).toEqual({ to: 'referee.one@example.org', subject: 'Reference & letter for Test Doctor-Two', body: 'Dear Test Referee-One,\n\n100% fine + signed?\nThanks' });
    expect(readMailto('mailto:a@example.org')).toEqual({ to: 'a@example.org', subject: '', body: '' });
    expect(readMailto('mailto:a@example.org?body=%E0%A4%A')).toBeNull();
    expect(readMailto('https://example.org')).toBeNull();
  });

  it('does not claim the mail app opened; copies address, subject and message', async () => {
    const writeText = jest.fn(async () => undefined);
    setClipboard({ writeText });
    const sheet = await ask();
    expect(sheet).toHaveTextContent('We asked your mail app to open an email to Test Referee-One.');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Copy the text' }));
    expect(writeText).toHaveBeenCalledWith(TEXT);
    expect(await within(sheet).findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(screen.queryByTestId('mail-text')).not.toBeInTheDocument();
  });

  it.each([
    ['refused', { writeText: jest.fn(async () => Promise.reject(new Error('denied'))) }],
    ['missing', undefined],
  ])('clipboard %s: says so and shows the text to copy by hand', async (_n, clip) => {
    setClipboard(clip);
    const sheet = await ask();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Copy the text' }));
    expect(await within(sheet).findByText("Couldn't copy. Press and hold the text below to copy it.")).toBeInTheDocument();
    expect(screen.getByTestId('mail-text').textContent).toBe(TEXT);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('H17 words for "active" and "not verified"', () => {
  it('"Licence active" only for a licence; the staff row speaks of all records', () => {
    const word = (type: string) => recordStatusChip('active', type, t).text;
    expect(['medical_licence', 'nursing_licence', 'nmc_registration', 'dea', 'state_csr', 'board_certification', 'bls', 'acls', 'malpractice_insurance', 'npi', 'hospital_privileges', 'other'].map(word)).toEqual([
      'Licence active', 'Licence active', 'Registration active', 'Registration active', 'Registration active', 'Certification active', 'Certification active', 'Certification active', 'Insurance active', 'Active', 'Active', 'Active',
    ]);
    expect(recordStatusChip('suspended', 'medical_licence', t).text).toBe('Suspended');
    expect(staffStatusChip('active', t).text).toBe('Records active');
    expect(staffStatusChip(null, t).text).toBe('No records yet');
  });

  it('"Not verified yet" only without a verified date', () => {
    staffPage({ credentials: [LIC, BLS] });
    const lic = within(screen.getByRole('list', { name: 'Licences' })).getByRole('button');
    const bls = within(screen.getByRole('list', { name: 'Other credentials' })).getByRole('button');
    expect(within(lic).getByText('Not verified yet').closest('[data-level]')).toHaveAttribute('data-level', 'neutral');
    expect(within(bls).queryByText('Not verified yet')).not.toBeInTheDocument();
    expect(within(bls).getByText('Verified 15 Dec 2025')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('H22 remove with a reason chip', () => {
  const open = () => {
    const api = fakeApi();
    const onDone = jest.fn();
    renderInApp(<VoidSheet open onClose={jest.fn()} kind="credential" uuid="c1" what="BLS certification" api={api} onDone={onDone} />);
    return { api, onDone };
  };

  it('a chip is saved as its own words, and History shows them', async () => {
    const { api, onDone } = open();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Added by mistake' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(api.voidRecord).toHaveBeenCalledWith('credential', 'c1', 'Added by mistake');
    expect(changeLine({ uuid: 'h', action: 'void', field: 'voidReason', oldValue: null, newValue: 'Added by mistake' }, t)).toBe('Reason: Added by mistake');
  });

  it('Other needs typed words (spaces are not words); those words are saved, never "Other"', async () => {
    const { api } = open();
    await userEvent.click(screen.getByRole('button', { name: 'Other' }));
    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Other reason'), '   ');
    expect(screen.getByRole('button', { name: 'Remove' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Other reason'), 'Card was cancelled');
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(api.voidRecord).toHaveBeenCalledWith('credential', 'c1', 'Card was cancelled'));
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('H25 a referee who says no', () => {
  const tap = () => userEvent.click(screen.getByRole('button', { name: 'They declined: Test Referee-One' }));

  it('asks first, then saves the status only', async () => {
    const { refs, onChanged } = staffPage({ references: [REF] });
    await tap();
    const sheet = await screen.findByRole('dialog', { name: 'Did Test Referee-One decline?' });
    expect(refs.saveReference).not.toHaveBeenCalled();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }));
    expect(refs.saveReference).not.toHaveBeenCalled();
    await tap();
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'They declined' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(refs.saveReference).toHaveBeenCalledTimes(1);
    expect(refs.saveReference).toHaveBeenCalledWith({ status: 'declined' }, 'ref-1');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('a refused save says why and stays open', async () => {
    const refs = fakeRefs({ saveReference: jest.fn().mockRejectedValue(new CredError('forbidden')) });
    const { onChanged } = staffPage({ references: [REF] }, { refs });
    await tap();
    const sheet = await screen.findByRole('dialog');
    await userEvent.click(within(sheet).getByRole('button', { name: 'They declined' }));
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('Only a credentialing admin can change this.');
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('offered only on a requested reference and only with Manage; a declined one is not asked again but takes a letter', () => {
    staffPage({ references: [{ ...REF, status: 'not_requested' }, { ...REF, uuid: 'ref-2', refereeName: 'Test Referee-Two', status: 'declined' }] });
    expect(screen.queryByRole('button', { name: /They declined/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request reference from Test Referee-Two' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload letter from Test Referee-Two' })).toBeInTheDocument();
    cleanup();
    staffPage({ references: [REF] }, { canManage: false });
    expect(screen.queryByRole('button', { name: /They declined/ })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('H26 credentialing wording', () => {
  it('empty facts say "Not recorded"; the Documents hint names the button only to those who have it', () => {
    staffPage({});
    expect(screen.getAllByText('Not recorded').length).toBeGreaterThanOrEqual(5);
    expect(screen.queryByText('—')).not.toBeInTheDocument();
    expect(screen.getByText('No documents yet. Tap Upload document, or scan one when you add a licence.')).toBeInTheDocument();
    cleanup();
    staffPage({}, { canManage: false });
    expect(screen.getByText('No documents yet.')).toBeInTheDocument();
  });

  it('a document read by AI: plain words on the sheet, the model name in History', async () => {
    const doc: CredDocument = {
      uuid: 'd1', owner: { kind: 'credential', uuid: 'c-lic' }, title: 'Licence', fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 4000,
      extraction: { engine: 'medgemma', model: 'medgemma2', acceptedBy: { uuid: 'u1', display: 'Test Admin' }, acceptedOn: '2026-12-20' },
    };
    const rows = [
      { uuid: 'h1', action: 'create', field: 'fileName', oldValue: null, newValue: 'a.pdf', changedAt: '2026-12-20T09:00:00Z' },
      { uuid: 'h2', action: 'extraction', field: 'extraction', oldValue: null, newValue: '{"fields":{}}', changedAt: '2026-12-20T09:01:00Z' },
    ];
    fetchMock.mockImplementation(async (u: string) => (u === `${credBase}/document/d1/history` ? { data: { results: rows } } : { data: {} }));
    renderInApp(
      <SWRConfig value={{ provider: () => new Map() }}>
        <DocumentSheet doc={doc} canManage={false} onClose={jest.fn()} api={{ voidRecord: jest.fn() }} fetchBlob={jest.fn()} onVoided={jest.fn()} />
      </SWRConfig>,
    );
    expect(screen.getByText('Read by AI. Checked by Test Admin on 20 Dec 2026.')).toBeInTheDocument();
    expect(screen.queryByText(/medgemma/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'History' }));
    const list = await screen.findByRole('list', { name: 'Changes, newest first' });
    expect(within(list).getAllByText('AI model: medgemma2')).toHaveLength(1);
    expect(list).not.toHaveTextContent('{"fields"');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0434 a save stopped by something that is not in the form', () => {
  const base = { open: true, onClose: jest.fn(), providerUuid: 'p1', providerName: 'Test', config: CONFIG, onSaved: jest.fn() };
  it.each([
    // BUG-0475 item 3: "failed" with no answer from the server is no longer "Not saved": only when a check says so, or a 500
    ['failed, checked', new ClientUuidError('not-saved'), 'Not saved. Check the connection and try again.'],
    ['failed, 500', new CredError('failed', [], 500), 'Not saved. Check the connection and try again.'],
    ['no answer', new CredError('failed'), 'Not confirmed. The server did not answer, so this may already be saved. Your entries are kept. Tap the button again: it checks first and never saves twice.'],
    ['signIn', new CredError('signIn'), 'Not saved. Sign in again, then press Save.'],
    ['forbidden', new CredError('forbidden'), 'Not saved. Only a credentialing admin can change this.'],
  ])('%s: one sentence next to Save, no "Fix this" box', async (_kind, error, words) => {
    renderInApp(<ReferenceSheet {...base} api={fakeApi({ saveReference: jest.fn().mockRejectedValue(error) })} />);
    await userEvent.type(screen.getByLabelText('Referee name'), 'Test Referee');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByTestId('save-refused')).textContent).toBe(`⚠ ${words}`);
    expect(screen.queryByText('Fix this before saving:')).not.toBeInTheDocument();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByLabelText('Referee name')).toHaveValue('Test Referee');
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0435 Ordering card for a role that places no orders', () => {
  const api = { setPrivileges: jest.fn(), deactivate: jest.fn(), reactivate: jest.fn() };
  const NEW = 'New staff member: ordering stays off until credentialed';
  const card = (reason: string | null, persona?: string, state: 'not_credentialed' | 'deactivated' = 'not_credentialed') => {
    staffPage({ ordering: { canOrder: false, state, privileges: 'not_credentialed', reason, changedBy: null, changedAt: null } }, { justAdded: true, persona, ordering: { on: true, self: false, api } });
    return screen.getByTestId('ordering-card');
  };

  it('new clerk: says the role places no orders; no warning, nothing to mark; Deactivate and History stay', () => {
    const c = card(NEW, 'clerk');
    expect(c).toHaveTextContent('Not in this role');
    expect(c).toHaveTextContent(NO_ORDERS);
    expect(c).not.toHaveTextContent(/Not credentialed|until credentialed|can't sign/);
    expect(within(c).queryByRole('button', { name: /Mark/ })).not.toBeInTheDocument();
    expect(within(c).getByRole('button', { name: 'Deactivate' })).toBeInTheDocument();
    expect(within(c).getByRole('button', { name: 'Ordering history' })).toBeInTheDocument();
  });

  it.each([
    ['clerk, marked by someone', 'Under review', 'clerk'],
    ['clerk, no reason stored', null, 'clerk'],
    ['new doctor', NEW, 'doctor'],
    ['role not known', NEW, undefined],
  ])('%s: Not credentialed still shows', (_n, reason, persona) => {
    const c = card(reason, persona);
    expect(c).toHaveTextContent('Not credentialed');
    expect(within(c).getByRole('button', { name: 'Mark credentialed' })).toBeInTheDocument();
  });

  it('deactivated clerk: Deactivated still shows, even with the new-staff reason', () => {
    const c = card(NEW, 'clerk', 'deactivated');
    expect(c).toHaveTextContent('Deactivated');
    expect(within(c).getByRole('button', { name: 'Reactivate' })).toBeInTheDocument();
  });

  it('the phone knows the reason exactly as the server writes it', () => {
    const java = fs.readFileSync(
      path.join(__dirname, '../../../../backend-modules/agenticmrs-episodes/api/src/main/java/org/openmrs/module/agenticmrsepisodes/api/credentialing/CredentialingServiceImpl.java'),
      'utf8',
    );
    expect(java).toContain(`NEW_STAFF_REASON = "${NEW_STAFF_REASON}"`);
  });
});

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { renderInApp } from '../test-utils/render';
import { ok } from '../design-gallery/fixtures';
import { SettingsView } from '../screens/settings.component';
import { mockEngineSettingsClient } from '../assistant/settings-client';
import {
  type AlertItem,
  type AlertsReply,
  type CredConfig,
  type ExtractReply,
  type ProviderDetail,
  type ProviderRow,
  MANAGE_CREDENTIALS,
  VIEW_CREDENTIALS,
  buildMailto,
  canManageCredentials,
  canViewCredentials,
  checkDocumentFile,
  credBase,
  documentFileUrl,
  extractCredential,
  getMailto,
  sortAlerts,
  todayIso,
  typeFromDocType,
} from '../resources/credentialing.resource';
import CredentialingEntry, { CredentialingEntryView } from './settings-entry.component';
import CredentialingHomeScreen, { CredentialingHomeView } from './credentialing-home.component';
import { DocumentSheet, type RefApi, StaffDetailView } from './staff-detail.component';
import { type CredApi, CredentialSheet, keptSuggestion, suggestionFrom } from './credential-sheets.component';

// TASK-0077 Credentialing phone screens. FICTITIOUS staff only (knowledgebase/credentialing/providers.json style:
// "Test Doctor-Two", TEST- numbers, example.org addresses). No real people, no real licence or DEA numbers.

const fetchMock = openmrsFetch as jest.Mock;
const sessionMock = useSession as jest.Mock;

const session = (privileges: Array<string> | undefined, roles: Array<string> = []) =>
  sessionMock.mockReturnValue({
    authenticated: true,
    user: {
      display: 'admin',
      person: { display: 'Super Admin' },
      privileges: privileges?.map((p) => ({ display: p, name: p })),
      roles: roles.map((r) => ({ display: r, name: r })),
    },
  });

const CONFIG: CredConfig = {
  configured: true,
  kbStatus: 'draft',
  types: [
    { id: 'medical_licence', label: 'State medical licence', numberCheck: 'none', numberRequired: true, jurisdiction: 'required', expires: 'required', schedules: false, providerSummary: 'licence' },
    { id: 'dea', label: 'DEA registration', numberCheck: 'dea', numberRequired: true, jurisdiction: 'required', expires: 'required', schedules: true, providerSummary: null },
    { id: 'board_certification', label: 'Board certification', numberCheck: 'none', numberRequired: false, jurisdiction: 'none', expires: 'optional', schedules: false, providerSummary: null },
    { id: 'npi', label: 'NPI', numberCheck: 'npi', numberRequired: true, jurisdiction: 'none', expires: 'none', schedules: false, providerSummary: 'npi' },
    { id: 'malpractice_insurance', label: 'Malpractice (professional liability) insurance', numberCheck: 'none', numberRequired: false, jurisdiction: 'optional', expires: 'required', schedules: false, providerSummary: null },
  ],
  statuses: ['active', 'pending', 'expired', 'suspended', 'revoked'],
  verificationMethods: [
    { id: 'primary_source', label: 'Primary source' },
    { id: 'manual', label: 'Manual' },
  ],
  deaSchedules: ['2', '2N', '3', '3N', '4', '5'],
  applicationKinds: [{ id: 'recredentialing', label: 'Recredentialing' }],
  applicationStatuses: ['draft', 'submitted', 'in_review', 'approved', 'denied', 'withdrawn'],
  referenceStatuses: ['not_requested', 'requested', 'received', 'declined'],
  alerts: { thresholdsDays: [90, 60, 30], includeExpired: true },
  documents: { maxBytes: 10_485_760, mimeTypes: ['application/pdf', 'image/jpeg', 'image/png'] },
};

const P2 = { uuid: 'prov-0002', display: 'Test Doctor-Two', identifier: 'AMRS-DR-0002' };
const P3 = { uuid: 'prov-0003', display: 'Test Doctor-Three', identifier: 'AMRS-DR-0003' };
const P4 = { uuid: 'prov-0004', display: 'Test Nurse-Two', identifier: 'AMRS-NU-0002' };

const alert = (over: Partial<AlertItem>): AlertItem => ({
  kind: 'credential',
  level: '90',
  daysLeft: 80,
  dueOn: '2027-03-14',
  provider: P2,
  record: { uuid: `r-${Math.random()}`, type: 'medical_licence', label: 'State medical licence', number: 'TEST-MED-000002' },
  ...over,
});

const ALERTS: AlertsReply = {
  today: '2026-12-24',
  thresholdsDays: [90, 60, 30],
  counts: { expired: 1, d30: 1, d60: 1, d90: 1, total: 4 },
  // deliberately NOT in order: the phone sorts too
  results: [
    alert({ level: '90', daysLeft: 80, record: { uuid: 'a90', label: 'BLS certification' }, provider: P4 }),
    alert({ level: '30', daysLeft: 22, record: { uuid: 'a30', type: 'dea', label: 'DEA registration', number: 'AT1234563' } }),
    alert({ kind: 'application', level: '60', daysLeft: 45, record: { uuid: 'a60', kind: 'recredentialing', label: 'Recredentialing' }, provider: P3 }),
    alert({ level: 'expired', daysLeft: -24, record: { uuid: 'aex', label: 'State medical licence', number: 'TEST-MED-000003' }, provider: P3 }),
  ],
};

const ROWS: Array<ProviderRow> = [
  { provider: P2, status: 'active', nextDue: { date: '2027-01-15', daysLeft: 22, kind: 'credential', label: 'DEA registration' }, alertLevel: '30' },
  { provider: P3, status: 'expired', nextDue: { date: '2026-11-30', daysLeft: -24, kind: 'credential', label: 'State medical licence' }, alertLevel: 'expired' },
  { provider: P4, status: 'pending', nextDue: null, alertLevel: null },
];

const DETAIL: ProviderDetail = {
  provider: P2,
  summary: { licenseNumber: 'TEST-MED-000002', licenseAuthority: 'Test Medical Council', licenseExpiry: '2027-01-15', credentialStatus: 'verified', npi: null, verifiedOn: '2026-11-15' },
  credentials: [
    { uuid: 'c-lic', type: 'medical_licence', typeLabel: 'State medical licence', number: 'TEST-MED-000002', jurisdiction: 'TS', expiresOn: '2027-01-15', status: 'active', effectiveStatus: 'active', daysLeft: 22, alertLevel: '30' },
    { uuid: 'c-dea', type: 'dea', typeLabel: 'DEA registration', number: 'AT1234563', jurisdiction: 'TS', expiresOn: '2026-12-01', status: 'active', effectiveStatus: 'expired', daysLeft: -23, alertLevel: 'expired', deaSchedules: ['2', '3'] },
    { uuid: 'c-board', type: 'board_certification', typeLabel: 'Board certification', issuingAuthority: 'Test Board of Surgery', expiresOn: null, status: 'active', daysLeft: null },
  ],
  applications: [{ uuid: 'app-1', kind: 'recredentialing', kindLabel: 'Recredentialing', organisation: 'Test City Hospital', status: 'submitted', nextDueOn: '2027-02-07', daysLeft: 45, alertLevel: '60' }],
  references: [
    { uuid: 'ref-1', refereeName: 'Test Referee-One', refereeRole: 'Head of Surgery, Test City Hospital', refereeEmail: 'referee.one@example.org', status: 'not_requested' },
    { uuid: 'ref-2', refereeName: 'Test Referee-Two', refereeEmail: null, status: 'not_requested' },
  ],
  documents: [
    { uuid: 'doc-1', owner: { kind: 'credential', uuid: 'c-lic' }, title: 'State medical licence', fileName: 'licence.pdf', mimeType: 'application/pdf', sizeBytes: 245_000, dateCreated: '2026-12-20T10:00:00+00:00', extraction: { engine: 'medgemma', model: 'medgemma2', acceptedBy: { uuid: 'u1', display: 'Super Admin' }, acceptedOn: '2026-12-20' } },
  ],
};

const fileOf = (name: string, type: string, size: number) => {
  const f = new File(['%PDF-1.4'], name, { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};

type Mocked<A> = A & { [K in keyof A]: A[K] & jest.Mock };
function fakeApi(over: Partial<CredApi> = {}): Mocked<CredApi> {
  return {
    check: jest.fn(async () => ({ errors: [], warnings: [] })),
    saveCredential: jest.fn(async (b: { uuid?: string }) => ({ uuid: b.uuid ?? 'saved-uuid' })),
    saveApplication: jest.fn(async () => ({ uuid: 'app-new' })),
    saveReference: jest.fn(async () => ({ uuid: 'ref-new' })),
    upload: jest.fn(async () => ({ uuid: 'doc-new' })),
    saveExtraction: jest.fn(async () => ({ uuid: 'doc-new' })),
    extract: jest.fn(),
    voidRecord: jest.fn(async () => undefined),
    ...over,
  } as unknown as Mocked<CredApi>;
}

beforeEach(() => {
  fetchMock.mockReset();
  session([VIEW_CREDENTIALS, MANAGE_CREDENTIALS]);
});

// ---------------------------------------------------------------------------------------------------------------
describe('privileges (strict: unknown = hidden)', () => {
  it('View / Manage only with the privilege; System Developer passes; no privilege list = no', () => {
    expect(canViewCredentials(undefined)).toBe(false);
    expect(canViewCredentials({ roles: [] })).toBe(false);
    expect(canViewCredentials({ privileges: [] })).toBe(false);
    expect(canViewCredentials({ privileges: [{ display: VIEW_CREDENTIALS }] })).toBe(true);
    expect(canManageCredentials({ privileges: [{ display: VIEW_CREDENTIALS }] })).toBe(false);
    expect(canManageCredentials({ privileges: [{ display: VIEW_CREDENTIALS }, { display: MANAGE_CREDENTIALS }] })).toBe(true);
    // Manage without View is not enough (every path needs View)
    expect(canManageCredentials({ privileges: [{ display: MANAGE_CREDENTIALS }] })).toBe(false);
    expect(canManageCredentials({ privileges: [], roles: [{ display: 'System Developer' }] })).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('Settings › Credentialing entry', () => {
  it('not shown and nothing fetched without View Credentials', async () => {
    session(['Get Patients']);
    renderInApp(<CredentialingEntry />, '/settings');
    expect(screen.queryByText('Credentialing')).not.toBeInTheDocument();
    expect(screen.queryByText('Staff administration')).not.toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/credentialing'))).toBe(false);
  });

  it('a session with no privilege list (unknown) does not see it either', () => {
    sessionMock.mockReturnValue({ authenticated: true, user: { display: 'x' } });
    renderInApp(<CredentialingEntry />, '/settings');
    expect(screen.queryByText('Credentialing')).not.toBeInTheDocument();
  });

  it('with the privilege: row under Staff administration with the alert count badge (icon + word), opens the home', async () => {
    session([VIEW_CREDENTIALS]);
    fetchMock.mockImplementation(async (url: string) => (String(url).includes('/credentialing/alerts') ? { data: ALERTS } : { data: {} }));
    renderInApp(<CredentialingEntry />, '/settings');
    const row = await screen.findByRole('button', { name: 'Credentialing, 4 due for renewal' });
    expect(row).toHaveTextContent('4 due');
    expect(within(row).getByText('4 due').closest('[data-level]')).toHaveAttribute('data-level', 'critical');
    expect(fetchMock.mock.calls[0][0]).toBe(`${credBase}/alerts`);
    await userEvent.click(row);
    expect(screen.getByTestId('location')).toHaveTextContent('/settings/credentialing');
  });

  it('no badge when nothing is due; warning badge when nothing has expired', () => {
    const { unmount } = renderInApp(<CredentialingEntryView alerts={ok({ ...ALERTS, counts: { expired: 0, d30: 0, d60: 0, d90: 0, total: 0 }, results: [] })} onOpen={jest.fn()} />);
    expect(screen.getByRole('button', { name: 'Credentialing' })).not.toHaveTextContent('due');
    unmount();
    renderInApp(<CredentialingEntryView alerts={ok({ ...ALERTS, counts: { expired: 0, d30: 2, d60: 0, d90: 0, total: 2 } })} onOpen={jest.fn()} />);
    expect(screen.getByText('2 due').closest('[data-level]')).toHaveAttribute('data-level', 'warning');
  });

  it('SettingsView shows the entry above the assistant engine', async () => {
    renderInApp(
      <SettingsView
        settings={ok(await mockEngineSettingsClient().get(false))}
        onChoose={jest.fn()}
        onRefresh={jest.fn()}
        credentialing={<CredentialingEntryView alerts={ok(ALERTS)} onOpen={jest.fn()} />}
      />,
      '/settings',
    );
    const headings = screen.getAllByRole('heading').map((h) => h.textContent);
    expect(headings.indexOf('Staff administration')).toBeLessThan(headings.findIndex((h) => h?.startsWith('Assistant engine')));
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('Credentialing home', () => {
  it('sortAlerts: expired first, then ≤30, ≤60, ≤90; soonest first inside a level', () => {
    const out = sortAlerts([
      ...ALERTS.results,
      alert({ level: '30', daysLeft: 5, record: { uuid: 'a30b', label: 'ACLS certification' } }),
      alert({ level: 'expired', daysLeft: -100, record: { uuid: 'aexb', label: 'BLS certification' } }),
    ]);
    expect(out.map((a) => a.record.uuid)).toEqual(['aexb', 'aex', 'a30b', 'a30', 'a60', 'a90']);
  });

  it('alerts come first, in order and in plain words; then staff with status chips', () => {
    const onOpen = jest.fn();
    renderInApp(<CredentialingHomeView alerts={ok({ ...ALERTS, results: sortAlerts(ALERTS.results) })} providers={ok(ROWS)} onOpen={onOpen} />, '/settings/credentialing');
    const lists = screen.getAllByRole('list');
    const alertRows = within(screen.getByRole('list', { name: 'Due for renewal' })).getAllByRole('button');
    expect(alertRows.map((r) => r.querySelector('b')?.textContent)).toEqual([
      'State medical licence for Test Doctor-Three expired 24 days ago.',
      'DEA registration for Test Doctor-Two expires in 22 days.',
      'Recredentialing for Test Doctor-Three is due in 45 days.',
      'BLS certification for Test Nurse-Two expires in 80 days.',
    ]);
    expect(within(alertRows[0]).getByText('Expired').closest('[data-level]')).toHaveAttribute('data-level', 'critical');
    expect(within(alertRows[1]).getByText('Within 30 days')).toBeInTheDocument();
    expect(screen.getByText('1 expired · 1 within 30 days · 1 within 60 days · 1 within 90 days.')).toBeInTheDocument();
    // alerts list is before the staff list
    expect(lists[0]).toHaveAccessibleName('Due for renewal');
    const staff = within(screen.getByRole('list', { name: 'Staff' })).getAllByRole('button');
    expect(staff).toHaveLength(3);
    expect(staff[0]).toHaveTextContent('Records active');
    expect(staff[0]).not.toHaveTextContent('Licence active');
    expect(staff[0]).toHaveTextContent('Within 30 days');
    expect(staff[1]).toHaveTextContent('Expired');
    expect(staff[2]).toHaveTextContent('Pending');
    fireEvent.click(alertRows[1]);
    expect(onOpen).toHaveBeenCalledWith('prov-0002', { kind: 'credential', uuid: 'a30' });
  });

  it('search filters by name or ID; no match says so', async () => {
    renderInApp(<CredentialingHomeView alerts={ok(ALERTS)} providers={ok(ROWS)} onOpen={jest.fn()} />);
    const box = screen.getByRole('searchbox', { name: 'Search staff' });
    await userEvent.type(box, 'nu-0002');
    expect(within(screen.getByRole('list', { name: 'Staff' })).getAllByRole('button')).toHaveLength(1);
    await userEvent.clear(box);
    await userEvent.type(box, 'zzz');
    expect(screen.getByText('No staff match “zzz”.')).toBeInTheDocument();
  });

  it('empty alerts: says nothing expires in the next 90 days', () => {
    renderInApp(<CredentialingHomeView alerts={ok({ ...ALERTS, counts: { expired: 0, d30: 0, d60: 0, d90: 0, total: 0 }, results: [] })} providers={ok(ROWS)} onOpen={jest.fn()} />);
    expect(screen.getByText('Nothing expires in the next 90 days.')).toBeInTheDocument();
  });

  it('without View Credentials the screen says so and asks the server nothing', async () => {
    session(['Get Providers']);
    renderInApp(<CredentialingHomeScreen />, '/settings/credentialing');
    expect(screen.getByText('Not available for your role.')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------------------------
const refsApi = (over: Partial<RefApi> = {}): Mocked<RefApi> =>
  ({
    getMailto: jest.fn(async () => ({ href: 'mailto:referee.one@example.org?subject=S&body=B', to: 'referee.one@example.org', subject: 'S', body: 'B', replyToMissing: false })),
    markRequested: jest.fn(async () => ({})),
    upload: jest.fn(async () => ({ uuid: 'doc-letter' })),
    saveReference: jest.fn(async () => ({})),
    fetchBlob: jest.fn(async () => new Blob(['x'], { type: 'image/png' })),
    ...over,
  }) as unknown as Mocked<RefApi>;

function renderDetail(opts: { manage?: boolean; api?: CredApi; refs?: RefApi; openUrl?: jest.Mock; onChanged?: jest.Mock; extract?: 'on' | 'off' } = {}) {
  const api = opts.api ?? fakeApi();
  const refs = opts.refs ?? refsApi();
  const openUrl = opts.openUrl ?? jest.fn();
  const onChanged = opts.onChanged ?? jest.fn();
  renderInApp(
    <StaffDetailView detail={ok(DETAIL)} config={ok(CONFIG)} canManage={opts.manage ?? true} extractFeature={opts.extract ?? 'on'} api={api} refs={refs} openUrl={openUrl} onChanged={onChanged} />,
    '/settings/credentialing/prov-0002',
  );
  return { api, refs, openUrl, onChanged };
}

describe('Staff detail', () => {
  it('sections for licences, DEA, board certifications, other, applications, references, documents; each item with expiry + status', () => {
    renderDetail();
    for (const h of ['Licences', 'DEA and controlled substances', 'Board certifications', 'Other credentials', 'Applications', 'References', 'Documents']) {
      expect(screen.getByRole('heading', { name: new RegExp(`^${h}`) })).toBeInTheDocument();
    }
    const lic = within(screen.getByRole('list', { name: 'Licences' })).getByRole('button');
    expect(lic).toHaveTextContent('15 Jan 2027');
    expect(lic).toHaveTextContent('Expires in 22 days');
    expect(lic).toHaveTextContent('Licence active');
    expect(lic).toHaveTextContent('Within 30 days');
    const dea = within(screen.getByRole('list', { name: 'DEA and controlled substances' })).getByRole('button');
    expect(dea).toHaveTextContent('Expired 23 days ago');
    expect(dea).toHaveTextContent('Schedules 2, 3');
    expect(within(dea).getByText('Expired').closest('[data-level]')).toHaveAttribute('data-level', 'critical');
    expect(within(screen.getByRole('list', { name: 'Board certifications' })).getByRole('button')).toHaveTextContent('No expiry date');
    expect(screen.getByText('No other credentials yet (NPI, insurance, BLS, ACLS).')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Applications' })).getByRole('button')).toHaveTextContent('Due in 45 days');
    expect(screen.getByText('1 expired, 2 due soon. Renew or update them.')).toBeInTheDocument();
    expect(screen.getByText('Read by AI, checked by Super Admin')).toBeInTheDocument();
  });

  it('without Manage Credentials: no Add, no Request reference, no Upload letter, rows are not editable (a row opens its History, read only)', async () => {
    fetchMock.mockResolvedValue({ data: { results: [] } });
    renderDetail({ manage: false });
    expect(screen.queryByRole('button', { name: /^Add/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Request reference/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Upload letter/ })).not.toBeInTheDocument();
    await userEvent.click(within(screen.getByRole('list', { name: 'Licences' })).getByRole('button'));
    expect(await screen.findByRole('dialog', { name: 'History' })).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([u]) => u)).toContain(`${credBase}/credential/c-lic/history`);
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Number')).not.toBeInTheDocument();
  });

  it('with Manage: Add on every section, Request reference only when the referee has an email', () => {
    renderDetail();
    expect(screen.getByRole('button', { name: 'Add to Licences' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add to DEA and controlled substances' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add reference' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request reference from Test Referee-One' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Request reference from Test Referee-Two' })).not.toBeInTheDocument();
    expect(screen.getByText('Add an email to request it.')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('References: mailto + "Did you send it?"', () => {
  it('buildMailto: RFC 6068, address kept, subject and body percent-encoded, line breaks as CRLF', () => {
    const href = buildMailto(' referee.one@example.org ', 'Professional reference request for Test Doctor-Two', 'Dear Test Referee-One,\n\nQ&A: 100% fine? Reply to admin@example.org.\nThanks');
    expect(href).toBe(
      'mailto:referee.one@example.org?subject=Professional%20reference%20request%20for%20Test%20Doctor-Two' +
        '&body=Dear%20Test%20Referee-One%2C%0D%0A%0D%0AQ%26A%3A%20100%25%20fine%3F%20Reply%20to%20admin%40example.org.%0D%0AThanks',
    );
    // nothing un-encoded that would break the header fields
    expect(href.split('?')[1]).not.toMatch(/[\s&]body=.*[\n ]/);
  });

  it('getMailto: one GET of the server template (Manage), href rebuilt from to / subject / body; nothing is POSTed', async () => {
    fetchMock.mockResolvedValue({
      data: {
        href: 'mailto:referee.one@example.org?subject=x',
        to: 'referee.one@example.org',
        subject: 'Professional reference request for Test Doctor-Two',
        body: 'Dear Test Referee-One,\n\nPlease reply to admin@example.org.',
        replyTo: 'admin@example.org',
        replyToMissing: false,
      },
    });
    const m = await getMailto('ref-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`${credBase}/reference/ref-1/mailto`);
    expect(fetchMock.mock.calls[0][1]?.method ?? 'GET').toBe('GET');
    expect(m.href).toBe(
      'mailto:referee.one@example.org?subject=Professional%20reference%20request%20for%20Test%20Doctor-Two&body=Dear%20Test%20Referee-One%2C%0D%0A%0D%0APlease%20reply%20to%20admin%40example.org.',
    );
  });

  it('Request reference opens the mailto link, then asks "Did you send it?": Not yet saves nothing; Yes marks it requested today', async () => {
    const { refs, openUrl, onChanged } = renderDetail();
    await userEvent.click(screen.getByRole('button', { name: 'Request reference from Test Referee-One' }));
    expect(refs.getMailto).toHaveBeenCalledWith('ref-1');
    expect(openUrl).toHaveBeenCalledWith('mailto:referee.one@example.org?subject=S&body=B');
    expect(await screen.findByRole('heading', { name: 'Did you send it?' })).toBeInTheDocument();
    expect(refs.markRequested).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Not yet' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Did you send it?' })).not.toBeInTheDocument());
    expect(refs.markRequested).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Request reference from Test Referee-One' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Yes, I sent it' }));
    await waitFor(() => expect(refs.markRequested).toHaveBeenCalledWith('ref-1', todayIso()));
    expect(onChanged).toHaveBeenCalled();
  });

  it('Upload letter: refuses a wrong file on the phone; a good one is stored on the reference and marks it received', async () => {
    const { refs } = renderDetail();
    const input = screen.getByLabelText('Reference letter file');
    await userEvent.click(screen.getByRole('button', { name: 'Upload letter from Test Referee-One' }));
    fireEvent.change(input, { target: { files: [fileOf('letter.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 2000)] } });
    expect(refs.upload).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Upload letter from Test Referee-One' }));
    fireEvent.change(input, { target: { files: [fileOf('letter.pdf', 'application/pdf', 2000)] } });
    await waitFor(() => expect(refs.saveReference).toHaveBeenCalledWith({ status: 'received', receivedOn: todayIso() }, 'ref-1'));
    expect(refs.upload).toHaveBeenCalledWith(expect.objectContaining({ provider: 'prov-0002', owner: { kind: 'reference', uuid: 'ref-1' } }));
  });
});

// ---------------------------------------------------------------------------------------------------------------
const READ: ExtractReply = {
  readable: true,
  fields: {
    doc_type: 'dea_registration',
    number: 'AT1234563',
    holder_name: 'Test Doctor-Two',
    issuing_authority: 'Drug Enforcement Administration',
    jurisdiction: 'TS',
    issued_on: '2024-02-01',
    expires_on: '2027-01-31',
    dea_schedules: ['2', '2N', '3'],
  },
  confidence: { doc_type: 0.95, number: 0.92, holder_name: 0.9, issuing_authority: 0.95, jurisdiction: 0.55, issued_on: 0.9, expires_on: 0.88, dea_schedules: 0.8 },
  engine: 'medgemma',
  model: 'medgemma2:latest',
  local: true,
};

function renderSheet(api: CredApi, extractFeature: 'on' | 'off' = 'on', onSaved = jest.fn()) {
  renderInApp(
    <CredentialSheet open onClose={jest.fn()} providerUuid="prov-0002" providerName="Test Doctor-Two" config={CONFIG} group="dea" extractFeature={extractFeature} api={api} onSaved={onSaved} />,
  );
  return onSaved;
}

describe('Add credential sheet: Scan document + AI pre-fill', () => {
  it('"Scan document" is the first action; the file input takes PDF / JPG / PNG', () => {
    renderSheet(fakeApi());
    const buttons = within(screen.getByRole('dialog')).getAllByRole('button');
    // first action in the body after the sheet's own close control
    expect(buttons.find((b) => /Scan document|Add DEA/.test(b.textContent ?? ''))).toHaveTextContent('Scan document');
    expect(screen.getByLabelText('Document file')).toHaveAttribute('accept', 'application/pdf,image/jpeg,image/png');
    expect(screen.getByLabelText('Document file')).not.toHaveAttribute('capture');
  });

  it('refuses a file over 10 MB or of another type on the phone: nothing is sent to the AI or the server', () => {
    const api = fakeApi();
    renderSheet(api);
    const input = screen.getByLabelText('Document file');
    fireEvent.change(input, { target: { files: [fileOf('big.pdf', 'application/pdf', 10_485_761)] } });
    expect(screen.getByRole('alert')).toHaveTextContent('This file is too big. The limit is 10 MB.');
    fireEvent.change(input, { target: { files: [fileOf('scan.heic', 'image/heic', 2000)] } });
    expect(screen.getByRole('alert')).toHaveTextContent('Use a PDF, JPG or PNG file.');
    expect(api.extract).not.toHaveBeenCalled();
    expect(api.upload).not.toHaveBeenCalled();
  });

  it('checkDocumentFile: size, type (from the name when the browser gives none), empty', () => {
    expect(checkDocumentFile({ name: 'a.pdf', type: 'application/pdf', size: 10_485_760 })).toBeNull();
    expect(checkDocumentFile({ name: 'a.pdf', type: 'application/pdf', size: 10_485_761 })).toBe('size');
    expect(checkDocumentFile({ name: 'a.JPG', type: '', size: 10 })).toBeNull();
    expect(checkDocumentFile({ name: 'a.jpg', type: 'image/jpg', size: 10 })).toBeNull();
    expect(checkDocumentFile({ name: 'a.gif', type: 'image/gif', size: 10 })).toBe('type');
    expect(checkDocumentFile({ name: 'a.pdf', type: 'application/pdf', size: 0 })).toBe('empty');
  });

  it('the AI pre-fill fills the form marked "Suggested — check it", highlights low confidence, runs the checks, and saves NOTHING on its own', async () => {
    const api = fakeApi({ extract: jest.fn(async () => ({ kind: 'read' as const, reply: READ })) });
    const onSaved = renderSheet(api);
    fireEvent.change(screen.getByLabelText('Document file'), { target: { files: [fileOf('dea.pdf', 'application/pdf', 50_000)] } });
    await waitFor(() => expect(screen.getByLabelText('DEA number')).toHaveValue('AT1234563'));
    expect(api.extract).toHaveBeenCalledWith(expect.any(File), 'application/pdf', expect.anything());
    expect(screen.getByLabelText('Issued by')).toHaveValue('Drug Enforcement Administration');
    expect(screen.getByLabelText('Expires on')).toHaveValue('2027-01-31');
    expect(screen.getAllByText('Suggested — check it').length).toBeGreaterThanOrEqual(4);
    // jurisdiction 0.55 < 0.7: highlighted, in words too
    const j = screen.getByLabelText('State or country');
    expect(j).toHaveValue('TS');
    expect(j.closest('div[class*="fieldWrap"]')).toHaveTextContent('Suggested, not sure — check it carefully');
    expect(screen.getByText('Name on the document: Test Doctor-Two')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Schedule 2' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Schedule 4' })).toHaveAttribute('aria-pressed', 'false');
    // deterministic checks ran (saves nothing), with the holder name for the name check
    await waitFor(() => expect(api.check).toHaveBeenCalledWith(expect.objectContaining({ type: 'dea', number: 'AT1234563', holderName: 'Test Doctor-Two', provider: 'prov-0002' })));
    await new Promise((r) => setTimeout(r, 30));
    expect(api.saveCredential).not.toHaveBeenCalled();
    expect(api.upload).not.toHaveBeenCalled();
    expect(api.saveExtraction).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();

    // the admin edits one field, keeps the rest, and presses Save
    await userEvent.clear(screen.getByLabelText('State or country'));
    await userEvent.type(screen.getByLabelText('State or country'), 'TX');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const body = api.saveCredential.mock.calls[0][0];
    expect(body).toEqual(expect.objectContaining({ provider: 'prov-0002', type: 'dea', number: 'AT1234563', jurisdiction: 'TX', expiresOn: '2027-01-31', deaSchedules: ['2', '2N', '3'], status: 'active' }));
    expect(body.uuid).toMatch(/^[0-9a-f-]{36}$/);
    expect(api.upload).toHaveBeenCalledWith(expect.objectContaining({ provider: 'prov-0002', owner: { kind: 'credential', uuid: body.uuid } }));
    // the extraction is stored with the suggestions the admin KEPT (jurisdiction was changed: not in it)
    const [docUuid, x] = api.saveExtraction.mock.calls[0];
    expect(docUuid).toBe('doc-new');
    expect(x.engine).toBe('medgemma');
    expect(x.fields).toEqual(expect.objectContaining({ type: 'dea', number: 'AT1234563', expiresOn: '2027-01-31', holderName: 'Test Doctor-Two' }));
    expect(x.fields).not.toHaveProperty('jurisdiction');
  });

  it('keptSuggestion: nothing kept = no extraction stored (accepted only when the admin kept a suggestion)', () => {
    const s = suggestionFrom(READ, { type: 'dea', number: '', issuingAuthority: '', jurisdiction: '', issuedOn: '', expiresOn: '', status: 'active', verifiedOn: '', verificationMethod: '', deaSchedules: [], notes: '' }, CONFIG);
    const changed = { type: 'dea', number: 'AB0000000', issuingAuthority: 'x', jurisdiction: 'y', issuedOn: '2024-01-01', expiresOn: '2028-01-01', status: 'active', verifiedOn: '', verificationMethod: '', deaSchedules: ['5'], notes: '' };
    expect(keptSuggestion(s, changed)).toBeNull();
    expect(keptSuggestion(null, changed)).toBeNull();
  });

  it('typeFromDocType: only unambiguous types are suggested', () => {
    expect(typeFromDocType('dea_registration', undefined, CONFIG.types)).toBe('dea');
    expect(typeFromDocType('licence', undefined, CONFIG.types)).toBeUndefined();
    expect(typeFromDocType('licence', 'medical_licence', CONFIG.types)).toBe('medical_licence');
    expect(typeFromDocType('unknown', 'dea', CONFIG.types)).toBeUndefined();
  });

  it('server check errors are all shown and block Save; warnings show once, then "Save anyway" saves', async () => {
    const check = jest
      .fn()
      .mockResolvedValueOnce({ errors: [{ code: 'deaCheckDigit', field: 'number' }, { code: 'expiryBeforeIssue', field: 'expiresOn' }, { code: 'schedulesRequired' }], warnings: [] })
      .mockResolvedValue({ errors: [], warnings: [{ code: 'duplicateActive' }] });
    const api = fakeApi({ check });
    const onSaved = renderSheet(api);
    await userEvent.type(screen.getByLabelText('DEA number'), 'AT1234560');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    // BUG-0382: field errors are in "Fix this before saving:" AND under their field
    expect(await screen.findAllByText("This DEA number's last digit doesn't match. Check the number on the certificate.")).toHaveLength(2);
    expect(screen.getAllByText('The expiry date must be after the issue date.')).toHaveLength(2);
    expect(screen.getByText('Choose at least one schedule.')).toBeInTheDocument();
    expect(screen.getByTestId('save-refused')).toHaveTextContent('Not saved. Fix the 3 problems listed at the top, then press Save.');
    expect(screen.getByLabelText('DEA number')).toHaveAttribute('aria-invalid', 'true');
    expect(api.saveCredential).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('There is already an active record of this type for this person. Saving adds another one.')).toBeInTheDocument();
    expect(api.saveCredential).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Save anyway' }));
    await waitFor(() => expect(api.saveCredential).toHaveBeenCalledTimes(1));
    expect(onSaved).toHaveBeenCalled();
    // no file picked: no upload, no extraction
    expect(api.upload).not.toHaveBeenCalled();
    expect(api.saveExtraction).not.toHaveBeenCalled();
  });

  it('a refused save (400 globalErrors) lists every server check', async () => {
    const { CredError } = jest.requireActual('../resources/credentialing.resource');
    const api = fakeApi({ saveCredential: jest.fn(async () => Promise.reject(new CredError('invalid', [{ code: 'npiCheckDigit', field: 'number' }, { code: 'issuedInFuture', field: 'issuedOn' }]))) });
    renderSheet(api);
    await userEvent.type(screen.getByLabelText('DEA number'), 'AT1234563');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findAllByText("This NPI's last digit doesn't match. Check the number.")).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('The issue date cannot be in the future.').length).toBeGreaterThanOrEqual(1);
  });

  it('reading off on the server: the file is attached, no AI call, the admin fills the form', () => {
    const api = fakeApi();
    renderSheet(api, 'off');
    fireEvent.change(screen.getByLabelText('Document file'), { target: { files: [fileOf('dea.png', 'image/png', 5000)] } });
    expect(screen.getByText('dea.png')).toBeInTheDocument();
    expect(screen.getByText('Reading documents is off on this server. Fill in the form; the file is saved with it.')).toBeInTheDocument();
    expect(api.extract).not.toHaveBeenCalled();
  });

  it('a printed date the gateway could not parse for sure is shown as printed; the admin enters it', async () => {
    const reply = { ...READ, fields: { ...READ.fields, expires_on: null }, printed: { issued_on: null, expires_on: '03/04/2028' } };
    const api = fakeApi({ extract: jest.fn(async () => ({ kind: 'read' as const, reply })) });
    renderSheet(api);
    fireEvent.change(screen.getByLabelText('Document file'), { target: { files: [fileOf('dea.jpg', 'image/jpeg', 5000)] } });
    expect(await screen.findByText('Printed on the document: 03/04/2028. Enter the date.')).toBeInTheDocument();
    expect(screen.getByLabelText('Expires on')).toHaveValue('');
  });

  it('unreadable document: says so, fills nothing', async () => {
    const api = fakeApi({ extract: jest.fn(async () => ({ kind: 'read' as const, reply: { ...READ, readable: false, fields: {} } })) });
    renderSheet(api);
    fireEvent.change(screen.getByLabelText('Document file'), { target: { files: [fileOf('blank.jpg', 'image/jpeg', 5000)] } });
    expect(await screen.findByText("Couldn't read this document. Fill in the form; the file is still attached.")).toBeInTheDocument();
    expect(screen.getByLabelText('DEA number')).toHaveValue('');
    expect(screen.queryByText('Suggested — check it')).not.toBeInTheDocument();
  });
});

describe('extractCredential client (ai-gateway only)', () => {
  it('POSTs the raw file with its own Content-Type to {gateway}/credential-extract; maps refusals', async () => {
    fetchMock.mockResolvedValueOnce({ data: { ...READ } });
    const f = fileOf('dea.pdf', 'application/pdf', 100);
    const out = await extractCredential('/agenticmrs-ai/v1/', f, 'application/pdf');
    expect(fetchMock.mock.calls[0][0]).toBe('/agenticmrs-ai/v1/credential-extract');
    expect(fetchMock.mock.calls[0][1]).toEqual(expect.objectContaining({ method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: f }));
    expect(out).toEqual({ kind: 'read', reply: expect.objectContaining({ readable: true, engine: 'medgemma' }) });
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 403 } }));
    expect(await extractCredential(undefined, f, 'application/pdf')).toEqual({ kind: 'unavailable', why: 'forbidden' });
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 413 } }));
    expect(await extractCredential(undefined, f, 'application/pdf')).toEqual({ kind: 'unavailable', why: 'tooLarge' });
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('Documents: view / download (auth endpoint) / remove with a reason', () => {
  const doc = { ...DETAIL.documents[0], uuid: 'doc-img', mimeType: 'image/png', fileName: 'bls.png', title: 'BLS card' };

  it('Download is the auth-only REST file endpoint; View fetches the bytes and shows them from a data: URL (BUG-0381: the CSP has no blob: in img-src)', async () => {
    const create = jest.fn(() => 'blob:never');
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = create;
    const fetchBlob = jest.fn(async () => new Blob(['png'], { type: 'image/png' }));
    renderInApp(<DocumentSheet doc={doc} canManage onClose={jest.fn()} api={{ voidRecord: jest.fn() }} fetchBlob={fetchBlob} onVoided={jest.fn()} />);
    const dl = screen.getByRole('link', { name: 'Download' });
    expect(dl).toHaveAttribute('href', documentFileUrl('doc-img'));
    expect(dl.getAttribute('href')).toBe('/openmrs/ws/rest/v1/agenticmrs/credentialing/document/doc-img/file');
    await userEvent.click(screen.getByRole('button', { name: 'View' }));
    expect(fetchBlob).toHaveBeenCalledWith('doc-img');
    expect((await screen.findByRole('img', { name: 'BLS card' })).getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    expect(create).not.toHaveBeenCalled();
  });

  it('SEC-1785: a PDF has no in-app View (no blob: URL); Download is the one primary tap', async () => {
    const create = jest.fn(() => 'blob:never');
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = create;
    const pdf = { ...doc, uuid: 'doc-pdf', mimeType: 'application/pdf', fileName: 'licence.pdf', title: 'Licence' };
    const fetchBlob = jest.fn();
    renderInApp(<DocumentSheet doc={pdf} canManage onClose={jest.fn()} api={{ voidRecord: jest.fn() }} fetchBlob={fetchBlob} onVoided={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'View' })).not.toBeInTheDocument();
    const dl = screen.getByRole('link', { name: 'Download' });
    expect(dl).toHaveAttribute('href', documentFileUrl('doc-pdf'));
    expect(dl).toHaveAttribute('download', 'licence.pdf');
    expect(screen.getByText('PDFs open in your phone’s file viewer after you download them.')).toBeInTheDocument();
    expect(fetchBlob).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('SEC-1610: the image preview is dropped when the sheet closes or shows another document; sign-out drops the cached replies', async () => {
    const fetchBlob = jest.fn(async () => new Blob(['png'], { type: 'image/png' }));
    const { MemoryRouter } = jest.requireActual('react-router-dom');
    const at = (d: typeof doc | null) => (
      <MemoryRouter>
        <DocumentSheet doc={d} canManage onClose={jest.fn()} api={{ voidRecord: jest.fn() }} fetchBlob={fetchBlob} onVoided={jest.fn()} />
      </MemoryRouter>
    );
    const view = render(at(doc));
    await userEvent.click(screen.getByRole('button', { name: 'View' }));
    await screen.findByRole('img', { name: 'BLS card' });
    view.rerender(at({ ...doc, uuid: 'doc-img-2', title: 'ACLS card' }));
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    view.rerender(at(null));
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    const { forgetCredentialingData } = jest.requireActual('../resources/credentialing.resource');
    expect(() => forgetCredentialingData()).not.toThrow();
  });

  it('Remove needs a reason, then voids (DELETE ?reason=) — never without Manage', async () => {
    const voidRecord = jest.fn(async () => undefined);
    const onVoided = jest.fn();
    const { unmount } = renderInApp(<DocumentSheet doc={doc} canManage onClose={jest.fn()} api={{ voidRecord }} fetchBlob={jest.fn()} onVoided={onVoided} />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove document' }));
    const go = await screen.findByRole('button', { name: 'Remove' });
    expect(go).toBeDisabled();
    // TASK-0089 H22: one tap on a reason, then Remove
    await userEvent.click(within(screen.getByRole('group', { name: 'Reason' })).getByRole('button', { name: 'Wrong person' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(voidRecord).toHaveBeenCalledWith('document', 'doc-img', 'Wrong person'));
    expect(onVoided).toHaveBeenCalled();
    unmount();
    renderInApp(<DocumentSheet doc={doc} canManage={false} onClose={jest.fn()} api={{ voidRecord }} fetchBlob={jest.fn()} onVoided={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'Remove document' })).not.toBeInTheDocument();
  });

  it('voidRecord sends the reason URL-encoded', async () => {
    const { voidRecord } = jest.requireActual('../resources/credentialing.resource');
    fetchMock.mockResolvedValueOnce({ data: undefined });
    await voidRecord('document', 'doc-1', ' wrong person & file ');
    expect(fetchMock).toHaveBeenCalledWith(`${credBase}/document/doc-1?reason=wrong%20person%20%26%20file`, { method: 'DELETE' });
  });
});

describe('Server check codes in plain words', () => {
  it('fileUnreadable (a multipart upload the server could not read) says what to do next', () => {
    const { issueText } = jest.requireActual('./shared.component');
    const t = (_k: string, d: string) => d;
    expect(issueText({ code: 'fileUnreadable' }, t)).toBe("The file couldn't be read. Choose it again and try again.");
  });
});

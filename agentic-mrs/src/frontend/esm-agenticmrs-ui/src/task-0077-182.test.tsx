/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * The phone on episodes 1.8.2 (TASK-0077, SEC-REVIEW-2026-12-24 follow-ups) + BUG-0381 / BUG-0382:
 * - SEC-1786: the messaging key comes from GET /agenticmrs/me/messaging-key only (never /session userProperties);
 * - default location by one key (GET / POST /agenticmrs/me/userproperty);
 * - SEC-1784: the gateway's sha256 goes back with the extraction; `notKept` shown; SEC-1780: History of a credential;
 * - SEC-1624: 401 `agenticmrs.session.revoked` = the same "Sign in again" sheet, its own words;
 * - BUG-0381: image preview from a data: URL (the gateway CSP has no blob: in img-src), PDF Download only;
 * - BUG-0382: a field check error is in "Fix this before saving:", drawn as an error (not "Suggested"), and next to Save.
 * Synthetic data only: generated keys, fictitious staff, TEST- numbers.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { setOnline, testConfig } from './test-utils/fixtures';
import { MESSAGING_KEY_URL, fetchMessagingKey, hasMessagingKey } from './messages/messaging-key';
import { hasMessagingKey as hasKeyFromUnread } from './messages/unread';
import { useMyIdentity } from './messages/messaging.resource';
import MessagingConnector, { MESSAGING_KEY_DELAY_MS } from './messages/connector.component';
import MessagesScreen from './messages/messages.component';
import { messagesStore } from './messages/messages-store';
import { encodeNsec, newIdentity } from './messages/nostr';
import { fetchDefaultLocation, saveDefaultLocation } from './resources/session.resource';
import { SESSION_REVOKED_CODE, onSignInRequested, requestSignIn } from './utils/reauth';
import { installAuthGuard, isRevokedResponse } from './utils/auth-guard';
import ReauthSheet from './components/reauth-sheet.component';
import {
  type CredConfig,
  type CredDocument,
  type ExtractReply,
  credBase,
  extractCredential,
  historyUrl,
  imagePreviewUrl,
} from './resources/credentialing.resource';
import { type CredApi, CredentialSheet } from './credentialing/credential-sheets.component';
import { DocumentSheet } from './credentialing/staff-detail.component';
import { HistorySheet, groupHistory } from './credentialing/history-sheet.component';

const fetchMock = openmrsFetch as jest.Mock;
const me = newIdentity();
const other = newIdentity();
const SHA = 'ab'.repeat(32);

beforeEach(() => {
  setOnline(true);
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  messagesStore.stop();
});

// ================================================================== SEC-1786: messaging key
describe('SEC-1786 (episodes 1.8.2): the messaging key comes only from /agenticmrs/me/messaging-key', () => {
  it('fetchMessagingKey: one GET of the own-key endpoint, no-store; the reply is mapped, never kept', async () => {
    fetchMock.mockResolvedValueOnce({ data: { nsec: encodeNsec(me), set: true } });
    const r = await fetchMessagingKey();
    expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/agenticmrs/me/messaging-key', expect.objectContaining({ cache: 'no-store' }));
    expect(MESSAGING_KEY_URL).toBe('/ws/rest/v1/agenticmrs/me/messaging-key');
    expect(hasMessagingKey(r)).toBe(true);
    fetchMock.mockResolvedValueOnce({ data: { nsec: null, set: false } });
    expect(hasMessagingKey(await fetchMessagingKey())).toBe(false);
  });

  it('hasMessagingKey reads the endpoint reply, never a session: a session that still carried the key counts as no key', () => {
    expect(hasMessagingKey({ set: true, nsec: 'nsec1x' })).toBe(true);
    expect(hasMessagingKey({ set: true, nsec: null })).toBe(false);
    expect(hasMessagingKey({ set: false, nsec: 'nsec1x' })).toBe(false);
    expect(hasMessagingKey(null)).toBe(false);
    const oldSession = { user: { userProperties: { 'agenticmrs.nostr.nsec': encodeNsec(me) } } };
    expect(hasKeyFromUnread(oldSession as never)).toBe(false);
  });

  function Probe() {
    const r = useMyIdentity();
    return <output data-testid="id">{r.failed ? 'failed' : r.loaded ? r.identity?.pubkey ?? 'none' : 'loading'}</output>;
  }

  it('useMyIdentity: from the endpoint (bytes only); a key in the session userProperties is ignored; /session is never read for it', async () => {
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1', userProperties: { 'agenticmrs.nostr.nsec': encodeNsec(other) } } });
    fetchMock.mockResolvedValue({ data: { nsec: encodeNsec(me), set: true } });
    render(<Probe />);
    await waitFor(() => expect(screen.getByTestId('id')).toHaveTextContent(me.pubkey));
    expect(fetchMock.mock.calls.map(([u]) => String(u))).toEqual(['/ws/rest/v1/agenticmrs/me/messaging-key']);
  });

  it('Messages: no new key while the read is pending or after a failed read (it would replace the stored key); Try again reads again; "no key" creates one', async () => {
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1', display: 'admin' }, currentProvider: { uuid: 'prov-me' } });
    messagesStore.setConnector(async () => ({ subscribe: () => ({ close: jest.fn() }), publish: jest.fn(), close: jest.fn() }));
    let keyReply: () => Promise<unknown> = () => Promise.reject(Object.assign(new Error('http 500'), { response: { status: 500 } }));
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (url.endsWith('/agenticmrs/me/messaging-key')) {
        return keyReply();
      }
      if (init?.method === 'POST') {
        return { data: { set: true } };
      }
      return { data: { results: [] } };
    });
    renderInApp(<MessagesScreen />, '/messages');
    expect(await screen.findByText("Messaging couldn't be set up for your account.")).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([, i]) => i?.method === 'POST')).toHaveLength(0);

    keyReply = async () => ({ data: { nsec: null, set: false } });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/me/messaging-key')).length).toBe(3)); // BUG-0526: failed, none, and the check that this older module kept the new key
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/agenticmrs/me/userproperty', expect.objectContaining({ method: 'POST', body: expect.objectContaining({ key: 'agenticmrs.nostr.nsec' }) })),
    );
  });

  it('Messages with a stored key: starts with it, saves no key, sends only the public address', async () => {
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1', display: 'admin' }, currentProvider: { uuid: 'prov-me' } });
    messagesStore.setConnector(async () => ({ subscribe: () => ({ close: jest.fn() }), publish: jest.fn(), close: jest.fn() }));
    const start = jest.spyOn(messagesStore, 'start');
    fetchMock.mockImplementation(async (url: string) => (url.endsWith('/me/messaging-key') ? { data: { nsec: encodeNsec(me), set: true } } : { data: { results: [] } }));
    renderInApp(<MessagesScreen />, '/messages');
    await waitFor(() => expect(start).toHaveBeenCalledWith(expect.objectContaining({ pubkey: me.pubkey }), expect.any(String)));
    // BUG-0525: colleagues must be able to reach the person, so the address is sent again; never the key
    const posts = fetchMock.mock.calls.filter(([, i]) => i?.method === 'POST');
    expect(posts.map(([u]) => String(u).replace(/^.*\/agenticmrs/, ''))).toEqual(['/me/npub']);
    expect(JSON.stringify(posts)).not.toContain('nsec');
    start.mockRestore();
  });

  it('relay connector: reads the key once after the start delay; starts the relay only with a key; never logs it', async () => {
    jest.useFakeTimers();
    const logs = ['log', 'info', 'warn', 'error', 'debug'].map((m) => jest.spyOn(console, m as 'log').mockImplementation(() => undefined));
    try {
      (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1' } });
      const start = jest.spyOn(messagesStore, 'start').mockImplementation(() => undefined);
      fetchMock.mockResolvedValue({ data: { nsec: encodeNsec(me), set: true } });
      const view = render(<MessagingConnector />);
      expect(fetchMock).not.toHaveBeenCalled(); // the chart's safety reads go first (BUG-0076)
      await act(async () => {
        jest.advanceTimersByTime(MESSAGING_KEY_DELAY_MS + 10);
      });
      jest.useRealTimers();
      await waitFor(() => expect(start).toHaveBeenCalledWith(expect.objectContaining({ pubkey: me.pubkey }), expect.any(String)));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      view.unmount();

      start.mockClear();
      fetchMock.mockReset().mockResolvedValue({ data: { nsec: null, set: false } });
      jest.useFakeTimers();
      render(<MessagingConnector />);
      await act(async () => {
        jest.advanceTimersByTime(MESSAGING_KEY_DELAY_MS + 10);
      });
      jest.useRealTimers();
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      await new Promise((r) => setTimeout(r, 20));
      expect(start).not.toHaveBeenCalled();
      const nsec = encodeNsec(me);
      logs.forEach((l) => expect(JSON.stringify(l.mock.calls)).not.toContain(nsec));
      start.mockRestore();
    } finally {
      jest.useRealTimers();
      logs.forEach((l) => l.mockRestore());
    }
  });
});

// ================================================================== default location, one key
describe('default location (episodes 1.8.2): one key, never the property map', () => {
  it('fetchDefaultLocation GETs /agenticmrs/me/userproperty?key=defaultLocation (no /session read)', async () => {
    fetchMock.mockResolvedValueOnce({ data: { key: 'defaultLocation', value: 'loc-1' } });
    expect(await fetchDefaultLocation()).toBe('loc-1');
    expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/agenticmrs/me/userproperty?key=defaultLocation', expect.anything());
    fetchMock.mockResolvedValueOnce({ data: { key: 'defaultLocation', value: null } });
    expect(await fetchDefaultLocation()).toBeNull();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/session'))).toBe(false);
  });

  it('saveDefaultLocation: a failed read still saves ONE key; no userProperties map is ever posted', async () => {
    fetchMock.mockImplementation(async (url: string, init?: { method?: string }) => {
      if (init?.method === 'POST') {
        return { data: { key: 'defaultLocation', set: true } };
      }
      throw Object.assign(new Error('http 404'), { response: { status: 404 } });
    });
    await saveDefaultLocation('loc-2');
    const posts = fetchMock.mock.calls.filter(([, i]) => i?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0][0]).toBe('/ws/rest/v1/agenticmrs/me/userproperty');
    expect(posts[0][1].body).toEqual({ key: 'defaultLocation', value: 'loc-2' });
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('userProperties');
  });
});

// ================================================================== SEC-1624: session revoked
describe('401 agenticmrs.session.revoked (episodes 1.8.2 SessionRevokeFilter)', () => {
  const reply = (status: number, body: unknown) => ({
    ok: false,
    status,
    statusText: '',
    headers: { get: () => 'application/json;charset=UTF-8' },
    clone: () => ({ text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) }),
  });
  const revokedBody = { error: { message: 'Your session has ended. Sign in again.', code: SESSION_REVOKED_CODE } };

  it('isRevokedResponse: only that error code; other 401s and unreadable bodies are a plain 401', async () => {
    expect(await isRevokedResponse(reply(401, revokedBody) as never)).toBe(true);
    expect(await isRevokedResponse(reply(401, { error: { message: 'User is not logged in' } }) as never)).toBe(false);
    expect(await isRevokedResponse(reply(401, 'not json') as never)).toBe(false);
    expect(await isRevokedResponse({ status: 401 } as never)).toBe(false);
  });

  it('the guard asks for "Sign in again" with reason revoked (same sheet as any 401); a plain 401 stays "session"', async () => {
    const realFetch = window.fetch;
    const server = jest.fn();
    window.fetch = server as unknown as typeof fetch;
    installAuthGuard();
    const asked = jest.fn();
    const off = onSignInRequested(asked);
    window.history.pushState({}, '', '/openmrs/spa/agenticmrs/settings/credentialing');
    try {
      server.mockResolvedValueOnce(reply(401, revokedBody));
      await expect(window.fetch('/openmrs/ws/rest/v1/agenticmrs/credentialing/providers')).rejects.toMatchObject({ status: 401 });
      expect(asked).toHaveBeenLastCalledWith('revoked');
      server.mockResolvedValueOnce(reply(401, { error: { message: 'User is not logged in' } }));
      await expect(window.fetch('/openmrs/ws/rest/v1/patient/x')).rejects.toMatchObject({ status: 401 });
      expect(asked).toHaveBeenLastCalledWith('session');
    } finally {
      off();
      window.fetch = realFetch;
      window.history.pushState({}, '', '/');
    }
  });

  it('the sheet: "Sign in again", copy "You were signed out. Sign in again."; a save that needs it keeps the save copy', async () => {
    render(<ReauthSheet />);
    act(() => requestSignIn('revoked'));
    expect(await screen.findByRole('dialog', { name: 'Sign in again' })).toBeInTheDocument();
    expect(screen.getByText('You were signed out. Sign in again.')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    act(() => requestSignIn('save'));
    expect(await screen.findByRole('dialog', { name: 'Sign in again to save' })).toBeInTheDocument();
    act(() => requestSignIn('revoked'));
    expect(screen.getByRole('dialog', { name: 'Sign in again to save' })).toBeInTheDocument();
  });
});

// ================================================================== credentialing
const CONFIG: CredConfig = {
  configured: true,
  types: [{ id: 'dea', label: 'DEA registration', numberCheck: 'dea', numberRequired: true, jurisdiction: 'required', expires: 'required', schedules: true, providerSummary: null }],
  statuses: ['active', 'pending', 'expired', 'suspended', 'revoked'],
  verificationMethods: [],
  deaSchedules: ['2', '2N', '3', '3N', '4', '5'],
  applicationKinds: [],
  applicationStatuses: [],
  referenceStatuses: [],
  documents: { maxBytes: 10_485_760, mimeTypes: ['application/pdf', 'image/jpeg', 'image/png'] },
} as unknown as CredConfig;

const READ: ExtractReply = {
  readable: true,
  fields: { doc_type: 'dea_registration', number: 'BT1234560', holder_name: 'Test Doctor-Two', issuing_authority: 'Drug Enforcement Administration', jurisdiction: 'TS', issued_on: '2024-02-01', expires_on: '2027-01-31', dea_schedules: ['2'] },
  confidence: { doc_type: 0.95, number: 0.92, holder_name: 0.9, issuing_authority: 0.95, jurisdiction: 0.9, issued_on: 0.9, expires_on: 0.9, dea_schedules: 0.9 },
  engine: 'medgemma',
  model: 'medgemma2',
  sha256: SHA,
};

function fakeApi(over: Partial<CredApi> = {}) {
  return {
    check: jest.fn(async () => ({ errors: [], warnings: [] })),
    saveCredential: jest.fn(async (b: { uuid?: string }) => ({ uuid: b.uuid ?? 'saved' })),
    saveApplication: jest.fn(),
    saveReference: jest.fn(),
    upload: jest.fn(async () => ({ uuid: 'doc-new' })),
    saveExtraction: jest.fn(async () => ({ uuid: 'doc-new' })),
    extract: jest.fn(async () => ({ kind: 'read' as const, reply: READ })),
    voidRecord: jest.fn(),
    ...over,
  } as unknown as CredApi & Record<keyof CredApi, jest.Mock>;
}
const pdf = () => new File(['%PDF-1.4'], 'dea.pdf', { type: 'application/pdf' });
const sheet = (api: CredApi, extra: Partial<React.ComponentProps<typeof CredentialSheet>> = {}) =>
  renderInApp(<CredentialSheet open onClose={jest.fn()} providerUuid="prov-0002" providerName="Test Doctor-Two" config={CONFIG} group="dea" extractFeature="on" api={api} onSaved={jest.fn()} {...extra} />);

describe('SEC-1784: the gateway sha256 goes back with the extraction', () => {
  it('extractCredential keeps a 64-hex sha256 (lower case); anything else = null', async () => {
    fetchMock.mockResolvedValueOnce({ data: { readable: true, fields: {}, confidence: {}, sha256: SHA.toUpperCase() } });
    const a = await extractCredential(undefined, pdf(), 'application/pdf');
    expect(a.kind === 'read' && a.reply.sha256).toBe(SHA);
    fetchMock.mockResolvedValueOnce({ data: { readable: true, fields: {}, confidence: {}, sha256: 'not-a-hash' } });
    const b = await extractCredential(undefined, pdf(), 'application/pdf');
    expect(b.kind === 'read' && b.reply.sha256).toBeNull();
  });

  it('saveExtraction POSTs sha256 with accepted: true (and leaves it out when there is none)', async () => {
    const { saveExtraction } = jest.requireActual('./resources/credentialing.resource');
    fetchMock.mockResolvedValue({ data: { uuid: 'd1' } });
    await saveExtraction('d1', { engine: 'medgemma', model: 'm', sha256: SHA, fields: { number: 'X' } });
    expect(fetchMock).toHaveBeenLastCalledWith(`${credBase}/document/d1/extraction`, expect.objectContaining({ method: 'POST', body: expect.objectContaining({ accepted: true, sha256: SHA }) }));
    await saveExtraction('d1', { fields: { number: 'X' }, sha256: null });
    expect(fetchMock.mock.calls[1][1].body).not.toHaveProperty('sha256');
  });

  it('the sheet sends the reply sha256 when the admin saves the kept suggestions', async () => {
    const api = fakeApi();
    sheet(api);
    fireEvent.change(screen.getByLabelText('Document file'), { target: { files: [pdf()] } });
    await waitFor(() => expect(screen.getByLabelText('DEA number')).toHaveValue('BT1234560'));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveExtraction).toHaveBeenCalled());
    expect(api.saveExtraction.mock.calls[0][1]).toEqual(expect.objectContaining({ sha256: SHA, engine: 'medgemma' }));
  });

  it('the document sheet says which sent fields the server did not keep, in plain words', () => {
    const doc: CredDocument = {
      uuid: 'd1',
      owner: { kind: 'credential', uuid: 'c1' },
      title: 'DEA registration',
      fileName: 'dea.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 4000,
      extraction: { engine: 'medgemma', model: 'medgemma2', acceptedBy: { uuid: 'u1', display: 'Super Admin' }, acceptedOn: '2026-12-24', notKept: ['jurisdiction', 'expiresOn'], sha256: SHA },
    };
    renderInApp(<DocumentSheet doc={doc} canManage={false} onClose={jest.fn()} api={{ voidRecord: jest.fn() }} fetchBlob={jest.fn()} onVoided={jest.fn()} />);
    expect(screen.getByText('Not kept, because the saved record is different: State or country, Expires on.')).toBeInTheDocument();
  });
});

describe('SEC-1780: History of a credential (GET .../credential/{uuid}/history)', () => {
  const rows = [
    { uuid: 'h1', action: 'create', field: 'number', oldValue: null, newValue: 'TEST-DEA-0001', changedBy: { uuid: 'u1', display: 'Super Admin' }, changedAt: '2026-12-20T09:00:00Z' },
    { uuid: 'h2', action: 'create', field: 'expiresOn', oldValue: null, newValue: '2027-01-15', changedBy: { uuid: 'u1', display: 'Super Admin' }, changedAt: '2026-12-20T09:00:00Z' },
    { uuid: 'h3', action: 'update', field: 'expiresOn', oldValue: '2027-01-15', newValue: '2029-01-15', changedBy: { uuid: 'u2', display: 'Test Clerk-One' }, changedAt: '2026-12-22T10:30:00Z' },
    { uuid: 'h4', action: 'update', field: 'verifiedBy', oldValue: null, newValue: '00000000-0000-4000-8000-0000000000aa', changedBy: { uuid: 'u2', display: 'Test Clerk-One' }, changedAt: '2026-12-22T10:30:00Z' },
    { uuid: 'h5', action: 'extraction', field: 'extraction', oldValue: null, newValue: '{"fields":{"number":"TEST-DEA-0001"}}', changedBy: { uuid: 'u1', display: 'Super Admin' }, changedAt: '2026-12-23T08:00:00Z' },
    { uuid: 'h6', action: 'expiry', field: 'status', oldValue: 'active', newValue: 'expired', changedBy: { uuid: 'd', display: 'Daemon' }, changedAt: '2026-12-24T00:05:00Z' },
  ];

  it('groupHistory: one entry per save, newest first, fields in the server order', () => {
    const g = groupHistory(rows.slice().reverse());
    expect(g.map((e) => e.action)).toEqual(['expiry', 'extraction', 'update', 'create']);
    expect(g[3].rows.map((r) => r.field)).toEqual(['number', 'expiresOn']);
  });

  it('newest first, plain words; user uuids and the AI JSON are never shown raw', async () => {
    fetchMock.mockResolvedValue({ data: { results: rows } });
    renderInApp(<HistorySheet open onClose={jest.fn()} kind="credential" uuid="c-dea" what="DEA registration" />);
    const list = await screen.findByRole('list', { name: 'Changes, newest first' });
    expect(fetchMock.mock.calls.map(([u]) => u)).toContain(historyUrl('credential', 'c-dea'));
    expect(historyUrl('credential', 'c-dea')).toBe(`${credBase}/credential/c-dea/history`);
    const items = within(list).getAllByRole('listitem').filter((li) => li.parentElement === list);
    expect(items.map((li) => li.querySelector('p')?.textContent)).toEqual(['Marked expired: the expiry date passed', 'AI suggestions kept', 'Changed', 'Added']);
    expect(items[0]).toHaveTextContent('Status: was Active, now Expired');
    expect(items[2]).toHaveTextContent('Expires on: was 15 Jan 2027, now 15 Jan 2029');
    expect(items[2]).toHaveTextContent('Verified by: a user');
    expect(items[2]).toHaveTextContent('by Test Clerk-One');
    expect(items[3]).toHaveTextContent('Number: TEST-DEA-0001');
    expect(items[3]).toHaveTextContent('Expires on: 15 Jan 2027');
    expect(list).not.toHaveTextContent('00000000-0000-4000-8000-0000000000aa');
    expect(list).not.toHaveTextContent('{"fields"');
  });

  it('empty and failed states say why and what to do', async () => {
    fetchMock.mockResolvedValueOnce({ data: { results: [] } });
    const v = renderInApp(<HistorySheet open onClose={jest.fn()} kind="credential" uuid="c-empty" what="DEA registration" />);
    expect(await screen.findByText('No changes recorded yet. Changes made from now on show here.')).toBeInTheDocument();
    v.unmount();
    fetchMock.mockRejectedValue(Object.assign(new Error('http 500'), { response: { status: 500 } }));
    renderInApp(<HistorySheet open onClose={jest.fn()} kind="credential" uuid="c-fail" what="DEA registration" />);
    expect(await screen.findByText("The history didn't load. Try again.")).toBeInTheDocument();
  });

  it('editing a credential (Manage): "History" opens the change list (2 taps from the staff page)', async () => {
    const onShowHistory = jest.fn();
    const existing = { uuid: 'c-dea', type: 'dea', typeLabel: 'DEA registration', number: 'BT1234563', jurisdiction: 'TS', expiresOn: '2027-01-15', status: 'active' as const };
    sheet(fakeApi(), { existing, onShowHistory });
    await userEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(onShowHistory).toHaveBeenCalledWith(existing);
  });
});

// ================================================================== BUG-0381
describe('BUG-0381: document View works under the live CSP (img-src self data:)', () => {
  it('imagePreviewUrl: a data: URL typed by the stored type; only JPEG / PNG (no SVG, no PDF)', async () => {
    const url = await imagePreviewUrl(new Blob(['x'], { type: 'application/octet-stream' }), 'image/jpeg');
    expect(url.startsWith('data:image/jpeg;base64,')).toBe(true);
    await expect(imagePreviewUrl(new Blob(['<svg/>']), 'image/svg+xml')).rejects.toThrow();
    await expect(imagePreviewUrl(new Blob(['%PDF']), 'application/pdf')).rejects.toThrow();
  });

  it('JPG: View shows it from a data: URL, never blob:; a picture that will not draw says so', async () => {
    const create = jest.fn(() => 'blob:never');
    (URL as unknown as { createObjectURL: unknown }).createObjectURL = create;
    const doc = { uuid: 'd-jpg', owner: { kind: 'credential' as const, uuid: 'c1' }, title: 'DEA scan', fileName: 'dea20.jpg', mimeType: 'image/jpeg', sizeBytes: 2000 };
    const fetchBlob = jest.fn(async () => new Blob(['jpg'], { type: 'image/jpeg' }));
    renderInApp(<DocumentSheet doc={doc} canManage={false} onClose={jest.fn()} api={{ voidRecord: jest.fn() }} fetchBlob={fetchBlob} onVoided={jest.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'View' }));
    const img = await screen.findByRole('img', { name: 'DEA scan' });
    expect(img.getAttribute('src')).toMatch(/^data:image\/jpeg;base64,/);
    expect(create).not.toHaveBeenCalled();
    fireEvent.error(img);
    expect(await screen.findByText("Couldn't open the document. Try again.")).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('PDF: Download only (no View, no window.open, no blob:)', () => {
    const open = jest.spyOn(window, 'open').mockImplementation(() => null);
    const doc = { uuid: 'd-pdf', owner: { kind: 'reference' as const, uuid: 'r1' }, title: 'Reference letter', fileName: 'ref.pdf', mimeType: 'application/pdf', sizeBytes: 4373 };
    renderInApp(<DocumentSheet doc={doc} canManage={false} onClose={jest.fn()} api={{ voidRecord: jest.fn() }} fetchBlob={jest.fn()} onVoided={jest.fn()} />);
    expect(screen.queryByRole('button', { name: 'View' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'ref.pdf');
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });
});

// ================================================================== BUG-0382
describe('BUG-0382: a field check error on an AI-filled field', () => {
  const deaError = { errors: [{ code: 'deaCheckDigit', field: 'number' }], warnings: [] };
  const words = "This DEA number's last digit doesn't match. Check the number on the certificate.";

  it('is listed in "Fix this before saving:", drawn as an error (not "Suggested"), and stated next to Save', async () => {
    const api = fakeApi({ check: jest.fn(async () => deaError) });
    sheet(api);
    fireEvent.change(screen.getByLabelText('Document file'), { target: { files: [pdf()] } });
    await waitFor(() => expect(screen.getByLabelText('DEA number')).toHaveValue('BT1234560'));
    // the check ran on the pre-fill: the summary lists the field error
    const summary = (await screen.findByText('Fix this before saving:')).closest('[role="alert"]') as HTMLElement;
    expect(summary).toHaveTextContent(words);
    const field = screen.getByLabelText('DEA number');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    const wrap = field.closest('div[class*="fieldWrap"]') as HTMLElement;
    expect(wrap.className).not.toMatch(/suggested|lowConfidence/);
    const under = within(wrap).getByText(words);
    expect(under.className).toMatch(/hintError/);
    expect(within(wrap).queryByText('Suggested — check it')).not.toBeInTheDocument();
    // the other AI-filled fields keep their Suggested hint
    expect(screen.getAllByText('Suggested — check it').length).toBeGreaterThanOrEqual(1);

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const note = await screen.findByTestId('save-refused');
    expect(note).toHaveTextContent(`Not saved. ${words}`);
    expect(note).toHaveAttribute('role', 'alert');
    // next to Save: in the sheet's footer with the buttons
    expect(note.closest('[data-sheet-foot="true"]')).toContainElement(screen.getByRole('button', { name: 'Save' }));
    expect(api.saveCredential).not.toHaveBeenCalled();
  });

  it('once fixed, the note and the summary go and Save saves', async () => {
    const check = jest.fn().mockResolvedValueOnce(deaError).mockResolvedValue({ errors: [], warnings: [] });
    const api = fakeApi({ check, extract: jest.fn() });
    sheet(api, { extractFeature: 'off' });
    await userEvent.type(screen.getByLabelText('DEA number'), 'BT1234560');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByTestId('save-refused')).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('DEA number'));
    await userEvent.type(screen.getByLabelText('DEA number'), 'BT1234563');
    await userEvent.type(screen.getByLabelText('State or country'), 'TS');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveCredential).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('save-refused')).not.toBeInTheDocument();
  });
});

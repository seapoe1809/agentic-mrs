/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0048 (ADR 0012) phone side: guardian by config type uuid + side, guardian phone (tel:), link / unlink with a
// reason, consent per scope (one obs group per decision, no encounter, newest wins). Synthetic data only.
import React from 'react';
import { SWRConfig } from 'swr';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import {
  GUARDIAN_DEFAULTS,
  buildConsentPayload,
  guardiansOf,
  isChild,
  linkGuardian,
  mapConsent,
  normaliseGuardian,
  recordConsent,
  saveGuardianPhone,
  telHref,
  unlinkGuardian,
  type ConsentRecord,
  type Guardian,
} from './resources/guardian.resource';
import { mapFamily } from './resources/relationships.resource';
import { GuardianHeaderLine } from './patient-summary/guardian-line.component';
import { ConsentSheet, GuardianBlock, LinkGuardianSheet } from './patient-summary/guardian-consent.component';
import { resetUserNameCache } from './resources/user-names.resource';
import FamilySection from './patient-summary/family-section.component';
import { renderInApp } from './test-utils/render';
import { setOnline, testConfig, tracked } from './test-utils/fixtures';

const fetchMock = openmrsFetch as jest.Mock;
const CHILD = '00000000-0000-4000-8000-0000000000c1';
const MUM = '00000000-0000-4000-8000-0000000000a1';
const AUNT = '00000000-0000-4000-8000-0000000000a2';
const PARENT = '8d91a210-c2cc-11de-8d13-0010c6dffd0f';
const GUARD = '2b8aaf80-1057-42a0-ac07-939d01f56837';
const PHONE = '14d4f066-15f5-102d-96e4-000c29c2a5d7';
const cfg = GUARDIAN_DEFAULTS;
const NOW = new Date('2026-12-15T10:00:00Z');
const swr = (ui: React.ReactElement) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>;

const person = (uuid: string, display: string, extra: Record<string, unknown> = {}) => ({ uuid, display, gender: 'F', age: 35, isPatient: false, ...extra });
const phoneAttr = (value: string, voided = false) => ({ uuid: `attr-${value}`, attributeType: { uuid: PHONE }, value, voided });
const relRow = (uuid: string, type: string, a: Record<string, unknown>, b: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  uuid,
  startDate: '2026-01-01T00:00:00.000+0000',
  relationshipType: { uuid: type, aIsToB: 'Whatever A', bIsToA: 'Whatever B' },
  personA: a,
  personB: b,
  ...extra,
});
const childP = person(CHILD, 'TEST-0777 - Ravi Example', { isPatient: true, gender: 'M', age: 6 });

beforeEach(() => {
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin', person: { display: 'Test Doctor-One' } } });
  setOnline(true);
});

describe('config', () => {
  it('normaliseGuardian reads the served knowledgebase shape (dpdp_s9_exempt) and falls back on bad parts', () => {
    const served = {
      status: 'approved',
      childUnderYears: 21,
      relationshipTypes: [{ id: 'guardian', uuid: GUARD, guardianSide: 'A', label: 'Guardian' }],
      consent: { scopes: [{ id: 'care', uuid: '6a1d9e70-0000-4000-8000-00000000000a', label: 'Care', dpdp_s9_exempt: true }], decisions: 'oops' },
    };
    const c = normaliseGuardian(served);
    expect(c.status).toBe('approved');
    expect(c.childUnderYears).toBe(21);
    expect(c.relationshipTypes.map((t) => t.id)).toEqual(['guardian']);
    expect(c.consent.scopes).toEqual([{ id: 'care', uuid: '6a1d9e70-0000-4000-8000-00000000000a', label: 'Care', dpdpS9Exempt: true }]);
    expect(c.consent.decisions).toEqual(GUARDIAN_DEFAULTS.consent.decisions);
    expect(normaliseGuardian(undefined)).toEqual(GUARDIAN_DEFAULTS);
    expect(normaliseGuardian({ childUnderYears: -1, relationshipTypes: [{ id: 'x', uuid: 'bad' }] })).toMatchObject({ childUnderYears: 18, relationshipTypes: GUARDIAN_DEFAULTS.relationshipTypes });
  });

  it('child = under childUnderYears on the day', () => {
    expect(isChild('2008-12-16', 18, NOW)).toBe(true);
    expect(isChild('2008-12-15', 18, NOW)).toBe(false);
    expect(isChild('2010-01-01', 16, NOW)).toBe(false);
    expect(isChild(undefined, 18, NOW)).toBe(false);
  });
});

describe('who is the guardian (type uuid + side, never the words)', () => {
  const raw = {
    results: [
      // mother: Parent/Child, she is A, the child is B; phone (a voided old one ignored)
      relRow('r-mum', PARENT, person(MUM, 'Meera Example', { isPatient: true, attributes: [phoneAttr('000', true), phoneAttr('+91 98765 43210')] }), childP),
      // the child is A of Parent/Child = the child is someone's parent: not a guardian
      relRow('r-kid', PARENT, childP, person('baby', 'Baby Example')),
      // Guardian/Ward with renamed words: still a guardian (by uuid)
      relRow('r-aunt', GUARD, person(AUNT, 'Gita Example', { gender: 'F' }), childP),
      // a type not in the config, words say "Parent": not a guardian
      relRow('r-words', 'other-type', person('x', 'Words Example'), childP, { relationshipType: { uuid: 'other-type', aIsToB: 'Parent', bIsToA: 'Child' } }),
      // starts tomorrow: not current yet
      relRow('r-future', GUARD, person('f', 'Future Example'), childP, { startDate: '2026-12-16' }),
      // ended: mapFamily drops it
      relRow('r-ended', GUARD, person('e', 'Ended Example'), childP, { endDate: '2026-06-01' }),
      // dead father
      relRow('r-dad', PARENT, person('dad', 'Dev Example', { gender: 'M', dead: true }), childP),
    ],
  };

  it('keeps current configured types where the guardian is on the guardian side; phone from their own attribute', () => {
    const g = guardiansOf(mapFamily(raw as unknown as Parameters<typeof mapFamily>[0], CHILD, [], NOW), cfg, NOW);
    expect(g.map((x) => [x.relationshipUuid, x.role, x.phone?.value ?? null])).toEqual([
      ['r-aunt', 'guardian', null],
      ['r-mum', 'mother', '+91 98765 43210'],
    ]);
    expect(g[1].phone?.uuid).toBe('attr-+91 98765 43210');
  });

  it('Parent role: Mother / Father from sex, else Parent', () => {
    const m = (gender?: string) =>
      guardiansOf([{ uuid: 'r', relation: '', typeUuid: PARENT, otherIs: 'A', person: { uuid: 'p', name: 'P', gender, isPatient: false } }], cfg, NOW)[0].role;
    expect([m('F'), m('M'), m(undefined)]).toEqual(['mother', 'father', 'parent']);
  });

  it('tel: keeps digits and a leading +', () => {
    expect(telHref(' +91 98765-43210 ')).toBe('tel:+919876543210');
  });
});

describe('header line', () => {
  it('a child: role + name, the phone as its own tel: link; a non-patient guardian goes to Family', async () => {
    fetchMock.mockResolvedValue({ data: raw2() });
    const onOpen = jest.fn();
    const onLink = jest.fn();
    render(swr(<GuardianHeaderLine patientUuid={CHILD} birthDate="2020-05-01" onOpenPerson={onOpen} onLink={onLink} />));
    const line = await screen.findByTestId('header-guardian');
    const call = within(line).getByRole('link', { name: 'Call Meera Example (Mother) on +91 98765 43210' });
    expect(call).toHaveAttribute('href', 'tel:+919876543210');
    expect(line).toHaveTextContent('Guardian');
    expect(line).toHaveTextContent('No phone');
    await userEvent.click(screen.getByRole('button', { name: 'Mother: Meera Example. Open their chart.' }));
    expect(onOpen).toHaveBeenCalledWith(MUM);
    await userEvent.click(screen.getByRole('button', { name: 'Guardian: Gita Example. Go to Family.' }));
    expect(onLink).toHaveBeenCalled();
  });

  it('the age limit comes from config: 17 y shows with the default, not with childUnderYears 16', async () => {
    fetchMock.mockResolvedValue({ data: raw2() });
    const born = '2009-06-01';
    const r = render(swr(<GuardianHeaderLine patientUuid={CHILD} birthDate={born} onOpenPerson={jest.fn()} onLink={jest.fn()} />));
    expect(await screen.findByTestId('header-guardian')).toBeInTheDocument();
    r.unmount();
    fetchMock.mockClear();
    (useConfig as jest.Mock).mockReturnValue(testConfig({ guardian: { childUnderYears: 16 } }));
    const { container } = render(swr(<GuardianHeaderLine patientUuid={CHILD} birthDate={born} onOpenPerson={jest.fn()} onLink={jest.fn()} />));
    expect(container).toBeEmptyDOMElement();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

function raw2() {
  return {
    results: [
      relRow('r-mum', PARENT, person(MUM, 'Meera Example', { isPatient: true, attributes: [phoneAttr('+91 98765 43210')] }), childP),
      relRow('r-aunt', GUARD, person(AUNT, 'Gita Example'), childP),
      relRow('r-sib', 'sib-type', person('sib', 'Sam Example', { isPatient: true }), childP, { relationshipType: { uuid: 'sib-type', aIsToB: 'Sibling', bIsToA: 'Sibling' } }),
    ],
  };
}

describe('writes (each one request, from a Save tap)', () => {
  beforeEach(() => fetchMock.mockResolvedValue({ data: { uuid: 'new' } }));
  const calls = () => fetchMock.mock.calls.map(([url, init]) => [url, init?.method, init?.body]);

  it('link: guardian on the configured side; unlink: end today or void with a reason; phone add / change', async () => {
    await linkGuardian(CHILD, MUM, cfg.relationshipTypes[0], '2026-12-15');
    await unlinkGuardian('r1', 'ended', '2026-12-15');
    await unlinkGuardian('r2', 'mistake', '2026-12-15');
    await saveGuardianPhone(MUM, ' 98765 ', PHONE);
    await saveGuardianPhone(MUM, '12345', PHONE, 'attr-1');
    expect(calls()).toEqual([
      ['/ws/rest/v1/relationship', 'POST', { personA: MUM, relationshipType: GUARD, personB: CHILD, startDate: '2026-12-15' }],
      ['/ws/rest/v1/relationship/r1', 'POST', { endDate: '2026-12-15' }],
      ['/ws/rest/v1/relationship/r2?reason=Linked%20by%20mistake', 'DELETE', undefined],
      [`/ws/rest/v1/person/${MUM}/attribute`, 'POST', { attributeType: PHONE, value: '98765' }],
      [`/ws/rest/v1/person/${MUM}/attribute/attr-1`, 'POST', { value: '12345' }],
    ]);
  });

  it('consent: one obs group, no encounter, config uuids only; an unknown id is refused before any request', async () => {
    const input = { scopeId: 'messages', decisionId: 'given', givenBy: MUM, verificationId: 'in-person', note: '  ' };
    const body = buildConsentPayload(CHILD, input, cfg, NOW)!;
    expect(body).not.toHaveProperty('encounter');
    expect(body).toMatchObject({ person: CHILD, concept: cfg.consent.groupConcept, obsDatetime: '2026-12-15T10:00:00.000+0000' });
    expect(body.groupMembers.map((m) => [m.concept, m.value])).toEqual([
      [cfg.consent.decisionConcept, '6a1d9e70-0000-4000-8000-000000000001'],
      [cfg.consent.scopeConcept, '6a1d9e70-0000-4000-8000-00000000000b'],
      [cfg.consent.givenByConcept, MUM],
      [cfg.consent.verificationConcept, '6a1d9e70-0000-4000-8000-000000000005'],
    ]);
    expect(buildConsentPayload(CHILD, { ...input, note: 'Asked at the desk' }, cfg, NOW)!.groupMembers).toHaveLength(5);
    expect(buildConsentPayload(CHILD, { ...input, decisionId: 'care' }, cfg, NOW)).toBeNull();
    await expect(recordConsent(CHILD, { ...input, scopeId: 'nope' }, cfg, NOW)).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
    await recordConsent(CHILD, input, cfg, NOW);
    expect(calls()).toEqual([['/ws/rest/v1/obs', 'POST', body]]);
  });
});

const group = (uuid: string, at: string, decision: string, scope: string, extra: Array<{ concept: { uuid: string }; value: unknown }> = [], created = at) => ({
  uuid,
  obsDatetime: at,
  // the real server shape: auditInfo.creator is a reduced user ref, person never expanded (BUG-0065)
  auditInfo: { creator: { uuid: 'u-admin', display: 'admin', person: null }, dateCreated: created },
  groupMembers: [
    { concept: { uuid: cfg.consent.decisionConcept }, value: { uuid: decision, display: 'x' } },
    { concept: { uuid: cfg.consent.scopeConcept }, value: { uuid: scope, display: 'x' } },
    ...extra,
  ],
});
const D = { given: '6a1d9e70-0000-4000-8000-000000000001', withdrawn: '6a1d9e70-0000-4000-8000-000000000002' };
const S = { care: '6a1d9e70-0000-4000-8000-00000000000a', messages: '6a1d9e70-0000-4000-8000-00000000000b' };

describe('reading consent', () => {
  it('newest group per scope wins (withdrawal after giving); unknown answers and voided groups are ignored', () => {
    const out = mapConsent(
      {
        results: [
          group('g1', '2026-12-01T09:00:00.000+0000', D.given, S.messages, [
            { concept: { uuid: cfg.consent.givenByConcept }, value: MUM },
            { concept: { uuid: cfg.consent.noteConcept }, value: 'At the desk' },
          ]),
          group('g2', '2026-12-10T09:00:00.000+0000', D.withdrawn, S.messages),
          { ...group('g3', '2026-12-12T09:00:00.000+0000', D.given, S.messages), voided: true },
          group('g4', '2026-12-11T09:00:00.000+0000', S.care, S.messages), // a scope uuid as the decision: core accepts it, we don't
          group('g5', '2026-12-05T09:00:00.000+0000', D.given, S.care),
        ],
      },
      cfg,
    );
    expect(Object.keys(out).sort()).toEqual(['care', 'messages']);
    expect(out.messages).toMatchObject({ obsUuid: 'g2', decisionId: 'withdrawn' });
    const first = mapConsent({ results: [group('g1', '2026-12-01T09:00:00.000+0000', D.given, S.messages, [{ concept: { uuid: cfg.consent.givenByConcept }, value: MUM }, { concept: { uuid: cfg.consent.noteConcept }, value: 'At the desk' }])] }, cfg);
    expect(first.messages).toMatchObject({ givenBy: MUM, note: 'At the desk', recordedBy: 'admin', recordedByUuid: 'u-admin' });
  });

  it('BUG-0065: the consent sheet says "recorded by" the person name from GET /user/<uuid>; username while unknown', async () => {
    resetUserNameCache();
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve({ data: url.includes('/user/u-admin') ? { uuid: 'u-admin', person: { display: 'Super User' } } : { results: [] } }),
    );
    const current = mapConsent({ results: [group('g1', '2026-12-01T09:00:00.000+0000', D.given, S.messages)] }, cfg).messages;
    renderInApp(
      <ConsentSheet scopeId="messages" cfg={cfg} current={current} guardians={[]} online onClose={jest.fn()} onAddGuardian={jest.fn()} onSave={jest.fn()} />,
    );
    await waitFor(() => expect(screen.getByTestId('consent-current')).toHaveTextContent('recorded by Super User'));
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/user/'))).toHaveLength(1);
  });
});

// ---------------- the Family block ----------------

const mum: Guardian = {
  relationshipUuid: 'r-mum',
  typeId: 'parent',
  role: 'mother',
  configLabel: 'Parent',
  person: { uuid: MUM, name: 'Meera Example', isPatient: true },
  phone: { uuid: 'attr-1', value: '98765 43210' },
};

function block(over: Partial<React.ComponentProps<typeof GuardianBlock>> = {}) {
  const props: React.ComponentProps<typeof GuardianBlock> = {
    childName: 'Ravi Example',
    cfg,
    guardians: [mum],
    consent: tracked<Record<string, ConsentRecord>>({ data: {} }),
    online: true,
    canLink: true,
    canUnlink: true,
    onOpen: jest.fn(),
    onAddGuardian: jest.fn(),
    onUnlink: jest.fn().mockResolvedValue(undefined),
    onSavePhone: jest.fn().mockResolvedValue(undefined),
    onRecordConsent: jest.fn().mockResolvedValue(undefined),
    ...over,
  };
  render(swr(<GuardianBlock {...props} />));
  return props;
}

describe('Family: parent or guardian + consent', () => {
  it('Draft tag while the config is draft; four scopes "Not recorded"; Save only after a decision', async () => {
    const p = block();
    const b = screen.getByTestId('guardian-block');
    expect(within(b).getByText('Draft')).toBeInTheDocument();
    expect(within(b).getAllByText('Not recorded')).toHaveLength(4);
    expect(within(b).getByRole('link', { name: /Call Meera Example \(Mother\)/ })).toHaveAttribute('href', 'tel:9876543210');
    await userEvent.click(screen.getByRole('button', { name: 'Messages and reminders: Not recorded. Record consent.' }));
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    // one guardian is preselected, "checked in person" is the default; the decision is always an explicit tap
    expect(screen.getByRole('radio', { name: /Meera Example/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Checked in person' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(screen.getByRole('radio', { name: 'Withdrawn' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(p.onRecordConsent).toHaveBeenCalledWith({ scopeId: 'messages', decisionId: 'withdrawn', givenBy: MUM, verificationId: 'in-person', note: '' }, expect.stringMatching(/^[0-9a-f-]{36}$/));
  });

  it('no Draft tag once approved; no guardian: the consent sheet asks to link one first (no Save)', async () => {
    const p = block({ cfg: { ...cfg, status: 'approved' }, guardians: [] });
    expect(screen.queryByText('Draft')).not.toBeInTheDocument();
    expect(screen.getByText(/No parent or guardian is linked yet/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Care and health record: Not recorded. Record consent.' }));
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Link guardian' }));
    expect(p.onAddGuardian).toHaveBeenCalled();
  });

  it('a given-by person who no longer resolves reads "guardian record removed"', async () => {
    fetchMock.mockRejectedValue({ response: { status: 404 } });
    block({
      consent: tracked({ data: { care: { obsUuid: 'g', scopeId: 'care', decisionId: 'given', givenBy: 'gone-uuid', at: '2026-12-01T09:00:00.000+0000' } } }),
    });
    expect(await screen.findByText(/guardian record removed/)).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][0]).toContain('/person/gone-uuid');
  });

  it('unlink needs a confirm and a reason', async () => {
    const p = block();
    await userEvent.click(screen.getByRole('button', { name: 'Unlink Meera Example' }));
    const dialog = screen.getByRole('dialog');
    const unlink = within(dialog).getByRole('button', { name: 'Unlink' });
    expect(unlink).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('radio', { name: /Linked by mistake/ }));
    await userEvent.click(unlink);
    expect(p.onUnlink).toHaveBeenCalledWith(mum, 'mistake');
  });

  it('change phone: Save only when changed', async () => {
    const p = block();
    await userEvent.click(screen.getByRole('button', { name: 'Change phone' }));
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    const field = screen.getByLabelText('Phone');
    await userEvent.clear(field);
    await userEvent.type(field, '91234 56789');
    await userEvent.click(save);
    expect(p.onSavePhone).toHaveBeenCalledWith(mum, '91234 56789');
  });
});

describe('link a guardian', () => {
  const base = (over: Partial<React.ComponentProps<typeof LinkGuardianSheet>> = {}) => {
    const props: React.ComponentProps<typeof LinkGuardianSheet> = {
      open: true,
      onClose: jest.fn(),
      childName: 'Ravi Example',
      childUuid: CHILD,
      cfg,
      online: true,
      linked: [],
      useSearch: () => tracked({ data: [{ personUuid: AUNT, name: 'Gita Example', sub: 'F · 40 y' }] }),
      onCreatePerson: jest.fn().mockResolvedValue({ uuid: 'new-p', name: 'Lata Example' }),
      onLink: jest.fn().mockResolvedValue(undefined),
      ...over,
    };
    render(swr(<LinkGuardianSheet {...props} />));
    return props;
  };

  it('an existing person -> Guardian -> Save', async () => {
    const p = base();
    await userEvent.type(screen.getByLabelText(/Find the parent or guardian/), 'Gita');
    await userEvent.click(await screen.findByRole('button', { name: 'Choose Gita Example' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await userEvent.click(screen.getByRole('radio', { name: 'Guardian' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(p.onLink).toHaveBeenCalledWith({ uuid: AUNT, name: 'Gita Example' }, 'guardian', expect.stringMatching(/^[0-9a-f-]{36}$/));
    expect(p.onClose).toHaveBeenCalled();
  });

  it('a new person needs a name, sex and phone; then person + link', async () => {
    const p = base();
    await userEvent.click(screen.getByRole('button', { name: 'Not in the record? Add name and phone' }));
    await userEvent.type(screen.getByLabelText('First name'), 'Lata');
    await userEvent.type(screen.getByLabelText('Family name'), 'Example');
    await userEvent.click(screen.getByRole('radio', { name: 'Female' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Parent' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Enter a phone number.')).toBeInTheDocument();
    expect(p.onCreatePerson).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText('Phone'), '98765 00000');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(p.onCreatePerson).toHaveBeenCalledWith(expect.objectContaining({ givenName: 'Lata', phone: '98765 00000', sex: 'F' }), expect.stringMatching(/^[0-9a-f-]{36}$/));
    await waitFor(() => expect(p.onLink).toHaveBeenCalledWith({ uuid: 'new-p', name: 'Lata Example' }, 'parent', expect.stringMatching(/^[0-9a-f-]{36}$/)));
  });
});

describe('Family section for a child', () => {
  it('guardians move into "Parent or guardian"; the rest stay under Family; consent is read with no encounter', async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve({ data: url.includes('/obs?') ? { results: [group('g1', '2026-12-01T09:00:00.000+0000', D.given, S.care, [{ concept: { uuid: cfg.consent.givenByConcept }, value: MUM }])] } : raw2() }),
    );
    renderInApp(swr(<FamilySection patientUuid={CHILD} patientName="Ravi Example" online birthDate="2020-05-01" />), `/patient/${CHILD}/summary`);
    const b = await screen.findByTestId('guardian-block');
    expect(within(b).getByText('Meera Example')).toBeInTheDocument();
    expect(within(b).getByText('Gita Example')).toBeInTheDocument();
    expect(await within(b).findByText(/by Meera Example/)).toBeInTheDocument();
    const family = screen.getByRole('list', { name: 'Family' });
    expect(within(family).getByText('Sam Example')).toBeInTheDocument();
    expect(within(family).queryByText('Meera Example')).not.toBeInTheDocument();
    const obsUrl = fetchMock.mock.calls.map(([u]) => u as string).find((u) => u.includes('/obs?'))!;
    expect(obsUrl).toContain(`patient=${CHILD}&concept=${cfg.consent.groupConcept}`);
  });

  it('an adult: no guardian block and no consent request', async () => {
    fetchMock.mockResolvedValue({ data: raw2() });
    renderInApp(swr(<FamilySection patientUuid={CHILD} patientName="Ravi Example" online birthDate="1990-05-01" />), `/patient/${CHILD}/summary`);
    expect(await screen.findByText('Meera Example')).toBeInTheDocument();
    expect(screen.queryByTestId('guardian-block')).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/obs?'))).toBe(false);
  });
});

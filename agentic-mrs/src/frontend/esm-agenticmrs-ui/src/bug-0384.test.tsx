/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * BUG-0384: credential History showed the stored id ("Type: dea") instead of the type's name ("DEA registration").
 * Every id-valued field in History (type, kind, status, verification method, file type, owner, removed) is shown by its
 * config label or in readable words; unknown ids are never blank; no uuid, hash, JSON or ISO date.
 * Synthetic data only: fictitious staff, TEST- numbers.
 */
import React from 'react';
import { screen, within } from '@testing-library/react';
import { openmrsFetch, useConfig } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { setOnline, testConfig } from './test-utils/fixtures';
import { type CredConfig, type HistoryRow, configUrl } from './resources/credentialing.resource';
import { HistorySheet, changeLine, valueWords } from './credentialing/history-sheet.component';
import { extractionFieldLabel, readableName } from './credentialing/field-labels';

const fetchMock = openmrsFetch as jest.Mock;
const t = ((_k: string, d: string, o?: Record<string, unknown>) =>
  o ? d.replace(/\{\{(\w+)\}\}/g, (_m, n: string) => String(o[n] ?? '')) : d) as unknown as Parameters<typeof valueWords>[2];

const LABELS: Pick<CredConfig, 'types' | 'applicationKinds' | 'verificationMethods'> = {
  types: [
    { id: 'dea', label: 'DEA registration' },
    { id: 'medical_licence', label: 'State medical licence' },
  ] as CredConfig['types'],
  applicationKinds: [{ id: 'hospital_privileges', label: 'Hospital privileges' }],
  verificationMethods: [{ id: 'primary_source', label: 'Primary source (issuing board, council or DEA lookup)' }],
};

const by = { uuid: 'u1', display: 'Test Superadmin Login' };
const row = (field: string, newValue: string | null, oldValue: string | null = null, action = 'create'): HistoryRow => ({
  uuid: `h-${field}-${newValue}`,
  action,
  field,
  oldValue,
  newValue,
  changedBy: by,
  changedAt: '2026-12-24T18:34:00Z',
});

beforeEach(() => {
  setOnline(true);
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
});

describe('BUG-0384: History shows names, not stored ids', () => {
  it('the "Added" entry of a DEA registration says "Type: DEA registration" (config label), never "Type: dea"', async () => {
    fetchMock.mockResolvedValue({
      data: {
        results: [
          row('type', 'dea'),
          row('number', 'BV4027187'),
          row('expiresOn', '2027-01-13'),
          row('status', 'active'),
          row('verificationMethod', 'primary_source'),
          row('deaSchedules', '2,2N,3,3N,4,5'),
        ],
      },
    });
    renderInApp(<HistorySheet open onClose={jest.fn()} kind="credential" uuid="c-dea" what="DEA registration" config={LABELS} />);
    const list = await screen.findByRole('list', { name: 'Changes, newest first' });
    expect(list).toHaveTextContent('Type: DEA registration');
    expect(list).not.toHaveTextContent('Type: dea');
    expect(list).toHaveTextContent('Verified how: Primary source (issuing board, council or DEA lookup)');
    expect(list).not.toHaveTextContent('primary_source');
    expect(list).toHaveTextContent('Status: Active');
    expect(list).toHaveTextContent('Expires on: 13 Jan 2027');
    expect(list).not.toHaveTextContent('2027-01-13');
  });

  it('without a config prop the sheet reads the config itself (same SWR key as the staff page) for the labels', async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(
        url === configUrl
          ? { data: { configured: true, types: LABELS.types, applicationKinds: LABELS.applicationKinds, verificationMethods: LABELS.verificationMethods } }
          : { data: { results: [row('type', 'dea')] } },
      ),
    );
    renderInApp(<HistorySheet open onClose={jest.fn()} kind="credential" uuid="c-dea2" what="DEA registration" />);
    const list = await screen.findByRole('list', { name: 'Changes, newest first' });
    expect(await within(list).findByText('Type: DEA registration')).toBeInTheDocument();
    expect(fetchMock.mock.calls.map(([u]) => u)).toContain(configUrl);
  });

  it('application kind, reference and application statuses, and a changed type: labels on both sides', () => {
    expect(changeLine(row('kind', 'hospital_privileges'), t, LABELS)).toBe('Kind: Hospital privileges');
    expect(changeLine(row('status', 'in_review', 'submitted', 'update'), t, LABELS)).toBe('Status: was Submitted, now In review');
    expect(changeLine(row('status', 'not_requested'), t, LABELS)).toBe('Status: Not requested');
    expect(changeLine(row('type', 'dea', 'medical_licence', 'update'), t, LABELS)).toBe('Type: was State medical licence, now DEA registration');
  });

  it('unknown ids (not in the config, or no config yet) fall back to readable words, never blank, never snake_case', () => {
    expect(valueWords('type', 'dea', t)).toBe('DEA');
    expect(valueWords('type', 'state_csr', t)).toBe('State CSR');
    expect(valueWords('kind', 'payer_enrolment', t, LABELS)).toBe('Payer enrolment');
    expect(valueWords('verificationMethod', 'caqh', t, LABELS)).toBe('CAQH');
    expect(valueWords('status', 'on_hold', t)).toBe('On hold');
    expect(readableName('hospital_privileges')).toBe('Hospital privileges');
    expect(extractionFieldLabel('someNewField', t)).toBe('Some new field');
  });

  it('document and removal rows: file type, size, owner and removed in words; the hash and owner uuid never shown', () => {
    const owner = 'credential:00000000-0000-4000-8000-0000000000aa';
    expect(changeLine(row('mimeType', 'application/pdf'), t)).toBe('File type: PDF');
    expect(changeLine(row('sizeBytes', '2048'), t)).toBe('Size: 2 KB');
    expect(changeLine(row('owner', owner), t)).toBe('Filed under: a credential');
    expect(changeLine(row('sha256', 'ab'.repeat(32)), t)).toBeNull();
    expect(changeLine(row('voided', 'true', 'false', 'void'), t)).toBe('Removed: was No, now Yes');
    expect(changeLine(row('decisionOn', '2027-02-01'), t)).toBe('Decision on: 1 Feb 2027');
    expect(changeLine(row('notes', 'see 00000000-0000-4000-8000-0000000000bb'), t)).toBe('Notes: see a record');
  });
});

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AllergiesView, type AllergiesViewProps, ProblemsView, type ProblemsViewProps } from './allergies-problems.component';
import { MedicinesView } from './medicines.component';
import { allergyDraftUnchanged, buildAllergyPayload, mapAllergyRecords, recordToDraft } from '../resources/allergies.resource';
import { mapConditionRecords } from '../resources/conditions.resource';
import { splitMedicines } from '../resources/medicines-history.resource';
import { failed, loading, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';

const NOW = new Date('2026-12-05T12:00:00Z');
const cfg = {
  diagnosisConceptClassUuid: 'dx',
  allergenConceptSets: { DRUG: 'd', FOOD: 'f', ENVIRONMENT: 'e' },
  allergyReactionsConceptSetUuid: 'r',
  allergySeverityConceptUuids: { mild: 'sev-mild', moderate: 'sev-mod', severe: 'sev-sev' },
  otherNonCodedConceptUuid: 'other',
  vaccinesConceptReference: 'CIEL:984',
  notesShown: 5,
};
const patient = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] };

const allergies = mapAllergyRecords(
  {
    results: [
      {
        uuid: 'a-food',
        allergen: { allergenType: 'FOOD', codedAllergen: { uuid: 'other', display: 'Other' }, nonCodedAllergen: 'Jackfruit' },
        severity: { uuid: 'sev-mild', display: 'Mild' },
        reactions: [],
      },
      {
        uuid: 'a-pen',
        allergen: { allergenType: 'DRUG', codedAllergen: { uuid: 'pen', display: 'Penicillin' } },
        severity: { uuid: 'sev-sev', display: 'Severe' },
        comment: 'Anaphylaxis 2019',
        reactions: [{ reaction: { uuid: 'rash', display: 'Rash' } }, { reaction: { uuid: 'other', display: 'Other' }, reactionNonCoded: 'Lip swelling' }],
      },
      { uuid: 'a-void', voided: true, allergen: { allergenType: 'DRUG', codedAllergen: { uuid: 'x', display: 'Removed' } } },
    ],
  },
  cfg,
);

const options = () => ({
  allergens: ok([{ uuid: 'pen', display: 'Penicillin', type: 'DRUG' as const }]),
  reactions: ok([{ uuid: 'rash', display: 'Rash' }, { uuid: 'hives', display: 'Hives' }]),
});

function setupAllergies(over: Partial<AllergiesViewProps> = {}) {
  const props: AllergiesViewProps = {
    patientUuid: 'p1',
    patient,
    online: true,
    records: ok(allergies),
    can: { add: true, edit: true, delete: true },
    useOptions: options,
    onAdd: jest.fn(() => Promise.resolve()),
    onUpdate: jest.fn(() => Promise.resolve()),
    onDelete: jest.fn(() => Promise.resolve()),
    ...over,
  };
  return { props, ...renderInApp(<AllergiesView {...props} />, '/patient/p1/allergies') };
}

const conditions = mapConditionRecords({
  results: [
    { uuid: 'c-old', clinicalStatus: 'INACTIVE', onsetDate: '2020-01-01', endDate: '2021-03-01T00:00:00.000+0000', condition: { coded: { uuid: 'x', display: 'Malaria' } } },
    { uuid: 'c-htn', clinicalStatus: 'ACTIVE', onsetDate: '2026-11-02T00:00:00.000+0000', condition: { coded: { uuid: 'h', display: 'Hypertension' } } },
    { uuid: 'c-free', clinicalStatus: 'ACTIVE', condition: { nonCoded: 'Knee pain' } },
    { uuid: 'c-void', voided: true, clinicalStatus: 'ACTIVE', condition: { nonCoded: 'Gone' } },
  ],
});

function setupProblems(over: Partial<ProblemsViewProps> = {}) {
  const props: ProblemsViewProps = {
    patientUuid: 'p1',
    patient,
    online: true,
    records: ok(conditions),
    can: { add: true, edit: true, delete: true },
    onResolve: jest.fn(() => Promise.resolve()),
    onReactivate: jest.fn(() => Promise.resolve()),
    onDelete: jest.fn(() => Promise.resolve()),
    onAddClick: jest.fn(),
    now: NOW,
    ...over,
  };
  return { props, ...renderInApp(<ProblemsView {...props} />, '/patient/p1/problems') };
}

describe('Allergies edit / delete (TASK-0026 P5)', () => {
  it('mapping: most severe first, free text kept, voided dropped; record → draft → same payload shape as add', () => {
    expect(allergies.map((a) => a.name)).toEqual(['Penicillin', 'Jackfruit']);
    const draft = recordToDraft(allergies[0]);
    expect(draft).toEqual({
      allergen: { uuid: 'pen', display: 'Penicillin', type: 'DRUG' },
      reactions: [{ uuid: 'rash', display: 'Rash' }],
      otherReaction: 'Lip swelling',
      severity: 'severe',
      comment: 'Anaphylaxis 2019',
    });
    expect(buildAllergyPayload(draft, cfg)).toEqual({
      allergen: { allergenType: 'DRUG', codedAllergen: { uuid: 'pen' } },
      severity: { uuid: 'sev-sev' },
      comment: 'Anaphylaxis 2019',
      reactions: [{ reaction: { uuid: 'rash' } }, { reaction: { uuid: 'other' }, reactionNonCoded: 'Lip swelling' }],
    });
    expect(recordToDraft(allergies[1])).toMatchObject({ freeText: 'Jackfruit', freeTextType: 'FOOD', severity: 'mild' });
  });

  it('edit: sheet opens prefilled; Save is one update of that allergy', async () => {
    const { props } = setupAllergies();
    await userEvent.click(screen.getByRole('button', { name: /^Open Penicillin, Severe reaction/ }));
    let sheet = screen.getByRole('dialog', { name: 'Penicillin' });
    expect(within(sheet).getByText('Anaphylaxis 2019')).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Edit' }));
    sheet = screen.getByRole('dialog', { name: 'Edit allergy' });
    expect(within(sheet).getByRole('button', { name: 'Rash' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(sheet).getByLabelText('Other reaction')).toHaveValue('Lip swelling');
    await userEvent.click(within(sheet).getByRole('radio', { name: 'Moderate' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Save' }));
    expect(props.onUpdate).toHaveBeenCalledTimes(1);
    expect(props.onUpdate).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'a-pen' }), expect.objectContaining({ severity: 'moderate' }));
    expect(props.onAdd).not.toHaveBeenCalled();
  });

  it('BUG-0013: Save on an unchanged edit writes nothing, closes and says "No changes"', async () => {
    const { props } = setupAllergies();
    await userEvent.click(screen.getByRole('button', { name: /^Open Penicillin, Severe reaction/ }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Penicillin' })).getByRole('button', { name: 'Edit' }));
    const sheet = screen.getByRole('dialog', { name: 'Edit allergy' });
    // whitespace-only edits are not changes
    await userEvent.type(within(sheet).getByLabelText('Comment (optional)'), '  ');
    await userEvent.dblClick(within(sheet).getByRole('button', { name: 'Save' }));
    expect(props.onUpdate).not.toHaveBeenCalled();
    expect(props.onAdd).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Edit allergy' })).not.toBeInTheDocument();
    expect(await screen.findByText('No changes to save.')).toBeInTheDocument();
    expect(screen.queryByText('Allergy updated.')).not.toBeInTheDocument();
  });

  it('BUG-0013: draft comparison ignores reaction order and blank text; a real change counts', () => {
    const base = recordToDraft(allergies[0]);
    expect(allergyDraftUnchanged({ ...base, reactions: [...base.reactions].reverse(), comment: ' Anaphylaxis 2019 ' }, base)).toBe(true);
    expect(allergyDraftUnchanged({ ...base, severity: 'moderate' }, base)).toBe(false);
    expect(allergyDraftUnchanged({ ...base, reactions: [] }, base)).toBe(false);
    expect(allergyDraftUnchanged({ ...base, comment: undefined }, base)).toBe(false);
    const free = recordToDraft(allergies[1]);
    expect(allergyDraftUnchanged({ ...free, freeTextType: 'DRUG' }, free)).toBe(false);
    expect(allergyDraftUnchanged({ ...free, otherReaction: '   ' }, free)).toBe(true);
  });

  it('delete asks first; one write on confirm; failure kept in the sheet', async () => {
    const onDelete = jest.fn().mockRejectedValueOnce({ response: { status: 500 } }).mockResolvedValueOnce(undefined);
    setupAllergies({ onDelete });
    await userEvent.click(screen.getByRole('button', { name: 'Open Jackfruit, Mild' }));
    const sheet = screen.getByRole('dialog', { name: 'Jackfruit' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Delete' }));
    expect(onDelete).not.toHaveBeenCalled();
    expect(within(sheet).getByText(/only if it was recorded in error/)).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Delete allergy' }));
    expect(await within(sheet).findByText('Not deleted. Try again.')).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Delete allergy' }));
    expect(onDelete).toHaveBeenCalledTimes(2);
  });

  it('persona 0 hides edit/delete/add; loading, empty, error, offline', async () => {
    const a = setupAllergies({ can: { add: false, edit: false, delete: false } });
    expect(screen.queryByRole('button', { name: 'Add allergy' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Open Penicillin, Severe reaction/ }));
    expect(within(screen.getByRole('dialog', { name: 'Penicillin' })).queryByRole('button', { name: /^(Edit|Delete)$/ })).not.toBeInTheDocument();
    a.unmount();
    const b = setupAllergies({ records: loading() });
    expect(screen.getByLabelText('Loading allergies')).toBeInTheDocument();
    b.unmount();
    const c = setupAllergies({ records: ok([]) });
    expect(screen.getByText('Allergies not recorded')).toBeInTheDocument();
    c.unmount();
    const err = { ...failed<typeof allergies>(), retry: jest.fn() };
    const d = setupAllergies({ records: err });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(err.retry).toHaveBeenCalled();
    d.unmount();
    setupAllergies({ online: false });
    await userEvent.click(screen.getByRole('button', { name: /^Open Penicillin, Severe reaction/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('button', { name: 'Delete allergy' })).toBeDisabled();
  });
});

describe('Problems resolve / reactivate / delete (TASK-0026 P5)', () => {
  it('mapping and sections: active first, resolved with the end date', () => {
    expect(conditions.map((c) => c.uuid)).toEqual(['c-htn', 'c-free', 'c-old']);
    setupProblems();
    const active = screen.getByRole('list', { name: 'Active problems' });
    expect(within(active).getByText('Since 2 Nov 2026')).toBeInTheDocument();
    const resolved = screen.getByRole('list', { name: 'Resolved problems' });
    expect(within(resolved).getByText('Resolved 1 Mar 2021')).toBeInTheDocument();
  });

  it('mark resolved: date not before onset, not in the future; one write', async () => {
    const { props } = setupProblems();
    await userEvent.click(screen.getByRole('button', { name: 'Open Hypertension' }));
    const sheet = screen.getByRole('dialog', { name: 'Hypertension' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Mark resolved…' }));
    const input = within(sheet).getByLabelText('Resolved on');
    await userEvent.clear(input);
    await userEvent.type(input, '2026-10-01');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Mark resolved' }));
    expect(within(sheet).getByText("The date can't be before 2 Nov 2026.")).toBeInTheDocument();
    expect(props.onResolve).not.toHaveBeenCalled();
    await userEvent.clear(input);
    await userEvent.type(input, '2026-12-04');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Mark resolved' }));
    expect(props.onResolve).toHaveBeenCalledTimes(1);
    expect(props.onResolve).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'c-htn' }), '2026-12-04');
  });

  it('resolved → Mark active again (one write); delete asks first', async () => {
    const { props } = setupProblems();
    await userEvent.click(screen.getByRole('button', { name: 'Open Malaria' }));
    await userEvent.click(screen.getByRole('button', { name: 'Mark active again' }));
    expect(props.onReactivate).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'c-old' }));
    await userEvent.click(screen.getByRole('button', { name: 'Open Knee pain' }));
    const sheet = screen.getByRole('dialog', { name: 'Knee pain' });
    expect(within(sheet).getByText('free text, not coded')).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Delete' }));
    expect(within(sheet).getByText(/mark it resolved instead/)).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Delete problem' }));
    expect(props.onDelete).toHaveBeenCalledTimes(1);
  });

  it('add opens the diagnoses sheet; persona 0; loading, empty, error', async () => {
    const a = setupProblems();
    await userEvent.click(screen.getByRole('button', { name: 'Add diagnoses' }));
    expect(a.props.onAddClick).toHaveBeenCalled();
    a.unmount();
    const b = setupProblems({ can: { add: false, edit: false, delete: false } });
    expect(screen.queryByRole('button', { name: 'Add diagnoses' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open Hypertension' }));
    expect(screen.queryByRole('button', { name: /Mark resolved|^Delete$/ })).not.toBeInTheDocument();
    b.unmount();
    const c = setupProblems({ records: loading() });
    expect(screen.getByLabelText('Loading problems')).toBeInTheDocument();
    c.unmount();
    const d = setupProblems({ records: ok([]) });
    expect(screen.getByText('Problems not recorded.')).toBeInTheDocument();
    d.unmount();
    setupProblems({ records: failed() });
    expect(screen.getByText("Problems didn't load. Try again.")).toBeInTheDocument();
  });
});

describe('Medicines active and past (TASK-0026 P5)', () => {
  const meds = splitMedicines(
    [
      { uuid: 'm1', display: '(NEW) Amlodipine 5mg: 5.0 mg Oral Once daily', concept: { display: 'Amlodipine' }, action: 'NEW', dateActivated: '2026-11-01T08:00:00.000+0000' },
      { uuid: 'm2', display: '(NEW) Paracetamol: 1 Tablet', concept: { display: 'Paracetamol' }, action: 'NEW', dateActivated: '2026-10-01T08:00:00.000+0000', dateStopped: '2026-10-03T08:00:00.000+0000' },
      { uuid: 'm3', display: '(NEW) Amoxicillin: 500 mg', concept: { display: 'Amoxicillin' }, action: 'NEW', dateActivated: '2026-09-01T08:00:00.000+0000', autoExpireDate: '2026-09-08T08:00:00.000+0000' },
      { uuid: 'm4', display: '(DISCONTINUE) Paracetamol', concept: { display: 'Paracetamol' }, action: 'DISCONTINUE', dateActivated: '2026-10-03T08:00:00.000+0000' },
    ],
    NOW,
  );

  it('splits active / past (stopped or ended), drops discontinue orders; read only', () => {
    expect(meds.map((m) => [m.uuid, m.past])).toEqual([
      ['m1', false],
      ['m2', true],
      ['m3', true],
    ]);
    renderInApp(<MedicinesView patientUuid="p1" patient={patient} medicines={ok(meds)} />, '/patient/p1/medicines');
    const past = screen.getByRole('list', { name: 'Past medicines' });
    expect(within(past).getByText('Stopped 3 Oct 2026')).toBeInTheDocument();
    expect(within(past).getByText('Ended 8 Sep 2026')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Active medicines' })).getByText('5 mg Oral Once daily')).toBeInTheDocument(); // TASK-0036 #10: no trailing ".0"
    expect(screen.queryByRole('button', { name: /Stop/ })).not.toBeInTheDocument();
  });

  it('loading, empty, error', () => {
    const a = renderInApp(<MedicinesView patientUuid="p1" medicines={loading()} />, '/patient/p1/medicines');
    expect(screen.getByLabelText('Loading medicines')).toBeInTheDocument();
    a.unmount();
    const b = renderInApp(<MedicinesView patientUuid="p1" medicines={ok([])} />, '/patient/p1/medicines');
    expect(screen.getByText('No medicines ordered for this patient.')).toBeInTheDocument();
    b.unmount();
    renderInApp(<MedicinesView patientUuid="p1" medicines={failed()} />, '/patient/p1/medicines');
    expect(screen.getByText("Medicines didn't load. Try again.")).toBeInTheDocument();
  });
});

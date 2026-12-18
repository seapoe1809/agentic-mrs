/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch } from '@openmrs/esm-framework';
import { renderInApp } from '../test-utils/render';
import { PATIENT_UUID, testConfig, tracked } from '../test-utils/fixtures';
import {
  DIAGNOSIS_CONCEPT_CLASS_UUID,
  addConditions,
  buildFhirCondition,
  buildRestCodedCondition,
  buildRestNonCodedCondition,
  diagnosisSearchUrl,
  mapRestConditions,
  searchDiagnoses,
  validateConditionInput,
} from '../resources/conditions.resource';
import { type AllergenOption, buildAllergyPayload, mapAllergyStatus } from '../resources/allergies.resource';
import { buildImmunizationPayload, immunizationDraftErrors, mapImmunizations, mapVaccines } from '../resources/immunizations.resource';
import type { AllergyItem, MedicationSummary } from '../resources/patient-summary.resource';
import type { VisitNoteRow } from '../resources/notes.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import type { DiagnosisOption } from '../resources/conditions.resource';
import AllergySheet from './allergy-sheet.component';
import DiagnosesSheet from './diagnoses-sheet.component';
import ImmunizationsSection, { ImmunizationSheet } from './immunizations-section.component';
import NotesTimelineSection from './notes-timeline-section.component';
import MedicationsSection from './medications-section.component';
import ConditionsSection from './conditions-section.component';
import SafetyStrip from './safety-strip.component';

// TASK-0022 summary editing. Synthetic data only. Every sheet: nothing is written before the explicit Save tap.
const fetchMock = openmrsFetch as jest.Mock;
const cfg = testConfig().summaryEditing;
const P = PATIENT_UUID;
const forbidden = { response: { status: 403 } };
const refused = { response: { status: 400 }, responseBody: { error: { message: 'Synthetic validation refusal' } } };

/** The kit Sheet focuses itself ~30 ms after opening; wait for that before typing (as the orders tests do). */
const settled = async () => waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('dialog'));

beforeEach(() => {
  fetchMock.mockReset();
  jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
});

// ======================= resources =======================

describe('conditions.resource (shared with TASK-0023)', () => {
  it('searchDiagnoses: Diagnosis class, fuzzy, encoded; < 2 letters = no request', async () => {
    expect(await searchDiagnoses('m')).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue({ data: { results: [{ uuid: 'c1', display: 'Test-malaria' }] } });
    expect(await searchDiagnoses('mal aria')).toEqual([{ uuid: 'c1', display: 'Test-malaria' }]);
    expect(fetchMock.mock.calls[0][0]).toBe(`/ws/rest/v1/concept?name=mal%20aria&searchType=fuzzy&class=${DIAGNOSIS_CONCEPT_CLASS_UUID}&limit=20&v=custom:(uuid,display)`);
    expect(diagnosisSearchUrl('x', 'cls', 5)).toContain('class=cls&limit=5');
  });

  it('payloads: coded = FHIR Condition (as O3 conditions-app), free text = REST nonCoded', () => {
    const coded = buildFhirCondition(P, { concept: { uuid: 'c1', display: 'Test-malaria' }, status: 'inactive', onsetDate: '2026-11-20' }, 'prov-1');
    expect(coded).toMatchObject({
      resourceType: 'Condition',
      clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: 'inactive' }] },
      code: { coding: [{ code: 'c1', display: 'Test-malaria' }] },
      onsetDateTime: '2026-11-20',
      recorder: { reference: 'Practitioner/prov-1' },
      subject: { reference: `Patient/${P}` },
    });
    expect(buildRestNonCodedCondition(P, { freeText: '  Test free text  ', status: 'active' })).toEqual({ patient: P, condition: { nonCoded: 'Test free text' }, clinicalStatus: 'ACTIVE' });
    // TASK-0052: coded writes go to REST with the client uuid (FHIR ignored it)
    expect(buildRestCodedCondition(P, { concept: { uuid: 'c1', display: 'Test-malaria' }, status: 'inactive', onsetDate: '2026-11-20', uuid: 'u-1' })).toEqual({
      uuid: 'u-1',
      patient: P,
      condition: { coded: 'c1' },
      clinicalStatus: 'INACTIVE',
      onsetDate: '2026-11-20',
    });
    expect(validateConditionInput({ status: 'active' })).toBe('missing');
    expect(validateConditionInput({ status: 'active', concept: { uuid: 'c', display: 'c' }, freeText: 'x' })).toBe('both');
    expect(validateConditionInput({ status: 'active', freeText: 'x', onsetDate: '2999-01-01' })).toBe('future');
  });

  it('addConditions: one POST per item, in order; a failure does not stop the rest; invalid items never post', async () => {
    fetchMock
      .mockResolvedValueOnce({ data: { uuid: 'new-1' } })
      .mockRejectedValueOnce({ response: { status: 500 } })
      .mockResolvedValueOnce({ data: { uuid: 'new-3' } });
    const items = [
      { concept: { uuid: 'c1', display: 'A' }, status: 'active' as const },
      { concept: { uuid: 'c2', display: 'B' }, status: 'active' as const },
      { freeText: 'C', status: 'inactive' as const },
      { status: 'active' as const },
    ];
    const res = await addConditions(P, items, { recorderProviderUuid: 'prov-1' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    // TASK-0052: coded and free text both REST POST /condition
    expect(fetchMock.mock.calls.map((c) => [c[0], c[1].method])).toEqual([
      ['/ws/rest/v1/condition', 'POST'],
      ['/ws/rest/v1/condition', 'POST'],
      ['/ws/rest/v1/condition', 'POST'],
    ]);
    expect(res.saved.map((s) => [s.input, s.uuid])).toEqual([
      [items[0], 'new-1'],
      [items[2], 'new-3'],
    ]);
    expect(res.failed.map((f) => f.input)).toEqual([items[1], items[3]]);
  });

  it('mapRestConditions: active only, free text kept, voided dropped, newest onset first; everRecorded', () => {
    const out = mapRestConditions({
      results: [
        { uuid: '1', clinicalStatus: 'ACTIVE', onsetDate: '2025-01-01', condition: { coded: { uuid: 'c', display: 'Test-asthma' } } },
        { uuid: '2', clinicalStatus: 'ACTIVE', onsetDate: '2026-01-01', condition: { nonCoded: 'Test words' } },
        { uuid: '3', clinicalStatus: 'INACTIVE', condition: { coded: { display: 'Old' } } },
        { uuid: '4', clinicalStatus: 'ACTIVE', voided: true, condition: { nonCoded: 'Voided' } },
      ],
    });
    expect(out.active).toEqual([
      { id: '2', name: 'Test words', since: '2026-01-01', nonCoded: true },
      { id: '1', name: 'Test-asthma', since: '2025-01-01', conceptUuid: 'c' },
    ]);
    expect(out.everRecorded).toBe(true);
    expect(mapRestConditions({ results: [] }).everRecorded).toBe(false);
  });
});

describe('allergies + immunizations resources', () => {
  const aspirin: AllergenOption = { uuid: 'a1', display: 'Test-aspirin', type: 'DRUG' };
  it('allergy payload: coded / free text ("Other" + nonCodedAllergen) / other reaction; status mapping', () => {
    expect(buildAllergyPayload({ allergen: aspirin, reactions: [{ uuid: 'r1', display: 'Rash' }], severity: 'severe', comment: ' x ' }, cfg)).toEqual({
      allergen: { allergenType: 'DRUG', codedAllergen: { uuid: 'a1' } },
      severity: { uuid: cfg.allergySeverityConceptUuids.severe },
      comment: 'x',
      reactions: [{ reaction: { uuid: 'r1' } }],
    });
    expect(buildAllergyPayload({ freeText: 'Test berry', freeTextType: 'FOOD', reactions: [], otherReaction: 'Test itch', severity: 'mild' }, cfg)).toEqual({
      allergen: { allergenType: 'FOOD', codedAllergen: { uuid: cfg.otherNonCodedConceptUuid }, nonCodedAllergen: 'Test berry' },
      severity: { uuid: cfg.allergySeverityConceptUuids.mild },
      reactions: [{ reaction: { uuid: cfg.otherNonCodedConceptUuid }, reactionNonCoded: 'Test itch' }],
    });
    expect(mapAllergyStatus({ allergyStatus: 'No known allergies' })).toBe('none');
    expect(mapAllergyStatus({ allergyStatus: 'Unknown' })).toBe('unknown');
    expect(mapAllergyStatus({ allergyStatus: 'See list' })).toBe('list');
  });

  it('immunization: vaccines = answers minus "None"; FHIR payload with visit as encounter; history newest first; draft errors', () => {
    expect(mapVaccines({ results: [{ answers: [{ uuid: '1107AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', display: 'None' }, { uuid: 'v2', display: 'B' }, { uuid: 'v1', display: 'A' }] }] })).toEqual([
      { uuid: 'v1', display: 'A' },
      { uuid: 'v2', display: 'B' },
    ]);
    expect(
      buildImmunizationPayload({ patientUuid: P, visitUuid: 'vis', locationUuid: 'loc', providerUuid: 'prov', draft: { vaccine: { uuid: 'v1', display: 'A' }, date: '2026-12-03', doseNumber: 2, lot: ' L1 ' } }),
    ).toEqual({
      resourceType: 'Immunization',
      status: 'completed',
      vaccineCode: { coding: [{ code: 'v1', display: 'A' }] },
      patient: { type: 'Patient', reference: `Patient/${P}` },
      encounter: { type: 'Encounter', reference: 'Encounter/vis' },
      location: { type: 'Location', reference: 'Location/loc' },
      occurrenceDateTime: '2026-12-03',
      performer: [{ actor: { type: 'Practitioner', reference: 'Practitioner/prov' } }],
      lotNumber: 'L1',
      protocolApplied: [{ doseNumberPositiveInt: 2 }],
    });
    const items = mapImmunizations({
      resourceType: 'Bundle',
      entry: [
        { resource: { id: 'i1', status: 'completed', vaccineCode: { coding: [{ code: 'v1', display: 'A' }], text: 'A' }, occurrenceDateTime: '2025-01-01' } },
        { resource: { id: 'i2', status: 'completed', vaccineCode: { text: 'B' }, occurrenceDateTime: '2026-01-01', protocolApplied: [{ doseNumberPositiveInt: 3 }] } },
      ],
    } as never);
    expect(items.map((i) => [i.id, i.dose])).toEqual([
      ['i2', 3],
      ['i1', undefined],
    ]);
    expect(immunizationDraftErrors({ date: '' }, '2026-12-04')).toEqual({ vaccine: true, date: 'missing' });
    expect(immunizationDraftErrors({ vaccine: { uuid: 'v', display: 'v' }, date: '2026-12-05', doseNumber: 0 }, '2026-12-04')).toEqual({ date: 'future', dose: true });
  });
});

// ======================= allergy sheet =======================

describe('Add allergy sheet', () => {
  const allergens = tracked({ data: [{ uuid: 'a1', display: 'Test-aspirin', type: 'DRUG' as const }, { uuid: 'a2', display: 'Test-peanut', type: 'FOOD' as const }] });
  const reactions = tracked({ data: [{ uuid: 'r1', display: 'Rash' }, { uuid: 'r2', display: 'Wheeze' }] });
  const existing: Array<AllergyItem> = [{ id: 'x', allergen: 'Test-peanut', reactions: [], severity: 'mild', highCriticality: false }];
  const setup = async (over: Partial<React.ComponentProps<typeof AllergySheet>> = {}) => {
    const onSave = jest.fn(() => Promise.resolve());
    const onClose = jest.fn();
    render(<AllergySheet open onClose={onClose} online existing={existing} allergens={allergens} reactions={reactions} onSave={onSave} {...over} />);
    await settled();
    return { onSave: (over.onSave as jest.Mock) ?? onSave, onClose, dialog: screen.getByRole('dialog', { name: 'Add allergy' }) };
  };

  it('search, pick, reactions, severity, comment; nothing saved before Save; Save sends the draft once', async () => {
    const { onSave, onClose, dialog } = await setup();
    await userEvent.type(within(dialog).getByLabelText('Search allergens'), 'asp');
    await userEvent.click(within(dialog).getByRole('radio', { name: /Test-aspirin/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Rash' }));
    expect(within(dialog).getByRole('button', { name: 'Rash' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Severe' }));
    await userEvent.type(within(dialog).getByLabelText('Comment (optional)'), 'Synthetic');
    expect(onSave).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ allergen: { uuid: 'a1', display: 'Test-aspirin', type: 'DRUG' }, reactions: [{ uuid: 'r1', display: 'Rash' }], severity: 'severe', comment: 'Synthetic' }),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('validation: allergen and severity required (no save); free text with kind; duplicate blocks Save', async () => {
    const { onSave, dialog } = await setup();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(within(dialog).getByText('Choose an allergen, or use what you typed.')).toBeInTheDocument();
    expect(within(dialog).getByText('Choose how severe it is.')).toBeInTheDocument();
    await userEvent.type(within(dialog).getByLabelText('Search allergens'), 'Test berry');
    expect(within(dialog).getByText('No coded allergen matches "Test berry".')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Use "Test berry" as written' }));
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Food' }));
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Mild' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ freeText: 'Test berry', freeTextType: 'FOOD', severity: 'mild' }));
  });

  it('duplicate allergen: warning and Save disabled', async () => {
    const { onSave, dialog } = await setup();
    await userEvent.type(within(dialog).getByLabelText('Search allergens'), 'peanut');
    await userEvent.click(within(dialog).getByRole('radio', { name: /Test-peanut/ }));
    expect(within(dialog).getByText('Test-peanut is already recorded for this patient.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('loading / error option lists; offline; 403 and server refusal keep entries', async () => {
    const { unmount } = render(
      <AllergySheet open onClose={jest.fn()} online={false} existing={[]} allergens={tracked({ isLoading: true })} reactions={tracked({ error: new Error('x') })} onSave={jest.fn()} />,
    );
    expect(screen.getByLabelText('Loading allergens')).toBeInTheDocument();
    expect(screen.getByText("The reaction list didn't load. Try again.")).toBeInTheDocument();
    expect(screen.getByText('Offline. Connect to save the allergy.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    unmount();
    const onSave = jest.fn().mockRejectedValueOnce(forbidden).mockRejectedValueOnce(refused);
    const { dialog } = await setup({ onSave });
    await userEvent.type(within(dialog).getByLabelText('Search allergens'), 'asp');
    await userEvent.click(within(dialog).getByRole('radio', { name: /Test-aspirin/ }));
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Moderate' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText("You don't have access to record allergies. Ask your clinic admin if you need it.")).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Allergy not saved. Your entries are kept. Try again.')).toBeInTheDocument();
    expect(within(dialog).getByText(/Synthetic validation refusal/)).toBeInTheDocument();
    expect(within(dialog).getByText('Test-aspirin')).toBeInTheDocument(); // entry kept
  });
});

describe('Safety strip allergy actions (W-15)', () => {
  const base = {
    patientUuid: P,
    chartBasePath: '${openmrsSpaBase}patient/${patientUuid}/chart',
    criticalCodes: ['HH'],
    criticalResults: tracked({ data: [] }),
    flags: tracked({ data: [] }),
  };
  it('"No known allergies" when recorded; not recorded -> Record opens the sheet; listed -> Add allergy', async () => {
    const onAdd = jest.fn();
    const { rerender } = render(<SafetyStrip {...base} allergies={tracked({ data: [] })} allergyStatus="none" onAddAllergy={onAdd} />);
    expect(screen.getByRole('heading', { name: 'No known allergies' })).toBeInTheDocument();
    expect(screen.queryByText('Allergies not recorded')).not.toBeInTheDocument();
    rerender(<SafetyStrip {...base} allergies={tracked({ data: [] })} allergyStatus="unknown" onAddAllergy={onAdd} />);
    await userEvent.click(screen.getByRole('button', { name: 'Record' }));
    rerender(<SafetyStrip {...base} allergies={tracked({ data: [{ id: 'a', allergen: 'Test-aspirin', reactions: [], severity: 'severe', highCriticality: false }] })} onAddAllergy={onAdd} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add allergy' }));
    expect(onAdd).toHaveBeenCalledTimes(2);
  });
});

// ======================= immunizations =======================

describe('Immunizations section + sheet', () => {
  const chart = '${openmrsSpaBase}patient/${patientUuid}/chart';
  it('loading / empty (with Add) / error / 403 hidden / list with dose and lot', async () => {
    const onAdd = jest.fn();
    const { rerender, container } = render(<ImmunizationsSection result={tracked({ isLoading: true })} patientUuid={P} chartBasePath={chart} onAdd={onAdd} />);
    expect(screen.getByLabelText('Loading immunizations')).toBeInTheDocument();
    rerender(<ImmunizationsSection result={tracked({ data: [] })} patientUuid={P} chartBasePath={chart} onAdd={onAdd} />);
    expect(screen.getByText('No immunizations recorded.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add immunization' }));
    expect(onAdd).toHaveBeenCalled();
    rerender(<ImmunizationsSection result={tracked({ error: new Error('x') })} patientUuid={P} chartBasePath={chart} />);
    expect(screen.getByText("Immunizations didn't load. Try again.")).toBeInTheDocument();
    rerender(<ImmunizationsSection result={tracked({ error: forbidden as never })} patientUuid={P} chartBasePath={chart} />);
    // TASK-0057: refused for the role = head + one line, no Try again (was: hidden)
    expect(container).not.toBeEmptyDOMElement();
    expect(screen.getByText('Not available for your role.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    rerender(<ImmunizationsSection result={tracked({ data: [{ id: 'i', vaccine: 'Test-HepB', date: '2026-12-03T00:00:00+00:00', dose: 2, lot: 'L1' }] })} patientUuid={P} chartBasePath={chart} />);
    expect(screen.getByText('Test-HepB')).toBeInTheDocument();
    expect(screen.getByText('Dose 2 · Lot L1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add immunization' })).not.toBeInTheDocument(); // view only
  });

  const vaccines = tracked({ data: [{ uuid: 'v1', display: 'Test-HepB' }, { uuid: 'v2', display: 'Test-Measles' }] });
  it('pick vaccine, date (today by default), dose, lot; nothing before Save; one onSave', async () => {
    const onSave = jest.fn(() => Promise.resolve());
    render(<ImmunizationSheet open onClose={jest.fn()} online hasProvider hasVisit vaccines={vaccines} history={[{ id: 'h', vaccine: 'Test-HepB', vaccineUuid: 'v1', dose: 1 }]} onSave={onSave} />);
    await settled();
    const dialog = screen.getByRole('dialog', { name: 'Add immunization' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('Choose the vaccine given.')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Test-HepB' }));
    expect(within(dialog).getByText('1 recorded before')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Dose number')).toHaveValue(''); // no suggested dose
    await userEvent.type(within(dialog).getByLabelText('Dose number'), '2');
    await userEvent.type(within(dialog).getByLabelText('Lot number (optional)'), 'SYN-1');
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ vaccine: { uuid: 'v1', display: 'Test-HepB' }, doseNumber: 2, lot: 'SYN-1', date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }));
  });

  it('no active visit / offline block Save with the reason; load error; save error kept', async () => {
    const { unmount } = render(<ImmunizationSheet open onClose={jest.fn()} online hasProvider hasVisit={false} vaccines={vaccines} history={[]} onSave={jest.fn()} />);
    await settled();
    expect(screen.getByText(/Immunizations are saved to the current visit/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    unmount();
    const r2 = render(<ImmunizationSheet open onClose={jest.fn()} online={false} hasProvider hasVisit vaccines={tracked({ error: new Error('x') })} history={[]} onSave={jest.fn()} />);
    await settled();
    expect(screen.getByText('Offline. Connect to save the immunization.')).toBeInTheDocument();
    expect(screen.getByText("The vaccine list didn't load. Try again.")).toBeInTheDocument();
    r2.unmount();
    const onSave = jest.fn().mockRejectedValue(forbidden);
    render(<ImmunizationSheet open onClose={jest.fn()} online hasProvider hasVisit vaccines={vaccines} history={[]} onSave={onSave} />);
    await settled();
    await userEvent.click(screen.getByRole('radio', { name: 'Test-Measles' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText("You don't have access to record immunizations. Ask your clinic admin if you need it.")).toBeInTheDocument();
  });
});

// ======================= diagnoses =======================

describe('Add diagnoses sheet (several in one)', () => {
  const useSearch = (q: string) =>
    tracked({ data: q.trim().length >= 2 ? [{ uuid: 'c1', display: 'Test-malaria' }, { uuid: 'c2', display: 'Test-asthma' }].filter((c) => c.display.toLowerCase().includes(q.toLowerCase())) : undefined });

  it('two diagnoses (coded + free text, active + inactive, onset), Add another, Remove; nothing before Save; ONE onSave with both', async () => {
    const onSave = jest.fn((items) => Promise.resolve({ saved: items.map((input: unknown) => ({ input, uuid: 'x' })), failed: [] }));
    const onClose = jest.fn();
    render(<DiagnosesSheet open onClose={onClose} online existingNames={[]} useSearch={useSearch} onSave={onSave} />);
    await settled();
    const dialog = screen.getByRole('dialog', { name: 'Add diagnoses' });
    await userEvent.type(within(dialog).getByLabelText('Search diagnoses'), 'malaria');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Test-malaria' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add another' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add another' }));
    expect(within(dialog).getAllByRole('group', { name: /^Diagnosis \d$/ })).toHaveLength(3);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove diagnosis 3' }));
    const second = within(dialog).getByRole('group', { name: 'Diagnosis 2' });
    await userEvent.type(within(second).getByLabelText('Search diagnoses'), 'Test words');
    await userEvent.click(within(second).getByRole('button', { name: 'Use "Test words" as written' }));
    await userEvent.click(within(second).getByRole('radio', { name: 'Inactive' }));
    await userEvent.type(within(second).getByLabelText('Onset date (optional)'), '2026-11-20');
    expect(onSave).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save 2 diagnoses' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toEqual([
      // TASK-0052: each row carries its own client uuid (kept across retries)
      { concept: { uuid: 'c1', display: 'Test-malaria' }, freeText: undefined, status: 'active', onsetDate: undefined, uuid: expect.stringMatching(/^[0-9a-f-]{36}$/) },
      { concept: undefined, freeText: 'Test words', status: 'inactive', onsetDate: '2026-11-20', uuid: expect.stringMatching(/^[0-9a-f-]{36}$/) },
    ]);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('empty row blocks Save with a message; already-listed warning', async () => {
    const onSave = jest.fn();
    render(<DiagnosesSheet open onClose={jest.fn()} online existingNames={['Test-asthma']} useSearch={useSearch} onSave={onSave} />);
    await settled();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText('Choose a diagnosis, use what you typed, or remove this one.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Search diagnoses'), 'asthma');
    await userEvent.click(screen.getByRole('radio', { name: 'Test-asthma' }));
    expect(screen.getByText('Already on the active problem list.')).toBeInTheDocument();
  });

  it('partial failure keeps only the failed rows (retry cannot duplicate); offline; 403', async () => {
    const onSave = jest.fn((items) => Promise.resolve({ saved: [{ input: items[0], uuid: 'x' }], failed: [{ input: items[1], error: refused }] }));
    const { unmount } = render(<DiagnosesSheet open onClose={jest.fn()} online existingNames={[]} useSearch={useSearch} onSave={onSave} />);
    await settled();
    await userEvent.type(screen.getByLabelText('Search diagnoses'), 'malaria');
    await userEvent.click(screen.getByRole('radio', { name: 'Test-malaria' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add another' }));
    const second = screen.getByRole('group', { name: 'Diagnosis 2' });
    await userEvent.type(within(second).getByLabelText('Search diagnoses'), 'asthma');
    await userEvent.click(within(second).getByRole('radio', { name: 'Test-asthma' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save 2 diagnoses' }));
    expect(await screen.findByText('1 saved. The ones below were not saved.')).toBeInTheDocument();
    expect(screen.getByText(/Synthetic validation refusal/)).toBeInTheDocument();
    expect(screen.getAllByRole('group', { name: /^Diagnosis \d$/ })).toHaveLength(1);
    expect(screen.getByText('Test-asthma')).toBeInTheDocument();
    expect(screen.queryByText('Test-malaria')).not.toBeInTheDocument();
    unmount();
    const r = render(<DiagnosesSheet open onClose={jest.fn()} online={false} existingNames={[]} useSearch={useSearch} onSave={jest.fn()} />);
    await settled();
    expect(screen.getByText('Offline. Connect to save diagnoses.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    r.unmount();
    render(<DiagnosesSheet open onClose={jest.fn()} online existingNames={[]} useSearch={useSearch} onSave={jest.fn().mockRejectedValue(forbidden)} />);
    await settled();
    await userEvent.type(screen.getByLabelText('Search diagnoses'), 'malaria');
    await userEvent.click(screen.getByRole('radio', { name: 'Test-malaria' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText("You don't have access to record diagnoses. Ask your clinic admin if you need it.")).toBeInTheDocument();
  });

  it('search states in a row: hint, loading, error with retry', async () => {
    const retry = jest.fn();
    let state: 'loading' | 'error' = 'loading';
    const useSearchState = (q: string): TrackedResult<Array<DiagnosisOption>> => (q.trim().length < 2 ? tracked({}) : state === 'loading' ? tracked({ isLoading: true }) : tracked({ error: new Error('x'), retry }));
    const { rerender } = render(<DiagnosesSheet open onClose={jest.fn()} online existingNames={[]} useSearch={useSearchState} onSave={jest.fn()} />);
    await settled();
    expect(screen.getByText('Type at least 2 letters.')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Search diagnoses'), 'ma');
    expect(screen.getByLabelText('Searching diagnoses')).toBeInTheDocument();
    state = 'error';
    rerender(<DiagnosesSheet open onClose={jest.fn()} online existingNames={[]} useSearch={useSearchState} onSave={jest.fn()} />);
    expect(screen.getByText("Diagnosis search didn't work. Try again.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
  });

  it('Conditions section: Add diagnoses on empty and on the list', async () => {
    const onAdd = jest.fn();
    const chart = '${openmrsSpaBase}patient/${patientUuid}/chart';
    const { rerender } = render(<ConditionsSection result={tracked({ data: { active: [], everRecorded: false } })} patientUuid={P} chartBasePath={chart} onAdd={onAdd} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add diagnoses' }));
    rerender(<ConditionsSection result={tracked({ data: { active: [{ id: '1', name: 'Test words', nonCoded: true }], everRecorded: true } })} patientUuid={P} chartBasePath={chart} onAdd={onAdd} />);
    expect(screen.getByText('Test words')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add diagnoses' }));
    expect(onAdd).toHaveBeenCalledTimes(2);
  });
});

// ======================= medicines review =======================

describe('Medicines review: Stop / Add', () => {
  const chart = '${openmrsSpaBase}patient/${patientUuid}/chart';
  const meds: MedicationSummary = {
    active: [1, 2, 3, 4].map((i) => ({ id: `m${i}`, name: `Test-drug ${i}`, dose: '1 Tablet', highAlert: i === 1 })),
    everRecorded: true,
  };
  const result = { ...tracked({ data: meds }), page: { fetched: 4, complete: true } } as never;

  it('Stop asks first; nothing until "Stop medicine"; then the row says Stopped (no second Stop); Show all; Add medicine', async () => {
    const onStop = jest.fn(() => Promise.resolve());
    const onAdd = jest.fn();
    render(<MedicationsSection result={result} patientUuid={P} chartBasePath={chart} onStop={onStop} onAdd={onAdd} />);
    expect(screen.queryByText('Test-drug 4')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show all 4 medicines' }));
    expect(screen.getByText('Test-drug 4')).toBeInTheDocument();
    // TASK-0036 follow-up: row actions sit behind one ⋮ (actions sheet)
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Test-drug 2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Stop Test-drug 2' }));
    const dialog = screen.getByRole('dialog', { name: 'Stop this medicine?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep medicine' }));
    expect(onStop).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Test-drug 2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Stop Test-drug 2' }));
    await settled();
    await userEvent.type(screen.getByLabelText('Reason (optional)'), 'Course complete');
    await userEvent.click(screen.getByRole('button', { name: 'Stop medicine' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledWith(expect.objectContaining({ id: 'm2' }), 'Course complete');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Actions for Test-drug 2' })).not.toBeInTheDocument());
    expect(screen.getByText('Stopped')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add medicine' }));
    expect(onAdd).toHaveBeenCalled();
  });

  it('blocked (no visit / offline) shows why and disables; failure shows the server text', async () => {
    const onStop = jest.fn().mockRejectedValue(refused);
    const { unmount } = render(<MedicationsSection result={result} patientUuid={P} chartBasePath={chart} onStop={onStop} stopBlocked="Orders are placed in a visit. Start a visit first." />);
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Test-drug 1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Stop Test-drug 1' }));
    expect(screen.getByText('Orders are placed in a visit. Start a visit first.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop medicine' })).toBeDisabled();
    unmount();
    render(<MedicationsSection result={result} patientUuid={P} chartBasePath={chart} onStop={onStop} />);
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Test-drug 1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Stop Test-drug 1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Stop medicine' }));
    expect(await screen.findByText('Medicine not stopped. Try again.')).toBeInTheDocument();
    expect(screen.getByText(/Synthetic validation refusal/)).toBeInTheDocument();
  });

  it('view only (no handlers): no Stop / Add, full-chart link as before', () => {
    render(<MedicationsSection result={result} patientUuid={P} chartBasePath={chart} />);
    expect(screen.queryByRole('button', { name: /Stop|Add medicine|Actions for/ })).not.toBeInTheDocument();
    expect(screen.getByText('View all 4 medicines')).toBeInTheDocument();
  });
});

// ======================= notes timeline =======================

describe('Notes timeline', () => {
  const notes: Array<VisitNoteRow> = [
    { uuid: 'n1', datetime: '2026-11-01T09:00:00Z', text: 'Older synthetic note', author: 'Test Doctor-One' },
    { uuid: 'n2', datetime: '2026-12-03T09:00:00Z', text: 'Subjective:\nSynthetic cough\n\nAssessment:\nSynthetic viral illness', author: 'Test Doctor-Two' },
  ];

  it('newest first; tap reads the full note (sections for a clinician note); All notes', async () => {
    const onAll = jest.fn();
    renderInApp(<NotesTimelineSection result={tracked({ data: notes })} onAll={onAll} />);
    const rows = within(screen.getByRole('list', { name: 'Notes, newest first' })).getAllByRole('button');
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual([expect.stringContaining('Test Doctor-Two'), expect.stringContaining('Test Doctor-One')]);
    await userEvent.click(rows[0]);
    const dialog = screen.getByRole('dialog', { name: 'Clinician note' });
    expect(within(dialog).getByRole('heading', { name: 'Assessment' })).toBeInTheDocument();
    expect(within(dialog).getByText('Synthetic viral illness')).toBeInTheDocument();
    await userEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]);
    await userEvent.click(rows[1]);
    expect(screen.getByRole('dialog', { name: 'Visit note' })).toHaveTextContent('Older synthetic note');
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Visit note' })).getAllByRole('button', { name: 'Close' })[0]);
    await userEvent.click(screen.getByRole('button', { name: 'Open notes' }));
    expect(onAll).toHaveBeenCalled();
  });

  it('caps the list at `shown`; loading / empty / error / 403 hidden', () => {
    const { rerender, container } = render(<NotesTimelineSection result={tracked({ data: notes })} shown={1} onAll={jest.fn()} />);
    expect(screen.getAllByRole('button', { name: /^Read note/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'All 2 notes' })).toBeInTheDocument();
    rerender(<NotesTimelineSection result={tracked({ isLoading: true })} />);
    expect(screen.getByLabelText('Loading notes')).toBeInTheDocument();
    rerender(<NotesTimelineSection result={tracked({ data: [] })} />);
    expect(screen.getByText('No visit notes yet for this patient.')).toBeInTheDocument();
    rerender(<NotesTimelineSection result={tracked({ error: new Error('x') })} />);
    expect(screen.getByText("Notes didn't load. Try again.")).toBeInTheDocument();
    rerender(<NotesTimelineSection result={tracked({ error: forbidden as never })} />);
    // TASK-0057: refused for the role = head + one line, no Try again (was: hidden)
    expect(container).not.toBeEmptyDOMElement();
    expect(screen.getByText('Not available for your role.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});

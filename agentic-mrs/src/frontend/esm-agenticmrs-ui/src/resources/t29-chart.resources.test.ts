/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { openmrsFetch } from '@openmrs/esm-framework';
import { checkPhoto, mapPhoto, uploadPatientPhoto } from './patient-photo.resource';
import {
  addRelationship,
  buildRelationshipPayload,
  mapCareTeam,
  mapFamily,
  mapProviders,
  relationOptions,
  removeRelationship,
  setCareTeamLink,
  splitDisplay,
} from './relationships.resource';
import { mapCliniciansSeen, mapEncounters, upcomingAppointments, upcomingOrders } from './care-team.resource';
import { addCarePlan, groupByEpisode, mapCarePlans, mapEpisodes, mapLinks, startEpisode, type Episode } from './episodes.resource';
import { fitWithin } from '../utils/image';
import { testConfig } from '../test-utils/fixtures';

// TASK-0029 resources. Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
const ME = 'p-me';
const cfg = testConfig().patientChart!;
beforeEach(() => fetchMock.mockReset());

describe('patient photo (O3 complex obs, as desktop registration)', () => {
  it('newest non-voided photo obs, same-origin bytes URL', () => {
    expect(
      mapPhoto({
        results: [
          { uuid: 'old', obsDatetime: '2026-01-01T00:00:00.000+0000' },
          { uuid: 'new', obsDatetime: '2026-12-01T00:00:00.000+0000' },
          { uuid: 'void', obsDatetime: '2026-12-05T00:00:00.000+0000', voided: true },
        ],
      }),
    ).toEqual({ obsUuid: 'new', src: '/openmrs/ws/rest/v1/obs/new/value', dateTime: '2026-12-01T00:00:00.000+0000' });
    expect(mapPhoto({ results: [] })).toBeNull();
  });

  it('upload = ONE multipart POST /obs {patient, file, json:{person, concept, groupMembers, obsDatetime}}', async () => {
    fetchMock.mockResolvedValue({ data: { uuid: 'o1' } });
    const file = Object.assign(new Blob(['x'], { type: 'image/jpeg' }), { name: 'IMG_1.jpg' });
    await uploadPatientPhoto({ patientUuid: ME, conceptUuid: cfg.photoConceptUuid, file, now: new Date('2026-12-06T10:00:00Z') });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('/ws/rest/v1/obs');
    expect(opts.method).toBe('POST');
    const form = opts.body as FormData;
    expect(form.get('patient')).toBe(ME);
    expect((form.get('file') as File).name).toBe('patient-photo.jpg');
    expect(JSON.parse(form.get('json') as string)).toEqual({
      person: ME,
      concept: '736e8771-e501-4615-bfa7-570c03f4bef5',
      groupMembers: [],
      obsDatetime: '2026-12-06T10:00:00.000+0000',
    });
  });

  it('checks type and size; resize keeps the aspect ratio and never enlarges', () => {
    const rules = { maxBytes: 100, mimeTypes: ['image/jpeg', 'image/png'] };
    expect(checkPhoto({ type: 'application/pdf', size: 10 }, rules)).toBe('type');
    expect(checkPhoto({ type: 'image/png', size: 101 }, rules)).toBe('size');
    expect(checkPhoto(null, rules)).toBe('empty');
    expect(checkPhoto({ type: 'image/jpeg', size: 10 }, rules)).toBeNull();
    expect(fitWithin(4000, 3000, 1024)).toEqual({ width: 1024, height: 768 });
    expect(fitWithin(800, 600, 1024)).toEqual({ width: 800, height: 600 });
  });
});

const rel = (uuid: string, type: [string, string, string], a: string, b: string, extra: object = {}) => ({
  uuid,
  relationshipType: { uuid: type[0], aIsToB: type[1], bIsToA: type[2] },
  personA: { uuid: a, display: `ID-${a} - Person ${a}`, isPatient: true, gender: 'F', age: 40 },
  personB: { uuid: b, display: `ID-${b} - Person ${b}`, isPatient: true, gender: 'M', age: 10 },
  startDate: '2026-12-01T00:00:00.000+0000',
  ...extra,
});
const PARENT: [string, string, string] = ['t-parent', 'Parent', 'Child'];
const SIB: [string, string, string] = ['t-sib', 'Sibling', 'Sibling'];
const PCP: [string, string, string] = [cfg.pcpRelationshipTypeUuid, 'Primary care provider', 'Patient'];

describe('family (core relationships)', () => {
  it('reads the relation from this patient’s side; skips voided, ended and excluded types', () => {
    const raw = {
      results: [
        rel('r1', PARENT, 'mum', ME), // mum is A = Parent of me
        rel('r2', PARENT, ME, 'kid'), // I am the parent -> kid is my Child
        rel('r3', SIB, 'sis', ME),
        rel('r4', SIB, 'gone', ME, { voided: true }),
        rel('r5', SIB, 'old', ME, { endDate: '2020-01-01T00:00:00.000+0000' }),
        rel('r7', SIB, 'endedToday', ME, { endDate: '2026-12-06T00:00:00.000+0000' }),
        rel('r6', PCP, 'doc', ME),
      ],
    };
    const fam = mapFamily(raw, ME, [cfg.pcpRelationshipTypeUuid], new Date('2026-12-06'));
    expect(fam.map((f) => [f.relation, f.person.uuid, f.person.name, f.person.identifier])).toEqual([
      ['Child', 'kid', 'Person kid', 'ID-kid'],
      ['Parent', 'mum', 'Person mum', 'ID-mum'],
      ['Sibling', 'sis', 'Person sis', 'ID-sis'],
    ]);
    expect(splitDisplay('Plain Name')).toEqual({ name: 'Plain Name' });
  });

  it('relation choices: one per side, symmetric types once; payload puts the other person on the chosen side', () => {
    const opts = relationOptions([
      { uuid: 't-parent', aIsToB: 'Parent', bIsToA: 'Child' },
      { uuid: 't-sib', aIsToB: 'Sibling', bIsToA: 'Sibling' },
    ]);
    expect(opts.map((o) => o.label)).toEqual(['Parent', 'Child', 'Sibling']);
    expect(buildRelationshipPayload(ME, 'x', opts[0], '2026-12-06')).toEqual({ personA: 'x', personB: ME, relationshipType: 't-parent', startDate: '2026-12-06' });
    expect(buildRelationshipPayload(ME, 'x', opts[1], '2026-12-06')).toEqual({ personA: ME, personB: 'x', relationshipType: 't-parent', startDate: '2026-12-06' });
  });

  it('link = one POST /relationship; unlink = DELETE (void, no purge)', async () => {
    fetchMock.mockResolvedValue({ data: {} });
    await addRelationship(ME, 'x', relationOptions([{ uuid: 't-sib', aIsToB: 'Sibling', bIsToA: 'Sibling' }])[0], '2026-12-06');
    await removeRelationship('r1');
    expect(fetchMock.mock.calls.map(([u, o]) => [u, o.method])).toEqual([
      ['/ws/rest/v1/relationship', 'POST'],
      ['/ws/rest/v1/relationship/r1', 'DELETE'],
    ]);
  });
});

describe('care team (TASK-0031 H4 relationship types)', () => {
  it('PCP / proxy = newest link where the patient is B; specialists = all', () => {
    const raw = {
      results: [
        rel('p1', PCP, 'docOld', ME, { startDate: '2025-01-01' }),
        rel('p2', PCP, 'docNew', ME, { startDate: '2026-11-01' }),
        rel('x1', [cfg.proxyRelationshipTypeUuid, 'Health care proxy', 'Principal'], 'son', ME),
        rel('s1', [cfg.specialistRelationshipTypeUuid, 'Specialist', 'Patient'], 'onco', ME),
        rel('n1', PCP, ME, 'someoneElse'), // I am someone's PCP: not mine
      ],
    };
    const team = mapCareTeam(raw, ME, { pcp: cfg.pcpRelationshipTypeUuid, proxy: cfg.proxyRelationshipTypeUuid, specialist: cfg.specialistRelationshipTypeUuid });
    expect(team.pcp?.person).toEqual({ uuid: 'docNew', name: 'Person docNew' });
    expect(team.proxy?.uuid).toBe('x1');
    expect(team.specialists.map((s) => s.uuid)).toEqual(['s1']);
  });

  it('changing the PCP ends the old link today, then creates the new one (A = the clinician’s person)', async () => {
    fetchMock.mockResolvedValue({ data: {} });
    await setCareTeamLink({ patientUuid: ME, personUuid: 'docPerson', typeUuid: 'pcpType', replace: 'old', startDate: '2026-12-06' });
    expect(fetchMock.mock.calls.map(([u, o]) => [u, o.method, o.body])).toEqual([
      ['/ws/rest/v1/relationship/old', 'POST', { endDate: '2026-12-06' }],
      ['/ws/rest/v1/relationship', 'POST', { personA: 'docPerson', personB: ME, relationshipType: 'pcpType', startDate: '2026-12-06' }],
    ]);
    expect(mapProviders({ results: [{ uuid: 'pr', display: 'P1 - Dr Test', person: { uuid: 'pp', display: 'Dr Test' } }, { uuid: 'r', retired: true, person: { uuid: 'q' } }] })).toEqual([
      { personUuid: 'pp', name: 'Dr Test', sub: 'P1' },
    ]);
  });

  it('clinicians seen from encounter providers: newest first, counted, types listed', () => {
    const raw = {
      results: [
        { uuid: 'e1', encounterDatetime: '2026-12-01T10:00:00Z', encounterType: { display: 'Visit Note' }, encounterProviders: [{ provider: { uuid: 'a', display: 'P1 - Dr A' } }] },
        { uuid: 'e2', encounterDatetime: '2026-12-05T10:00:00Z', encounterType: { display: 'Oncology consult' }, encounterProviders: [{ provider: { uuid: 'a', display: 'P1 - Dr A' } }, { provider: { uuid: 'b', display: 'P2 - Dr B' } }] },
        { uuid: 'e3', voided: true, encounterDatetime: '2026-12-06T10:00:00Z', encounterProviders: [{ provider: { uuid: 'c', display: 'P3 - Dr C' } }] },
      ],
    };
    expect(mapCliniciansSeen(raw)).toEqual([
      { providerUuid: 'a', name: 'Dr A', seenFor: ['Oncology consult', 'Visit Note'], lastSeen: '2026-12-05T10:00:00Z', times: 2 },
      { providerUuid: 'b', name: 'Dr B', seenFor: ['Oncology consult'], lastSeen: '2026-12-05T10:00:00Z', times: 1 },
    ]);
    expect(mapEncounters(raw).map((e) => e.uuid)).toEqual(['e2', 'e1']);
  });

  it('upcoming: open appointments from today, soonest first; orders not completed/declined', () => {
    const a = (uuid: string, start: string, status: string) => ({ uuid, start, status, service: 's', providers: [], patient: { uuid: ME, name: '' } });
    expect(
      upcomingAppointments([a('1', '2026-12-20T09:00:00Z', 'Scheduled'), a('2', '2026-12-01T09:00:00Z', 'Scheduled'), a('3', '2026-12-10T09:00:00Z', 'Cancelled'), a('4', '2026-12-08T09:00:00Z', 'Scheduled')], new Date('2026-12-06T12:00:00Z')).map((x) => x.uuid),
    ).toEqual(['4', '1']);
    expect(upcomingOrders([{ uuid: 'o1', type: 'Test', name: 'CBC', fulfillerStatus: 'COMPLETED' }, { uuid: 'o2', type: 'Test', name: 'LFT' }]).map((o) => o.uuid)).toEqual(['o2']);
  });
});

const enr = (uuid: string, program: string, start: string, end?: string, attributes: Array<object> = []) => ({
  uuid,
  program: { uuid: program, name: program === cfg.episodeProgramUuid ? 'Episode of care' : 'Oncology care plan' },
  dateEnrolled: `${start}T00:00:00.000+0000`,
  dateCompleted: end ? `${end}T00:00:00.000+0000` : null,
  attributes,
});

describe('episodes and care plans (TASK-0031 H1/H3: program enrollments)', () => {
  const onco = cfg.carePlanProgramUuids[1];
  const raw = {
    results: [
      enr('ep1', cfg.episodeProgramUuid, '2026-10-01', '2026-10-20'),
      enr('ep2', cfg.episodeProgramUuid, '2026-12-01', undefined, [{ attributeType: { uuid: cfg.episodeTitleAttributeTypeUuid }, value: 'Chest pain work-up' }]),
      enr('cp1', onco, '2026-11-01', undefined, [
        { attributeType: { uuid: cfg.carePlanDescriptionAttributeTypeUuid }, value: 'Adjuvant chemotherapy' },
        { attributeType: { uuid: cfg.carePlanGoalAttributeTypeUuid }, value: 'Complete 6 cycles' },
        { attributeType: { uuid: cfg.carePlanGoalAttributeTypeUuid }, value: 'Old goal', voided: true },
      ]),
      { ...enr('void', cfg.episodeProgramUuid, '2026-12-02'), voided: true },
      enr('other', 'some-program', '2026-01-01'),
    ],
  };

  it('episodes: open first, newest first; care plans with description + goals', () => {
    expect(mapEpisodes(raw, cfg)).toEqual([
      { uuid: 'ep2', title: 'Chest pain work-up', start: '2026-12-01', end: undefined, open: true },
      { uuid: 'ep1', title: undefined, start: '2026-10-01', end: '2026-10-20', open: false },
    ]);
    expect(mapCarePlans(raw, cfg)).toEqual([
      { uuid: 'cp1', programUuid: onco, type: 'Oncology care plan', title: undefined, description: 'Adjuvant chemotherapy', goals: ['Complete 6 cycles'], start: '2026-11-01', end: undefined, active: true },
    ]);
  });

  it('start episode / add care plan = ONE POST /programenrollment each, per the contract', async () => {
    fetchMock.mockResolvedValue({ data: { uuid: 'new' } });
    await startEpisode({ patientUuid: ME, cfg, date: '2026-12-06', locationUuid: 'loc', title: ' Chest pain ' });
    await addCarePlan({ patientUuid: ME, cfg, programUuid: onco, date: '2026-12-06', description: 'Plan', goals: ['G1', ' ', 'G2'] });
    expect(fetchMock.mock.calls.map(([u, o]) => [u, o.method, o.body])).toEqual([
      ['/ws/rest/v1/programenrollment', 'POST', { patient: ME, program: cfg.episodeProgramUuid, dateEnrolled: '2026-12-06', location: 'loc', attributes: [{ attributeType: cfg.episodeTitleAttributeTypeUuid, value: 'Chest pain' }] }],
      [
        '/ws/rest/v1/programenrollment',
        'POST',
        {
          patient: ME,
          program: onco,
          dateEnrolled: '2026-12-06',
          attributes: [
            { attributeType: cfg.carePlanDescriptionAttributeTypeUuid, value: 'Plan' },
            { attributeType: cfg.carePlanGoalAttributeTypeUuid, value: 'G1' },
            { attributeType: cfg.carePlanGoalAttributeTypeUuid, value: 'G2' },
          ],
        },
      ],
    ]);
  });

  it('grouping: explicit link wins, else the episode whose dates contain it, else "No episode"; open episode first', () => {
    const eps: Array<Episode> = mapEpisodes(raw, cfg);
    const n = (uuid: string, datetime: string) => ({ uuid, datetime });
    const links = mapLinks({ results: [{ uuid: 'l1', episode: { uuid: 'ep1' }, encounter: { uuid: 'late' } }, { uuid: 'l2', voided: true, episode: { uuid: 'ep2' }, encounter: { uuid: 'a' } }] });
    const groups = groupByEpisode([n('a', '2026-12-03T10:00:00Z'), n('b', '2026-10-05T10:00:00Z'), n('late', '2026-11-15T10:00:00Z'), n('c', '2026-11-10T10:00:00Z')], eps, links);
    expect(groups.map((g) => [g.episode?.uuid ?? 'none', g.items.map((i) => i.uuid)])).toEqual([
      ['ep2', ['a']],
      ['ep1', ['late', 'b']],
      ['none', ['c']],
    ]);
  });
});

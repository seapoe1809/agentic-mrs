/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { Type } from '@openmrs/esm-framework';

/**
 * Configuration for the AgenticMRS mobile screens.
 *
 * Nothing clinical or financial is decided here: concept UUIDs only say WHICH observations to show,
 * interpretation codes only say which backend-computed flags count as critical, and all money values
 * come from the knowledgebase-generated config (`billing.keyValues` mirrors
 * knowledgebase/sync/generated/jsonkeyvalues/agenticmrs-billing.json). Defaults are empty for money,
 * so a missing setup shows "Prices aren't set up" instead of a guessed price.
 */
export const configSchema = {
  vitals: {
    _type: Type.Object,
    _description:
      'Concept UUIDs for the latest-vitals grid, in display order. Same concepts as @openmrs/esm-patient-vitals-app (CIEL).',
    _default: {
      systolicBloodPressure: '5085AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      diastolicBloodPressure: '5086AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      pulse: '5087AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      temperature: '5088AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      respiratoryRate: '5242AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      oxygenSaturation: '5092AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      weight: '5089AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      height: '5090AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      bmi: '1342AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    },
  },
  staleVitalsHours: {
    _type: Type.Number,
    _default: 24,
    _description: 'Vitals older than this many hours are labelled "Last recorded ..." (display rule only).',
  },
  criticalInterpretationCodes: {
    _type: Type.Array,
    _elements: { _type: Type.String },
    _default: ['HH', 'LL', 'AA'],
    _description:
      'FHIR v3-ObservationInterpretation codes, computed by the backend from concept reference ranges, that the safety strip shows as critical. The UI never computes a flag itself.',
  },
  criticalResultsLookbackCount: {
    _type: Type.Number,
    _default: 50,
    _description: 'How many of the latest laboratory observations to scan for critical interpretations.',
  },
  paging: {
    criticalResultsMaxPages: {
      _type: Type.Number,
      _default: 50,
      _description:
        'Today/Tasks critical results: how many FHIR pages (100 lab results each) to read before stopping. If the day has more, the screen shows a critical "Couldn\'t check all results" alert (never "none").',
    },
    listMaxPages: {
      _type: Type.Number,
      _default: 5,
      _description:
        'Other lists (today\'s visits, queue, bills, medicines): how many pages of 100 to read. If there are more, the screen says "Showing the first N".',
    },
  },
  listScope: {
    defaultToSessionLocation: {
      _type: Type.Boolean,
      _default: true,
      _description:
        'Today, Tasks and Patients start with "This location" (visits and queue entries at the session location). Users can switch to "All locations". The persona matrix may set this per role later.',
    },
  },
  visit: {
    defaultVisitTypeUuid: {
      _type: Type.String,
      _default: '7b0f5697-27e3-40c4-8bae-f4049abfb4ed',
      _description:
        'Visit type pre-selected in the "Start visit" sheet (W-08). Default = O3 reference "Facility Visit". Empty or unknown = the user picks one.',
    },
  },
  appointments: {
    defaultDurationMins: {
      _type: Type.Number,
      _default: 15,
      _description: 'Length of a booked appointment when the service has no duration (W-09).',
    },
    showOnToday: {
      _type: Type.Boolean,
      _default: true,
      _description:
        'Show "Appointments today" (check-in) on the Today screen. The persona matrix may turn it off for clinical roles.',
    },
    firstSlotTime: {
      _type: Type.String,
      _default: '09:00',
      _description:
        'TASK-0039 #7: default time (HH:mm, clinic local time) for a new booking on a future day: the clinic\'s first slot. Today keeps the next quarter hour.',
    },
    lastSlotTime: {
      _type: Type.String,
      _default: '17:00',
      _description: 'TASK-0039 #7: a booking for today after this time defaults to the next clinic day at firstSlotTime.',
    },
    followUpPicks: {
      _type: Type.Array,
      _elements: { _type: Type.String },
      _default: ['2w', '1m', '3m', '6m'],
      _description:
        'TASK-0039 #7: follow-up quick picks on the booking sheet: number + unit (d days, w weeks, m months), e.g. "2w", "3m".',
    },
  },
  patientsDefaultList: {
    _type: Type.String,
    _default: 'visits',
    _description:
      'Patients tab list shown first: "visits" (with a visit today) or "appointments" (front desk). Persona matrix may set it per role.',
  },
  queue: {
    defaultQueueUuid: {
      _type: Type.String,
      _default: '',
      _description:
        'Queue shown first on the Queue screen and pre-selected in "Add to queue" (W-10). Empty = the first queue at the session location. On the Queue screen a matching defaultQueueByRole rule wins over this.',
    },
    defaultQueueByRole: {
      _type: Type.Array,
      _elements: {
        _type: Type.Object,
        _elements: {
          roles: { _type: Type.Array, _elements: { _type: Type.String } },
          queue: { _type: Type.String },
        },
      },
      _default: [
        // O3 reference metadata queue names (a uuid works too); role names are existing O3 roles (docs/personas)
        { roles: ['Organizational: Doctor'], queue: 'Outpatient Consultation' },
        { roles: ['Organizational: Nurse'], queue: 'Outpatient Triage' },
      ],
      _description:
        'BUG-0085: the queue the Queue screen opens on for a user who has not picked one on this device yet, by role: [{ roles: [O3 role names], queue: queue uuid or name }]. First rule with one of the user\'s roles and a queue at the session location wins; none = defaultQueueUuid. Once the user taps a queue chip, the last-used queue wins. Display only.',
    },
    handOff: {
      _type: Type.Object,
      _default: {
        // O3 reference metadata: Outpatient Triage -> Outpatient Consultation
        'd692a223-e140-11ee-bad2-0242ac120002': '13b656d3-e141-11ee-bad2-0242ac120002',
      },
      _description:
        'TASK-0039 #4: "Send to" default next queue, as { fromQueueUuid: toQueueUuid }. A queue not listed defaults to the first other queue at the location.',
    },
    urgentPriorityNames: {
      _type: Type.Array,
      _elements: { _type: Type.String },
      _default: ['Urgent'],
      _description:
        'TASK-0039 #4: priority (queue module metadata name) suggested on "Send to" when this visit has critical vitals. Shown as a suggestion; the user can change it.',
    },
    openChartOnCallIn: {
      _type: Type.Boolean,
      _default: true,
      _description:
        'TASK-0041 #6/#7: "Call in" (row or Call next) also opens the patient\'s chart (one tap instead of two). false = stay on the Queue screen.',
    },
  },
  orders: {
    careSettingUuid: {
      _type: Type.String,
      _default: '6f0c9a92-6f24-11e3-af88-005056821db0',
      _description:
        'Care setting for the read-only Orders list (W-13). Default = O3 "Outpatient", same as @openmrs/esm-patient-orders-app.',
    },
    encounterTypeUuid: {
      _type: Type.String,
      _default: '39da3525-afe4-45ff-8977-c53b7b359158',
      _description:
        'Encounter type for orders signed on the phone (TASK-0020). Same default as the O3 order basket (orderEncounterType "Order").',
    },
    encounterRoleUuid: {
      _type: Type.String,
      _default: '240b26f9-dd88-4172-823d-4a8bfeb7841f',
      _description: 'Encounter role of the ordering provider ("Clinician").',
    },
    labOrderablesConceptSetUuid: {
      _type: Type.String,
      _default: '1748a953-d12e-4be1-914c-f6b096c6cdef',
      _description:
        'Concept set whose members are the orderable lab tests (O3 tests app default "Tests Orderability"). Only these can be ordered on the phone.',
    },
    drugOrderTypeUuid: {
      _type: Type.String,
      _default: '131168f4-15f5-102d-96e4-000c29c2a5d7',
      _description: 'Order type "Drug Order" (core).',
    },
    testOrderTypeUuid: {
      _type: Type.String,
      _default: '52a447d3-a64a-11e3-9aeb-50e549534c5e',
      _description: 'Order type "Test Order" (core).',
    },
    otherConceptUuid: {
      _type: Type.String,
      _default: '5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      _description:
        'TASK-0030 "Other" free-text order: the orderable concept (CIEL 5622 "Other"); the clinician\'s words go in the order instructions.',
    },
    otherOrderTypeUuid: {
      _type: Type.String,
      _default: '',
      _description:
        'TASK-0030: order type for "Other" free-text orders. Empty = the Test Order type (no general order type exists in this distro; TASK-0031).',
    },
    chartDashboard: {
      _type: Type.String,
      _default: 'orders',
      _description: 'Stock O3 chart dashboard path for "Open orders in the full chart".',
    },
  },
  lab: {
    worklistDays: {
      _type: Type.Number,
      _default: 7,
      _description:
        'TASK-0026 P4: the phone Laboratory worklist shows test orders activated in the last N days (desktop laboratory app filters by date the same way).',
    },
    criticalWindowHours: {
      _type: Type.Number,
      _default: 72,
      _description:
        'BUG-0005 / TASK-0027: one rule for Summary, Results "Flagged only" and Today/Tasks. A critical lab result stays shown for this many hours (rolling window, not the calendar day), even after a later normal result, until an acknowledgement step exists. Research doc §6; owner confirmed 72 h.',
    },
    trendMonths: {
      _type: Type.Number,
      _default: 12,
      _description: 'TASK-0027: a test trend (tap a lab flag) shows results from the last N months; "Show all" drops the window.',
    },
    trendMax: {
      _type: Type.Number,
      _default: 10,
      _description: 'TASK-0027: at most this many results in a test trend before "Show all".',
    },
  },
  dispensing: {
    days: {
      _type: Type.Number,
      _default: 90,
      _description:
        'TASK-0026 P7: the phone Dispensing worklist shows prescriptions from the last N days; older active orders count as expired (desktop dispensing medicationRequestExpirationPeriodInDays, 90).',
    },
    valueSets: {
      pauseReason: {
        _type: Type.String,
        _default: '2462a9d7-61fb-4bf5-9359-aedecb8d03cb',
        _description: 'FHIR ValueSet of reasons to pause a prescription (desktop default: CIEL 168099).',
      },
      closeReason: {
        _type: Type.String,
        _default: '2462a9d7-61fb-4bf5-9359-aedecb8d03cb',
        _description: 'FHIR ValueSet of reasons to close a prescription (desktop default: CIEL 168099).',
      },
      substitutionType: {
        _type: Type.String,
        _default: 'b9c5bca0-d026-4245-a4d2-e4c0a8999082',
        _description: 'FHIR ValueSet of substitution types (desktop default).',
      },
      substitutionReason: {
        _type: Type.String,
        _default: '2de6e1be-f2dd-4ba0-9516-8a611aa2af9b',
        _description: 'FHIR ValueSet of substitution reasons (desktop default: CIEL 167862).',
      },
    },
  },
  forms: {
    recentDays: {
      _type: Type.Number,
      _default: 500,
      _description:
        'TASK-0026 P6: "Last filled" on the phone Forms list looks at the patient\'s encounters from the last N days (desktop clinical forms uses 500).',
    },
  },
  highAlertMedicationConceptUuids: {
    _type: Type.Array,
    _elements: { _type: Type.String },
    _default: [],
    _description:
      'Medication concept UUIDs sorted first (anticoagulants, insulin ...). Clinical config: needs clinical sign-off; empty by default.',
  },
  summaryPrimaryAction: {
    _type: Type.String,
    _default: 'vitals',
    _description:
      'Deprecated, ignored (TASK-0013): the summary now has the patient bottom bar (Summary · Vitals · Assistant · Notes · Bill). Kept so existing configs still validate.',
  },
  chartBasePath: {
    _type: Type.String,
    _default: '${openmrsSpaBase}/patient/${patientUuid}/chart',
    _description: 'Existing O3 patient chart (used for "Open full chart", allergies and starting a visit).',
  },
  billing: {
    keyValues: {
      _type: Type.Object,
      _default: {},
      _description:
        'Copy of the knowledgebase-generated jsonkeyvalues (agenticmrs.billing.currency, .currencySymbol, .unitRate, .ratesEffectiveFrom, .units.<CODE>). Generated, never typed by hand.',
    },
    currencyDecimals: {
      _type: Type.Number,
      _default: 2,
      _description: 'Decimal places for money (knowledgebase unit-rates.json rates.<currency>.decimals).',
    },
    modifierCodes: {
      _type: Type.Array,
      _elements: { _type: Type.String },
      _default: [],
      _description:
        'Work-unit codes that are modifiers (knowledgebase modifiers.json). Shown indented with a "Modifier" tag.',
    },
    numberLocale: {
      _type: Type.String,
      _default: '',
      _description:
        'Locale for digit grouping (e.g. en-IN, en-US). Empty = browser locale. Currency always comes from keyValues.',
    },
    paymentHandoffPath: {
      _type: Type.String,
      _default: '${openmrsSpaBase}/patient/${patientUuid}/chart/billing-history',
      _description:
        'Where staff take payment: the existing @openmrs/esm-billing-app flow. This module never submits payments.',
    },
    dockCheckoutRoles: {
      _type: Type.Array,
      _elements: { _type: Type.String },
      // existing O3 role names (docs/personas; tests/e2e/personas: the cashier stand-in is Registration Clerk, O3 has no biller role)
      _default: ['Organizational: Registration Clerk'],
      _description:
        'BUG-0095: users with one of these EXISTING O3 roles also get "Checkout" as the primary of the patient summary\'s Visit actions dock while a visit is open (pay before or during the visit; J5.1 = 1 tap). Everyone gets it with no open visit. Still needs button checkout.takePayment. Display only: nothing is granted; the server checks every request.',
    },
  },
  unitLabels: {
    _type: Type.Object,
    _default: {
      'DEG C': '°C',
      'beats/min': 'bpm',
      'breaths/min': '/min',
      'kg/m2': 'kg/m²',
    },
    _description:
      'Display labels for concept units (key = unit as stored on the concept). Display only: values and ranges are never changed. Units not listed are shown as stored.',
  },
  vitalsForm: {
    encounterTypeUuid: {
      _type: Type.UUID,
      _default: '67a71486-1a54-468f-ac3e-7091a9a79584',
      _description:
        'Encounter type for saved vitals. Same default as @openmrs/esm-patient-vitals-app (vitals.encounterTypeUuid).',
    },
    formUuid: {
      _type: Type.String,
      _default: '',
      _description:
        'Optional form uuid attached to the encounter. Empty = none (the O3 default Vitals form uuid does not exist on every server).',
    },
  },
  buttons: {
    _type: Type.Object,
    _default: {},
    _description:
      'Per-persona button visibility (1 shown / 0 hidden). Generated by `make kb-sync` from knowledgebase/ui/buttons.json; never typed here. Empty = every button shown. Display only: the server checks every request.',
  },
  registration: {
    identifierTypeUuid: {
      _type: Type.String,
      _default: '05a29f94-c0ed-11e2-94be-8c13b969e334',
      _description:
        'Patient identifier type for new patients registered on the phone (TASK-0026 P2). Its server-side idgen auto-generation option supplies the ID; same default as the O3 registration app (OpenMRS ID).',
    },
    maxAgeYears: {
      _type: Type.Number,
      _default: 140,
      _description:
        'Entry check only: a date of birth / estimated age older than this is rejected as a typo (desktop registration uses 140).',
    },
  },
  access: {
    requiredPrivileges: {
      _type: Type.Array,
      _elements: { _type: Type.String },
      _default: ['Get Patients'],
      _description:
        'L-12: EXISTING O3 privileges a signed-in user needs before the phone app shows its screens; without them the user sees "You don\'t have access to this app" + Sign out. Display only: nothing is granted or removed; the server checks every request. "System Developer" always passes.',
    },
    limitedEntries: {
      _type: Type.Array,
      _elements: { _type: Type.Object },
      // SEC[P3|AUTHZ|SEC-0961]: limited-mode entries are display routing only, keyed on an existing stock-management privilege ('Task: stockmanagement.stockItems.dispense', held by role Inventory Dispensing) that is not a prescription-dispensing privilege; review against the persona matrix and switch to the pharmacist role's own privilege once the owner picks one (TASK-0035), before production
      _default: [
        {
          key: 'dispensing',
          path: '/dispensing',
          routes: ['/dispensing'],
          privileges: ['Task: stockmanagement.stockItems.dispense'],
          roles: [],
        },
        // TASK-0042 #14 / TASK-0057: lab technician lands on the Laboratory worklist; results of a patient and Messages
        // (critical value) stay reachable. Keyed on the real lab role (TASK-0057 "Organizational: Lab Technician", or its
        // two Application roles assigned directly) AND the lab's own write privilege (Edit Orders = fulfiller status), so
        // a user with only "Uses Patient Summary" (read-only chart) is no longer taken for a lab tech, and a doctor or a
        // nurse (other job roles) keeps the full app.
        {
          key: 'lab',
          path: '/lab',
          routes: ['/lab', '/patient/*/results', '/messages'],
          privileges: ['Edit Orders'],
          roles: ['Organizational: Lab Technician', 'Application: Enters Lab Results', 'Application: Uses Patient Summary'],
          onlyRoles: true,
          // BUG-0173: also Queue / Assistant / Messages when the lab_tech persona file shows them (shell/app-access.ts)
          personaScreens: true,
        },
      ],
      _description:
        'L-12 (TASK-0035): users WITHOUT access.requiredPrivileges who match one of these entries get a limited phone app instead of "You don\'t have access to this app": only the entry\'s routes plus More/Settings, bottom bar = the entry + More, no Assistant (BUG-0173: an entry with personaScreens: true also opens Queue, Messages and the Assistant when the persona\'s show turns them on). First match wins. An entry matches with every listed EXISTING privilege and (no roles, or any listed role). Display routing only: nothing is granted; the server checks every request. Each item: { key, path, routes: [path prefixes], privileges: [...], roles: [...] }. Empty = no limited mode.',
    },
  },
  flowsheet: {
    _type: Type.Object,
    _default: {},
    _description:
      'Vitals+ field set (TASK-0024): groups, fields, score items, bands and location presets. Generated by `make kb-sync` from knowledgebase/clinical/flowsheet-fields.json (served as agenticmrs-config.json); never typed here. Empty = the classic vitals fields only.',
  },
  customMetrics: {
    setUuid: {
      _type: Type.String,
      _default: 'd74a7d78-2884-4165-94d2-e09329963fd8',
      _description:
        'TASK-0030/0031 (H8): concept set "Custom vital signs" whose numeric members are the "Custom" vitals metrics (name, unit, normal range live on each concept). Empty = no Custom section.',
    },
    numericDatatypeUuid: {
      _type: Type.String,
      _default: '8d4a4488-c2cc-11de-8d13-0010c6dffd0f',
      _description: 'Concept datatype "Numeric" (core) for metrics an admin creates on the phone.',
    },
    conceptClassUuid: {
      _type: Type.String,
      _default: '8d492774-c2cc-11de-8d13-0010c6dffd0f',
      _description: 'Concept class for new custom metrics. Default "Misc", as verified in TASK-0031 H8.',
    },
  },
  visitNote: {
    encounterTypeUuid: {
      _type: Type.UUID,
      _default: 'd7151f82-c1f3-4152-a605-2f9ea7414a79',
      _description:
        'Encounter type for visit notes. Same default as @openmrs/esm-patient-notes-app (visitNoteConfig.encounterTypeUuid, "Visit Note").',
    },
    noteConceptUuid: {
      _type: Type.ConceptUuid,
      _default: '162169AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      _description:
        'Free-text note concept. Same default as @openmrs/esm-patient-notes-app (visitNoteConfig.encounterNoteTextConceptUuid, CIEL "Text of encounter note").',
    },
    encounterRoleUuid: {
      _type: Type.UUID,
      _default: '240b26f9-dd88-4172-823d-4a8bfeb7841f',
      _description:
        'Encounter role for the signed-in provider. Same default as @openmrs/esm-patient-notes-app (visitNoteConfig.clinicianEncounterRole, "Clinician").',
    },
    formUuid: {
      _type: Type.String,
      _default: '',
      _description:
        'Optional form uuid for the note encounter. Empty = none (the O3 default Visit Note form c75f120a-… is not present on every server).',
    },
    listLimit: {
      _type: Type.Number,
      _default: 20,
      _description: 'How many recent visit notes the Notes screen shows.',
    },
    sectionConcepts: {
      _type: Type.Object,
      _default: {
        subjective: '61675c28-e628-4173-bc65-d5e0df78a6da',
        objective: 'be371d75-4508-49b0-b162-8532ae1ac06d',
        assessment: '159395AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        reasoning: '',
        plan: '',
      },
      _description:
        'Clinician note (TASK-0020): optional EXISTING text concepts that also store one section as its own obs, next to the full note text (noteConceptUuid). Defaults: CIEL 167954 "Subjective narrative", CIEL 167955 "Objective narrative", CIEL 159395 "Clinical impression comment" (Assessment). Empty = the section lives only in the full note text (no CIEL concept for clinical reasoning or plan on this server; see harness/board/DEFERRED.md).',
    },
  },
  patientDetails: {
    phoneAttributeTypeUuid: {
      _type: Type.String,
      _default: '14d4f066-15f5-102d-96e4-000c29c2a5d7',
      _description:
        'Person attribute type that holds the phone number (core "Telephone Number"). Edited from the patient summary (TASK-0020).',
    },
  },
  // TASK-0029: patient chart header photo, family, care plan, episodes of care.
  patientChart: {
    photoConceptUuid: {
      _type: Type.String,
      _default: '736e8771-e501-4615-bfa7-570c03f4bef5',
      _description: 'Complex concept of the patient photo obs (O3 default "Patient Identification Photo", same as desktop registration and banner).',
    },
    photoMaxMb: { _type: Type.Number, _default: 5, _description: 'Largest photo accepted after resizing on the phone (server attachments limit: 5 MB).' },
    photoMaxPx: { _type: Type.Number, _default: 1024, _description: 'Photos are resized on the phone to at most this many pixels on the long side before upload.' },
    familyExcludeRelationshipTypeUuids: {
      _type: Type.Array,
      _elements: { _type: Type.String },
      _default: [
        '8d919b58-c2cc-11de-8d13-0010c6dffd0f',
        '53d8a8f3-0084-4a52-8666-c655f5bd2689',
        '117ac27a-7fec-4834-8fad-d967c702c15a',
        '8c8bbfe3-8454-41f9-a180-55f7058af9bd',
        'd0ea6fed-9e94-4015-9fdd-7a47da359253',
        '44bf821e-c83b-49b6-9a3f-27f08cec89b9',
        '83ddda8a-a56f-4b5b-9a67-99d22ea79a72',
      ],
      _description: 'Relationship types NOT offered or listed under Family (core Doctor/Patient, Supervisor, Clinician/Patient, Community Health Worker/Patient; TASK-0031 PCP, health care proxy, specialist). Every other type is a family/personal link.',
    },
    cliniciansSeenEncounters: { _type: Type.Number, _default: 50, _description: 'Care plan "Clinicians seen" reads the providers of the last N encounters.' },
    upcomingShown: { _type: Type.Number, _default: 3, _description: 'Care plan: how many upcoming orders / appointments are listed before "See all".' },
    // TASK-0031 contracts (ADR 0009, docker/initializer): episodes and care plans are core program enrollments.
    episodeProgramUuid: { _type: Type.String, _default: 'b6a91e34-324c-4a29-b525-438fc91530c9', _description: 'Program "Episode of care" (TASK-0031 H1). Empty = no Episode of care button.' },
    episodeTitleAttributeTypeUuid: { _type: Type.String, _default: 'aa0cc5aa-e955-44b4-b870-8d5e10073ce0', _description: 'Program attribute type "Episode title" (free text label of an episode or care plan).' },
    episodeEncounterPath: { _type: Type.String, _default: '/agenticmrs/episodeencounter', _description: 'REST path of the episode-encounter link resource (TASK-0031 H2, module agenticmrs-episodes). Empty = group by dates only.' },
    carePlanProgramUuids: {
      _type: Type.Array,
      _elements: { _type: Type.String },
      _default: ['45c64aec-068c-472c-b023-0182ef898c0a', 'd15aba8b-07e5-41a1-a3ff-f920549481fb'],
      _description: 'Care plan types = programs (TASK-0031 H3): General care plan, Oncology care plan. Add a program in Initializer + its uuid here.',
    },
    carePlanDescriptionAttributeTypeUuid: { _type: Type.String, _default: 'fa0261af-d830-4252-bc73-cbd3ad7b2f92', _description: 'Program attribute type "Care plan description".' },
    carePlanGoalAttributeTypeUuid: { _type: Type.String, _default: 'ea2c961a-042d-427b-b35b-d80255fe2584', _description: 'Program attribute type "Care plan goal" (up to 5).' },
    pcpRelationshipTypeUuid: { _type: Type.String, _default: 'd0ea6fed-9e94-4015-9fdd-7a47da359253', _description: 'Relationship type "Primary care provider/Patient" (A = PCP person). Empty = PCP not shown.' },
    proxyRelationshipTypeUuid: { _type: Type.String, _default: '44bf821e-c83b-49b6-9a3f-27f08cec89b9', _description: 'Relationship type "Health care proxy/Principal" (A = proxy). Empty = proxy not shown.' },
    specialistRelationshipTypeUuid: { _type: Type.String, _default: '83ddda8a-a56f-4b5b-9a67-99d22ea79a72', _description: 'Relationship type "Specialist/Patient" (A = specialist person).' },
  },
  results: {
    trendCount: {
      _type: Type.Number,
      _default: 6,
      _description: 'Lab review: how many recent values of one test make its mini trend.',
    },
    pageSize: {
      _type: Type.Number,
      _default: 100,
      _description:
        'Lab review: FHIR results per page (server maximum 100). More pages load with "Show older results".',
    },
    groups: {
      _type: Type.Array,
      _elements: { _type: Type.Object },
      _default: [],
      _description:
        'TASK-0030 Results groups when `groupsSetUuid` is empty, in display order: {id, label, conceptSets, conceptClasses}. A result belongs to the first group whose concept sets contain its test (members of members count) or whose concept class matches; anything else is "Other". Never a list of tests in code.',
    },
    groupsSetUuid: {
      _type: Type.String,
      _default: '7a29549f-b359-4eb1-8eed-d60061d060ad',
      _description:
        'TASK-0030/0031 (H9): concept set "Result groups". Each member set is one Results group (heading = its short name, in set order: Chemistry, Hematology, Pathology, Radiology, Microbiology, Other). Change grouping in docker/initializer/concepts/agenticmrs-chart.csv, not in code.',
    },
    encounterTypeUuid: {
      _type: Type.String,
      _default: '3596fafb-6f6f-4396-8c87-6e63a0f1bd71',
      _description: 'TASK-0030: encounter type for a typed result that has no order (an outside report). Default = reference "Lab Results".',
    },
    uploadCaptionPrefix: {
      _type: Type.String,
      _default: 'Lab result',
      _description:
        'TASK-0030: photos/PDFs added from Results are patient attachments whose description starts with this word, so Results lists them (other attachments stay under Records).',
    },
  },
  chartDashboards: {
    _type: Type.Object,
    _default: {
      summary: 'patient-summary',
      allergies: 'allergies',
      medications: 'medications',
      results: 'results',
      visits: 'visits',
    },
    _description:
      'Stock O3 patient chart dashboard paths (patient-chart-dashboard-slot meta.path), appended to chartBasePath for "This patient" links in the menu.',
  },
  navigation: {
    desktopLinks: {
      _type: Type.Array,
      _elements: {
        _type: Type.Object,
        _properties: {
          id: { _type: Type.String },
          label: { _type: Type.String },
          path: { _type: Type.String },
          group: { _type: Type.String },
          module: { _type: Type.String },
        },
      },
      _default: [
        {
          id: 'appointments',
          label: 'Appointments',
          path: '${openmrsSpaBase}/home/appointments',
          group: 'clinic',
          module: '@openmrs/esm-appointments-app',
        },
        {
          id: 'service-queues',
          label: 'Service queues',
          path: '${openmrsSpaBase}/home/service-queues',
          group: 'clinic',
          module: '@openmrs/esm-service-queues-app',
        },
        {
          id: 'patient-registration',
          label: 'Patient registration',
          path: '${openmrsSpaBase}/patient-registration',
          group: 'clinic',
          module: '@openmrs/esm-patient-registration-app',
        },
        {
          id: 'billing',
          label: 'Billing',
          path: '${openmrsSpaBase}/home/billing',
          group: 'clinic',
          module: '@openmrs/esm-billing-app',
        },
        {
          id: 'laboratory',
          label: 'Laboratory',
          path: '${openmrsSpaBase}/home/laboratory',
          group: 'clinic',
          module: '@openmrs/esm-laboratory-app',
        },
        {
          id: 'dispensing',
          label: 'Dispensing',
          path: '${openmrsSpaBase}/dispensing',
          group: 'clinic',
          module: '@openmrs/esm-dispensing-app',
        },
        {
          id: 'ward',
          label: 'Wards',
          path: '${openmrsSpaBase}/home/ward',
          group: 'clinic',
          module: '@openmrs/esm-ward-app',
        },
        {
          id: 'stock',
          label: 'Stock',
          path: '${openmrsSpaBase}/stock-management',
          group: 'clinic',
          module: '@openmrs/esm-stock-management-app',
        },
        {
          id: 'bed-management',
          label: 'Bed management',
          path: '${openmrsSpaBase}/bed-management',
          group: 'clinic',
          module: '@openmrs/esm-bed-management-app',
        },
        {
          id: 'patient-lists',
          label: 'Patient lists',
          path: '${openmrsSpaBase}/home/patient-lists',
          group: 'clinic',
          module: '@openmrs/esm-patient-list-management-app',
        },
        {
          id: 'forms',
          label: 'Forms (data entry)',
          path: '${openmrsSpaBase}/forms',
          group: 'clinic',
          module: '@openmrs/esm-fast-data-entry-app',
        },
        {
          id: 'home',
          label: 'Home (desktop)',
          path: '${openmrsSpaBase}/home',
          group: 'system',
          module: '@openmrs/esm-home-app',
        },
        {
          id: 'reports',
          label: 'Reports',
          path: '${openmrsSpaBase}/reports',
          group: 'system',
          module: '@openmrs/esm-reports-app',
        },
        {
          id: 'system-administration',
          label: 'System administration',
          path: '${openmrsSpaBase}/system-administration',
          group: 'system',
          module: '@openmrs/esm-system-admin-app',
        },
        {
          id: 'implementer-tools',
          label: 'Implementer tools',
          path: '${openmrsSpaBase}/home',
          group: 'system',
          module: '@openmrs/esm-implementer-tools-app',
        },
      ],
      _description:
        'Stock O3 apps in the top-left menu (group "clinic" or "system"). Hidden when `module` is not in the running routes.registry.json; home dashboards found in the registry (homepage-dashboard-slot) are added automatically. Opening one turns the phone redirect off for the tab ("full desktop view").',
    },
    showDesignGallery: {
      _type: Type.Boolean,
      _default: false,
      _description: 'Dev only: show the design gallery (synthetic fixtures) in the menu.',
    },
  },
  notesAi: {
    _description:
      'TASK-0023: AI-assisted charting in the note compose (dictation, Draft with AI) and scanned records. The AI itself is switched on/off in the ai-gateway config (features.transcribe / chart_assist).',
    maxDictationSeconds: {
      _type: Type.Number,
      _default: 110,
      _description:
        'Recording stops by itself after this many seconds (keep below ai-gateway features.transcribe.max_seconds).',
    },
    attachmentMaxMb: {
      _type: Type.Number,
      _default: 5,
      _description: 'Largest scanned record / photo the phone uploads, in MB (server: attachments.maxUploadFileSize).',
    },
    photoUploadMaxMb: {
      _type: Type.Number,
      _default: 0.9,
      _description:
        'BUG-0211: a result / record photo bigger than this (MB) is resized and saved as JPEG on the phone before upload (keeps it under the gateway body limit and quick on slow networks). JPG / PNG already smaller are sent as taken.',
    },
    photoUploadMaxPx: {
      _type: Type.Number,
      _default: 2048,
      _description: 'BUG-0211: long side (pixels) of a photo resized before upload; 2048 keeps a printed report readable.',
    },
    attachmentTypes: {
      _type: Type.Array,
      _elements: { _type: Type.String },
      _default: ['image/jpeg', 'image/png', 'application/pdf'],
      _description: 'File types the phone accepts (server: attachments.allowedFileExtensions).',
    },
  },
  assistant: {
    enabled: {
      _type: Type.Boolean,
      _default: true,
      _description:
        'Show the Assistant button in the bottom bars (ADR 0006). Turning the AI model off is done in the ai-gateway config, not here.',
    },
    baseUrl: {
      _type: Type.String,
      _default: '/agenticmrs-ai/v1',
      _description:
        'ai-gateway API v1, same-origin under the OpenMRS base (ADR 0006). Path only: never a vendor endpoint.',
    },
    useMock: {
      _type: Type.Boolean,
      _default: false,
      _description:
        'Dev only: answer with the on-phone rules parser instead of calling ai-gateway (UI work without the gateway). Replies are labelled "Rules".',
    },
    fallbackToRules: {
      _type: Type.Boolean,
      _default: true,
      _description:
        'If ai-gateway does not answer, use the on-phone rules parser for simple commands (shown with an alert).',
    },
    timeoutMs: {
      _type: Type.Number,
      _default: 35000,
      _description:
        'Give up waiting for ai-gateway after this many milliseconds (local model ~1-5 s; a slower provider can take up to ~30 s). After 5 s the sheet says it is still working.',
    },
    toolPrivileges: {
      _type: Type.Object,
      _default: {
        record_vitals: ['Add Encounters'],
        draft_note: ['Add Encounters'],
        start_visit: ['Add Visits'],
        end_visit: ['Edit Visits'],
        check_in_appointment: ['Manage Appointments'],
        book_appointment: ['Manage Appointments'],
        add_to_queue: ['Manage Queue Entries'],
        queue_transition: ['Manage Queue Entries'],
        add_immunization: ['Add Encounters', 'Add Observations'],
        review_labs: ['Get Observations'],
        draft_clinical_note: ['Add Encounters', 'Add Observations'],
        draft_order: ['Add Encounters', 'Add Orders'],
      },
      _description:
        'Existing O3 privileges (all required) the signed-in user needs before an assistant write card offers its button (it opens the screen whose own Save / Sign order / Stop medicine tap writes; TASK-0018, BUG-0037). Display only: it does not grant or change any privilege, and the server still checks every request. Keep in step with docs/personas/matrix.md (TASK-0017).',
    },
  },
  messaging: {
    enabled: {
      _type: Type.Boolean,
      _default: true,
      _description:
        'Clinician messaging (TASK-0021): Messages in the menu, encrypted texts over Nostr, Email via mailto:.',
    },
    relayUrl: {
      _type: Type.String,
      _default: '/relay',
      _description:
        'Nostr relay websocket. A path is same-origin through the gateway (ws:// or wss:// follows the page); a full ws(s):// URL is used as is. Dev relay: docker/compose.agenticmrs.yml.',
    },
    nostrAttributeTypeUuid: {
      _type: Type.String,
      _default: 'a9e1c021-0000-4000-8000-000000000001',
      _description:
        'Provider attribute type "Nostr public key" (npub), from docker/initializer/attributetypes/agenticmrs-messaging.csv.',
    },
  },
  summaryEditing: {
    diagnosisConceptClassUuid: {
      _type: Type.String,
      _default: '8d4918b0-c2cc-11de-8d13-0010c6dffd0f',
      _description:
        'TASK-0022: concept class searched for diagnoses (core "Diagnosis"; O3 conditions-app conditionConceptClassUuid).',
    },
    allergenConceptSets: {
      _type: Type.Object,
      _default: {
        DRUG: '162552AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        FOOD: '162553AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        ENVIRONMENT: '162554AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      },
      _description:
        'TASK-0022: allergen concept sets per allergen type (same as the server settings allergy.concept.allergen.*, CIEL 162552/162553/162554).',
    },
    allergyReactionsConceptSetUuid: {
      _type: Type.String,
      _default: '162555AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      _description: 'TASK-0022: allergic reaction concept set (allergy.concept.reactions, CIEL 162555).',
    },
    allergySeverityConceptUuids: {
      _type: Type.Object,
      _default: {
        mild: '1498AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        moderate: '1499AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        severe: '1500AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      },
      _description: 'TASK-0022: severity concepts (allergy.concept.severity.*).',
    },
    otherNonCodedConceptUuid: {
      _type: Type.String,
      _default: '5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      _description:
        'TASK-0022: "Other" concept that carries free-text allergens and reactions (allergy.concept.otherNonCoded).',
    },
    vaccinesConceptReference: {
      _type: Type.String,
      _default: 'CIEL:984',
      _description:
        'TASK-0022: coded concept whose ANSWERS are the vaccines offered (O3 immunizations-app vaccinesConceptSet).',
    },
    notesShown: {
      _type: Type.Number,
      _default: 5,
      _description: 'TASK-0022: notes shown in the summary timeline before "All notes".',
    },
  },
  immunizations: {
    schedule: {
      _type: Type.String,
      _default: 'IN-UIP',
      _description:
        'TASK-0039 #6: childhood schedule for due / overdue on the Immunizations screen: a key of knowledgebase/clinical/immunization-schedule.json "schedules" ("IN-UIP" India, "US-CDC" US). Unknown = the file\'s default_schedule.',
    },
    vaccineLabels: {
      _type: Type.Object,
      _default: {
        '1686AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA': 'Pentavalent (DTP-HepB-Hib)',
        '496c0c4c-d7fb-448e-b3d6-f7fca89cf4f7': 'JE (Japanese encephalitis)',
        '159701AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA': 'MMR (measles, mumps, rubella)',
      },
      _description:
        'TASK-0040: vaccine concept uuid -> phone label (pickers, history). The dictionary concept is not renamed; the server name stays in the record. Pentavalent = CIEL 1686 "DPT/HIB/HEPB vaccination" (CVX 102); JE = local concept mapped SAME-AS CVX 129.',
    },
    hiddenVaccines: {
      _type: Type.Array,
      _elements: { _type: Type.String },
      _default: [
        '1107AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        '5622AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        '86339AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        '1423AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      ],
      _description:
        'TASK-0040: answers of CIEL:984 not offered in the vaccine pickers: None, Other, Vitamin A (not a vaccine; still in the UIP schedule rows), CIEL 1423 "Pentavalent pneumovax" (pneumococcal, misleading name). Hidden ones still count for the schedule.',
    },
  },
  queueStatus: {
    waiting: {
      _type: Type.Array,
      _elements: { _type: Type.String },
      _default: ['Waiting'],
      _description: 'Queue status names (queue module metadata) shown as "Waiting" on Today.',
    },
    consult: {
      _type: Type.Array,
      _elements: { _type: Type.String },
      _default: ['In Service'],
      _description: 'Queue status names shown as "In consult" on Today.',
    },
  },
  // ---- TASK-0039 Lane A (orders, results, notes, take-home) ----
  allergyClasses: {
    _type: Type.Array,
    _elements: { _type: Type.Object },
    _default: [],
    _description:
      'TASK-0039 #1: drug classes for the order form allergy check, {name, aliases, members, active}. Written by tools/kb-frontend-config.mjs from knowledgebase/clinical/allergy-cross-reactivity.json (the same list the chart assistant uses). Empty = same-name matching only. Never edit drug names here.',
  },
  prescription: {
    qualificationAttributeTypeUuid: {
      _type: Type.String,
      _default: '',
      _description: 'TASK-0039 #11: provider attribute type "Qualification" (knowledgebase/credentialing/attribute-types.json key qualification; filled by kb-frontend-config).',
    },
    registrationAttributeTypeUuid: {
      _type: Type.String,
      _default: '',
      _description: 'TASK-0039 #11: provider attribute type "Registration/Licence No." (knowledgebase key license_number).',
    },
    registrationAuthorityAttributeTypeUuid: {
      _type: Type.String,
      _default: '',
      _description: 'TASK-0039 #11: provider attribute type "Registration Authority" (knowledgebase key license_authority).',
    },
  },
  criticalNotification: {
    _type: Type.Object,
    _default: {},
    _description:
      'TASK-0046 / ADR 0010: how the lab records that a critical result was told to a clinician (one obs group on the lab order). Served by make kb-sync from knowledgebase/labs/critical-notification.json: {status, groupConcept, personConcept, methodConcept, readBackConcept, noteConcept, methods:[{id,uuid,label,verbal}], defaultMethod, readBackExpectedForVerbal}. Empty = the critical step says recording is not set up.',
  },
  criticalAck: {
    path: {
      _type: Type.String,
      _default: '',
      _description:
        'TASK-0039 #5: REST resource (under /ws/rest/v1) that stores critical-result acknowledgements (schema handoff in TASK-0039). Empty = no Acknowledge button (critical results stay in the fold for the window).',
    },
  },
  referral: {
    orderTypeUuid: {
      _type: Type.String,
      _default: '',
      _description:
        'TASK-0039 #17: order type for referrals (core org.openmrs.ReferralOrder). Empty = the referral is saved as a referral letter (visit note) instead of an order.',
    },
    conceptUuid: {
      _type: Type.String,
      _default: '',
      _description: 'TASK-0039 #17: orderable concept for a referral order (e.g. CIEL 1272 "Referral to"). Needed only with orderTypeUuid.',
    },
  },
  labAliases: {
    _type: Type.Object,
    _default: {},
    _description:
      'TASK-0040: unit-duplicate lab concepts, hidden uuid -> kept uuid (e.g. "Serum creatinine (mg/dL)" -> "(umol/L)"). Served by make kb-sync from knowledgebase/labs/lab-catalog.json. Hidden tests leave lab search and order sets (a set member on a hidden uuid is ordered on the kept one); results recorded on them still show.',
  },
  labSets: {
    _type: Type.Array,
    _default: [],
    _elements: { _type: Type.Object },
    _description:
      'TASK-0040: quick-order lab sets from knowledgebase/labs/lab-catalog.json (make kb-sync): {id, uuid, name, status, tests:[{uuid,label,panel?}], derived:[{label,fromUuid}], missing:[{label}]}. Shown with the server order sets; status "draft" shows a Draft tag; derived = calculated, not ordered; missing = shown greyed, not orderable.',
  },
  labDisplayNames: {
    _type: Type.Object,
    _default: {},
    _description:
      'TASK-0039 #12: concept uuid -> short lab name ("HbA1c"), written by tools/kb-frontend-config.mjs from knowledgebase/labs/reference-ranges.json (approved). Shown in order search, basket and Results; the full concept name stays as a sub-line.',
  },
  egfr: {
    show: {
      _type: Type.Boolean,
      _default: true,
      _description:
        'TASK-0039 #16: show eGFR (CKD-EPI 2021, race-free) as a labelled, calculated value under serum creatinine (adults only). Clinical sign-off pending; false hides it.',
    },
    creatinineConceptUuids: {
      _type: Type.Array,
      _elements: { _type: Type.String },
      _default: ['790AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
      _description: 'TASK-0039 #16: serum creatinine concepts eGFR is calculated from (CIEL 790). The value is read in its own unit: µmol/L is divided by 88.42 to mg/dL; any other unit = no eGFR.',
    },
  },
  problems: {
    codeSources: {
      _type: Type.Array,
      _elements: { _type: Type.String },
      _default: ['ICD-10-WHO'],
      _description:
        'TASK-0041 #3: concept reference sources whose code is shown on problem rows ("E11.9 · Since 10 Dec 2020") and searched when a code is typed in Add diagnoses (first match wins on the row). SNOMED CT is shown on the detail sheet.',
    },
  },
  programs: {
    hidden: {
      _type: Type.Array,
      _elements: { _type: Type.String },
      _default: [],
      _description:
        'TASK-0041 #10: program uuids never offered in Enrol (in addition to patientChart.episodeProgramUuid and patientChart.carePlanProgramUuids, which are always hidden there).',
    },
  },
  ward: {
    vitalsDueHours: {
      _type: Type.Number,
      _default: 8,
      _description:
        'TASK-0042 #8 (Lane A): a ward row says "Vitals due" when the last vitals are older than this many hours (default 8 h = once per nursing shift; clinical best guess, DEFERRED 2026-12-10). Display only; no task or alert is created.',
    },
  },
  handover: {
    encounterTypeUuid: {
      _type: Type.String,
      _default: '4592c604-55b6-4bf0-b90b-edb176d3261b',
      _description:
        'TASK-0042 #11 (Lane B): encounter type of a hand-over (SBAR) note ("Hand-over (SBAR)", Initializer, TASK-0043). Notes lists read it next to visit notes; the text is the visit-note text concept. Empty = hand-overs are saved as visit notes (first line "Hand-over (SBAR)"), as before.',
    },
  },
  guardian: {
    _type: Type.Object,
    _default: {},
    _description:
      'TASK-0048 / ADR 0012: a child\'s parent or guardian, their phone and their consent. Served by make kb-sync from knowledgebase/clinical/guardian-consent.json: {status, childUnderYears, relationshipTypes:[{id,uuid,guardianSide,label}], phoneAttributeType, consent:{groupConcept, decisionConcept, scopeConcept, givenByConcept, verificationConcept, noteConcept, decisions, scopes, verificationMethods, defaultVerification}}. Read through normaliseGuardian (resources/guardian.resource.ts); empty or malformed parts fall back to the same values built in. status "draft" shows a Draft tag on the consent record.',
  },
};

export interface VitalsConceptConfig {
  systolicBloodPressure: string;
  diastolicBloodPressure: string;
  pulse: string;
  temperature: string;
  respiratoryRate: string;
  oxygenSaturation: string;
  weight: string;
  height: string;
  bmi: string;
}

export interface DesktopLinkConfig {
  id: string;
  label: string;
  path: string;
  group: 'clinic' | 'system' | string;
  module?: string;
}

/** L-12 limited-mode entry (config access.limitedEntries). */
export interface AccessEntry {
  key: string;
  path: string;
  routes: Array<string>;
  privileges?: Array<string>;
  roles?: Array<string>;
  /** TASK-0042 #14: match only users whose job roles are ALL in `roles`; such an entry is checked before full mode. */
  onlyRoles?: boolean;
  /** BUG-0173: also open the screens (Queue, Messages) and the Assistant the persona's `show` turns on (PERSONA_SCREENS). */
  personaScreens?: boolean;
}

/** TASK-0040: one quick-order lab set from knowledgebase/labs/lab-catalog.json. */
export interface LabSetConfig {
  id: string;
  uuid: string;
  name: string;
  status?: string;
  tests: Array<{ uuid: string; label: string; panel?: boolean }>;
  derived?: Array<{ label: string; fromUuid: string }>;
  missing?: Array<{ label: string }>;
}

export interface AgenticConfig {
  vitals: VitalsConceptConfig;
  staleVitalsHours: number;
  criticalInterpretationCodes: Array<string>;
  criticalResultsLookbackCount: number;
  paging: { criticalResultsMaxPages: number; listMaxPages: number };
  listScope: { defaultToSessionLocation: boolean };
  visit: { defaultVisitTypeUuid: string };
  appointments: {
    defaultDurationMins: number;
    showOnToday: boolean;
    firstSlotTime?: string;
    lastSlotTime?: string;
    followUpPicks?: Array<string>;
  };
  patientsDefaultList: 'visits' | 'appointments';
  queue: {
    defaultQueueUuid: string;
    defaultQueueByRole?: Array<{ roles: Array<string>; queue: string }>;
    handOff?: Record<string, string>;
    urgentPriorityNames?: Array<string>;
    openChartOnCallIn?: boolean;
  };
  orders: {
    careSettingUuid: string;
    chartDashboard: string;
    encounterTypeUuid: string;
    encounterRoleUuid: string;
    labOrderablesConceptSetUuid: string;
    drugOrderTypeUuid: string;
    testOrderTypeUuid: string;
    otherConceptUuid?: string;
    otherOrderTypeUuid?: string;
  };
  lab?: { worklistDays: number; criticalWindowHours?: number; trendMonths?: number; trendMax?: number };
  forms?: { recentDays: number };
  dispensing?: {
    days: number;
    valueSets?: Partial<{ pauseReason: string; closeReason: string; substitutionType: string; substitutionReason: string }>;
  };
  highAlertMedicationConceptUuids: Array<string>;
  summaryPrimaryAction: 'vitals' | 'checkout';
  chartBasePath: string;
  billing: {
    keyValues: Record<string, string>;
    currencyDecimals: number;
    modifierCodes: Array<string>;
    numberLocale: string;
    paymentHandoffPath: string;
    dockCheckoutRoles?: Array<string>;
  };
  unitLabels: Record<string, string>;
  vitalsForm: { encounterTypeUuid: string; formUuid: string };
  /** Raw knowledgebase output; read through useShowButton (shell/buttons.ts). */
  buttons?: unknown;
  registration?: { identifierTypeUuid: string; maxAgeYears: number };
  access: { requiredPrivileges: Array<string>; limitedEntries?: Array<AccessEntry> };
  /** Raw knowledgebase output; read through normalizeFlowsheet (resources/flowsheet.resource.ts). */
  flowsheet?: unknown;
  /** TASK-0030: custom vitals metrics (concept set members). */
  customMetrics?: { setUuid: string; numericDatatypeUuid: string; conceptClassUuid: string };
  visitNote: {
    encounterTypeUuid: string;
    noteConceptUuid: string;
    encounterRoleUuid: string;
    formUuid: string;
    listLimit: number;
    sectionConcepts?: Partial<Record<'subjective' | 'objective' | 'assessment' | 'reasoning' | 'plan', string>>;
  };
  patientDetails: { phoneAttributeTypeUuid: string };
  patientChart?: {
    photoConceptUuid: string;
    photoMaxMb: number;
    photoMaxPx: number;
    familyExcludeRelationshipTypeUuids: Array<string>;
    cliniciansSeenEncounters: number;
    upcomingShown: number;
    episodeProgramUuid: string;
    episodeTitleAttributeTypeUuid: string;
    episodeEncounterPath: string;
    carePlanProgramUuids: Array<string>;
    carePlanDescriptionAttributeTypeUuid: string;
    carePlanGoalAttributeTypeUuid: string;
    pcpRelationshipTypeUuid: string;
    proxyRelationshipTypeUuid: string;
    specialistRelationshipTypeUuid: string;
  };
  results: {
    trendCount: number;
    pageSize: number;
    /** TASK-0030 result groups (concept sets / classes). */
    groups?: Array<{ id: string; label: string; conceptSets?: Array<string>; conceptClasses?: Array<string> }>;
    uploadCaptionPrefix?: string;
    encounterTypeUuid?: string;
    groupsSetUuid?: string;
  };
  chartDashboards: Record<'summary' | 'allergies' | 'medications' | 'results' | 'visits', string>;
  navigation: { desktopLinks: Array<DesktopLinkConfig>; showDesignGallery: boolean };
  notesAi?: { maxDictationSeconds: number; attachmentMaxMb: number; attachmentTypes: Array<string>; photoUploadMaxMb?: number; photoUploadMaxPx?: number };
  assistant: {
    enabled: boolean;
    baseUrl: string;
    useMock: boolean;
    fallbackToRules: boolean;
    timeoutMs: number;
    toolPrivileges: Record<string, Array<string>>;
  };
  messaging: { enabled: boolean; relayUrl: string; nostrAttributeTypeUuid: string };
  queueStatus: { waiting: Array<string>; consult: Array<string> };
  immunizations?: { schedule: string; vaccineLabels?: Record<string, string>; hiddenVaccines?: Array<string> };
  summaryEditing: {
    diagnosisConceptClassUuid: string;
    allergenConceptSets: Record<'DRUG' | 'FOOD' | 'ENVIRONMENT', string>;
    allergyReactionsConceptSetUuid: string;
    allergySeverityConceptUuids: Record<'mild' | 'moderate' | 'severe', string>;
    otherNonCodedConceptUuid: string;
    vaccinesConceptReference: string;
    notesShown: number;
  };
  /** TASK-0039 #1: raw knowledgebase classes; read through normaliseAllergyClasses (utils/allergy-match.ts). */
  allergyClasses?: unknown;
  /** TASK-0039 #11: provider attribute types for the printed prescription header. */
  prescription?: { qualificationAttributeTypeUuid: string; registrationAttributeTypeUuid: string; registrationAuthorityAttributeTypeUuid: string };
  /** TASK-0039 #5: acknowledgement storage (REST path); empty = no Acknowledge. */
  criticalAck?: { path: string };
  /** TASK-0039 #17: referral order type; empty = referral letter as a visit note. */
  referral?: { orderTypeUuid: string; conceptUuid: string };
  /** TASK-0039 #12: short lab names by concept uuid (knowledgebase). */
  labDisplayNames?: Record<string, string>;
  /** TASK-0040: hidden lab concept uuid -> kept uuid (knowledgebase lab catalog). */
  labAliases?: Record<string, string>;
  /** TASK-0040: quick-order lab sets (knowledgebase lab catalog). */
  labSets?: Array<LabSetConfig>;
  /** TASK-0039 #16: eGFR under creatinine. */
  egfr?: { show: boolean; creatinineConceptUuids: Array<string> };
  /** TASK-0041 #3: code sources shown / searched on the problem list. */
  problems?: { codeSources: Array<string> };
  /** TASK-0041 #10: programs hidden from Enrol. */
  programs?: { hidden: Array<string> };
  /** TASK-0042 #8 (Lane A): ward rows say "Vitals due" after this many hours. */
  ward?: { vitalsDueHours: number };
  /** TASK-0042 #11 (Lane B): hand-over (SBAR) encounter type; empty = saved as a visit note. */
  handover?: { encounterTypeUuid: string };
  /** TASK-0046: raw served config; read through normaliseCriticalNotification (resources/lab-worklist.resource.ts). */
  criticalNotification?: unknown;
  /** TASK-0048: raw served config; read through normaliseGuardian (resources/guardian.resource.ts). */
  guardian?: unknown;
}

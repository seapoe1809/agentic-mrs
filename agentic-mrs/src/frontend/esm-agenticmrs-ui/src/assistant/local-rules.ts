/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import {
  type AssistChart,
  type AssistContext,
  type AssistResponse,
  type AssistScreen,
  type VitalKeyV1,
  cleanAction,
} from './contract';

/**
 * On-phone rules parser: the mock for UI work (config assistant.useMock) and the fallback when ai-gateway
 * does not answer. A small port of the common intents in docker/ai-gateway/app/rules.py. No AI, no network:
 * message -> proposed actions, then the same validation as a gateway response (cleanAction).
 */

const NUM = '(\\d{1,3}(?:\\.\\d{1,2})?)';
const SEP = '(?:\\s*(?:is|of|was|=|:|-))*\\s*';
const POLITE =
  /^(?:(?:please|pls|kindly|ok(?:ay)?|hey|hi|hello|can you|could you|i want to|i need to|let'?s|just)[\s,]+)+/i;
const TRAIL = /[\s,.!?]*(?:please|pls|for me|now|thanks|thank you)?[\s.!?]*$/i;

const VITALS: Array<[VitalKeyV1 | 'bp', RegExp]> = [
  ['bp', /\b(?:bp|blood\s*pressure)\b(?:\s*(?:is|of|was|=|:|-))*\s*(\d{2,3})\s*(?:\/|over)\s*(\d{2,3})/i],
  ['bp', /(?<![\d.])(\d{2,3})\s*\/\s*(\d{2,3})(?![\d.])/],
  ['pulse', new RegExp(`\\b(?:pulse(?:\\s*rate)?|heart\\s*rate|hr)\\b${SEP}${NUM}`, 'i')],
  ['temperature', new RegExp(`\\b(?:temp(?:erature)?)\\b${SEP}${NUM}`, 'i')],
  ['respiratoryRate', new RegExp(`\\b(?:rr|resp(?:iratory)?(?:\\s*rate)?|respirations?)\\b${SEP}${NUM}`, 'i')],
  ['spo2', new RegExp(`\\b(?:spo2|sp\\s*o2|o2\\s*sats?|sats?|saturation|oxygen)\\b${SEP}${NUM}`, 'i')],
  ['weight', new RegExp(`\\b(?:weight|wt)\\b${SEP}${NUM}`, 'i')],
  ['height', new RegExp(`\\b(?:height|ht)\\b${SEP}${NUM}`, 'i')],
];
const NOTE =
  /^(?:note\s*[:-]\s*|(?:record|write|add|make|take|draft|create|start)\s+(?:a\s+|the\s+|an?\s+)?(?:quick\s+|short\s+|clinical\s+|progress\s+|visit\s+)?note\b\s*(?:that|saying|:|-|,)?\s*)([\s\S]*)$/i;
const TASKS = /\b(?:tasks?|to-?dos?|worklist|waiting)\b/i;
const CHECKOUT = /\b(?:check\s*-?\s*out|bill(?:ing)?|invoice|payment)\b/i;
const SCREEN_ALIASES: Record<string, string> = {
  today: 'today',
  home: 'today',
  patients: 'patients',
  more: 'more',
  settings: 'more',
  summary: 'summary',
  chart: 'summary',
  notes: 'notes',
  vitals: 'vitals',
};
const NAV = '(?:open|find|show(?:\\s+me)?|search(?:\\s+for)?|pull\\s+up|go\\s+to|look\\s*up|bring\\s+up|get|load)';
const SCREEN = new RegExp(
  `^${NAV}\\s+(?:the\\s+|my\\s+)?(${Object.keys(SCREEN_ALIASES).join('|')})(?:\\s+(?:screen|page|tab|list))?$`,
  'i',
);
const PATIENT = new RegExp(
  `^(?:${NAV}\\s+)?(?:the\\s+)?(?:patient|pt\\.?)\\s*(?:(?:named|called|id|:|#|-)\\s*)*(.+)$|^${NAV}\\s+(?!(?:the|my|a|an)\\b)(.+)$`,
  'i',
);
const NOT_A_NAME = /^(?:the|a|an|my|me|it|this|that|all|list|screen|page)$/i;

function clean(message: string): string {
  return message
    .trim()
    .split(/\s+/)
    .join(' ')
    .replace(POLITE, '')
    .replace(TRAIL, '')
    .replace(/^[\s,.]+|[\s,.]+$/g, '');
}

function vitals(msg: string): Partial<Record<VitalKeyV1, number>> {
  const out: Partial<Record<VitalKeyV1, number>> = {};
  for (const [key, rx] of VITALS) {
    if ((key === 'bp' && out.systolic !== undefined) || (key !== 'bp' && out[key] !== undefined)) {
      continue;
    }
    const m = msg.match(rx);
    if (!m) {
      continue;
    }
    if (key === 'bp') {
      out.systolic = Number(m[1]);
      out.diastolic = Number(m[2]);
    } else {
      out[key] = Number(m[1]);
    }
  }
  return out;
}

// ---------------- TASK-0045: finishing a visit or a stay (offline parity with the gateway) ----------------
// Ported from docker/ai-gateway/app/chart_agent.py (FINISH_RX, DISCHARGE_CMD_RX, HANDOFF_QUEUE_RX, FINISH_QUESTION_RX,
// finish_targets, _OTHER / other_patient_named). Keep the two in step. Intent words only, no clinical rule: each target
// opens the chart's own sheet / form (executors.ts FINISH_ROUTES); that sheet's tap is the only write.

export type FinishTarget = 'visit-summary' | 'discharge-summary' | 'med-review' | 'handover' | 'admit';

const MEDS = '(?:medicines?|meds|medications?|drugs|prescriptions?|dawa\\w*|dawai\\w*|dava\\w*|davai\\w*)';
const REVIEW = '(?:review\\w*|reconcil\\w*|go\\s+through)';
const HANDOVER = '(?:hand\\s*-?\\s*overs?|handovers?)';
const PRON = '(?:him|her|them|the\\s+patient|patient|this\\s+patient)';
/** Fixed order (the gateway's dict order): the reply and actions come out in this order. */
const FINISH_RX: Array<[FinishTarget, RegExp]> = [
  [
    'discharge-summary',
    /\bdischarge\s+(?:summary|summaries|note|letter|card|papers?|slip|ka\s+summary)\b|\bsummary\s+(?:for|of)\s+(?:the\s+)?discharge\b/i,
  ],
  [
    'visit-summary',
    /\b(?:visit|opd|consultation|clinic|today'?s)\s+summary\b|\bsummary\s+of\s+(?:the|this|today'?s)\s+visit\b|\bprint\w*\b.{0,30}\bsummary\b|\bsummary\b.{0,30}\bprint\w*/i,
  ],
  [
    'med-review',
    new RegExp(
      `\\b${REVIEW}\\b.{0,25}\\b${MEDS}\\b|\\b${MEDS}\\b.{0,25}\\b${REVIEW}|\\bmed(?:ication)?\\s*rec\\b`,
      'i',
    ),
  ],
  [
    'handover',
    new RegExp(
      `\\bsbar\\b|\\b${HANDOVER}\\b|\\b(?:shift|nursing|ward|clinical|bedside)\\s+hand\\s*-?\\s*offs?\\b|\\bhand\\s*-?\\s*off\\s+(?:note|form|sheet|report)\\b`,
      'i',
    ),
  ],
  [
    'admit',
    /\badmit\b|\b(?:request|raise|start|need|needs|for)\s+(?:an?\s+)?admission\b|\badmission\s+(?:request|kar\w*)\b|\bbhart[iy]\s+(?:kar\w*|karo|kar\s+lo|kar\s+do)\b/i,
  ],
];
/** Bare "discharge her" / "isko discharge kar do": opens the discharge summary, never End visit. Symptom words ("ear
 * discharge") never match: a person or a do-verb must be next to it. */
const DISCHARGE_CMD_RX = new RegExp(
  `\\bdischarg(?:e|ing)\\s+${PRON}\\b|\\b(?:isko|ise|usko|use|patient\\s+ko)\\b.{0,20}\\bdischarge\\b|\\bdischarge\\s+(?:kar|karo|kardo|karna|karein|karenge)\\b|\\bready\\s+for\\s+discharge\\b|\\b(?:can|let)\\s+${PRON}\\s+go\\s+home\\b`,
  'i',
);
/** A queue hand-off ("hand her over to the doctor") stays TASK-0039's Send to… / Open Queue, not the shift SBAR. */
const HANDOFF_QUEUE_RX = /\bhand\s*-?\s*(?:her|him|them|the\s+patient|patient|it)\s+(?:off|over)\b/i;
const FINISH_QUESTION_RX = /^\s*(?:when|was|were|did|has|have|had|is|are|why|how|should|who|which|kab|kyun)\b/i;
const QUEUE_WORDS = new Set(['queue', 'queues', 'queued', 'line', 'waiting', 'triage', 'token']);
const QUEUE_DEST_RX = [
  'doctor|dr|doc|physician|consult\\w*|opd\\s+doctor|doctor\\s+ko',
  'triage|nurse|nursing',
  'lab|laboratory|sample\\s+collection',
  'pharmacy|dispensary',
  'x-?ray|radiology|imaging|ultrasound|usg',
].map(
  (rx) =>
    new RegExp(
      `\\b(?:to|for|into|in|ko|ke\\s+paas)\\s+(?:the\\s+|a\\s+)?(?:${rx})\\b|\\b(?:${rx})\\s+(?:queue|line|room|ko|ke\\s+paas)\\b`,
      'i',
    ),
);
const DEST_WORD_RX = /\b(?:to|into|in)\s+(?:the\s+)?([a-z][a-z-]{2,30})\s+(?:queue|line)\b/i;
const DEST_SKIP = new Set([
  'the',
  'a',
  'another',
  'next',
  'other',
  'this',
  'that',
  'same',
  'her',
  'his',
  'their',
  'my',
  'waiting',
]);

const words = (s: string) => (s.toLowerCase().match(/[a-z0-9+]+/g) ?? []) as Array<string>;

function namesQueue(m: string): boolean {
  if (QUEUE_DEST_RX.some((rx) => rx.test(m))) {
    return true;
  }
  const w = m.match(DEST_WORD_RX);
  return Boolean(w && !DEST_SKIP.has(w[1].toLowerCase())) || words(m).some((x) => QUEUE_WORDS.has(x));
}

/** The finish-a-visit targets the user asked for, in a fixed order, and whether it was a bare "discharge her".
 * Questions ("when was she admitted?") and past tense ("admitted last year") ask for nothing. */
export function finishTargets(message: string): { targets: Array<FinishTarget>; dischargeCmd: boolean } {
  const m = message ?? '';
  if (FINISH_QUESTION_RX.test(m)) {
    return { targets: [], dischargeCmd: false };
  }
  let out = FINISH_RX.filter(([, rx]) => rx.test(m)).map(([t]) => t);
  if (out.includes('discharge-summary')) {
    out = out.filter((t) => t !== 'visit-summary'); // "print the discharge summary"
  }
  if (out.includes('handover') && (HANDOFF_QUEUE_RX.test(m) || namesQueue(m))) {
    out = out.filter((t) => t !== 'handover'); // TASK-0039 queue hand-off, not the shift SBAR
  }
  const dischargeCmd = DISCHARGE_CMD_RX.test(m) && !out.includes('discharge-summary');
  if (dischargeCmd) {
    out.unshift('discharge-summary');
  }
  return { targets: out, dischargeCmd };
}

/** Same wording as the gateway's FINISH_REPLY: names the button that really writes on each sheet. */
export const FINISH_REPLY: Record<FinishTarget, string> = {
  'visit-summary':
    'Opening the visit summary: check it, then tap Print or save PDF, or Share. Nothing is saved to the chart.',
  'discharge-summary': 'Opening the discharge summary: review it. Nothing is saved until you tap Save to chart.',
  'med-review':
    'Opening Medicines: tap Review medicines, check each one, then tap Save review. Nothing is saved until you do.',
  handover: 'Opening the hand-over (SBAR) form. Nothing is saved until you tap Save note.',
  admit: 'Opening Admit to ward: pick the ward. Nothing changes until you tap Request admission or Admit now.',
};
export const DISCHARGE_CMD_REPLY =
  "I don't discharge patients. The discharge itself is on the ward screen: tap Discharge, then Confirm discharge.";
export const LOCK_REPLY = 'In this chart I only work on this patient. Leave the chart to ask about someone else.';

const NM = '[A-Z][a-z]+\\d*(?:\\s+[A-Z][a-z]+\\d*)?';
const QDEST = '(?:the\\s+)?(?:[a-z]+\\s+)?(?:queue|line|waiting)';
// SEC[P3|AI-OUTPUT|SEC-1197]: offline / AI-off port of the gateway lock backstop (SEC-1196): only Capitalised names are caught, so "admit ravi kumar" opens Admit to ward for the chart patient, and here there is no model other_patient signal at all. The sheet's tap stays the only write; match case-insensitively or confirm the patient on finish targets before production (owner: humanizer)
const OTHER_RX = new RegExp(
  `(?:\\b(?:for|of)\\s+(?:patient\\s+)?|\\bpatient\\s+)(${NM})\\b|` +
    `\\b([A-Z][a-z]+\\d*)'s\\b|` +
    `\\b(?:add|put|send|move|place|queue)\\s+(${NM})\\s+(?:to|in|into|on)\\s+${QDEST}\\b|` +
    `\\b(${NM})\\s+ko\\s+${QDEST}\\b|` +
    `\\b(?:[Aa]dmit|[Dd]ischarge)\\s+(${NM})\\b|` +
    `\\b(${NM})\\s+ko\\s+(?:[a-z]+\\s+)?(?:admit|discharge|bharti)\\b`,
  'g',
);
const NOT_NAMES = new Set(
  (
    'Dr Doctor Nurse Today Tomorrow Monday Tuesday Wednesday Thursday Friday Saturday Sunday OPD IPD BP The This Her ' +
    'His Him She He Patient Me Now Review Bed Ward CBC BMP CMP Lab Labs Sign Diabetes Hypertension Asthma January ' +
    'February March April May June July August September October November December Bhai Ji Sir Madam Uska Iska Unka ' +
    'Summary Summaries Isko Usko Ise Use'
  ).split(' '),
);

/**
 * Lock backstop (gateway other_patient_named): a capitalised name ("admit Ravi917 Testkumar", "discharge summary for
 * Meena Joshi", "Ravi ko discharge kar do") that shares no word with the chart patient's name or a chart medicine.
 * Offline there is no model to ask, so when the chart has not sent the patient's name any such name is refused.
 */
export function otherPatientNamed(message: string, chart: AssistChart | undefined): string | null {
  const mine = new Set(words((chart?.patient?.name ?? '').replace(/\d+/g, ' ')));
  const drugs = new Set((chart?.medications ?? []).flatMap((m) => words(m.name)));
  for (const m of (message ?? '').matchAll(OTHER_RX)) {
    const n = m.slice(1).find(Boolean) ?? '';
    const ws = n
      .split(/\s+/)
      .map((w) => w.replace(/\d+/g, ''))
      .filter((w) => w && !NOT_NAMES.has(w));
    const low = ws.map((w) => w.toLowerCase());
    if (ws.length && !low.some((w) => mine.has(w)) && !low.some((w) => drugs.has(w))) {
      return ws.join(' ');
    }
  }
  return null;
}

/** message -> unvalidated [{tool, args}] (same shapes as the gateway's rules.parse). */
export function parseRules(message: string): Array<{ tool: string; args: Record<string, unknown> }> {
  const msg = clean(message ?? '');
  if (!msg) {
    return [];
  }
  const note = msg.match(NOTE);
  if (note) {
    const text = note[1].trim();
    return text ? [{ tool: 'draft_note', args: { text } }] : [{ tool: 'open_screen', args: { screen: 'notes' } }];
  }
  const values = vitals(msg);
  // TASK-0045: finish targets come before screen / patient lookups ("pull up today's visit summary" is not a search)
  const finish = finishTargets(message ?? '').targets;
  if (finish.length) {
    return [
      ...finish.map((screen) => ({ tool: 'open_screen', args: { screen: screen as AssistScreen } })),
      ...(Object.keys(values).length ? [{ tool: 'record_vitals', args: { values } }] : []),
    ];
  }
  if (Object.keys(values).length) {
    return [{ tool: 'record_vitals', args: { values } }];
  }
  const screen = msg.match(SCREEN);
  if (screen) {
    return [{ tool: 'open_screen', args: { screen: SCREEN_ALIASES[screen[1].toLowerCase()] } }];
  }
  if (/\bvitals?\b/i.test(msg) && msg.split(' ').length <= 5) {
    return [{ tool: 'open_screen', args: { screen: 'vitals' } }];
  }
  if (TASKS.test(msg) && msg.split(' ').length <= 8) {
    const f = msg.match(/\b(waiting|overdue|pending|urgent|critical|bills?)\b/i);
    return [{ tool: 'show_tasks', args: f ? { filter: f[1].toLowerCase() } : {} }];
  }
  if (CHECKOUT.test(msg) && msg.split(' ').length <= 8) {
    return [{ tool: 'open_checkout', args: {} }];
  }
  const pm = msg.match(PATIENT);
  if (pm) {
    const query = (pm[1] ?? pm[2] ?? '').replace(/^(?:named|called)\s+/i, '').replace(/^[\s,.:#-]+|[\s,.:#-]+$/g, '');
    if (query && !NOT_A_NAME.test(query) && query.length <= 100) {
      return [{ tool: 'open_patient', args: { query } }];
    }
  }
  return [];
}

export const RULES_REPLY = {
  found: 'Here is what I found. Tap to continue.',
  none: 'Sorry, I didn\'t catch that. Try "open patient <name>", "BP 120/80 pulse 72", "note: …", "tasks" or "bill".',
};

/** Rules answer in the /v1/assist response shape. Patient actions get the current patient from the screen only. */
export function rulesAssist(message: string, context: AssistContext): AssistResponse {
  // TASK-0045: in a chart, "admit / discharge <another name>" is refused before anything is proposed (gateway lock)
  if (context.patientUuid && otherPatientNamed(message, context.chart)) {
    return { contractVersion: 1, source: 'rules', reply: LOCK_REPLY, actions: [] };
  }
  const actions = parseRules(message)
    .map((p) => {
      const needsPatient = p.tool === 'record_vitals' || p.tool === 'draft_note' || p.tool === 'open_checkout';
      return cleanAction({
        ...p,
        args: needsPatient && context.patientUuid ? { ...p.args, patientUuid: context.patientUuid } : p.args,
      });
    })
    .filter(Boolean) as AssistResponse['actions'];
  const opened = new Set(actions.map((a) => (a.tool === 'open_screen' ? a.args.screen : null)));
  const { targets, dischargeCmd } = finishTargets(message ?? '');
  const finishReply = [
    ...(dischargeCmd && opened.has('discharge-summary') ? [DISCHARGE_CMD_REPLY] : []),
    ...targets.filter((t) => opened.has(t)).map((t) => FINISH_REPLY[t]),
  ].join(' ');
  return {
    contractVersion: 1,
    source: 'rules',
    reply: finishReply || (actions.length ? RULES_REPLY.found : RULES_REPLY.none),
    actions,
  };
}

// ---------------- TASK-0039 #8 / #13: one-tap chips after an answer ----------------

export interface AnswerLink {
  /** Translation key + fallback (the sheet translates). */
  key: string;
  label: string;
  to: string;
  opts?: Record<string, unknown>;
}

const QUEUE_Q =
  /\b(?:queue|hand\s*-?\s*(?:off|over)|send (?:him|her|them|the patient|patient) (?:to|for)|to the doctor|consult(?:ation)?\s+room|triage)\b/i;
const BOOK_Q =
  /\b(?:book|follow[\s-]?up|appointment|come back|review (?:in|after)|see (?:him|her|them) (?:again|in))\b/i;
const VACCINE_Q =
  /\b(?:vaccin\w*|immuni[sz]\w*|jabs?|bcg|opv|ipv|dtp\w*|penta\w*|mmr|measles|rota\w*|hep(?:atitis)? b)\b/i;
const REFER_Q =
  /\b(?:refer(?:ral|red)?|send (?:him|her|them) to (?:a |the )?(?:specialist|higher cent(?:re|er)|hospital))\b/i;

/**
 * TASK-0039 #8: when the assistant could not act ("I can't do that here"), name the screen that does it, as a one-tap
 * chip. In a chart only; only screens the phone has. Navigation only: the screen's own button is the write.
 */
export function deadEndLinks(message: string, patientUuid: string | undefined): Array<AnswerLink> {
  if (!patientUuid) {
    return [];
  }
  const p = `/patient/${encodeURIComponent(patientUuid)}`;
  const out: Array<AnswerLink> = [];
  if (REFER_Q.test(message)) {
    out.push({ key: 'linkWriteReferral', label: 'Write referral', to: `${p}/orders/new?kind=referral` });
  }
  if (VACCINE_Q.test(message)) {
    out.push({ key: 'linkImmunizations', label: 'Immunizations', to: `${p}/immunizations` });
  }
  // TASK-0045: the shift hand-over (SBAR) is a note, not a queue hand-off ("hand her over to the doctor" still is)
  if (QUEUE_Q.test(message) && !finishTargets(message).targets.includes('handover')) {
    out.push({ key: 'linkOpenQueue', label: 'Open Queue', to: '/queue' });
  }
  if (BOOK_Q.test(message)) {
    out.push({ key: 'linkBookAppointment', label: 'Book appointment', to: `${p}/appointments` });
  }
  return out.slice(0, 3);
}

const TREND_Q =
  /\b(?:trend|over time|going (?:up|down)|rising|falling|history of|graph|chart of|last (?:few|\d+)|how (?:has|is) (?:the|his|her|their)? ?\w+ (?:been|changed|doing))\b/i;

/**
 * TASK-0039 #13: "HbA1c trend?" -> a "Show trend" chip that opens Results with that test's trend. The test is found
 * by its short or full name in the message; nothing when no single test is named.
 */
export function trendLink(
  message: string,
  patientUuid: string | undefined,
  tests: Array<{ conceptUuid?: string; name: string; short?: string }>,
): AnswerLink | null {
  if (!patientUuid || !TREND_Q.test(message)) {
    return null;
  }
  const m = ` ${message.toLowerCase().replace(/[^a-z0-9+ ]+/g, ' ')} `;
  const hits = new Map<string, string>();
  for (const x of tests) {
    if (!x.conceptUuid) {
      continue;
    }
    const names = [x.short, x.name].filter(Boolean) as Array<string>;
    const named = names.some((n) => {
      const words = n
        .toLowerCase()
        .replace(/\(.*?\)/g, ' ')
        .replace(/[^a-z0-9+ ]+/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 2 && !['serum', 'blood', 'measurement', 'level', 'test'].includes(w));
      return (
        words.length > 0 &&
        (m.includes(` ${n.toLowerCase()} `) ||
          words.every((w) => m.includes(` ${w} `)) ||
          (words.length === 1 && m.includes(words[0])))
      );
    });
    if (named) {
      hits.set(x.conceptUuid, x.short || x.name);
    }
  }
  if (hits.size !== 1) {
    return null;
  }
  const [uuid, name] = Array.from(hits.entries())[0];
  return {
    key: 'linkShowTrend',
    label: 'Show trend: {{name}}',
    to: `/patient/${encodeURIComponent(patientUuid)}/results?trend=${encodeURIComponent(uuid)}`,
    opts: { name },
  };
}

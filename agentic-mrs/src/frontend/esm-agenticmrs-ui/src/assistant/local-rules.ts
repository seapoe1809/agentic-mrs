/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { type AssistContext, type AssistResponse, type VitalKeyV1, cleanAction } from './contract';

/**
 * On-phone rules parser: the mock for UI work (config assistant.useMock) and the fallback when ai-gateway
 * does not answer. A small port of the common intents in docker/ai-gateway/app/rules.py. No AI, no network:
 * message -> proposed actions, then the same validation as a gateway response (cleanAction).
 */

const NUM = '(\\d{1,3}(?:\\.\\d{1,2})?)';
const SEP = '(?:\\s*(?:is|of|was|=|:|-))*\\s*';
const POLITE = /^(?:(?:please|pls|kindly|ok(?:ay)?|hey|hi|hello|can you|could you|i want to|i need to|let'?s|just)[\s,]+)+/i;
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
const SCREEN = new RegExp(`^${NAV}\\s+(?:the\\s+|my\\s+)?(${Object.keys(SCREEN_ALIASES).join('|')})(?:\\s+(?:screen|page|tab|list))?$`, 'i');
const PATIENT = new RegExp(`^(?:${NAV}\\s+)?(?:the\\s+)?(?:patient|pt\\.?)\\s*(?:(?:named|called|id|:|#|-)\\s*)*(.+)$|^${NAV}\\s+(?!(?:the|my|a|an)\\b)(.+)$`, 'i');
const NOT_A_NAME = /^(?:the|a|an|my|me|it|this|that|all|list|screen|page)$/i;

function clean(message: string): string {
  return message.trim().split(/\s+/).join(' ').replace(POLITE, '').replace(TRAIL, '').replace(/^[\s,.]+|[\s,.]+$/g, '');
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
  const actions = parseRules(message)
    .map((p) => {
      const needsPatient = p.tool === 'record_vitals' || p.tool === 'draft_note' || p.tool === 'open_checkout';
      return cleanAction({ ...p, args: needsPatient && context.patientUuid ? { ...p.args, patientUuid: context.patientUuid } : p.args });
    })
    .filter(Boolean) as AssistResponse['actions'];
  return { contractVersion: 1, source: 'rules', reply: actions.length ? RULES_REPLY.found : RULES_REPLY.none, actions };
}

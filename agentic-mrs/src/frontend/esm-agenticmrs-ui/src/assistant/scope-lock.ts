/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { type AssistAction, type AssistResponse, PATIENT_SCOPED, PATIENT_SCREENS, PATIENT_SOURCES } from './contract';

/**
 * TASK-0028: inside a patient chart the assistant acts on THAT patient only. Outside a chart nothing changes.
 *
 * Kept in a chart:  steps that act on one patient (PATIENT_SCOPED) bound to the chart's patient, opening one of this
 *                   patient's screens, and drafting a message to a colleague (send_message: the human picks and sends).
 * Refused:          finding or opening another patient (open_patient, search_by_phone), any step bound to such a
 *                   lookup (patientFrom), any step naming another patient uuid, and app-wide lists (tasks, queue,
 *                   today, patients...), which show other patients.
 * Deterministic and on the phone, so it holds for every engine (MedGemma, Claude Code, rules fallback).
 */
// SEC[P2|AI-OUTPUT|SEC-0800]: TASK-0037: ai-gateway now enforces the same lock server-side when the phone sends context.chart/locked (chart_agent.process: patient lookups, other-patient names, app-wide lists refused; the model's reply text is not shown in a chart), but the lock is still opt-in by the client flag — before production the gateway must lock on patientUuid alone and the session's patient-access rules must be checked per request
export function chartAllows(action: AssistAction, patientUuid: string): boolean {
  if (action.patientFrom || PATIENT_SOURCES.includes(action.tool)) {
    return false;
  }
  const named = 'patientUuid' in action.args ? (action.args as { patientUuid?: string }).patientUuid : undefined;
  if (named && named !== patientUuid) {
    return false;
  }
  if (action.tool === 'send_message') {
    return true;
  }
  if (action.tool === 'open_screen') {
    return PATIENT_SCREENS.includes(action.args.screen);
  }
  return PATIENT_SCOPED.includes(action.tool);
}

export interface LockedResponse {
  res: AssistResponse;
  /** How many proposed steps were left out because they reach beyond this patient. */
  refused: number;
}

/** Outside a chart (no patientUuid) the response is returned unchanged. */
export function lockToPatient(res: AssistResponse, patientUuid?: string): LockedResponse {
  if (!patientUuid) {
    return { res, refused: 0 };
  }
  const kept = res.actions.filter((a) => chartAllows(a, patientUuid));
  return {
    res: kept.length === res.actions.length ? res : { ...res, actions: kept },
    refused: res.actions.length - kept.length,
  };
}

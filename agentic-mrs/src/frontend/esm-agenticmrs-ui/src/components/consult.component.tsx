/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useConfig } from '@openmrs/esm-framework';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import type { SessionUserLike } from '../assistant/privileges';
import { AlertBadge, type AlertLevel } from './alert.component';
import { Avatar } from '../kit/primitives.component';
import { ListRow } from '../kit/collections.component';
import { useShowButton } from '../shell/buttons';
import { readAllowed } from '../shell/button-privileges';
import { formatClinicalDateTime } from '../utils/format';
import type { TrackedResult } from '../resources/use-tracked-swr';
import {
  CONSULT_URGENCIES,
  type ConsultAvailability,
  type ConsultItem,
  type ConsultList,
  type ConsultStatus,
  type ConsultUrgency,
  type ServicesProbe,
  assigneeUrl,
  requesterUrl,
  useConsultList,
  useConsultServices,
} from '../resources/consult.resource';

// TASK-0072 (PERSONAS.md §9, cycle 6): the phone side of internal consults. A doctor, mid-level or admin asks a service
// or a named colleague (chart › Consults › Request a consult); the consultant (doctor, mid-level, pharmacist, admin)
// sees "Consults for me" (Today tile, Tasks, menu), accepts or declines with a reason, and answers with a visit note
// (the note composer, ?consult=); the requester sees "My consult requests" with answers and declines highlighted.
// Display gating only: the server checks the privileges and the parties on every call (ADR 0017 §4).
// Spec: docs/design/screens/consults.md.

export interface ConsultFeature {
  path?: string;
  /** The module answered the services probe (`available`), or not (404 / 403 = `missing`, no answer = `unknown`). */
  availability: ConsultAvailability;
  /** Request a consult: switch consult.request + "Request Consults" + the module answers. */
  canRequest: boolean;
  /** Accept / Decline / Answer / Close: switch consult.respond + "Respond To Consults" + the note privileges + the module. */
  canRespond: boolean;
  /** Either side (the chart's Consults section, the consult screen). */
  on: boolean;
  services: ServicesProbe;
  /** GET ?assignee=me&status=REQUESTED,ACCEPTED (null key unless canRespond and lists are wanted). */
  inbox: TrackedResult<ConsultList>;
  /** GET ?requester=me (null key unless canRequest and lists are wanted). */
  mine: TrackedResult<ConsultList>;
  me: { user?: string; provider?: string };
}

/**
 * The consult feature for the signed-in user. Nothing is sent for a persona with both switches off (nurse, clerk, lab
 * tech), for a session without a consult privilege, or before the privilege list is known. Then one probe per tab
 * session (GET /consult/services; a 404 from module 1.5.x is remembered), then the two lists (SWR dedupes them across
 * Today, Tasks and the menu). `lists: false` (chart screens, the consult screen) skips the lists.
 */
export function useConsultFeature(opts: { lists?: boolean } = {}): ConsultFeature {
  const { lists = true } = opts;
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const show = useShowButton();
  const path = config?.criticalAck?.path;
  const user = session?.user as SessionUserLike | undefined;
  const known = Array.isArray(user?.privileges) && readAllowed(user, 'consults.read');
  const requestIntent = known && show('consult.request');
  const respondIntent = known && show('consult.respond');
  const services = useConsultServices(path, requestIntent || respondIntent, session?.user?.uuid);
  const available = services.availability === 'available';
  const canRequest = requestIntent && available;
  const canRespond = respondIntent && available;
  const inbox = useConsultList(lists && canRespond ? assigneeUrl(path) : null);
  const mine = useConsultList(lists && canRequest ? requesterUrl(path) : null);
  return {
    path,
    availability: services.availability,
    canRequest,
    canRespond,
    on: canRequest || canRespond,
    services,
    inbox,
    mine,
    me: { user: session?.user?.uuid, provider: session?.currentProvider?.uuid },
  };
}

// ---------------- words ----------------

const FALLBACK_URGENCY: Record<ConsultUrgency, string> = { ROUTINE: 'Routine', URGENT: 'Urgent', EMERGENCY: 'Emergency' };

/**
 * The urgency choices: ids fixed by the server, labels from the served knowledgebase config `consult.urgencies`
 * (kb-sync from clinical/consult-services.json). A missing or malformed config = the plain words (translated here).
 */
export function consultUrgencyOptions(raw: unknown): { options: Array<{ key: ConsultUrgency; label: string }>; defaultUrgency: ConsultUrgency } {
  const cfg = (raw && typeof raw === 'object' ? raw : {}) as { urgencies?: Array<{ id?: unknown; label?: unknown }>; defaultUrgency?: unknown };
  const labels = new Map<string, string>();
  for (const u of Array.isArray(cfg.urgencies) ? cfg.urgencies : []) {
    if (u && typeof u.id === 'string' && typeof u.label === 'string' && u.label.trim()) {
      labels.set(u.id, u.label.trim());
    }
  }
  const def = CONSULT_URGENCIES.includes(cfg.defaultUrgency as ConsultUrgency) ? (cfg.defaultUrgency as ConsultUrgency) : 'ROUTINE';
  return { options: CONSULT_URGENCIES.map((key) => ({ key, label: labels.get(key) ?? FALLBACK_URGENCY[key] })), defaultUrgency: def };
}

/** Urgency badge: icon + word (colour is never the only signal). Routine is said in words only where it matters. */
export function useUrgencyWord() {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const { options } = consultUrgencyOptions(config?.consult);
  return (u: ConsultUrgency): { text: string; level: AlertLevel } => {
    const label = options.find((o) => o.key === u)?.label;
    return u === 'EMERGENCY'
      ? { text: label ?? t('consultEmergency', 'Emergency'), level: 'critical' }
      : u === 'URGENT'
        ? { text: label ?? t('consultUrgent', 'Urgent'), level: 'warning' }
        : { text: label ?? t('consultRoutine', 'Routine'), level: 'neutral' };
  };
}

export function useConsultStatusWord() {
  const { t } = useTranslation();
  return (r: Pick<ConsultItem, 'status' | 'answered'>): { text: string; level: AlertLevel } => {
    const s: ConsultStatus = r.status;
    switch (s) {
      case 'ACCEPTED':
        return { text: t('consultAccepted', 'Accepted'), level: 'info' };
      case 'DECLINED':
        return { text: t('consultDeclined', 'Declined'), level: 'warning' };
      case 'ANSWERED':
        return { text: t('consultAnswered', 'Answered'), level: 'success' };
      case 'CLOSED':
        return r.answered ? { text: t('consultAnsweredClosed', 'Answered and closed'), level: 'success' } : { text: t('consultClosed', 'Closed'), level: 'neutral' };
      case 'WITHDRAWN':
        return { text: t('consultWithdrawn', 'Withdrawn'), level: 'neutral' };
      default:
        return { text: t('consultRequested', 'Waiting to be accepted'), level: 'info' };
    }
  };
}

/** "Clinical pharmacy" or "Pia Okoro" (a colleague); the service name says it is a team. */
export function useTargetLine() {
  const { t } = useTranslation();
  return (r: Pick<ConsultItem, 'kind' | 'targetName' | 'assigneeName'>) =>
    r.kind === 'service'
      ? r.assigneeName
        ? t('consultServiceTaken', '{{service}} · {{name}}', { service: r.targetName, name: r.assigneeName, interpolation: { escapeValue: false } })
        : r.targetName || t('consultAService', 'A service')
      : r.targetName || t('consultAColleague', 'A colleague');
}

// ---------------- rows ----------------

export type ConsultRowMode = 'inbox' | 'mine' | 'patient';

/**
 * One consult in a list. inbox (Consults for me): patient, the question, who asked; mine (My consult requests): patient,
 * "To {service or colleague}", status; patient (chart): who was asked, the question, status. Urgent and emergency
 * consults always carry the urgency badge.
 */
export function ConsultRow({ row, mode, now, onOpen }: { row: ConsultItem; mode: ConsultRowMode; now?: Date; onOpen: () => void }) {
  const { t } = useTranslation();
  const urgency = useUrgencyWord()(row.urgency);
  const status = useConsultStatusWord()(row);
  const target = useTargetLine()(row);
  const when = formatClinicalDateTime(row.requested, t, now);
  const question = row.question || t('consultNoQuestion', 'No question text');
  const to = t('consultToName', 'To {{name}}', { name: target, interpolation: { escapeValue: false } });
  const from = row.requesterName ? t('consultFromName', 'From {{name}}', { name: row.requesterName, interpolation: { escapeValue: false } }) : undefined;
  const title = mode === 'patient' ? target : row.patientName || t('patientUnknown', 'Patient details not available');
  const subtitle = mode === 'mine' ? `${to} · ${question}` : question;
  const showStatus = mode !== 'inbox' || row.status !== 'REQUESTED';
  return (
    <ListRow
      lead={mode === 'patient' ? undefined : <Avatar name={row.patientName || '?'} toneKey={row.patientUuid} />}
      title={title}
      subtitle={subtitle}
      end={when || undefined}
      endSub={mode === 'inbox' || mode === 'patient' ? row.requesterName || undefined : undefined}
      extra={
        row.urgency !== 'ROUTINE' || showStatus ? (
          <>
            {row.urgency !== 'ROUTINE' ? <AlertBadge level={urgency.level}>{urgency.text}</AlertBadge> : null}
            {showStatus ? <AlertBadge level={status.level}>{status.text}</AlertBadge> : null}
          </>
        ) : undefined
      }
      onClick={onOpen}
      ariaLabel={[
        mode === 'patient' ? undefined : row.patientName,
        mode === 'patient' ? undefined : row.patientId,
        mode === 'inbox' ? from : to,
        urgency.text,
        showStatus ? status.text : undefined,
        question,
        when,
        t('consultOpen', 'open'),
      ]
        .filter(Boolean)
        .join(', ')}
    />
  );
}

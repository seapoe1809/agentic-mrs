/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from '../utils/i18n';
import { formatClinicalDateTime } from '../utils/format';
import { Button, kitStyles } from '../kit/primitives.component';
import { Sheet } from '../kit/overlays.component';
import { SkeletonList } from '../kit/collections.component';
import { EmptyNote, SectionError } from '../components/section.component';
import { type CredConfig, type HistoryKind, type HistoryRow, formatBytes, useCredConfig, useCredHistory } from '../resources/credentialing.resource';
import { statusWord } from './credential-sheets.component';
import { dateText, useCredT } from './shared.component';
import { extractionFieldLabel, idLabel, readableName } from './field-labels';
import styles from './credentialing.scss';

type T = ReturnType<typeof useCredT>;

/** One shown change: the rows of the same save (same action, time and person), in the server's field order. */
export interface HistoryEntry {
  key: string;
  action: string;
  changedAt?: string | null;
  by?: string;
  rows: Array<HistoryRow>;
}

/** Rows arrive newest first (useCredHistory); rows of one save are grouped into one entry. */
export function groupHistory(rows: Array<HistoryRow>): Array<HistoryEntry> {
  const out: Array<HistoryEntry> = [];
  rows.forEach((r) => {
    const last = out[out.length - 1];
    if (last && last.action === r.action && last.changedAt === r.changedAt && last.by === (r.changedBy?.uuid ?? r.changedBy?.display)) {
      last.rows.unshift(r); // reversed list: put the save's fields back in the server's order
      return;
    }
    out.push({ key: r.uuid, action: r.action, changedAt: r.changedAt, by: r.changedBy?.uuid ?? r.changedBy?.display, rows: [r] });
  });
  return out;
}

export function actionWord(action: string, t: T): string {
  const m: Record<string, string> = {
    create: t('credHistCreate', 'Added'),
    update: t('credHistUpdate', 'Changed'),
    void: t('credHistVoid', 'Removed'),
    requested: t('credHistRequested', 'Reference requested'),
    received: t('credHistReceived', 'Letter received'),
    extraction: t('credHistExtraction', 'AI suggestions kept'),
    expiry: t('credHistExpiry', 'Marked expired: the expiry date passed'),
    // TASK-0085 (kind provider): the admin's ordering switches
    ordering: t('credHistOrdering', 'Ordering changed'),
    deactivate: t('credHistDeactivate', 'Deactivated'),
    reactivate: t('credHistReactivate', 'Reactivated'),
  };
  return m[action] ?? action;
}

const MAX_VALUE = 120;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** Fields never shown in History: the AI JSON (its own entry title says it) and the file hash (not readable). */
const HIDDEN_FIELDS = new Set(['extraction', 'sha256']);

/** The config lists History needs for its id-valued fields (`GET /credentialing/config`). */
export type HistoryLabels = Pick<CredConfig, 'types' | 'applicationKinds' | 'verificationMethods'>;

function fileTypeWord(mime: string): string {
  const m: Record<string, string> = { 'application/pdf': 'PDF', 'image/jpeg': 'JPG', 'image/png': 'PNG' };
  return m[mime] ?? readableName(mime.split('/').pop() ?? mime);
}

function ownerWord(v: string, t: T): string {
  const kind = v.split(':')[0];
  const m: Record<string, string> = {
    credential: t('credHistOwnerCredential', 'a credential'),
    application: t('credHistOwnerApplication', 'an application'),
    reference: t('credHistOwnerReference', 'a reference'),
    provider: t('credHistOwnerProvider', 'the staff member'),
  };
  return m[kind] ?? readableName(kind);
}

/**
 * A stored value in plain words: dates as words, ids (type, kind, status, verification method, file type, owner) as
 * their config label or readable words (BUG-0384), user uuids, hashes and AI JSON never shown raw.
 */
export function valueWords(field: string | null | undefined, v: string | null | undefined, t: T, labels?: Partial<HistoryLabels>): string {
  if (v === null || v === undefined || v === '') {
    return '';
  }
  if (field && HIDDEN_FIELDS.has(field)) {
    return field === 'extraction' ? t('credHistAiReading', 'AI reading') : '';
  }
  if (field === 'verifiedBy') {
    return t('credHistSomeone', 'a user');
  }
  if (ISO_DAY.test(v)) {
    return dateText(v) || v;
  }
  switch (field) {
    case 'type':
      return idLabel(v, labels?.types);
    case 'kind':
      return idLabel(v, labels?.applicationKinds);
    case 'verificationMethod':
      return idLabel(v, labels?.verificationMethods);
    case 'status': {
      const w = statusWord(v, t);
      return w === v ? readableName(v) : w;
    }
    case 'orderingPrivileges':
      return v === 'not_credentialed' ? t('credOrderingNotCredentialed', 'Not credentialed') : v === 'credentialed' ? t('credOrderingCredentialed', 'Credentialed') : readableName(v);
    case 'active':
    case 'voided':
      return v === 'true' ? t('yes', 'Yes') : v === 'false' ? t('no', 'No') : readableName(v);
    case 'mimeType':
      return fileTypeWord(v);
    case 'sizeBytes': {
      const n = Number(v);
      return Number.isFinite(n) ? formatBytes(n) : v;
    }
    case 'owner':
      return ownerWord(v, t);
    case 'deaSchedules':
      return v.split(',').map((s) => s.trim()).filter(Boolean).join(', ');
    default:
      break;
  }
  const plain = v.replace(UUID, () => t('credHistARecord', 'a record'));
  return plain.length > MAX_VALUE ? `${plain.slice(0, MAX_VALUE)}…` : plain;
}

/** One field line: "Expires on: was 1 Jan 2027, now 1 Jan 2029" / "Type: DEA registration" / "Notes: cleared (was …)". */
export function changeLine(r: HistoryRow, t: T, labels?: Partial<HistoryLabels>): string | null {
  if (!r.field || HIDDEN_FIELDS.has(r.field)) {
    return null;
  }
  const label = extractionFieldLabel(r.field, t);
  const was = valueWords(r.field, r.oldValue, t, labels);
  const now = valueWords(r.field, r.newValue, t, labels);
  if (was && now) {
    return t('credHistWasNow', '{{field}}: was {{was}}, now {{now}}', { field: label, was, now });
  }
  if (now) {
    return t('credHistSet', '{{field}}: {{now}}', { field: label, now });
  }
  if (was) {
    return t('credHistCleared', '{{field}}: cleared (was {{was}})', { field: label, was });
  }
  return null;
}

/**
 * History of one record (episodes 1.8.2 `GET .../{kind}/{uuid}/history`, View Credentials): newest first, one entry per
 * save, plain words. Read only.
 */
export function HistorySheet({
  open,
  onClose,
  kind,
  uuid,
  what,
  config,
  aiModel,
}: {
  open: boolean;
  onClose: () => void;
  kind: HistoryKind;
  uuid: string;
  what: string;
  /** The credentialing config the caller already has (type / kind / method labels); read here when not given. */
  config?: Partial<HistoryLabels>;
  /** H26 (kind document): the AI model that read the file, said under the newest "AI suggestions kept" entry. */
  aiModel?: string;
}) {
  const { t: rawT } = useTranslation();
  const t = useCredT();
  const h = useCredHistory(kind, uuid, open);
  const own = useCredConfig(open && !config);
  const labels = config ?? own.data;
  const entries = groupHistory(h.data ?? []);
  // the server keeps only the latest reading's model (document.extraction), so only that entry can name it
  const latestReading = entries.find((e) => e.action === 'extraction')?.key;
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('credHistory', 'History')}
      kicker={what}
      footer={
        <Button block onClick={onClose}>
          {t('close', 'Close')}
        </Button>
      }
    >
      {h.error ? (
        <SectionError message={t('credHistoryFailed', "The history didn't load. Try again.")} onRetry={h.retry} error={h.error} />
      ) : !h.data || (h.behind && !entries.length) ? (
        <SkeletonList rows={3} label={t('credHistoryLoading', 'Loading history')} />
      ) : !entries.length ? (
        <EmptyNote>{t('credHistoryEmpty', 'No changes recorded yet. Changes made from now on show here.')}</EmptyNote>
      ) : (
        <ol className={styles.history} aria-label={t('credHistoryNewestFirst', 'Changes, newest first')}>
          {entries.map((e) => {
            const lines = e.rows.map((r) => changeLine(r, t, labels)).filter((x): x is string => Boolean(x));
            if (aiModel && e.key === latestReading) {
              lines.push(t('credHistAiModel', 'AI model: {{model}}', { model: aiModel }));
            }
            const who = e.rows[0]?.changedBy?.display;
            return (
              <li key={e.key} className={styles.historyItem}>
                <p className={styles.historyHead}>{actionWord(e.action, t)}</p>
                <p className={kitStyles.small}>
                  {[formatClinicalDateTime(e.changedAt ?? undefined, rawT as unknown as TFunction), who ? t('credHistBy', 'by {{name}}', { name: who }) : null].filter(Boolean).join(' · ')}
                </p>
                {lines.length ? (
                  <ul className={styles.historyLines}>
                    {lines.map((l, n) => (
                      <li key={n}>{l}</li>
                    ))}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </Sheet>
  );
}

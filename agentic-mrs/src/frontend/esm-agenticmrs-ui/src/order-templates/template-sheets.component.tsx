/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import type { TFunction } from 'i18next';
import type { RowWait } from '../resources/list-currency';
import { LeaveButton } from '../components/leave-button.component';
import { NotConfirmed } from '../components/not-confirmed.component';
import { RowWaitNotice } from '../components/row-wait.component';
import { isNotConfirmed } from '../utils/settle';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { useTranslation } from '../utils/i18n';
import { formatClinicalDateTime } from '../utils/format';
import { isPermissionDenied } from '../utils/errors';
import { Alert } from '../components/alert.component';
import { EmptyNote, SectionError } from '../components/section.component';
import { ChipButton, ChipChoices } from '../components/chip-pick.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Field, SkeletonList } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { type OrderTemplate, type TemplateApi, retireWithOlder, versionChain } from '../resources/order-templates.resource';
import { useKindWord } from './template-form-sheet.component';
import styles from './order-templates.scss';

type Loaded<T> = Pick<TrackedResult<T>, 'data' | 'error' | 'retry'>;

const REPLACED = /^replaced by [0-9a-z-]+$/i;

function useWhen() {
  const { t } = useTranslation();
  return (at?: string) => (at ? formatClinicalDateTime(at, t as unknown as TFunction) : '');
}

/** One template: what it fills in, who made it; Edit / Retire / History (TASK-0084 spec §2). Text only, never HTML. */
export function TemplateDetailSheet({
  template,
  canEdit,
  onClose,
  onEdit,
  onRetire,
  onHistory,
  wait,
  onRetryList,
}: {
  /** BUG-0478: retired or replaced from here, and the list is still the old one. */
  wait?: RowWait;
  onRetryList: () => void;
  template: OrderTemplate;
  /** False while the option lists are still loading (a medicine's Edit needs them). */
  canEdit: boolean;
  onClose: () => void;
  onEdit: () => void;
  onRetire: () => void;
  onHistory: () => void;
}) {
  const { t } = useTranslation();
  const kindWord = useKindWord();
  const when = useWhen();
  const what = template.kind === 'drug' ? template.drug?.display : template.kind === 'lab' ? template.concept.display : template.test?.text;
  return (
    <Sheet
      open
      onClose={onClose}
      kicker={kindWord(template.kind)}
      title={template.name}
      footer={
        <div className={styles.actions}>
          <Button variant="primary" onClick={onEdit} disabled={!canEdit || Boolean(wait)}>
            {t('edit', 'Edit')}
          </Button>
          <Button variant="danger" onClick={onRetire} disabled={Boolean(wait)}>
            {t('otRetire', 'Retire')}
          </Button>
          <Button onClick={onHistory}>{t('otHistory', 'History')}</Button>
        </div>
      }
    >
      {wait ? <RowWaitNotice wait={wait} onRetry={onRetryList} /> : null}
      <dl className={styles.facts}>
        {what ? (
          <div>
            <dt>{t('otFor', 'For')}</dt>
            <dd>{what}</dd>
          </div>
        ) : null}
        <div>
          <dt>{t('otFillsIn', 'Fills in')}</dt>
          <dd>{template.description || '—'}</dd>
        </div>
        <div>
          <dt>{t('otMade', 'Saved')}</dt>
          <dd>
            {[when(template.created.at), template.created.by ? t('otBy', 'by {{name}}', { name: template.created.by, interpolation: { escapeValue: false } }) : '']
              .filter(Boolean)
              .join(' ')}
          </dd>
        </div>
      </dl>
      <p className={kitStyles.small}>
        {t('otDetailNote', 'Clinicians see it as a chip after they pick this item. Nothing is chosen for them; they check, review and sign.')}
      </p>
    </Sheet>
  );
}

const REASONS = ['noLonger', 'wrong', 'duplicate'] as const;

/** Retire with a reason (stock retire, DELETE without purge): row (1) -> Retire (1) -> reason chip (1) -> Confirm (1). */
export function RetireTemplateSheet({
  template,
  older = [],
  api,
  online,
  onClose,
  onSaved,
}: {
  template: OrderTemplate;
  /** Older versions of it that are still active: retired with it (BUG-0527). */
  older?: Array<string>;
  api: TemplateApi;
  online: boolean;
  onClose: () => void;
  /** The lists load again; the sheet closes by itself while it is still the open one. */
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState<(typeof REASONS)[number] | 'other' | undefined>(undefined);
  const [other, setOther] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'forbidden' | 'unknown' | 'failed' | null>(null);
  const atSpot = useSaveSpot();
  const words: Record<(typeof REASONS)[number], string> = {
    noLonger: t('otReasonNoLonger', 'No longer used'),
    wrong: t('otReasonWrong', 'Content is wrong'),
    duplicate: t('otReasonDuplicate', 'Duplicate'),
  };
  const text = reason === 'other' ? other.trim() : reason ? words[reason] : '';
  const go = async () => {
    if (!text || busy || !online) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await atSpot(
        {
          what: t('otSpotRetire', 'Retire order template "{{name}}"', { name: template.name, interpolation: { escapeValue: false } }),
          noPatient: true,
          item: `order-template|${template.uuid}`,
          record: '/settings/order-templates',
          form: '/settings/order-templates',
          typed: text,
        },
        async (spot) => {
          await retireWithOlder(api, template.uuid, older, text);
          onSaved();
          spot.toast(t('otRetiredToast', '{{name}} retired. Clinicians no longer see it.', { name: template.name, interpolation: { escapeValue: false } }));
          spot.leave(onClose);
        },
      );
    } catch (e) {
      setError(isPermissionDenied(e) ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={t('otRetireQ', 'Retire {{name}}?', { name: template.name, interpolation: { escapeValue: false } })}
      footer={
        <>
          <LeaveButton saving={busy} onLeave={onClose}>
            {t('otKeep', 'Keep template')}
          </LeaveButton>
          <Button variant="danger" onClick={go} disabled={busy || !text || !online}>
            {busy ? t('retiring', 'Retiring…') : t('otRetireConfirm', 'Retire template')}
          </Button>
        </>
      }
    >
      <p className={kitStyles.small} style={{ margin: 0 }}>
        {t('otRetireNote', 'Clinicians stop seeing it at once. Orders already made are not changed. It stays in History with your reason.')}
      </p>
      <ChipChoices<string>
        label={t('otReason', 'Reason')}
        value={reason === 'other' ? undefined : reason}
        onChange={(k) => setReason(k as (typeof REASONS)[number])}
        options={REASONS.map((k) => ({ key: k, label: words[k] }))}
        after={
          <ChipButton pressed={reason === 'other'} onClick={() => setReason('other')}>
            {t('otReasonOther', 'Other')}
          </ChipButton>
        }
      />
      {reason === 'other' ? (
        <Field label={t('otOtherReason', 'Other reason')} value={other} maxLength={255} onChange={(e) => setOther(e.target.value)} disabled={busy} />
      ) : null}
      {error === 'unknown' ? (
        <NotConfirmed safeAgain />
      ) : error ? (
        <Alert
          level="critical"
          role="alert"
          title={
            error === 'forbidden'
              ? t('otForbidden', 'Only a clinic admin can manage order templates.')
              : t('otRetireFailed', "The template wasn't retired. Check your connection and try again.")
          }
        />
      ) : null}
      {!online ? <Alert level="info" role="status" title={t('otOffline', 'Offline. Connect to add or change templates.')} /> : null}
    </Sheet>
  );
}

/**
 * History = the version chain (each Edit made a new row and retired the old one): who + when from the stock audit
 * columns of each version, and the retire with its reason. Newest first. Read only.
 */
export function TemplateHistorySheet({
  template,
  all,
  onClose,
}: {
  template: OrderTemplate;
  all: Loaded<Array<OrderTemplate>>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const when = useWhen();
  const chain = all.data ? versionChain(all.data, template.uuid) : [];
  const reasonWords = (r?: string) => (!r ? '' : REPLACED.test(r) ? t('otReplacedWords', 'replaced by a newer version') : r);
  return (
    <Sheet
      open
      onClose={onClose}
      kicker={template.name}
      title={t('otHistory', 'History')}
      ready={Boolean(all.data) || Boolean(all.error)}
      footer={
        <Button block onClick={onClose}>
          {t('close', 'Close')}
        </Button>
      }
    >
      {all.error ? (
        <SectionError message={t('otHistoryFailed', "The history didn't load. Try again.")} onRetry={all.retry} error={all.error} />
      ) : !all.data ? (
        <SkeletonList rows={3} label={t('otHistoryLoading', 'Loading history')} />
      ) : !chain.length ? (
        <EmptyNote>{t('otHistoryEmpty', 'No versions found.')}</EmptyNote>
      ) : (
        <ol className={styles.history} aria-label={t('otVersionsNewest', 'Versions, newest first')}>
          {chain.map((v, i) => {
            const n = chain.length - i;
            const by = (name?: string) => (name ? t('otBy', 'by {{name}}', { name, interpolation: { escapeValue: false } }) : '');
            return (
              <li key={v.uuid} className={styles.historyItem}>
                <p className={styles.historyHead}>
                  {v.retired ? t('otVersionN', 'Version {{n}}', { n }) : t('otVersionNow', 'Version {{n}} (in use)', { n })}
                </p>
                <p>{v.name}</p>
                {v.description ? <p className={kitStyles.small}>{v.description}</p> : null}
                <p className={kitStyles.small}>
                  {[i === chain.length - 1 ? t('otCreated', 'Created') : t('otChanged', 'Changed'), when(v.created.at), by(v.created.by)].filter(Boolean).join(' ')}
                </p>
                {v.retiredInfo ? (
                  <p className={kitStyles.small}>
                    {[t('otRetiredWord', 'Retired'), when(v.retiredInfo.at), by(v.retiredInfo.by)].filter(Boolean).join(' ')}
                    {v.retiredInfo.reason ? `: ${reasonWords(v.retiredInfo.reason)}` : ''}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </Sheet>
  );
}

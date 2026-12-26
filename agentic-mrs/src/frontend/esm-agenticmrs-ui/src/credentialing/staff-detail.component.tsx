/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { SECOND_STEP_MS, within } from '../utils/within';
import { readReference } from '../resources/credentialing.resource';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert } from '../components/alert.component';
import { EmptyNote, Section, SectionError } from '../components/section.component';
import { Button, Card, buttonClass, kitStyles } from '../kit/primitives.component';
import { List, ListRow, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import AppShell from '../shell/app-shell.component';
import type { TrackedResult } from '../resources/use-tracked-swr';
import {
  type Application,
  type CredConfig,
  type CredDocument,
  type CredGroup,
  type CredWritten,
  type Credential,
  type ProviderDetail,
  type Reference,
  canManageCredentials,
  canViewCredentials,
  checkDocumentFile,
  credGroup,
  deactivateProvider,
  documentFileUrl,
  fetchDocumentBlob,
  formatBytes,
  getMailto,
  imagePreviewUrl,
  markRequested,
  readMailto,
  reactivateProvider,
  saveReference,
  setOrderingPrivileges,
  todayIso,
  uploadDocument,
  useCredConfig,
  useCredProvider,
  useCredentialingWritten,
  useCredentialExtractFeature,
} from '../resources/credentialing.resource';
import { ApplicationSheet, type CredApi, CredentialSheet, ReferenceSheet, VoidSheet, credApi, refusalCode } from './credential-sheets.component';
import { CredentialingNoAccess, type OpenRecord } from './credentialing-home.component';
import { Chip, alertLevelChip, appStatusChip, dateText, dueWords, issueText, overdueAppsWords, recordStatusChip, refStatusChip, useCredT } from './shared.component';
import { type RoleOrdering, offOnlyBecauseNew, useRoleOrdering } from './role-ordering';
import { extractionFieldLabel, readableName } from './field-labels';
import { HistorySheet } from './history-sheet.component';
import { ChipChoices } from '../components/chip-pick.component';
import { Field } from '../kit/collections.component';
import { type OrderingBlock, type OrderingPrivileges, useOrderingSupport } from '../resources/ordering-status.resource';
import type { SaveSpot } from '../hooks/useSaveSpot';
import { isNotConfirmed } from '../utils/settle';
import { PartlySaved, staffPage, useSavingNow, useStaffSave } from './staff-save';
import styles from './credentialing.scss';

type OpenSheet =
  | { kind: 'credential'; group?: CredGroup; existing?: Credential }
  | { kind: 'application'; existing?: Application }
  | { kind: 'reference'; existing?: Reference }
  | { kind: 'document'; doc: CredDocument }
  | null;

/** Reference request + letter calls, injectable for tests. */
export interface RefApi {
  getMailto: typeof getMailto;
  markRequested: typeof markRequested;
  upload: typeof uploadDocument;
  saveReference: typeof saveReference;
  fetchBlob: typeof fetchDocumentBlob;
}
export const refApi: RefApi = { getMailto, markRequested, upload: uploadDocument, saveReference, fetchBlob: fetchDocumentBlob };

/** TASK-0085: the admin's ordering switches, injectable for tests. Each resolves with the new ordering block. */
export interface OrderingApi {
  setPrivileges: (uuid: string, privileges: OrderingPrivileges, reason: string) => Promise<OrderingBlock>;
  deactivate: (uuid: string, reason: string) => Promise<OrderingBlock>;
  reactivate: (uuid: string, reason: string) => Promise<OrderingBlock>;
}
export const orderingApi: OrderingApi = { setPrivileges: setOrderingPrivileges, deactivate: deactivateProvider, reactivate: reactivateProvider };

const openHref = (href: string) => {
  window.location.href = href;
};

export interface StaffDetailViewProps {
  detail: TrackedResult<ProviderDetail>;
  config: TrackedResult<CredConfig>;
  canManage: boolean;
  extractFeature: 'on' | 'off' | 'checking';
  api: CredApi;
  refs: RefApi;
  /** Opens a URL (mailto:, blob:) outside the app. */
  openUrl?: (href: string, newWindow?: boolean) => void;
  /** After any write: show what the server answered, then reload this person, the alerts and the staff list (BUG-0462). */
  onChanged: (written?: CredWritten) => void;
  /**
   * TASK-0085 (episodes >= 1.9.1): the Ordering card. `on` = the server has it; `self` = this is the signed-in admin's
   * own provider record (the server refuses selfChange, so the actions are hidden). Absent / off = no card.
   */
  ordering?: { on: boolean; self: boolean; api: OrderingApi };
  /** TASK-0088: opened right after Add staff member: a "Next" card with Add credential / Upload document first. */
  justAdded?: boolean;
  /**
   * H20: the new staff member's role key, right after adding, for the ordering line. BUG-0435: the server's own answer
   * (`detail.persona`, episodes >= 1.9.8) comes first and is there on every visit. Neither = not known.
   */
  persona?: string;
  /** H11: opened from a renewal alert: this record's edit sheet opens once (Manage only, and only if it is still there). */
  openRecord?: OpenRecord;
  /** H11: called once the alert's record was opened, or was not found (so Back or a reload does not open it again). */
  onRecordOpened?: () => void;
}

const GROUPS: Array<{ g: CredGroup; title: string; key: string; empty: string; emptyKey: string }> = [
  { g: 'licence', key: 'credLicences', title: 'Licences', emptyKey: 'credNoLicences', empty: 'No licences yet.' },
  { g: 'dea', key: 'credDeaSection', title: 'DEA and controlled substances', emptyKey: 'credNoDea', empty: 'No DEA or controlled-substance registrations yet.' },
  { g: 'board', key: 'credBoardSection', title: 'Board certifications', emptyKey: 'credNoBoard', empty: 'No board certifications yet.' },
  { g: 'other', key: 'credOtherSection', title: 'Other credentials', emptyKey: 'credNoOther', empty: 'No other credentials yet (NPI, insurance, BLS, ACLS).' },
];

/**
 * Staff detail (TASK-0077, docs/design/screens/credentialing.md §3): the Provider summary, then licences, DEA, board
 * certifications, other credentials, applications, references and documents. Every item shows its expiry and status.
 * Add / edit / remove / request / upload only with Manage Credentials (hidden otherwise; the server refuses too).
 */
export function StaffDetailView({
  detail,
  config,
  canManage,
  extractFeature,
  api,
  refs,
  openUrl = (h, w) => (w ? window.open(h, '_blank', 'noopener') : openHref(h)),
  onChanged,
  ordering,
  justAdded = false,
  persona,
  openRecord,
  onRecordOpened,
}: StaffDetailViewProps) {
  const { t } = useTranslation();
  const tt = useCredT();
  const [sheet, setSheet] = useState<OpenSheet>(null);
  // History of one credential (episodes 1.8.2): over the edit sheet (Manage) or straight from the row (view only)
  const [history, setHistory] = useState<Credential | null>(null);
  // H15: the reference asked for, with the link the mail app was given ("Copy the text" reads the text back from it)
  const [asking, setAsking] = useState<{ ref: Reference; href: string } | null>(null);
  const [copied, setCopied] = useState<'no' | 'yes' | 'failed'>('no');
  const [declining, setDeclining] = useState<Reference | null>(null);
  const [declineFailed, setDeclineFailed] = useState<string | null>(null);
  const [askFailed, setAskFailed] = useState<string | null>(null);
  const roleOrders = useRoleOrdering(detail.data?.persona || persona);
  const d = detail.data;
  const cfg = config.data;
  const name = d?.provider.display ?? '';
  const typesById = useMemo(() => new Map((cfg?.types ?? []).map((x) => [x.id, x])), [cfg?.types]);
  const grouped = useMemo(() => {
    const m: Record<CredGroup, Array<Credential>> = { licence: [], dea: [], board: [], other: [] };
    (d?.credentials ?? []).forEach((c) => m[credGroup(typesById.get(c.type) ?? c.type)].push(c));
    Object.values(m).forEach((l) => l.sort((a, b) => (a.daysLeft ?? 1e9) - (b.daysLeft ?? 1e9)));
    return m;
  }, [d?.credentials, typesById]);
  const ownerLabel = useMemo(() => {
    const m = new Map<string, string>();
    (d?.credentials ?? []).forEach((c) => m.set(c.uuid, c.typeLabel ?? c.type));
    (d?.applications ?? []).forEach((a) => m.set(a.uuid, a.kindLabel ?? a.kind));
    (d?.references ?? []).forEach((r) => m.set(r.uuid, t('credRefLetterFrom', 'Reference from {{name}}', { name: r.refereeName })));
    return m;
  }, [d, t]);

  // H11: one time, when this person and the settings are here; a gone record or a read-only user stays on the page
  const opened = useRef(false);
  useEffect(() => {
    if (!openRecord) {
      opened.current = false;
      return;
    }
    if (opened.current || !d || (canManage && !cfg && !config.error)) {
      return;
    }
    opened.current = true;
    if (canManage && cfg) {
      const next: OpenSheet =
        openRecord.kind === 'application'
          ? (() => {
              const a = d.applications.find((x) => x.uuid === openRecord.uuid);
              return a ? { kind: 'application' as const, existing: a } : null;
            })()
          : (() => {
              const c = d.credentials.find((x) => x.uuid === openRecord.uuid);
              return c ? { kind: 'credential' as const, existing: c } : null;
            })();
      setSheet((now) => now ?? next);
    }
    onRecordOpened?.();
  }, [openRecord, d, cfg, config.error, canManage, onRecordOpened]);

  const saving = useSavingNow();
  const atRecord = useStaffSave(name, staffPage(d?.provider.uuid ?? ''));
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  /** Opens a record's sheet, not while its last save is unanswered: the sheet would show the values from before it. */
  const openSheet = (next: OpenSheet) => {
    if (next && 'existing' in next && saving(next.existing?.uuid)) {
      showToast(t('credStillSaving', 'Still saving. Open it again when the result is shown.'), 'info');
      return;
    }
    setSheet(next);
  };
  // BUG-0496 rule: "none" is only said about a list that is newer than the last write
  const none = (words: string) => (
    <EmptyNote>{!detail.behind ? words : detail.error ? t('notUpToDate', 'This page is not up to date.') : t('loading', 'Loading…')}</EmptyNote>
  );

  const expired = (d?.credentials ?? []).filter((c) => (c.effectiveStatus ?? c.status) === 'expired').length;
  const soon = [...(d?.credentials ?? []), ...(d?.applications ?? [])].filter((x) => x.alertLevel && x.alertLevel !== 'expired').length;
  const overdueApps = (d?.applications ?? []).filter((a) => a.alertLevel === 'expired').length;
  // H10: only the parts that are not zero
  const bannerParts = [
    expired ? t('credCountExpired', '{{n}} expired', { n: expired }) : null,
    overdueApps ? overdueAppsWords(overdueApps, tt) : null,
    soon ? t('credCountSoon', '{{n}} due soon', { n: soon }) : null,
  ].filter(Boolean);

  const [preparing, setPreparing] = useState<string | null>(null);
  const request = async (r: Reference) => {
    setPreparing(r.uuid);
    try {
      const m = await refs.getMailto(r.uuid);
      if (m.replyToMissing) {
        showToast(t('credNoReplyTo', 'Your account has no email address. Add your own address in the email before you send it.'), 'warning', 8000);
      }
      openUrl(m.href);
      // the server sends nothing: only the user knows whether the email went out
      setCopied('no');
      setAskFailed(null);
      setAsking({ ref: r, href: m.href });
    } catch (e) {
      const code = (e as { issues?: Array<{ code: string }> })?.issues?.[0]?.code;
      showToast(issueText({ code: code ?? '' }, tt, t('credMailtoFailed', "Couldn't prepare the email. Try again.")), 'warning');
    } finally {
      setPreparing(null);
    }
  };

  const shownAsk = useRef<string | undefined>(undefined);
  shownAsk.current = asking?.ref.uuid;
  const confirmSent = async () => {
    if (!asking || saving(asking.ref.uuid)) {
      return;
    }
    const r = asking.ref;
    setAskFailed(null);
    try {
      const today = todayIso();
      await atRecord(
        { key: r.uuid, what: t('credMarkRequestedWhat', 'Mark {{name}} as requested', { name: r.refereeName }) },
        async (spot) => {
          const saved = await refs.markRequested(r.uuid, today);
          onChanged({ reference: saved ?? {} });
          const v = { name: r.refereeName, date: dateText(today) };
          spot.toast(spot.here() ? t('credMarkedRequested', 'Marked as requested on {{date}}.', v) : t('credMarkedRequestedName', 'The reference from {{name}} is marked as requested on {{date}}.', v));
          spot.leave(() => setAsking(null));
        },
        () => shownAsk.current === r.uuid,
      );
    } catch (e) {
      if (shownAsk.current === r.uuid) {
        setAskFailed(writeFailed(e, tt));
      }
    }
  };

  const mail = asking ? readMailto(asking.href) : null;
  const mailText = mail
    ? `${t('credMailTo', 'To: {{to}}', { to: mail.to })}\n${t('credMailSubject', 'Subject: {{subject}}', { subject: mail.subject })}\n\n${mail.body}`
    : '';
  const copyMail = async () => {
    try {
      if (!mailText || !navigator.clipboard?.writeText) {
        throw new Error('no clipboard');
      }
      await navigator.clipboard.writeText(mailText);
      setCopied('yes');
    } catch {
      setCopied('failed');
    }
  };

  // H25: the server keeps the status (POST /reference/{uuid} {status: declined}); the dates and the referee stay as they are
  const shownDecline = useRef<string | undefined>(undefined);
  shownDecline.current = declining?.uuid;
  const confirmDeclined = async () => {
    if (!declining || saving(declining.uuid)) {
      return;
    }
    const r = declining;
    setDeclineFailed(null);
    try {
      await atRecord(
        { key: r.uuid, what: t('credMarkDeclinedWhat', 'Mark {{name}} as declined', { name: r.refereeName }) },
        async (spot) => {
          const saved = await refs.saveReference({ status: 'declined' }, r.uuid);
          onChanged({ reference: saved ?? {} });
          spot.toast(t('credMarkedDeclined', '{{name}} is marked as declined.', { name: r.refereeName }));
          spot.leave(() => setDeclining(null));
        },
        () => shownDecline.current === r.uuid,
      );
    } catch (e) {
      if (shownDecline.current === r.uuid) {
        setDeclineFailed((e as { kind?: string })?.kind === 'signIn' ? t('credSignInDecline', 'Sign in again, then tap They declined.') : writeFailed(e, tt));
      }
    }
  };

  const letterInput = useRef<HTMLInputElement>(null);
  const [letterFor, setLetterFor] = useState<Reference | null>(null);
  const uploadLetter = async (r: Reference, f: File) => {
    const rules = cfg?.documents ?? { maxBytes: 10_485_760, mimeTypes: ['application/pdf', 'image/jpeg', 'image/png'] };
    const p = checkDocumentFile(f, rules);
    if (p) {
      showToast(p === 'size' ? issueText({ code: 'fileTooLarge' }, tt) : p === 'type' ? issueText({ code: 'fileType' }, tt) : issueText({ code: 'fileEmpty' }, tt), 'warning');
      return;
    }
    const what = t('credRefLetterFrom', 'Reference from {{name}}', { name: r.refereeName });
    try {
      await atRecord({ key: r.uuid, what: t('credLetterWhat', 'Letter from {{name}}', { name: r.refereeName }) }, async (spot) => {
        const letter = await refs.upload({ provider: d!.provider.uuid, file: f, owner: { kind: 'reference', uuid: r.uuid }, title: what });
        await markReceived(r, spot, letter ?? {});
      });
    } catch (e) {
      if (alive.current && !(e instanceof PartlySaved)) {
        const code = (e as { issues?: Array<{ code: string }> })?.issues?.[0]?.code;
        showToast(
          isNotConfirmed(e)
            ? t('credLetterUnsure', 'Not confirmed. The server did not answer, so the letter may already be uploaded. Look under Documents, or upload the same file again: the phone checks first.')
            : issueText({ code: code ?? '' }, tt, t('credLetterFailed', "The letter didn't upload. Try again.")),
          'warning',
          8000,
        );
      }
    }
  };

  // The letter is stored; only "received" may be missing. The retry sends that step alone, never the file again.
  const [toReceive, setToReceive] = useState<{ ref: Reference; unsure: boolean } | null>(null);
  const markReceived = async (r: Reference, spot: SaveSpot, letter?: CredWritten['document']) => {
    const done = () => {
      setToReceive((x) => (x?.ref.uuid === r.uuid ? null : x));
      spot.toast(spot.here() ? t('credLetterSaved', 'Letter saved. Marked as received.') : t('credLetterSavedName', 'The letter from {{name}} is saved and marked as received.', { name: r.refereeName }));
    };
    try {
      const saved = await refs.saveReference({ status: 'received', receivedOn: todayIso() }, r.uuid);
      onChanged({ reference: saved ?? {}, ...(letter ? { document: letter } : {}) });
      done();
    } catch (e) {
      if (letter) {
        onChanged({ document: letter });
      }
      // BUG-0530: refused or no answer: the letter itself may have marked it, so the reference is read again first
      const now = await within(readReference(d!.provider.uuid, r.uuid), SECOND_STEP_MS).catch(() => undefined);
      if (now?.status === 'received') {
        onChanged({ reference: now });
        done();
        return;
      }
      const unsure = isNotConfirmed(e);
      setToReceive({ ref: r, unsure });
      throw spot.here() && !letter
        ? e
        : new PartlySaved(
            unsure
              ? t('credReceiveUnsure', 'The letter is uploaded. It is not confirmed that the reference is marked as received.')
              : t('credReceiveFailed', 'The letter is uploaded, but the reference is not marked as received.'),
          );
    }
  };
  // also after a reload or a visit to another page: a letter that is here, for a reference that is not marked
  const lettersToReceive = (d?.references ?? [])
    .filter((x) => x.status !== 'received' && x.status !== 'declined' && (toReceive?.ref.uuid === x.uuid || (d?.documents ?? []).some((doc) => doc.owner?.kind === 'reference' && doc.owner.uuid === x.uuid)))
    .map((ref) => ({ ref, unsure: toReceive?.ref.uuid === ref.uuid && toReceive.unsure }));
  const receiveAgain = async (r: Reference) => {
    try {
      await atRecord({ key: r.uuid, what: t('credReceiveWhat', 'Mark the letter from {{name}} as received', { name: r.refereeName }) }, (spot) => markReceived(r, spot));
    } catch {
      // the notice stays, with its button
    }
  };

  // TASK-0088: a staff document (licence PDF, CV, ID) for this person, not tied to one record: pick = one upload
  const docInput = useRef<HTMLInputElement>(null);
  const docKey = `document:${d?.provider.uuid ?? ''}`;
  const docBusy = saving(docKey);
  const uploadStaffDocument = async (f: File) => {
    const rules = cfg?.documents ?? { maxBytes: 10_485_760, mimeTypes: ['application/pdf', 'image/jpeg', 'image/png'] };
    const p = checkDocumentFile(f, rules);
    if (p) {
      showToast(p === 'size' ? issueText({ code: 'fileTooLarge' }, tt) : p === 'type' ? issueText({ code: 'fileType' }, tt) : issueText({ code: 'fileEmpty' }, tt), 'warning');
      return;
    }
    try {
      await atRecord({ key: docKey, what: f.name || t('credDocument', 'Document') }, async (spot) => {
        const stored = await refs.upload({ provider: d!.provider.uuid, file: f });
        onChanged({ document: stored ?? {} });
        spot.toast(t('staffDocSaved', 'Document saved.'));
      });
    } catch (e) {
      if (alive.current) {
        const code = (e as { issues?: Array<{ code: string }> })?.issues?.[0]?.code;
        showToast(
          isNotConfirmed(e)
            ? t('staffDocUnsure', 'Not confirmed. The server did not answer, so the document may already be uploaded. Look under Documents, or upload the same file again: the phone checks first.')
            : issueText({ code: code ?? '' }, tt, t('staffDocFailed', "The document didn't upload. Try again.")),
          'warning',
          8000,
        );
      }
    }
  };
  const pickDocument = () => docInput.current?.click();
  const uploadButton = (block?: boolean) => (
    <Button size={block ? undefined : 'sm'} variant={block ? 'secondary' : 'moss'} block={block} onClick={pickDocument} disabled={docBusy}>
      {docBusy ? t('saving', 'Saving…') : t('staffUploadDocument', 'Upload document')}
    </Button>
  );

  const add = (label: string, onClick: () => void) =>
    canManage && cfg ? (
      <Button size="sm" variant="moss" onClick={onClick} aria-label={label}>
        {t('add', 'Add')}
      </Button>
    ) : undefined;

  const credRow = (c: Credential) => {
    const st = recordStatusChip(c.effectiveStatus ?? c.status, c.type, tt);
    const due = alertLevelChip(c.alertLevel, tt);
    const sched = c.deaSchedules?.length ? t('credSchedulesList', 'Schedules {{list}}', { list: c.deaSchedules.join(', ') }) : null;
    return (
      <ListRow
        key={c.uuid}
        title={c.typeLabel ?? c.type}
        subtitle={[c.number, c.jurisdiction, c.issuingAuthority, sched].filter(Boolean).join(' · ')}
        end={c.expiresOn ? dateText(c.expiresOn) : t('credNoExpiry', 'No expiry date')}
        endSub={c.expiresOn ? dueWords(c.daysLeft, 'credential', tt) : undefined}
        extra={
          <span className={styles.chips}>
            <Chip level={st.level} text={st.text} />
            {due && due.level !== 'critical' ? <Chip level={due.level} text={due.text} /> : null}
            {c.verifiedOn ? <Chip level="neutral" text={t('credVerifiedChip', 'Verified {{date}}', { date: dateText(c.verifiedOn) })} /> : <Chip level="neutral" text={t('credNotVerifiedYet', 'Not verified yet')} />}
          </span>
        }
        onClick={canManage && cfg ? () => openSheet({ kind: 'credential', existing: c }) : () => setHistory(c)}
      />
    );
  };

  const s = d?.summary;
  // BUG-0462: worked out by the server from the credentials: after a save, not the old values while they reload
  const fact = (v: string | null | undefined) => (d?.summaryOutdated ? t('loading', 'Loading…') : v || t('notRecorded', 'Not recorded'));
  return (
    <AppShell title={name || t('credentialing', 'Credentialing')} crumb={t('credentialing', 'Credentialing')} back={{ label: t('credentialing', 'Credentialing'), to: -1, fallback: '/settings/credentialing' }}>
      {detail.error ? (
        <SectionError message={t('credStaffDetailFailed', "This person's credentials didn't load. Try again.")} onRetry={detail.retry} error={detail.error} />
      ) : !d ? (
        <SkeletonList rows={5} label={t('credStaffDetailLoading', 'Loading credentials')} />
      ) : (
        <>
          {bannerParts.length ? (
            <Alert
              level="warning"
              title={
                expired || overdueApps
                  ? t('credBannerParts', '{{list}}. Renew or update them.', { list: bannerParts.join(', ') })
                  : t('credBannerSoon', '{{m}} due soon. Start the renewal.', { m: soon })
              }
            />
          ) : null}
          {config.error ? <SectionError message={t('credConfigFailed', "Credentialing settings didn't load, so you can't add or edit. Try again.")} onRetry={config.retry} error={config.error} /> : null}

          {justAdded && canManage && cfg ? (
            <Section id="cred-next" title={t('staffNextTitle', 'Next: credentials and documents')}>
              <p className={kitStyles.small}>
                {roleOrders === 'none'
                  ? t('staffRoleNoOrders', 'This role doesn’t place orders.')
                  : t('staffNextNote', '{{name}} can’t order yet: ordering stays off (Not credentialed) until you mark them credentialed below.', { name })}
              </p>
              <div className={styles.nextSteps}>
                <Button variant="primary" onClick={() => setSheet({ kind: 'credential', group: 'licence' })}>
                  {t('staffAddCredential', 'Add credential')}
                </Button>
                {uploadButton(true)}
              </div>
            </Section>
          ) : null}

          {ordering?.on && d.ordering ? (
            <OrderingCard providerUuid={d.provider.uuid} name={name} block={d.ordering} canManage={canManage && !ordering.self} self={ordering.self} role={roleOrders} api={ordering.api} onChanged={onChanged} />
          ) : null}

          <Card className={styles.summary}>
            <dl className={styles.facts}>
              <div>
                <dt>{t('credId', 'ID')}</dt>
                <dd>{d.provider.identifier || t('notRecorded', 'Not recorded')}</dd>
              </div>
              <div>
                <dt>{t('credLicenceNo', 'Licence no.')}</dt>
                <dd>{fact(s?.licenseNumber)}</dd>
              </div>
              <div>
                <dt>{t('credAuthority', 'Issued by')}</dt>
                <dd>{fact(s?.licenseAuthority)}</dd>
              </div>
              <div>
                <dt>{t('credLicenceExpiry', 'Licence expiry')}</dt>
                <dd>{fact(dateText(s?.licenseExpiry))}</dd>
              </div>
              <div>
                <dt>{t('credNpiShort', 'NPI')}</dt>
                <dd>{fact(s?.npi)}</dd>
              </div>
              <div>
                <dt>{t('credVerifiedOn', 'Verified on')}</dt>
                <dd>{fact(dateText(s?.verifiedOn))}</dd>
              </div>
            </dl>
          </Card>

          {GROUPS.map(({ g, key, title, emptyKey, empty }) => (
            <Section
              key={g}
              id={`cred-${g}`}
              title={t(key, title)}
              count={grouped[g].length || undefined}
              bare
              action={add(t('credAddTo', 'Add to {{section}}', { section: t(key, title) }), () => setSheet({ kind: 'credential', group: g }))}
            >
              {grouped[g].length ? <List label={t(key, title)}>{grouped[g].map(credRow)}</List> : none(t(emptyKey, empty))}
            </Section>
          ))}

          <Section id="cred-applications" title={t('credApplications', 'Applications')} count={d.applications.length || undefined} bare action={add(t('credAddApplication', 'Add application'), () => setSheet({ kind: 'application' }))}>
            {d.applications.length ? (
              <List label={t('credApplications', 'Applications')}>
                {d.applications.map((a) => {
                  const st = appStatusChip(a.status, tt);
                  const due = alertLevelChip(a.alertLevel, tt, 'application');
                  return (
                    <ListRow
                      key={a.uuid}
                      title={a.kindLabel ?? a.kind}
                      subtitle={[a.organisation, a.submittedOn ? t('credSubmittedOn', 'Submitted {{date}}', { date: dateText(a.submittedOn) }) : null].filter(Boolean).join(' · ')}
                      end={a.nextDueOn ? dateText(a.nextDueOn) : undefined}
                      endSub={a.nextDueOn ? dueWords(a.daysLeft, 'application', tt) : undefined}
                      extra={
                        <span className={styles.chips}>
                          <Chip level={st.level} text={st.text} />
                          {due ? <Chip level={due.level} text={due.text} /> : null}
                        </span>
                      }
                      onClick={canManage && cfg ? () => openSheet({ kind: 'application', existing: a }) : undefined}
                    />
                  );
                })}
              </List>
            ) : (
              none(t('credNoApplications', 'No applications yet (hospital privileges, payer enrolment, recredentialing).'))
            )}
          </Section>

          <Section id="cred-references" title={t('credReferences', 'References')} count={d.references.length || undefined} bare action={add(t('credAddReference', 'Add reference'), () => setSheet({ kind: 'reference' }))}>
            {canManage && !detail.behind ? lettersToReceive.map((x) => (
              <Alert
                key={x.ref.uuid}
                level="warning"
                role="alert"
                title={
                  x.unsure
                    ? t('credReceiveUnsureName', 'The letter from {{name}} is uploaded. It is not confirmed that it is marked as received.', { name: x.ref.refereeName })
                    : t('credReceiveFailedName', 'The letter from {{name}} is uploaded, but not marked as received.', { name: x.ref.refereeName })
                }
                actions={
                  <Button variant="secondary" onClick={() => void receiveAgain(x.ref)} disabled={saving(x.ref.uuid)}>
                    {saving(x.ref.uuid) ? t('saving', 'Saving…') : t('credReceiveAgain', 'Mark as received')}
                  </Button>
                }
              >
                {t('credReceiveNote', "Don't upload the letter again.")}
              </Alert>
            )) : null}
            {d.references.length ? (
              <List label={t('credReferences', 'References')}>
                {d.references.map((r) => {
                  const st = refStatusChip(r.status, tt);
                  const busy = preparing === r.uuid || saving(r.uuid);
                  const canRequest = canManage && r.status !== 'received' && r.status !== 'declined' && Boolean(r.refereeEmail);
                  return (
                    <ListRow
                      key={r.uuid}
                      title={r.refereeName}
                      subtitle={[r.refereeRole, r.relationship, r.refereeEmail, r.refereePhone].filter(Boolean).join(' · ')}
                      end={r.receivedOn ? dateText(r.receivedOn) : r.requestedOn ? dateText(r.requestedOn) : undefined}
                      endSub={r.receivedOn ? t('refReceived', 'Received') : r.requestedOn ? t('refRequested', 'Requested') : undefined}
                      extra={
                        <span className={styles.chips}>
                          <Chip level={st.level} text={st.text} />
                          {r.documents?.length ? <Chip level="neutral" text={t('credLetterOnFile', 'Letter on file')} /> : null}
                          {canManage && r.status !== 'received' && r.status !== 'declined' && !r.refereeEmail ? <small className={kitStyles.small}>{t('credAddEmailToRequest', 'Add an email to request it.')}</small> : null}
                        </span>
                      }
                      onClick={canManage && cfg ? () => openSheet({ kind: 'reference', existing: r }) : undefined}
                      trailing={
                        canManage && r.status !== 'received' ? (
                          <span className={styles.rowActions}>
                            {canRequest ? (
                              <Button size="sm" variant="secondary" onClick={() => request(r)} disabled={busy} aria-label={t('credRequestFrom', 'Request reference from {{name}}', { name: r.refereeName })}>
                                {r.status === 'requested' ? t('credRequestAgain', 'Ask again') : t('credRequest', 'Request reference')}
                              </Button>
                            ) : null}
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={busy}
                              onClick={() => {
                                setLetterFor(r);
                                letterInput.current?.click();
                              }}
                              aria-label={t('credUploadLetterFrom', 'Upload letter from {{name}}', { name: r.refereeName })}
                            >
                              {busy ? t('saving', 'Saving…') : t('credUploadLetter', 'Upload letter')}
                            </Button>
                            {r.status === 'requested' ? (
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={busy}
                                onClick={() => {
                                  setDeclineFailed(null);
                                  setDeclining(r);
                                }}
                                aria-label={t('credTheyDeclinedName', 'They declined: {{name}}', { name: r.refereeName })}
                              >
                                {t('credTheyDeclined', 'They declined')}
                              </Button>
                            ) : null}
                          </span>
                        ) : undefined
                      }
                    />
                  );
                })}
              </List>
            ) : (
              none(t('credNoReferences', 'No references yet. Add a referee, then request the letter by email.'))
            )}
            <input
              ref={letterInput}
              type="file"
              className={kitStyles.srOnly}
              tabIndex={-1}
              aria-label={t('credLetterFile', 'Reference letter file')}
              accept={(cfg?.documents.mimeTypes ?? ['application/pdf', 'image/jpeg', 'image/png']).join(',')}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f && letterFor) {
                  uploadLetter(letterFor, f);
                }
              }}
            />
          </Section>

          <Section
            id="cred-documents"
            title={t('credDocuments', 'Documents')}
            count={d.documents.length || undefined}
            bare
            action={canManage && cfg && !justAdded ? uploadButton() : undefined}
          >
            {d.documents.length ? (
              <List label={t('credDocuments', 'Documents')}>
                {d.documents.map((doc) => (
                  <ListRow
                    key={doc.uuid}
                    title={doc.title || doc.fileName}
                    subtitle={[docKind(doc.mimeType), formatBytes(doc.sizeBytes), doc.owner.kind !== 'provider' ? ownerLabel.get(doc.owner.uuid) : null, dateText(doc.dateCreated)].filter(Boolean).join(' · ')}
                    extra={doc.extraction ? <Chip level="info" text={t('credReadByAi', 'Read by AI, checked by {{name}}', { name: doc.extraction.acceptedBy?.display ?? t('credAnAdmin', 'an admin') })} /> : undefined}
                    onClick={() => setSheet({ kind: 'document', doc })}
                  />
                ))}
              </List>
            ) : (
              none(
                canManage && cfg
                  ? t('credNoDocumentsAdd', 'No documents yet. Tap Upload document, or scan one when you add a licence.')
                  : t('credNoDocumentsYet', 'No documents yet.'),
              )
            )}
            {canManage && cfg ? (
              <input
                ref={docInput}
                type="file"
                className={kitStyles.srOnly}
                tabIndex={-1}
                aria-label={t('staffDocFile', 'Staff document file')}
                // no `capture`: camera OR files in one chooser (one tap)
                accept={cfg.documents.mimeTypes.join(',')}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) {
                    uploadStaffDocument(f);
                  }
                }}
              />
            ) : null}
          </Section>
        </>
      )}

      {d && cfg ? (
        <>
          <CredentialSheet
            open={sheet?.kind === 'credential'}
            onClose={() => setSheet(null)}
            providerUuid={d.provider.uuid}
            providerName={name}
            config={cfg}
            existing={sheet?.kind === 'credential' ? sheet.existing : undefined}
            group={sheet?.kind === 'credential' ? sheet.group : undefined}
            extractFeature={extractFeature}
            api={api}
            onSaved={onChanged}
            onShowHistory={(c) => setHistory(c)}
          />
          <ApplicationSheet open={sheet?.kind === 'application'} onClose={() => setSheet(null)} providerUuid={d.provider.uuid} providerName={name} config={cfg} existing={sheet?.kind === 'application' ? sheet.existing : undefined} api={api} onSaved={onChanged} />
          <ReferenceSheet open={sheet?.kind === 'reference'} onClose={() => setSheet(null)} providerUuid={d.provider.uuid} providerName={name} config={cfg} existing={sheet?.kind === 'reference' ? sheet.existing : undefined} api={api} onSaved={onChanged} />
        </>
      ) : null}
      {history ? (
        <HistorySheet
          open
          onClose={() => setHistory(null)}
          kind="credential"
          uuid={history.uuid}
          what={history.typeLabel ?? typesById.get(history.type)?.label ?? readableName(history.type)}
          config={cfg}
        />
      ) : null}
      <DocumentSheet doc={sheet?.kind === 'document' ? sheet.doc : null} canManage={canManage} onClose={() => setSheet(null)} api={api} fetchBlob={refs.fetchBlob} providerUuid={d?.provider.uuid} providerName={name} onVoided={onChanged} />

      <Sheet
        open={Boolean(asking)}
        onClose={() => setAsking(null)}
        title={t('credDidYouSend', 'Did you send it?')}
        footer={
          <>
            <Button onClick={() => setAsking(null)}>
              {saving(asking?.ref.uuid) ? t('close', 'Close') : t('credNotYet', 'Not yet')}
            </Button>
            <Button variant="primary" onClick={confirmSent} disabled={saving(asking?.ref.uuid)}>
              {saving(asking?.ref.uuid) ? t('saving', 'Saving…') : t('credYesSent', 'Yes, I sent it')}
            </Button>
          </>
        }
      >
        <p className={kitStyles.small}>
          {t('credAskedMailApp', 'We asked your mail app to open an email to {{name}}. AgenticMRS sends nothing itself. Press Yes only after you sent it: the reference is then marked as requested today.', {
            name: asking?.ref.refereeName ?? '',
          })}
        </p>
        {askFailed ? <Alert level="critical" role="alert" title={askFailed} /> : null}
        <p className={kitStyles.small}>{t('credNoEmailOpened', 'No email opened? Copy the text and paste it into an email yourself.')}</p>
        <Button variant="secondary" block onClick={copyMail}>
          {copied === 'yes' ? t('staffCopied', 'Copied') : t('credCopyText', 'Copy the text')}
        </Button>
        {copied === 'failed' ? (
          <>
            <Alert
              level="warning"
              role="status"
              title={
                mailText
                  ? t('credCopyTextFailed', "Couldn't copy. Press and hold the text below to copy it.")
                  : t('credMailtoFailed', "Couldn't prepare the email. Try again.")
              }
            />
            {mailText ? <p className={styles.emailText} data-testid="mail-text">{mailText}</p> : null}
          </>
        ) : null}
      </Sheet>

      <Sheet
        open={Boolean(declining)}
        onClose={() => setDeclining(null)}
        title={t('credDeclinedQ', 'Did {{name}} decline?', { name: declining?.refereeName ?? '' })}
        footer={
          <>
            <Button onClick={() => setDeclining(null)}>
              {saving(declining?.uuid) ? t('close', 'Close') : t('cancel', 'Cancel')}
            </Button>
            <Button variant="primary" onClick={confirmDeclined} disabled={saving(declining?.uuid)}>
              {saving(declining?.uuid) ? t('saving', 'Saving…') : t('credTheyDeclined', 'They declined')}
            </Button>
          </>
        }
      >
        <p className={kitStyles.small}>
          {t('credDeclinedNote', "The reference is marked Declined and can't be requested again. If they send a letter later, you can still upload it.")}
        </p>
        {declineFailed ? <Alert level="critical" role="alert" title={declineFailed} /> : null}
      </Sheet>
    </AppShell>
  );
}

// ---------------------------------------------------------------- TASK-0085 Ordering card

type OrderingAction = 'notCredentialed' | 'credentialed' | 'deactivate' | 'reactivate';
type ReasonKey = string;
const REASON_MAX = 255;

/**
 * Who may order (docs/design/screens/credentialing.md "Ordering"): the admin-set state as icon + word, the reason, who
 * and when; Mark not credentialed / Mark credentialed / Deactivate / Reactivate, each with reason chips + Other and a
 * Confirm that says what it does. An expired licence never changes this card (owner, 2026-12-24).
 */
export function OrderingCard({
  providerUuid,
  name,
  block,
  canManage,
  self,
  role = 'unknown',
  api,
  onChanged,
}: {
  providerUuid: string;
  name: string;
  block: OrderingBlock;
  canManage: boolean;
  self: boolean;
  /** Does this person's role place orders? `unknown` (the server did not send the role) = the card as it was. */
  role?: RoleOrdering;
  api: OrderingApi;
  onChanged: (written?: CredWritten) => void;
}) {
  const { t } = useTranslation();
  const key = `ordering:${providerUuid}`;
  const waiting = useSavingNow()(key);
  const atOrdering = useStaffSave(name, staffPage(providerUuid));
  const [action, setAction] = useState<OrderingAction | null>(null);
  const [history, setHistory] = useState(false);
  // BUG-0435: no warning and no "Mark credentialed" when the role places no orders and nobody marked this person
  const noOrders = offOnlyBecauseNew(block, role);
  // BUG-0460: the role places no orders at all: nothing here may say that this person can, or can no longer, order
  const none = role === 'none';
  const chip = noOrders || (none && block.state === 'active')
    ? { level: 'neutral' as const, text: t('credOrderingNotInRole', 'Not in this role') }
    : block.state === 'deactivated'
        ? { level: 'critical' as const, text: t('credOrderingDeactivated', 'Deactivated') }
        : block.state === 'not_credentialed'
          ? { level: 'critical' as const, text: t('credOrderingNotCredentialed', 'Not credentialed') }
          : { level: 'success' as const, text: t('credOrderingCanOrder', 'Can order') };
  const when = block.changedAt ? dateText(block.changedAt.slice(0, 10)) : '';
  const by = block.changedBy?.display;
  const actions: Array<{ a: OrderingAction; label: string; danger?: boolean }> =
    block.state === 'deactivated'
      ? [
          { a: 'reactivate', label: t('credOrderingReactivate', 'Reactivate') },
          ...(block.privileges === 'not_credentialed' && !none ? [{ a: 'credentialed' as const, label: t('credOrderingMarkCredentialed', 'Mark credentialed') }] : []),
        ]
      : [
          ...(noOrders
            ? []
            : [
                block.state === 'not_credentialed'
                  ? { a: 'credentialed' as const, label: t('credOrderingMarkCredentialed', 'Mark credentialed') }
                  : { a: 'notCredentialed' as const, label: t('credOrderingMarkNot', 'Mark not credentialed'), danger: true },
              ]),
          { a: 'deactivate', label: t('credOrderingDeactivate', 'Deactivate'), danger: true },
        ];
  return (
    <Card className={`${styles.summary} ${styles.ordering}`} data-testid="ordering-card">
      <div className={styles.orderingHead}>
        <h2 className={styles.orderingTitle}>{t('credOrdering', 'Ordering')}</h2>
        <Chip level={chip.level} text={chip.text} />
      </div>
      {!noOrders && (block.state !== 'active' || block.reason) ? (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {[block.reason ? t('credOrderingReason', 'Reason: {{reason}}', { reason: block.reason, interpolation: { escapeValue: false } }) : null, by ? t('credHistBy', 'by {{name}}', { name: by }) : null, when || null]
            .filter(Boolean)
            .join(' · ')}
        </p>
      ) : null}
      <p className={kitStyles.small} style={{ margin: 0 }}>
        {noOrders || (none && block.state === 'active')
          ? t('staffRoleNoOrders', 'This role doesn’t place orders.')
          : block.state === 'active'
            ? t('credOrderingActiveNote', "An expired licence or DEA registration shows as an alert only. It doesn't stop ordering.")
            : block.state === 'deactivated'
              ? none
                ? t('credDeactivatedNoOrders', '{{name}} is marked as not working here. This role doesn’t place orders.', { name, interpolation: { escapeValue: false } })
                : t('credOrderingDeactivatedNote', "{{name}} can't sign or send orders. Stopping an order still works.", { name, interpolation: { escapeValue: false } })
              : t('credOrderingNotCredNote', "{{name}} can't sign or send orders. Stopping an order still works.", { name, interpolation: { escapeValue: false } })}
      </p>
      {self ? <p className={kitStyles.small} style={{ margin: 0 }}>{t('credOrderingSelf', 'This is your own record. Another clinic admin must change it.')}</p> : null}
      <div className={styles.rowActions}>
        {canManage
          ? actions.map((x) => (
              <Button key={x.a} size="sm" variant={x.danger ? 'secondary' : 'moss'} onClick={() => setAction(x.a)} disabled={waiting && !action}>
                {waiting && !action ? t('saving', 'Saving…') : x.label}
              </Button>
            ))
          : null}
        <Button size="sm" variant="ghost" onClick={() => setHistory(true)} aria-label={t('credOrderingHistory', 'Ordering history')}>
          {t('credHistory', 'History')}
        </Button>
      </div>
      {action ? (
        <OrderingSheet
          action={action}
          name={name}
          none={none}
          onClose={() => setAction(null)}
          onConfirm={(reason, stillOpen) =>
            atOrdering(
              { key, what: actions.find((x) => x.a === action)?.label ?? t('credOrdering', 'Ordering'), typed: reason },
              async (spot) => {
                const b =
                  action === 'deactivate'
                    ? await api.deactivate(providerUuid, reason)
                    : action === 'reactivate'
                      ? await api.reactivate(providerUuid, reason)
                      : await api.setPrivileges(providerUuid, action === 'notCredentialed' ? 'not_credentialed' : 'credentialed', reason);
                onChanged({ ordering: b });
                spot.toast(doneText(action, name, b, t, none), 'success');
                spot.leave(() => setAction(null));
              },
              stillOpen,
            )
          }
        />
      ) : null}
      {history ? <HistorySheet open onClose={() => setHistory(false)} kind="provider" uuid={providerUuid} what={t('credOrderingWhat', 'Ordering · {{name}}', { name, interpolation: { escapeValue: false } })} /> : null}
    </Card>
  );
}

function doneText(action: OrderingAction, name: string, b: OrderingBlock, t: (k: string, d: string, o?: Record<string, unknown>) => string, none = false) {
  const n = { name, interpolation: { escapeValue: false } };
  if (none && action !== 'notCredentialed') {
    return action === 'deactivate'
      ? t('credDoneDeactivatedNoOrders', '{{name}} is deactivated.', n)
      : action === 'reactivate'
        ? t('credDoneReactivatedNoOrders', '{{name}} is active again.', n)
        : t('credDoneCredentialedNoOrders', '{{name}} is marked credentialed.', n);
  }
  switch (action) {
    case 'notCredentialed':
      return t('credOrderingDoneNot', "{{name}} is marked not credentialed. They can't sign or send orders.", n);
    case 'deactivate':
      return t('credOrderingDoneDeactivated', "{{name}} is deactivated. They can't sign or send orders.", n);
    default:
      return b.canOrder
        ? action === 'credentialed'
          ? t('credOrderingDoneCanOrderNow', '{{name}} can order now.', n) // also right for somebody who never could before
          : t('credOrderingDoneCanOrder', '{{name}} can order again.', n)
        : b.state === 'deactivated'
          ? t('credOrderingDoneStillDeactivated', '{{name}} is marked credentialed, but stays deactivated until you reactivate them.', n)
          : t('credOrderingDoneStillNot', '{{name}} is reactivated, but stays not credentialed for ordering.', n);
  }
}

/** One sheet: what it does, reason chips + Other (required), Confirm. One POST from the Confirm tap. */
function OrderingSheet({ action, name, none, onClose, onConfirm }: { action: OrderingAction; name: string; none: boolean; onClose: () => void; onConfirm: (reason: string, stillOpen: () => boolean) => Promise<void> }) {
  const { t } = useTranslation();
  const [key, setKey] = useState<ReasonKey | undefined>(undefined);
  const [other, setOther] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const open = useRef(false);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const n = { name, interpolation: { escapeValue: false } };
  const chips: Record<OrderingAction, Array<string>> = {
    notCredentialed: [t('credReasonSuspended', 'Privileges suspended'), t('credReasonIncomplete', 'Credentialing not complete'), t('credReasonUnderReview', 'Under review')],
    credentialed: [t('credReasonApproved', 'Privileges approved'), t('credReasonReviewDone', 'Review complete'), t('credReasonInError', 'Set in error')],
    deactivate: [t('credReasonLeft', 'Left the organisation'), t('credReasonLeave', 'On leave'), t('credReasonDuplicate', 'Duplicate record')],
    reactivate: [t('credReasonReturned', 'Returned to work'), t('credReasonInError', 'Set in error')],
  };
  const options = [...chips[action].map((label) => ({ key: label, label })), { key: 'other', label: t('other', 'Other') }];
  const reason = key === 'other' ? other.trim() : (key ?? '');
  const title =
    action === 'notCredentialed'
      ? t('credOrderingAskNot', 'Mark {{name}} not credentialed?', n)
      : action === 'credentialed'
        ? t('credOrderingAskCred', 'Mark {{name}} credentialed?', n)
        : action === 'deactivate'
          ? t('credOrderingAskDeactivate', 'Deactivate {{name}}?', n)
          : t('credOrderingAskReactivate', 'Reactivate {{name}}?', n);
  // H26: the button says what it does
  const doIt =
    action === 'notCredentialed'
      ? t('credOrderingMarkNot', 'Mark not credentialed')
      : action === 'credentialed'
        ? t('credOrderingMarkCredentialed', 'Mark credentialed')
        : action === 'deactivate'
          ? t('credOrderingDeactivate', 'Deactivate')
          : t('credOrderingReactivate', 'Reactivate');
  const what =
    action === 'notCredentialed'
      ? t('credOrderingWhatNot', "{{name}} can't sign or send orders until you turn this back on. Expired licences don't do this.", n)
      : none
        ? action === 'deactivate'
          ? t('credWhatDeactivateNoOrders', '{{name}} is marked as not working here until you reactivate them. Their sign-in is not changed.', n)
          : action === 'reactivate'
            ? t('credWhatReactivateNoOrders', '{{name}} is marked as working here again. This role doesn’t place orders.', n)
            : t('credWhatCredNoOrders', '{{name}} is marked credentialed. This role doesn’t place orders.', n)
      : action === 'credentialed'
        ? t('credOrderingWhatCred', '{{name}} can sign and send orders again, unless their provider record is deactivated.', n)
        : action === 'deactivate'
          ? t('credOrderingWhatDeactivate', "{{name}} can't sign or send orders until you reactivate them. They are left out of the cosigner and supervisor lists. Their sign-in is not changed. Expired licences don't do this.", n)
          : t('credOrderingWhatReactivate', '{{name}} can order again, unless they are marked not credentialed.', n);
  const confirm = async () => {
    if (inFlight.current || !reason) {
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.slice(0, REASON_MAX), () => open.current);
    } catch (e) {
      setError(orderingWriteError(e as OrderingRefusal, none, t));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={title}
      kicker={t('credOrdering', 'Ordering')}
      footer={
        <>
          <Button onClick={onClose}>
            {busy ? t('close', 'Close') : t('cancel', 'Cancel')}
          </Button>
          <Button variant={action === 'notCredentialed' || action === 'deactivate' ? 'danger' : 'primary'} onClick={() => void confirm()} disabled={busy || !reason}>
            {busy ? t('saving', 'Saving…') : doIt}
          </Button>
        </>
      }
    >
      <div style={{ display: 'grid', gap: 12 }}>
        <p style={{ margin: 0 }}>{what}</p>
        {action === 'notCredentialed' || (action === 'deactivate' && !none) ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('credOrderingStopStill', 'Stopping an order still works. Their active orders stay as they are.')}
          </p>
        ) : null}
        <ChipChoices<string>
          label={t('credOrderingWhy', 'Reason')}
          options={options}
          value={key}
          onChange={(k) => {
            setKey(k);
            setError(null);
          }}
        />
        {key === 'other' ? (
          <Field
            label={t('cosignReturnReason', 'Reason (required)')}
            value={other}
            onChange={(e) => setOther(e.target.value)}
            maxLength={REASON_MAX}
            disabled={busy}
          />
        ) : null}
        {error ? <Alert level="critical" role="alert" title={error} /> : null}
      </div>
    </Sheet>
  );
}

/** Why a small write (requested, declined) was not done, in plain words. */
function writeFailed(e: unknown, t: ReturnType<typeof useCredT>): string {
  return issueText({ code: (e as { issues?: Array<{ code: string }> })?.issues?.[0]?.code ?? refusalCode(e) }, t);
}

type OrderingRefusal = { issues?: Array<{ code: string }>; kind?: string; detail?: { missing?: Array<string> } } | undefined;

/** BUG-0460: what the server wants on file first, in the words this page uses. */
function missingWords(names: Array<string>, t: (k: string, d: string) => string): { list: string; licenceOnly: boolean } {
  let licenceOnly = true;
  const list = names.map((n) => {
    if (/licen[cs]e no|licen[cs]e number/i.test(n)) {
      return t('credMissingNumber', 'licence number');
    }
    if (/registration authority|licen[cs]e authority/i.test(n)) {
      return t('credMissingAuthority', 'who issued the licence');
    }
    if (/licen[cs]e expiry/i.test(n)) {
      return t('credMissingExpiry', 'licence expiry date');
    }
    licenceOnly = false;
    return n;
  });
  return { list: list.join(', '), licenceOnly };
}

/** Why it was not done, and what helps. "Reload" only where a reload can change the answer. */
function orderingWriteError(e: OrderingRefusal, none: boolean, t: (k: string, d: string, o?: Record<string, unknown>) => string): string {
  if (isNotConfirmed(e)) {
    return issueText({ code: '_unsure' }, t as unknown as ReturnType<typeof useCredT>);
  }
  const kind = e?.kind;
  const missing = e?.detail?.missing ?? [];
  if (kind === 'invalid' && missing.length) {
    const { list, licenceOnly } = missingWords(missing, t);
    const o = { list, interpolation: { escapeValue: false } };
    return licenceOnly && !none
      ? t('credErrMissingLicence', 'Not saved. The server needs these on file first: {{list}}. Add the licence on this page, then try again.', o)
      : t('credErrMissing', 'Not saved. The server needs these on file first: {{list}}. Ask your clinic admin.', o);
  }
  switch (e?.issues?.[0]?.code) {
    case 'selfChange':
      return t('credOrderingErrSelf', "You can't change your own provider record. Ask another clinic admin.");
    case 'reasonRequired':
      return t('credOrderingErrReason', 'Choose or write a reason.');
    case 'tooLong':
      return t('credOrderingErrTooLong', 'The reason is too long. Keep it under 255 characters.');
    case 'notConfigured':
      return t('credOrderingErrNotConfigured', 'Ordering privileges are not set up on this server yet. Ask your system administrator.');
    default:
      break;
  }
  if (kind === 'forbidden') {
    return t('credOrderingErrForbidden', "You don't have access to change ordering. Ask your clinic admin.");
  }
  if (kind === 'notFound') {
    return t('credOrderingErrGone', 'This staff member is no longer there. Go back and reload the list.');
  }
  if (kind === 'signIn') {
    return t('credOrderingErrSignIn', 'Not saved. Sign in again, then try once more.');
  }
  return kind === 'invalid' ? t('credOrderingErrRefused', "Not saved. The server refused it, and trying again won't help. Ask your clinic admin.") : t('credSaveFailed', "Didn't save. Check the connection and try again.");
}

const docKind = (mime: string) => (mime === 'application/pdf' ? 'PDF' : mime === 'image/png' ? 'PNG' : mime === 'image/jpeg' ? 'JPG' : mime);

/**
 * One document. Images: "View" shows the picture in the sheet (an <img> never runs content), from a data: URL because
 * the gateway CSP has no blob: in img-src (BUG-0381). PDFs: "Download" only, the same auth-only endpoint with the
 * server's attachment + CSP sandbox headers; the phone's own viewer opens it (SEC-1785). Remove with a reason.
 */
export function DocumentSheet({
  doc,
  canManage,
  onClose,
  api,
  fetchBlob,
  onVoided,
  providerUuid,
  providerName,
}: {
  doc: CredDocument | null;
  providerUuid?: string;
  providerName?: string;
  canManage: boolean;
  onClose: () => void;
  api: Pick<CredApi, 'voidRecord'>;
  fetchBlob: RefApi['fetchBlob'];
  onVoided: (written?: CredWritten) => void;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [history, setHistory] = useState(false);
  // the open document's uuid: a slow read for an earlier document never shows under a later one
  const current = useRef<string | undefined>(doc?.uuid);
  current.current = doc?.uuid;
  useEffect(() => {
    setView(null);
    setErr(false);
    setVoiding(false);
    setHistory(false);
    // SEC-1610: the picture is dropped when the sheet closes or shows another document
    return () => setView(null);
  }, [doc?.uuid]);
  if (!doc) {
    return null;
  }
  const image = doc.mimeType.startsWith('image/');
  const show = async () => {
    const forDoc = doc.uuid;
    setLoading(true);
    setErr(false);
    try {
      const blob = await fetchBlob(forDoc);
      const url = await imagePreviewUrl(blob, doc.mimeType);
      if (current.current === forDoc) {
        setView(url);
      }
    } catch {
      setErr(true);
    } finally {
      setLoading(false);
    }
  };
  const download = (
    <a className={buttonClass(image ? 'secondary' : 'primary')} href={documentFileUrl(doc.uuid)} download={doc.fileName}>
      {t('credDownload', 'Download')}
    </a>
  );
  const x = doc.extraction;
  return (
    <>
      <Sheet
        open={!voiding}
        onClose={onClose}
        title={doc.title || doc.fileName}
        kicker={t('credDocument', 'Document')}
        footer={
          image ? (
            <>
              {download}
              <Button variant="primary" onClick={show} disabled={loading}>
                {loading ? t('loading', 'Loading…') : t('credView', 'View')}
              </Button>
            </>
          ) : (
            download
          )
        }
      >
        <p className={kitStyles.small}>
          {[doc.fileName, docKind(doc.mimeType), formatBytes(doc.sizeBytes), dateText(doc.dateCreated)].filter(Boolean).join(' · ')}
        </p>
        {x ? (
          <p className={kitStyles.small}>
            {dateText(x.acceptedOn)
              ? t('credReadByAiOn', 'Read by AI. Checked by {{name}} on {{date}}.', { name: x.acceptedBy?.display ?? t('credAnAdmin', 'an admin'), date: dateText(x.acceptedOn) })
              : t('credReadByAiBy', 'Read by AI. Checked by {{name}}.', { name: x.acceptedBy?.display ?? t('credAnAdmin', 'an admin') })}
          </p>
        ) : null}
        {x?.notKept?.length ? (
          <p className={kitStyles.small}>
            {t('credNotKept', 'Not kept, because the saved record is different: {{fields}}.', { fields: x.notKept.map((f) => extractionFieldLabel(f, t)).join(', ') })}
          </p>
        ) : null}
        {image ? null : <p className={kitStyles.small}>{t('credPdfDownloadNote', 'PDFs open in your phone’s file viewer after you download them.')}</p>}
        {err ? <Alert level="warning" role="status" title={t('credViewFailed', "Couldn't open the document. Try again.")} /> : null}
        {view ? (
          <img
            className={styles.preview}
            src={view}
            alt={doc.title || doc.fileName}
            onError={() => {
              setView(null);
              setErr(true);
            }}
          />
        ) : null}
        {x ? (
          <Button variant="ghost" block onClick={() => setHistory(true)}>
            {t('credHistory', 'History')}
          </Button>
        ) : null}
        {canManage ? (
          <Button variant="ghost" block onClick={() => setVoiding(true)} style={{ color: 'var(--danger)' }}>
            {t('credVoidDocument', 'Remove document')}
          </Button>
        ) : null}
      </Sheet>
      {history ? (
        // H26: the AI model's name is here, not on the document sheet
        <HistorySheet open onClose={() => setHistory(false)} kind="document" uuid={doc.uuid} what={doc.title || doc.fileName} config={{}} aiModel={x?.model ?? x?.engine ?? undefined} />
      ) : null}
      <VoidSheet open={voiding} onClose={() => setVoiding(false)} kind="document" uuid={doc.uuid} what={doc.title || doc.fileName} api={api} providerUuid={providerUuid} providerName={providerName} onDone={onVoided} onGone={onClose} />
    </>
  );
}

export default function StaffDetailScreen({ providerUuid }: { providerUuid: string }) {
  const session = useSession();
  const config = useConfig<AgenticConfig>();
  const allowed = canViewCredentials(session?.user);
  const manage = canManageCredentials(session?.user);
  const detail = useCredProvider(providerUuid, allowed);
  const cfg = useCredConfig(allowed);
  const feature = useCredentialExtractFeature(config?.assistant?.baseUrl, allowed && manage);
  const api = useMemo(() => credApi(config?.assistant?.baseUrl), [config?.assistant?.baseUrl]);
  // TASK-0085: the Ordering card only on a server that has it (episodes >= 1.9.1)
  const orderingOn = useOrderingSupport(allowed) === 'available';
  // TASK-0088: opened from Add staff member (router state holds only this flag, never the password)
  const location = useLocation();
  const navigate = useNavigate();
  const state = (location.state ?? {}) as { added?: unknown; persona?: unknown; openRecord?: Partial<OpenRecord> };
  const justAdded = state.added === true;
  // H11: from a renewal alert; taken out of this history entry once used
  const want = state.openRecord;
  const wantKind = want?.kind;
  const wantUuid = want?.uuid;
  const openRecord = useMemo<OpenRecord | undefined>(
    () => ((wantKind === 'credential' || wantKind === 'application') && typeof wantUuid === 'string' ? { kind: wantKind, uuid: wantUuid } : undefined),
    [wantKind, wantUuid],
  );
  // BUG-0462: the saved record shows at once; lists that are now wrong are emptied and say they are loading
  const written = useCredentialingWritten(providerUuid);
  if (!allowed) {
    return <CredentialingNoAccess />;
  }
  return (
    <StaffDetailView
      detail={detail}
      config={cfg}
      canManage={manage}
      extractFeature={feature}
      api={api}
      refs={refApi}
      ordering={{ on: orderingOn, self: Boolean(session?.currentProvider?.uuid) && session?.currentProvider?.uuid === providerUuid, api: orderingApi }}
      justAdded={justAdded}
      persona={typeof state.persona === 'string' ? state.persona : undefined}
      openRecord={openRecord}
      onRecordOpened={() => {
        const { openRecord: _used, ...rest } = state;
        navigate(`${location.pathname}${location.search}`, { replace: true, state: rest });
      }}
      onChanged={written}
    />
  );
}

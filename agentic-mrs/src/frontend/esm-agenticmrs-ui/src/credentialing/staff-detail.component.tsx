/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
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
import { useRevalidate } from '../resources/revalidate';
import {
  type Application,
  type CredConfig,
  type CredDocument,
  type CredGroup,
  type Credential,
  type ProviderDetail,
  type Reference,
  alertsUrl,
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
  providersInactiveUrl,
  providersUrl,
  reactivateProvider,
  saveReference,
  setOrderingPrivileges,
  todayIso,
  uploadDocument,
  useCredConfig,
  useCredProvider,
  useCredentialExtractFeature,
} from '../resources/credentialing.resource';
import { ApplicationSheet, type CredApi, CredentialSheet, ReferenceSheet, VoidSheet, credApi } from './credential-sheets.component';
import { CredentialingNoAccess } from './credentialing-home.component';
import { Chip, alertLevelChip, appStatusChip, credStatusChip, dateText, dueWords, issueText, refStatusChip, useCredT } from './shared.component';
import { extractionFieldLabel, readableName } from './field-labels';
import { HistorySheet } from './history-sheet.component';
import { ChipChoices } from '../components/chip-pick.component';
import { Field } from '../kit/collections.component';
import { type OrderingBlock, type OrderingPrivileges, useOrderingSupport } from '../resources/ordering-status.resource';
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
  /** After any write: reload this person, the alerts and the staff list. */
  onChanged: () => void;
  /**
   * TASK-0085 (episodes >= 1.9.1): the Ordering card. `on` = the server has it; `self` = this is the signed-in admin's
   * own provider record (the server refuses selfChange, so the actions are hidden). Absent / off = no card.
   */
  ordering?: { on: boolean; self: boolean; api: OrderingApi };
  /** TASK-0088: opened right after Add staff member: a "Next" card with Add credential / Upload document first. */
  justAdded?: boolean;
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
}: StaffDetailViewProps) {
  const { t } = useTranslation();
  const tt = useCredT();
  const [sheet, setSheet] = useState<OpenSheet>(null);
  // History of one credential (episodes 1.8.2): over the edit sheet (Manage) or straight from the row (view only)
  const [history, setHistory] = useState<Credential | null>(null);
  const [asking, setAsking] = useState<Reference | null>(null);
  const [busyRef, setBusyRef] = useState<string | null>(null);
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

  const done = () => {
    setSheet(null);
    onChanged();
  };

  const expired = (d?.credentials ?? []).filter((c) => (c.effectiveStatus ?? c.status) === 'expired').length;
  const soon = [...(d?.credentials ?? []), ...(d?.applications ?? [])].filter((x) => x.alertLevel && x.alertLevel !== 'expired').length;

  const request = async (r: Reference) => {
    setBusyRef(r.uuid);
    try {
      const m = await refs.getMailto(r.uuid);
      if (m.replyToMissing) {
        showToast(t('credNoReplyTo', 'Your account has no email address. Add your own address in the email before you send it.'), 'warning', 8000);
      }
      openUrl(m.href);
      // the server sends nothing: only the user knows whether the email went out
      setAsking(r);
    } catch (e) {
      const code = (e as { issues?: Array<{ code: string }> })?.issues?.[0]?.code;
      showToast(issueText({ code: code ?? '' }, tt, t('credMailtoFailed', "Couldn't prepare the email. Try again.")), 'warning');
    } finally {
      setBusyRef(null);
    }
  };

  const confirmSent = async () => {
    if (!asking) {
      return;
    }
    const r = asking;
    setBusyRef(r.uuid);
    try {
      const today = todayIso();
      await refs.markRequested(r.uuid, today);
      showToast(t('credMarkedRequested', 'Marked as requested on {{date}}.', { date: dateText(today) }));
      setAsking(null);
      onChanged();
    } catch {
      showToast(t('credSaveFailed', "Didn't save. Check the connection and try again."), 'warning');
    } finally {
      setBusyRef(null);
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
    setBusyRef(r.uuid);
    try {
      await refs.upload({ provider: d!.provider.uuid, file: f, owner: { kind: 'reference', uuid: r.uuid }, title: t('credRefLetterFrom', 'Reference from {{name}}', { name: r.refereeName }) });
      await refs.saveReference({ status: 'received', receivedOn: todayIso() }, r.uuid);
      showToast(t('credLetterSaved', 'Letter saved. Marked as received.'));
      onChanged();
    } catch (e) {
      const code = (e as { issues?: Array<{ code: string }> })?.issues?.[0]?.code;
      showToast(issueText({ code: code ?? '' }, tt, t('credLetterFailed', "The letter didn't upload. Try again.")), 'warning');
    } finally {
      setBusyRef(null);
    }
  };

  // TASK-0088: a staff document (licence PDF, CV, ID) for this person, not tied to one record: pick = one upload
  const docInput = useRef<HTMLInputElement>(null);
  const [docBusy, setDocBusy] = useState(false);
  const uploadStaffDocument = async (f: File) => {
    const rules = cfg?.documents ?? { maxBytes: 10_485_760, mimeTypes: ['application/pdf', 'image/jpeg', 'image/png'] };
    const p = checkDocumentFile(f, rules);
    if (p) {
      showToast(p === 'size' ? issueText({ code: 'fileTooLarge' }, tt) : p === 'type' ? issueText({ code: 'fileType' }, tt) : issueText({ code: 'fileEmpty' }, tt), 'warning');
      return;
    }
    setDocBusy(true);
    try {
      await refs.upload({ provider: d!.provider.uuid, file: f });
      showToast(t('staffDocSaved', 'Document saved.'));
      onChanged();
    } catch (e) {
      const code = (e as { issues?: Array<{ code: string }> })?.issues?.[0]?.code;
      showToast(issueText({ code: code ?? '' }, tt, t('staffDocFailed', "The document didn't upload. Try again.")), 'warning');
    } finally {
      setDocBusy(false);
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
    const st = credStatusChip(c.effectiveStatus ?? c.status, tt);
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
            {c.verifiedOn ? <Chip level="neutral" text={t('credVerifiedChip', 'Verified {{date}}', { date: dateText(c.verifiedOn) })} /> : null}
          </span>
        }
        onClick={canManage && cfg ? () => setSheet({ kind: 'credential', existing: c }) : () => setHistory(c)}
      />
    );
  };

  const s = d?.summary;
  return (
    <AppShell title={name || t('credentialing', 'Credentialing')} crumb={t('credentialing', 'Credentialing')} back={{ label: t('credentialing', 'Credentialing'), to: -1, fallback: '/settings/credentialing' }}>
      {detail.error ? (
        <SectionError message={t('credStaffDetailFailed', "This person's credentials didn't load. Try again.")} onRetry={detail.retry} error={detail.error} />
      ) : !d ? (
        <SkeletonList rows={5} label={t('credStaffDetailLoading', 'Loading credentials')} />
      ) : (
        <>
          {expired || soon ? (
            <Alert
              level="warning"
              title={
                expired
                  ? t('credBannerExpired', '{{n}} expired, {{m}} due soon. Renew or update them.', { n: expired, m: soon })
                  : t('credBannerSoon', '{{m}} due soon. Start the renewal.', { m: soon })
              }
            />
          ) : null}
          {config.error ? <SectionError message={t('credConfigFailed', "Credentialing settings didn't load, so you can't add or edit. Try again.")} onRetry={config.retry} error={config.error} /> : null}

          {justAdded && canManage && cfg ? (
            <Section id="cred-next" title={t('staffNextTitle', 'Next: credentials and documents')}>
              <p className={kitStyles.small}>
                {t('staffNextNote', '{{name}} can’t order yet: ordering stays off (Not credentialed) until you mark them credentialed below.', { name })}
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
            <OrderingCard providerUuid={d.provider.uuid} name={name} block={d.ordering} canManage={canManage && !ordering.self} self={ordering.self} api={ordering.api} onChanged={onChanged} />
          ) : null}

          <Card className={styles.summary}>
            <dl className={styles.facts}>
              <div>
                <dt>{t('credId', 'ID')}</dt>
                <dd>{d.provider.identifier || '—'}</dd>
              </div>
              <div>
                <dt>{t('credLicenceNo', 'Licence no.')}</dt>
                <dd>{s?.licenseNumber || '—'}</dd>
              </div>
              <div>
                <dt>{t('credAuthority', 'Issued by')}</dt>
                <dd>{s?.licenseAuthority || '—'}</dd>
              </div>
              <div>
                <dt>{t('credLicenceExpiry', 'Licence expiry')}</dt>
                <dd>{dateText(s?.licenseExpiry) || '—'}</dd>
              </div>
              <div>
                <dt>{t('credNpiShort', 'NPI')}</dt>
                <dd>{s?.npi || '—'}</dd>
              </div>
              <div>
                <dt>{t('credVerifiedOn', 'Verified on')}</dt>
                <dd>{dateText(s?.verifiedOn) || '—'}</dd>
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
              {grouped[g].length ? <List label={t(key, title)}>{grouped[g].map(credRow)}</List> : <EmptyNote>{t(emptyKey, empty)}</EmptyNote>}
            </Section>
          ))}

          <Section id="cred-applications" title={t('credApplications', 'Applications')} count={d.applications.length || undefined} bare action={add(t('credAddApplication', 'Add application'), () => setSheet({ kind: 'application' }))}>
            {d.applications.length ? (
              <List label={t('credApplications', 'Applications')}>
                {d.applications.map((a) => {
                  const st = appStatusChip(a.status, tt);
                  const due = alertLevelChip(a.alertLevel, tt);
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
                      onClick={canManage && cfg ? () => setSheet({ kind: 'application', existing: a }) : undefined}
                    />
                  );
                })}
              </List>
            ) : (
              <EmptyNote>{t('credNoApplications', 'No applications yet (hospital privileges, payer enrolment, recredentialing).')}</EmptyNote>
            )}
          </Section>

          <Section id="cred-references" title={t('credReferences', 'References')} count={d.references.length || undefined} bare action={add(t('credAddReference', 'Add reference'), () => setSheet({ kind: 'reference' }))}>
            {d.references.length ? (
              <List label={t('credReferences', 'References')}>
                {d.references.map((r) => {
                  const st = refStatusChip(r.status, tt);
                  const busy = busyRef === r.uuid;
                  const canRequest = canManage && r.status !== 'received' && Boolean(r.refereeEmail);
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
                          {canManage && r.status !== 'received' && !r.refereeEmail ? <small className={kitStyles.small}>{t('credAddEmailToRequest', 'Add an email to request it.')}</small> : null}
                        </span>
                      }
                      onClick={canManage && cfg ? () => setSheet({ kind: 'reference', existing: r }) : undefined}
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
                          </span>
                        ) : undefined
                      }
                    />
                  );
                })}
              </List>
            ) : (
              <EmptyNote>{t('credNoReferences', 'No references yet. Add a referee, then request the letter by email.')}</EmptyNote>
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
              <EmptyNote>{t('credNoDocuments', 'No documents yet. Scan one when you add a licence or registration.')}</EmptyNote>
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
            onSaved={done}
            onShowHistory={(c) => setHistory(c)}
          />
          <ApplicationSheet open={sheet?.kind === 'application'} onClose={() => setSheet(null)} providerUuid={d.provider.uuid} providerName={name} config={cfg} existing={sheet?.kind === 'application' ? sheet.existing : undefined} api={api} onSaved={done} />
          <ReferenceSheet open={sheet?.kind === 'reference'} onClose={() => setSheet(null)} providerUuid={d.provider.uuid} providerName={name} config={cfg} existing={sheet?.kind === 'reference' ? sheet.existing : undefined} api={api} onSaved={done} />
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
      <DocumentSheet doc={sheet?.kind === 'document' ? sheet.doc : null} canManage={canManage} onClose={() => setSheet(null)} api={api} fetchBlob={refs.fetchBlob} onVoided={done} />

      <Sheet
        open={Boolean(asking)}
        onClose={() => setAsking(null)}
        title={t('credDidYouSend', 'Did you send it?')}
        footer={
          <>
            <Button onClick={() => setAsking(null)} disabled={Boolean(busyRef)}>
              {t('credNotYet', 'Not yet')}
            </Button>
            <Button variant="primary" onClick={confirmSent} disabled={Boolean(busyRef)}>
              {busyRef ? t('saving', 'Saving…') : t('credYesSent', 'Yes, I sent it')}
            </Button>
          </>
        }
      >
        <p className={kitStyles.small}>
          {t('credDidYouSendNote', 'Your mail app opened an email to {{name}}. AgenticMRS sends nothing itself. Press Yes only after you sent it: the reference is then marked as requested today.', {
            name: asking?.refereeName ?? '',
          })}
        </p>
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
  api,
  onChanged,
}: {
  providerUuid: string;
  name: string;
  block: OrderingBlock;
  canManage: boolean;
  self: boolean;
  api: OrderingApi;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const [action, setAction] = useState<OrderingAction | null>(null);
  const [history, setHistory] = useState(false);
  const chip =
    block.state === 'deactivated'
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
          ...(block.privileges === 'not_credentialed' ? [{ a: 'credentialed' as const, label: t('credOrderingMarkCredentialed', 'Mark credentialed') }] : []),
        ]
      : [
          block.state === 'not_credentialed'
            ? { a: 'credentialed' as const, label: t('credOrderingMarkCredentialed', 'Mark credentialed') }
            : { a: 'notCredentialed' as const, label: t('credOrderingMarkNot', 'Mark not credentialed'), danger: true },
          { a: 'deactivate', label: t('credOrderingDeactivate', 'Deactivate'), danger: true },
        ];
  return (
    <Card className={`${styles.summary} ${styles.ordering}`} data-testid="ordering-card">
      <div className={styles.orderingHead}>
        <h2 className={styles.orderingTitle}>{t('credOrdering', 'Ordering')}</h2>
        <Chip level={chip.level} text={chip.text} />
      </div>
      {block.state !== 'active' || block.reason ? (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {[block.reason ? t('credOrderingReason', 'Reason: {{reason}}', { reason: block.reason, interpolation: { escapeValue: false } }) : null, by ? t('credHistBy', 'by {{name}}', { name: by }) : null, when || null]
            .filter(Boolean)
            .join(' · ')}
        </p>
      ) : null}
      <p className={kitStyles.small} style={{ margin: 0 }}>
        {block.state === 'active'
          ? t('credOrderingActiveNote', "An expired licence or DEA registration shows as an alert only. It doesn't stop ordering.")
          : block.state === 'deactivated'
            ? t('credOrderingDeactivatedNote', "{{name}} can't sign or send orders. Stopping an order still works.", { name, interpolation: { escapeValue: false } })
            : t('credOrderingNotCredNote', "{{name}} can't sign or send orders. Stopping an order still works.", { name, interpolation: { escapeValue: false } })}
      </p>
      {self ? <p className={kitStyles.small} style={{ margin: 0 }}>{t('credOrderingSelf', 'This is your own record. Another administrator must change it.')}</p> : null}
      <div className={styles.rowActions}>
        {canManage
          ? actions.map((x) => (
              <Button key={x.a} size="sm" variant={x.danger ? 'secondary' : 'moss'} onClick={() => setAction(x.a)}>
                {x.label}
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
          onClose={() => setAction(null)}
          onConfirm={async (reason) => {
            const b =
              action === 'deactivate'
                ? await api.deactivate(providerUuid, reason)
                : action === 'reactivate'
                  ? await api.reactivate(providerUuid, reason)
                  : await api.setPrivileges(providerUuid, action === 'notCredentialed' ? 'not_credentialed' : 'credentialed', reason);
            setAction(null);
            showToast(doneText(action, name, b, t), 'success');
            onChanged();
          }}
        />
      ) : null}
      {history ? <HistorySheet open onClose={() => setHistory(false)} kind="provider" uuid={providerUuid} what={t('credOrderingWhat', 'Ordering · {{name}}', { name, interpolation: { escapeValue: false } })} /> : null}
    </Card>
  );
}

function doneText(action: OrderingAction, name: string, b: OrderingBlock, t: (k: string, d: string, o?: Record<string, unknown>) => string) {
  const n = { name, interpolation: { escapeValue: false } };
  switch (action) {
    case 'notCredentialed':
      return t('credOrderingDoneNot', "{{name}} is marked not credentialed. They can't sign or send orders.", n);
    case 'deactivate':
      return t('credOrderingDoneDeactivated', "{{name}} is deactivated. They can't sign or send orders.", n);
    default:
      return b.canOrder
        ? t('credOrderingDoneCanOrder', '{{name}} can order again.', n)
        : b.state === 'deactivated'
          ? t('credOrderingDoneStillDeactivated', '{{name}} is marked credentialed, but stays deactivated until you reactivate them.', n)
          : t('credOrderingDoneStillNot', '{{name}} is reactivated, but stays not credentialed for ordering.', n);
  }
}

/** One sheet: what it does, reason chips + Other (required), Confirm. One POST from the Confirm tap. */
function OrderingSheet({ action, name, onClose, onConfirm }: { action: OrderingAction; name: string; onClose: () => void; onConfirm: (reason: string) => Promise<void> }) {
  const { t } = useTranslation();
  const [key, setKey] = useState<ReasonKey | undefined>(undefined);
  const [other, setOther] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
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
  const what =
    action === 'notCredentialed'
      ? t('credOrderingWhatNot', "{{name}} can't sign or send orders until you turn this back on. Expired licences don't do this.", n)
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
      await onConfirm(reason.slice(0, REASON_MAX));
    } catch (e) {
      const code = (e as { issues?: Array<{ code: string }>; kind?: string })?.issues?.[0]?.code;
      const kind = (e as { kind?: string })?.kind;
      setError(orderingWriteError(code, kind, t));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      onClose={() => (busy ? undefined : onClose())}
      title={title}
      kicker={t('credOrdering', 'Ordering')}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('cancel', 'Cancel')}
          </Button>
          <Button variant={action === 'notCredentialed' || action === 'deactivate' ? 'danger' : 'primary'} onClick={() => void confirm()} disabled={busy || !reason}>
            {busy ? t('saving', 'Saving…') : t('confirm', 'Confirm')}
          </Button>
        </>
      }
    >
      <div style={{ display: 'grid', gap: 12 }}>
        <p style={{ margin: 0 }}>{what}</p>
        {action === 'notCredentialed' || action === 'deactivate' ? (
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

function orderingWriteError(code: string | undefined, kind: string | undefined, t: (k: string, d: string) => string): string {
  switch (code) {
    case 'selfChange':
      return t('credOrderingErrSelf', "You can't change your own provider record. Ask another administrator.");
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
    return t('credOrderingErrForbidden', "You don't have access to change ordering. Ask your system administrator.");
  }
  if (kind === 'notFound') {
    return t('credOrderingErrGone', 'This staff member is no longer there. Go back and reload the list.');
  }
  return kind === 'invalid' ? t('credOrderingErrRefused', 'Not saved. The server refused it. Reload and try again.') : t('credSaveFailed', "Didn't save. Check the connection and try again.");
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
}: {
  doc: CredDocument | null;
  canManage: boolean;
  onClose: () => void;
  api: Pick<CredApi, 'voidRecord'>;
  fetchBlob: RefApi['fetchBlob'];
  onVoided: () => void;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState(false);
  const [voiding, setVoiding] = useState(false);
  // the open document's uuid: a slow read for an earlier document never shows under a later one
  const current = useRef<string | undefined>(doc?.uuid);
  current.current = doc?.uuid;
  useEffect(() => {
    setView(null);
    setErr(false);
    setVoiding(false);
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
            {t('credExtractionStored', 'AI suggestions kept by {{name}} on {{date}} ({{model}}).', { name: x.acceptedBy?.display ?? t('credAnAdmin', 'an admin'), date: dateText(x.acceptedOn), model: x.model ?? x.engine ?? '' })}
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
        {canManage ? (
          <Button variant="ghost" block onClick={() => setVoiding(true)} style={{ color: 'var(--danger)' }}>
            {t('credVoidDocument', 'Remove document')}
          </Button>
        ) : null}
      </Sheet>
      <VoidSheet open={voiding} onClose={() => setVoiding(false)} kind="document" uuid={doc.uuid} what={doc.title || doc.fileName} api={api} onDone={onVoided} />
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
  const justAdded = (useLocation().state as { added?: unknown } | null)?.added === true;
  // BUG-0387 (as BUG-0001): the provider-bound mutate; the global one from 'swr' misses O3's SWR cache
  const revalidate = useRevalidate();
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
      onChanged={() => {
        detail.retry();
        revalidate((k) => k === alertsUrl() || k === providersUrl || k === providersInactiveUrl);
      }}
    />
  );
}

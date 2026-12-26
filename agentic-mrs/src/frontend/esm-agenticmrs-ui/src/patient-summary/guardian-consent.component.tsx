/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
import dayjs from 'dayjs';
import { type TFunction } from 'i18next';
import { useNone } from '../hooks/useNone';
import { RowWaitBadge } from '../components/row-wait.component';
import { useEnded } from '../resources/list-currency';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { useTranslation } from '../utils/i18n';
import { Alert, AlertBadge, type AlertLevel } from '../components/alert.component';
import { NoneText, SectionError } from '../components/section.component';
import { Avatar, Button, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, List, ListRow, SkeletonList } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import { useDebounced } from '../resources/patients.resource';
import { type NewPersonInput, type PersonPick, newPersonName, newPersonProblems } from '../resources/relationships.resource';
import {
  type ConsentInput,
  type ConsentRecord,
  type Guardian,
  type GuardianConfig,
  type UnlinkReason,
  usePersonDisplay,
} from '../resources/guardian.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { httpStatus } from '../utils/errors';
import { isSaveConflict } from '../utils/client-uuid';
import { useClientUuid } from '../hooks/useClientUuid';
import { useDiscardGuard } from '../components/discard-guard.component';
import { NewPersonFields, emptyPerson } from './new-person-fields.component';
import { GuardianCall, guardianRole } from './guardian-line.component';
import { useUserPersonNames } from '../resources/user-names.resource';
import styles from './guardian.scss';
import chartStyles from './patient-chart.scss';

// TASK-0048 (ADR 0012): in Family, for a child: who the parent / guardian is (call, phone, unlink with a reason),
// link one (an existing person, or a new name + phone), and the consent they gave per scope. Every write is one
// explicit Save tap. Consent is a record only: it never blocks care or saving (DPDP s.7(d); SEC-1192).

type SaveState = 'idle' | 'saving' | 'failed' | 'unknown' | 'forbidden' | 'conflict';

const fmtDate = (iso: string) => (iso && dayjs(iso).isValid() ? dayjs(iso).format('D MMM YYYY') : '');

function SaveErrors({ state, online, t }: { state: SaveState; online: boolean; t: TFunction }) {
  return (
    <>
      {!online ? <p className={kitStyles.small}>{t('guardianOffline', 'Offline. Connect to save.')}</p> : null}
      {state === 'unknown' ? <NotConfirmed /> : null}
        {state === 'failed' ? <Alert level="critical" role="alert" title={t('guardianSaveFailed', 'Not saved. The server did not respond. Try again.')} /> : null}
      {state === 'forbidden' ? (
        <Alert level="critical" role="alert" title={t('guardianForbidden', "You don't have access to change this. Ask your clinic admin.")} />
      ) : null}
      {state === 'conflict' ? (
        <Alert
          level="critical"
          role="alert"
          title={t('saveConflict', 'Not saved. The server could not confirm this save, so it was not sent again. Check the chart, then tap Save to try once more.')}
        />
      ) : null}
    </>
  );
}

async function run(setState: (s: SaveState) => void, fn: () => Promise<void>, onConflict?: () => void) {
  setState('saving');
  try {
    await fn();
    setState('idle');
    return true;
  } catch (e) {
    // TASK-0052: a conflict is never resent; new uuids for the next tap
    if (isSaveConflict(e)) {
      onConflict?.();
    }
    setState(httpStatus(e) === 403 ? 'forbidden' : isSaveConflict(e) ? 'conflict' : isNotConfirmed(e) ? 'unknown' : 'failed');
    return false;
  }
}

/** Translated labels by config id; an id we have no words for keeps the config label. */
export function consentWords(t: TFunction) {
  const scope: Record<string, string> = {
    care: t('consentScopeCare', 'Care and health record'),
    messages: t('consentScopeMessages', 'Messages and reminders'),
    sharing: t('consentScopeSharing', 'Sharing with other providers'),
    'research-ai': t('consentScopeResearchAi', 'Research and AI (de-identified)'),
  };
  const decision: Record<string, string> = {
    given: t('consentGiven', 'Given'),
    withdrawn: t('consentWithdrawn', 'Withdrawn'),
    refused: t('consentRefused', 'Refused'),
  };
  const verification: Record<string, string> = {
    'in-person': t('consentVerifyInPerson', 'Checked in person'),
    'existing-record': t('consentVerifyRecord', 'Existing verified record'),
    'digital-token': t('consentVerifyToken', 'Digital token'),
    other: t('consentVerifyOther', 'Other'),
  };
  const of = (map: Record<string, string>) => (o: { id: string; label: string }) => map[o.id] ?? o.label;
  return { scope: of(scope), decision: of(decision), verification: of(verification) };
}

const decisionLevel: Record<string, AlertLevel> = { given: 'success', withdrawn: 'warning', refused: 'warning' };

/** "Given by": a current guardian by name, else the person record; gone = "guardian record removed". */
function GivenBy({ uuid, guardians }: { uuid?: string; guardians: Array<Guardian> }) {
  const { t } = useTranslation();
  const known = guardians.find((g) => g.person.uuid === uuid);
  const person = usePersonDisplay(known || !uuid ? undefined : uuid);
  if (!uuid) {
    return null;
  }
  if (known) {
    return <>{t('consentBy', 'by {{name}}', { name: known.person.name })}</>;
  }
  if (person.error && httpStatus(person.error) !== 404) {
    return <>{t('consentByUnknown', 'by a person not loaded')}</>;
  }
  if (person.error || person.data?.removed) {
    return <>{t('guardianRecordRemoved', 'guardian record removed')}</>;
  }
  return person.data?.name ? <>{t('consentBy', 'by {{name}}', { name: person.data.name })}</> : null;
}

// ---------------- the block in Family ----------------

export interface GuardianBlockProps {
  childName: string;
  cfg: GuardianConfig;
  guardians: Array<Guardian>;
  consent: TrackedResult<Record<string, ConsentRecord>>;
  online: boolean;
  canLink: boolean;
  canUnlink: boolean;
  onOpen: (personUuid: string) => void;
  onAddGuardian: () => void;
  /** `readAt` of the family list the guardians come from. */
  readAt?: number;
  onUnlink: (g: Guardian, reason: UnlinkReason) => Promise<void>;
  onSavePhone: (g: Guardian, phone: string) => Promise<void>;
  onRecordConsent: (input: ConsentInput, uuid: string) => Promise<void>;
}

export function GuardianBlock({
  childName,
  cfg,
  guardians,
  consent,
  online,
  canLink,
  canUnlink,
  onOpen,
  onAddGuardian,
  readAt,
  onUnlink,
  onSavePhone,
  onRecordConsent,
}: GuardianBlockProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const words = consentWords(t);
  const [unlinking, setUnlinking] = useState<Guardian | null>(null);
  const ended = useEnded(readAt); // BUG-0478
  const [phoneFor, setPhoneFor] = useState<Guardian | null>(null);
  const [scopeId, setScopeId] = useState<string | null>(null);
  const draft = cfg.status === 'draft';

  return (
    <div className={styles.block} data-testid="guardian-block">
      <p className={styles.blockHead}>
        <span>{t('guardianBlockTitle', 'Parent or guardian')}</span>
        {canLink ? (
          <Button size="sm" variant="secondary" onClick={onAddGuardian} disabled={!online}>
            {t('linkGuardian', 'Link guardian')}
          </Button>
        ) : null}
      </p>
      {!guardians.length ? (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          <NoneText>{t('noGuardianLinked', '{{name}} is under {{age}}. No parent or guardian is linked yet: link one to call them and record consent.', {
            name: childName,
            age: cfg.childUnderYears,
          })}</NoneText>
        </p>
      ) : (
        <List label={t('guardianBlockTitle', 'Parent or guardian')}>
          {guardians.map((g) => {
            const role = guardianRole(g, t);
            return (
              <React.Fragment key={g.relationshipUuid}>
                <ListRow
                  lead={<Avatar name={g.person.name} toneKey={g.person.uuid} />}
                  title={g.person.name}
                  subtitle={g.phone ? `${role} · ${g.phone.value}` : `${role} · ${t('guardianNoPhone', 'No phone')}`}
                  onClick={g.person.isPatient ? () => onOpen(g.person.uuid) : undefined}
                  ariaLabel={g.person.isPatient ? t('openFamilyChart', 'Open chart of {{name}}, {{relation}}', { name: g.person.name, relation: role }) : undefined}
                />
                <li className={styles.actions} aria-label={t('guardianActions', 'Actions for {{name}}', { name: g.person.name })}>
                  <GuardianCall g={g} role={role} />
                  {canLink ? (
                    <Button size="sm" variant="ghost" disabled={!online} onClick={() => setPhoneFor(g)}>
                      {g.phone ? t('changePhone', 'Change phone') : t('addPhone', 'Add phone')}
                    </Button>
                  ) : null}
                  {ended(g.relationshipUuid) ? (
                    <RowWaitBadge wait="saved" />
                  ) : canUnlink ? (
                    <Button size="sm" variant="ghost" disabled={!online} onClick={() => setUnlinking(g)} aria-label={t('unlinkName', 'Unlink {{name}}', { name: g.person.name })}>
                      {t('unlink', 'Unlink')}
                    </Button>
                  ) : null}
                </li>
              </React.Fragment>
            );
          })}
        </List>
      )}

      <p className={styles.blockHead}>
        <span>{t('consentTitle', 'Consent from parent or guardian')}</span>
        {draft ? <AlertBadge level="neutral">{t('draft', 'Draft')}</AlertBadge> : null}
      </p>
      <p className={kitStyles.small} style={{ margin: 0 }}>
        {t('consentAdvisory', 'A record only. Care never waits for it. Messages, sharing and AI do not check it yet.')}
      </p>
      {consent.error && !consent.data ? (
        <SectionError message={t('consentFailed', "Consent didn't load. Try again.")} onRetry={consent.retry} error={consent.error} />
      ) : !consent.data ? (
        <SkeletonList rows={2} label={t('loadingConsent', 'Loading consent')} />
      ) : (
        <List label={t('consentTitle', 'Consent from parent or guardian')}>
          {cfg.consent.scopes.map((s) => {
            const rec = consent.data![s.id];
            const scope = words.scope(s);
            const decision = rec ? words.decision(cfg.consent.decisions.find((d) => d.id === rec.decisionId)!) : none.say(t('consentNotRecorded', 'Not recorded'));
            return (
              <ListRow
                key={s.id}
                title={scope}
                subtitle={
                  rec ? (
                    <>
                      {fmtDate(rec.at)} <GivenBy uuid={rec.givenBy} guardians={guardians} />
                    </>
                  ) : undefined
                }
                extra={<AlertBadge level={rec ? decisionLevel[rec.decisionId] ?? 'neutral' : 'neutral'}>{decision}</AlertBadge>}
                onClick={canLink ? () => setScopeId(s.id) : undefined}
                ariaLabel={canLink ? t('consentOpen', '{{scope}}: {{decision}}. Record consent.', { scope, decision }) : undefined}
              />
            );
          })}
        </List>
      )}

      <UnlinkGuardianSheet guardian={unlinking} childName={childName} online={online} onClose={() => setUnlinking(null)} onUnlink={onUnlink} />
      <GuardianPhoneSheet guardian={phoneFor} online={online} onClose={() => setPhoneFor(null)} onSave={onSavePhone} />
      <ConsentSheet
        scopeId={scopeId}
        cfg={cfg}
        current={scopeId ? consent.data?.[scopeId] : undefined}
        guardians={guardians}
        online={online}
        onClose={() => setScopeId(null)}
        onAddGuardian={() => {
          setScopeId(null);
          onAddGuardian();
        }}
        onSave={onRecordConsent}
      />
    </div>
  );
}

// ---------------- unlink: confirm + reason ----------------

function UnlinkGuardianSheetBody({
  guardian,
  childName,
  online,
  onClose,
  onUnlink,
}: {
  guardian: Guardian | null;
  childName: string;
  online: boolean;
  onClose: () => void;
  onUnlink: (g: Guardian, reason: UnlinkReason) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState<UnlinkReason | undefined>(undefined);
  const [state, setState] = useState<SaveState>('idle');
  useEffect(() => {
    setReason(undefined);
    setState('idle');
  }, [guardian]);
  const saving = state === 'saving';
  return (
    <Sheet
      open={Boolean(guardian)}
      onClose={onClose}
      title={t('unlinkQ', 'Unlink {{name}}?', { name: guardian?.person.name ?? '' })}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={onClose}>
            {t('keepLink', 'Keep link')}
          </LeaveButton>
          <Button
            variant="danger"
            disabled={saving || !online || !reason}
            onClick={async () => {
              if (guardian && reason && (await run(setState, () => onUnlink(guardian, reason)))) {
                onClose();
              }
            }}
          >
            {saving ? t('saving', 'Saving…') : t('unlink', 'Unlink')}
          </Button>
        </>
      }
    >
      <div className={chartStyles.formGrid}>
        <ChoiceList<UnlinkReason>
          label={t('unlinkWhy', 'Why?')}
          value={reason}
          onChange={setReason}
          options={[
            {
              key: 'ended',
              label: t('unlinkEnded', 'No longer their parent or guardian'),
              sub: t('unlinkEndedSub', 'The link ends today. The history is kept.'),
            },
            { key: 'mistake', label: t('unlinkMistake', 'Linked by mistake'), sub: t('unlinkMistakeSub', 'The link is removed as entered in error.') },
          ]}
        />
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('unlinkGuardianNote', 'Their person record and past consent records stay. Only the link to {{child}} changes.', { child: childName })}
        </p>
        {!reason ? <p className={kitStyles.small}>{t('unlinkPickReason', 'Choose why to unlink.')}</p> : null}
        <SaveErrors state={state} online={online} t={t} />
      </div>
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const UnlinkGuardianSheet = perOpening(UnlinkGuardianSheetBody, (p) => ({ open: Boolean(p.guardian), item: p.guardian?.relationshipUuid }));

// ---------------- phone ----------------

function GuardianPhoneSheetBody({
  guardian,
  online,
  onClose,
  onSave,
}: {
  guardian: Guardian | null;
  online: boolean;
  onClose: () => void;
  onSave: (g: Guardian, phone: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [phone, setPhone] = useState('');
  const [state, setState] = useState<SaveState>('idle');
  useEffect(() => {
    setPhone(guardian?.phone?.value ?? '');
    setState('idle');
  }, [guardian]);
  const saving = state === 'saving';
  const valid = /\d{3,}/.test(phone.replace(/\D/g, ''));
  return (
    <Sheet
      open={Boolean(guardian)}
      onClose={onClose}
      title={t('guardianPhoneTitle', 'Phone for {{name}}', { name: guardian?.person.name ?? '' })}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button
            variant="primary"
            disabled={saving || !online || !valid || phone.trim() === (guardian?.phone?.value ?? '')}
            onClick={async () => {
              if (guardian && (await run(setState, () => onSave(guardian, phone)))) {
                onClose();
              }
            }}
          >
            {saving ? t('saving', 'Saving…') : t('save', 'Save')}
          </Button>
        </>
      }
    >
      <div className={chartStyles.formGrid}>
        <Field
          label={t('phone', 'Phone')}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          type="tel"
          inputMode="tel"
          autoComplete="off"
          maxLength={30}
          disabled={saving}
          hint={t('guardianPhoneHint', "Saved on {{name}}'s own record, not on the child's.", { name: guardian?.person.name ?? '' })}
        />
        <SaveErrors state={state} online={online} t={t} />
      </div>
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const GuardianPhoneSheet = perOpening(GuardianPhoneSheetBody, (p) => ({ open: Boolean(p.guardian), item: p.guardian?.relationshipUuid }));

// ---------------- link a guardian ----------------

export interface LinkGuardianSheetProps {
  open: boolean;
  onClose: () => void;
  childName: string;
  childUuid: string;
  cfg: GuardianConfig;
  online: boolean;
  /** Already linked guardians (not offered again). */
  linked: Array<string>;
  useSearch: (q: string) => TrackedResult<Array<PersonPick>>;
  /** `uuid` (TASK-0052): client uuids from the sheet, the same on every retry (the link's is per person and type). */
  /** Absent (BUG-0223: the session may not add people) = find someone already in the record only. */
  onCreatePerson?: (input: NewPersonInput, uuid: string) => Promise<{ uuid: string; name: string }>;
  onLink: (person: { uuid: string; name: string }, typeId: string, uuid: string) => Promise<void>;
}

/** Find a person (or add name + phone) -> Guardian or Parent -> Save (one tap). */
function LinkGuardianSheetBody({ open, onClose, childName, childUuid, cfg, online, linked, useSearch, onCreatePerson, onLink }: LinkGuardianSheetProps) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<PersonPick | null>(null);
  const [creating, setCreating] = useState(false);
  const [person, setPerson] = useState<NewPersonInput>(emptyPerson());
  const [touched, setTouched] = useState(false);
  const [created, setCreated] = useState<{ uuid: string; name: string } | null>(null);
  const [typeId, setTypeId] = useState<string | undefined>(undefined);
  const [state, setState] = useState<SaveState>('idle');
  // TASK-0052 (ADR 0014): one uuid for the new person, one per (person, type) link, kept across retries
  const [, renewIds, ids] = useClientUuid();
  const query = useDebounced(q, 300);
  const results = useSearch(open && !picked && !creating ? query : '');
  useEffect(() => {
    if (!open) {
      renewIds();
      setQ('');
      setPicked(null);
      setCreating(false);
      setPerson(emptyPerson());
      setTouched(false);
      setCreated(null);
      setTypeId(cfg.relationshipTypes.length === 1 ? cfg.relationshipTypes[0].id : undefined);
      setState('idle');
    }
  }, [open, cfg.relationshipTypes]);
  const saving = state === 'saving';
  const problems = newPersonProblems(person);
  const incomplete = Object.keys(problems).length > 0 || !(person.phone ?? '').trim();
  const who = picked?.name ?? created?.name ?? newPersonName(person);
  const type = cfg.relationshipTypes.find((x) => x.id === typeId);
  const typeWord = (id: string, label: string) => (id === 'guardian' ? t('guardianGuardian', 'Guardian') : id === 'parent' ? t('guardianParent', 'Parent') : label);
  const candidates = (results.data ?? []).filter((p) => p.personUuid !== childUuid && !linked.includes(p.personUuid));

  const save = async () => {
    if (creating) {
      setTouched(true);
      if (!type || !onCreatePerson || (!created && incomplete)) {
        return;
      }
    } else if (!picked || !type) {
      return;
    }
    const ok = await run(setState, async () => {
      let p: { uuid: string; name: string };
      if (creating) {
        p = created ?? (await onCreatePerson!(person, ids.child('person')));
        setCreated(p);
      } else {
        p = { uuid: picked!.personUuid, name: picked!.name };
      }
      await onLink(p, type.id, ids.child(`link:${p.uuid}|${type.id}`));
    }, renewIds);
    if (ok) {
      onClose();
    }
  };

  const typeChoice = (
    <ChoiceList
      label={t('guardianIsChildsQ', '{{who}} is {{child}}’s…', { who: who || t('thisPerson', 'This person'), child: childName })}
      options={cfg.relationshipTypes.map((x) => ({ key: x.id, label: typeWord(x.id, x.label) }))}
      value={typeId}
      onChange={setTypeId}
    />
  );
  const back = picked || (creating && !created);
  // TASK-0051 handoff: a new guardian's typed name / phone asks before X / Back / Cancel throws it away
  const guard = useDiscardGuard(open && !saving && creating && !created && Boolean(person.givenName.trim() || person.familyName.trim() || person.phone?.trim()), onClose);

  return (
    <>
    <Sheet
      open={open}
      onClose={guard.requestClose}
      title={creating ? t('addGuardianTitle', 'Add a parent or guardian') : t('linkGuardianTitle', 'Link a parent or guardian')}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={guard.requestClose} onClick={back ? () => (picked ? setPicked(null) : setCreating(false)) : guard.requestClose}>
            {back ? t('back', 'Back') : t('cancel', 'Cancel')}
          </LeaveButton>
          {picked || creating ? (
            <Button variant="primary" onClick={save} disabled={saving || !type || !online}>
              {saving ? t('saving', 'Saving…') : t('save', 'Save')}
            </Button>
          ) : null}
        </>
      }
    >
      {creating ? (
        <div className={chartStyles.formGrid}>
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('newGuardianIntro', 'Added as a person only, with their phone. No patient record is made.')}
          </p>
          <NewPersonFields value={person} onChange={setPerson} problems={problems} showProblems={touched} disabled={saving || Boolean(created)} phoneRequired />
          {typeChoice}
          {/* BUG-0220: only once the link step really failed, never while it is still saving */}
          {created && !saving ? (
            <Alert level="warning" role="status" title={t('guardianAddedNotLinked', '{{name}} was added but not linked yet. Tap Save again.', { name: created.name })} />
          ) : null}
          <SaveErrors state={state} online={online} t={t} />
        </div>
      ) : picked ? (
        <div className={chartStyles.formGrid}>
          <p style={{ margin: 0 }}>
            <b>{picked.name}</b> {picked.sub ? <span className={kitStyles.small}>{picked.sub}</span> : null}
          </p>
          {typeChoice}
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {type
              ? t('guardianLinkPreview', '{{who}} will be shown as {{child}}’s {{relation}}, from today.', {
                  who: picked.name,
                  child: childName,
                  relation: typeWord(type.id, type.label).toLowerCase(),
                })
              : t('guardianPickType', 'Choose Guardian or Parent.')}
          </p>
          <SaveErrors state={state} online={online} t={t} />
        </div>
      ) : (
        <div className={chartStyles.formGrid}>
          <Field
            label={t('findGuardian', 'Find the parent or guardian (name)')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            autoComplete="off"
            type="search"
            hint={t('findGuardianHint', 'Searches everyone in the record, patients or not. Type 3 letters or more.')}
          />
          {query.trim().length < 3 ? null : results.error ? (
            <SectionError message={t('searchFailed', "Search didn't work. Check your connection and try again.")} onRetry={results.retry} error={results.error} />
          ) : !results.data ? (
            <SkeletonList rows={2} label={t('searching', 'Searching…')} />
          ) : candidates.length === 0 ? (
            <p className={kitStyles.small}>
              {onCreatePerson
                ? t('noGuardianMatches', 'No one matches. Check the spelling, or add them below.')
                : t('noGuardianMatchesNoAdd', 'No one matches. Check the spelling.')}
            </p>
          ) : (
            <List label={t('matches', 'Matches')}>
              {candidates.slice(0, 10).map((p) => (
                <ListRow
                  key={p.personUuid}
                  lead={<Avatar name={p.name} toneKey={p.personUuid} />}
                  title={p.name}
                  subtitle={p.sub}
                  onClick={() => setPicked(p)}
                  ariaLabel={t('chooseName', 'Choose {{name}}', { name: p.name })}
                />
              ))}
            </List>
          )}
          {onCreatePerson ? (
            <div>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setState('idle');
                  setCreating(true);
                }}
              >
                {t('addGuardianButton', 'Not in the record? Add name and phone')}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </Sheet>
    {guard.prompt}
    </>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const LinkGuardianSheet = perOpening(LinkGuardianSheetBody, (p) => ({ open: p.open }));

// ---------------- record consent for one scope ----------------

function ConsentSheetBody({
  scopeId,
  cfg,
  current,
  guardians,
  online,
  onClose,
  onAddGuardian,
  onSave,
}: {
  scopeId: string | null;
  cfg: GuardianConfig;
  current?: ConsentRecord;
  guardians: Array<Guardian>;
  online: boolean;
  onClose: () => void;
  onAddGuardian: () => void;
  /** `uuid` (TASK-0052): the consent record's client uuid, the same on every retry of this sheet. */
  onSave: (input: ConsentInput, uuid: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [consentUuid, renewConsent] = useClientUuid(scopeId ?? '');
  const words = consentWords(t);
  const c = cfg.consent;
  const [decisionId, setDecisionId] = useState<string | undefined>(undefined);
  const [givenBy, setGivenBy] = useState<string | undefined>(undefined);
  const [verificationId, setVerificationId] = useState<string | undefined>(undefined);
  const [note, setNote] = useState('');
  const [state, setState] = useState<SaveState>('idle');
  useEffect(() => {
    setDecisionId(undefined);
    setGivenBy(guardians.length === 1 ? guardians[0].person.uuid : undefined);
    setVerificationId(c.verificationMethods.some((v) => v.id === c.defaultVerification) ? c.defaultVerification : undefined);
    setNote('');
    setState('idle');
    // reset when the sheet opens for a scope
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeId]);
  const scope = c.scopes.find((s) => s.id === scopeId);
  const saving = state === 'saving';
  const ready = Boolean(decisionId && givenBy && verificationId);
  const curDecision = current ? c.decisions.find((d) => d.id === current.decisionId) : undefined;
  const curVerify = current?.verificationId ? c.verificationMethods.find((v) => v.id === current.verificationId) : undefined;
  // BUG-0065: "recorded by" the person's name (REST auditInfo only gives the username)
  const recorderNames = useUserPersonNames([current?.recordedByUuid]);
  const recordedBy = (current?.recordedByUuid && recorderNames[current.recordedByUuid]) || current?.recordedBy;
  // TASK-0051 handoff: a decision picked or a note typed asks before X / Back / Cancel throws it away
  const guard = useDiscardGuard(Boolean(scope) && !saving && Boolean(decisionId || note.trim()), onClose);

  return (
    <>
    <Sheet
      open={Boolean(scope)}
      onClose={guard.requestClose}
      title={t('consentSheetTitle', 'Consent: {{scope}}', { scope: scope ? words.scope(scope) : '' })}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={guard.requestClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          {guardians.length ? (
            <Button
              variant="primary"
              disabled={saving || !online || !ready}
              onClick={async () => {
                if (
                  scope &&
                  (await run(
                    setState,
                    () => onSave({ scopeId: scope.id, decisionId: decisionId!, givenBy: givenBy!, verificationId: verificationId!, note }, consentUuid),
                    renewConsent,
                  ))
                ) {
                  renewConsent();
                  onClose();
                }
              }}
            >
              {saving ? t('saving', 'Saving…') : t('save', 'Save')}
            </Button>
          ) : null}
        </>
      }
    >
      <div className={chartStyles.formGrid}>
        {cfg.status === 'draft' ? (
          <p style={{ margin: 0 }}>
            <AlertBadge level="neutral">{t('draft', 'Draft')}</AlertBadge>
          </p>
        ) : null}
        <p className={kitStyles.small} style={{ margin: 0 }} data-testid="consent-current">
          {current && curDecision ? (
            <>
              {t('consentNow', 'Now: {{decision}} on {{date}}', { decision: words.decision(curDecision), date: fmtDate(current.at) })}{' '}
              <GivenBy uuid={current.givenBy} guardians={guardians} />
              {curVerify ? ` · ${words.verification(curVerify)}` : ''}
              {recordedBy ? ` · ${t('consentRecordedBy', 'recorded by {{name}}', { name: recordedBy, interpolation: { escapeValue: false } })}` : ''}
              {current.note ? ` · “${current.note}”` : ''}
            </>
          ) : (
            <NoneText>{t('consentNoneYet', 'Nothing recorded yet.')}</NoneText>
          )}
        </p>
        {!guardians.length ? (
          <Alert
            level="info"
            role="status"
            title={t('consentNeedsGuardian', 'Link the parent or guardian first. Consent is recorded as given by them.')}
            actions={
              <Button variant="moss" onClick={onAddGuardian} disabled={!online}>
                {t('linkGuardian', 'Link guardian')}
              </Button>
            }
          />
        ) : (
          <>
            <ChoiceList
              label={t('consentDecisionQ', 'Decision')}
              value={decisionId}
              onChange={setDecisionId}
              options={c.decisions.map((d) => ({ key: d.id, label: words.decision(d) }))}
            />
            <ChoiceList
              label={t('consentGivenByQ', 'Given by')}
              value={givenBy}
              onChange={setGivenBy}
              options={guardians.map((g) => ({ key: g.person.uuid, label: g.person.name, sub: guardianRole(g, t) }))}
            />
            <ChoiceList
              label={t('consentVerifyQ', 'How was it checked?')}
              value={verificationId}
              onChange={setVerificationId}
              options={c.verificationMethods.map((v) => ({ key: v.id, label: words.verification(v) }))}
            />
            <Field
              label={t('consentNoteOptional', 'Note (optional)')}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              autoComplete="off"
              maxLength={255}
              disabled={saving}
            />
            <p className={kitStyles.small} style={{ margin: 0 }}>
              {t('consentNewRecord', 'Saving adds a new record. Earlier records stay in the history.')}
            </p>
          </>
        )}
        <SaveErrors state={state} online={online} t={t} />
      </div>
    </Sheet>
    {guard.prompt}
    </>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const ConsentSheet = perOpening(ConsentSheetBody, (p) => ({ open: Boolean(p.scopeId), item: p.scopeId ?? undefined }));

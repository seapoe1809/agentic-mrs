/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { type TFunction } from 'i18next';
import { RowWaitBadge } from '../components/row-wait.component';
import { useEnded } from '../resources/list-currency';
import { type SaveError, toSaveError } from './edit-common';
import { useItemRun } from '../hooks/useItemRun';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { EmptyNote, Section, SectionError, SectionSkeleton } from '../components/section.component';
import { Avatar, Button, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, List, ListRow, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useDebounced, usePatientSearch, searchable } from '../resources/patients.resource';
import {
  type FamilyMember,
  type NewPersonInput,
  type RelationOption,
  type RelationshipType,
  addRelationshipOnce,
  createPersonOnce,
  newPersonName,
  newPersonProblems,
  relationOptions,
  removeRelationship,
  useFamily,
  usePersonSearch,
  useRelationshipTypes,
} from '../resources/relationships.resource';
import { guardiansOf, isChild, linkGuardian, normaliseGuardian, recordConsent, saveGuardianPhone, unlinkGuardian, useConsent } from '../resources/guardian.resource';
import { GuardianBlock, LinkGuardianSheet } from './guardian-consent.component';
import { NewPersonFields, emptyPerson } from './new-person-fields.component';
import type { PersonLite } from '../resources/today.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { ALLERGIES_STAY, useRevalidatePatient } from '../resources/revalidate';
import { httpStatus } from '../utils/errors';
import { isSaveConflict, saveOnce } from '../utils/client-uuid';
import { useClientUuid, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { ownedBy, verifyObs, verifyRelationship } from '../resources/verify.resource';
import { useDiscardGuard } from '../components/discard-guard.component';
import { useShowButton } from '../shell/buttons';
import { personAddAllowed } from '../shell/button-privileges';
import { useSession } from '../utils/server-text';
import type { SessionUserLike } from '../assistant/privileges';
import styles from './patient-chart.scss';

// Family (TASK-0029): other patients in the record linked as parent, child, sibling, spouse… (core relationships).
// Each row opens that person's chart. Link and Unlink are each one explicit tap after a review.

const todayIso = () => new Date().toISOString().slice(0, 10);

function personLine(p: FamilyMember['person'] | PersonLite, t: TFunction) {
  const sex = p.gender ? p.gender.charAt(0).toUpperCase() : '';
  // BUG-0229: a person saved without age / year of birth comes back with age null ("F · y" before); no age = no age part
  return [sex, typeof p.age === 'number' && Number.isFinite(p.age) ? t('ageYears', '{{age}} y', { age: p.age }) : '', p.identifier].filter(Boolean).join(' · ');
}

export interface FamilySectionViewProps {
  patientName: string;
  family: TrackedResult<Array<FamilyMember>>;
  online: boolean;
  canLink: boolean;
  canUnlink: boolean;
  onOpen: (personUuid: string) => void;
  /** Opens the link sheet. */
  onAdd: () => void;
  onUnlink: (m: FamilyMember) => Promise<void>;
  /** TASK-0048: a child's "Parent or guardian" + consent block, above the other family (whose list then leaves them out). */
  top?: React.ReactNode;
}

export function FamilySectionView({ patientName, family, online, canLink, canUnlink, onOpen, onAdd, onUnlink, top }: FamilySectionViewProps) {
  const { t } = useTranslation();
  const [unlinking, setUnlinking] = useState<FamilyMember | null>(null);
  const ended = useEnded(family.readAt); // BUG-0478
  const { saving: busy, run: runUnlink } = useItemRun(unlinking?.uuid);
  const [error, setError] = useState<SaveError | null>(null);
  const list = family.data;
  const tags = useMemo(() => {
    const m = new Map<string, number>();
    (list ?? []).forEach((f) => m.set(f.relation, (m.get(f.relation) ?? 0) + 1));
    return [...m.entries()];
  }, [list]);

  let body: React.ReactNode;
  if (family.error && !list) {
    body = <SectionError message={t('familyFailed', "Family links didn't load. Try again.")} onRetry={family.retry} error={family.error} />;
  } else if (!list) {
    body = <SectionSkeleton lines={2} label={t('loadingFamily', 'Loading family')} />;
  } else if (!list.length) {
    body = (
      <EmptyNote>{top ? t('noOtherFamily', 'No other family linked.') : t('noFamilyShort', 'No family linked.')}</EmptyNote>
    );
  } else {
    body = (
      <div style={{ display: 'grid', gap: 8 }}>
        {tags.length > 1 ? (
          <p className={styles.chips} aria-label={t('familyTags', 'Family by relation')}>
            {tags.map(([rel, n]) => (
              <AlertBadge key={rel} level="neutral">
                {rel} · {n}
              </AlertBadge>
            ))}
          </p>
        ) : null}
        <List label={t('family', 'Family')}>
          {list.map((m) => (
            <ListRow
              key={m.uuid}
              lead={<Avatar name={m.person.name} toneKey={m.person.uuid} />}
              title={m.person.name}
              subtitle={personLine(m.person, t)}
              extra={
                <>
                  <AlertBadge level="info">{m.relation}</AlertBadge>
                  {m.person.dead ? <AlertBadge level="neutral">{t('deceased', 'Deceased')}</AlertBadge> : null}
                </>
              }
              onClick={m.person.isPatient ? () => onOpen(m.person.uuid) : undefined}
              ariaLabel={
                m.person.isPatient
                  ? t('openFamilyChart', 'Open chart of {{name}}, {{relation}}', { name: m.person.name, relation: m.relation })
                  : undefined
              }
              trailing={
                ended(m.uuid) ? (
                  <RowWaitBadge wait="saved" />
                ) : canUnlink ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setError(null);
                      setUnlinking(m);
                    }}
                    aria-label={t('unlinkName', 'Unlink {{name}}', { name: m.person.name })}
                  >
                    {t('unlink', 'Unlink')}
                  </Button>
                ) : undefined
              }
            />
          ))}
        </List>
      </div>
    );
  }
  return (
    <Section
      id="amrs-family"
      title={t('family', 'Family')}
      count={list?.length || undefined}
      action={
        // TASK-0036 #9: one section pattern, the action in the head
        canLink && list ? (
          <Button size="sm" variant="secondary" onClick={onAdd} disabled={!online} aria-label={t('linkFamily', 'Link family member')}>
            {t('link', 'Link')}
          </Button>
        ) : undefined
      }
    >
      {top}
      {body}
      <Sheet
        open={Boolean(unlinking)}
        onClose={() => setUnlinking(null)}
        title={t('unlinkQ', 'Unlink {{name}}?', { name: unlinking?.person.name ?? '' })}
        footer={
          <>
            <LeaveButton saving={busy} onLeave={() => setUnlinking(null)}>
              {t('keepLink', 'Keep link')}
            </LeaveButton>
            <Button
              variant="danger"
              disabled={busy || !online}
              onClick={() =>
                void runUnlink(async (stillOpen) => {
                  setError(null);
                  try {
                    await onUnlink(unlinking!);
                    if (stillOpen()) {
                      setUnlinking(null);
                    }
                  } catch (e) {
                    if (stillOpen()) {
                      setError(toSaveError(e));
                    }
                  }
                })
              }
            >
              {busy ? t('saving', 'Saving…') : t('unlink', 'Unlink')}
            </Button>
          </>
        }
      >
        <p className={kitStyles.small}>
          {t('unlinkNote', '{{name}} stays a patient. Only the "{{relation}}" link to {{patient}} is removed.', {
            name: unlinking?.person.name ?? '',
            relation: unlinking?.relation ?? '',
            patient: patientName,
          })}
        </p>
        {error?.kind === 'unknown' ? <NotConfirmed safeAgain /> : error ? <Alert level="critical" role="alert" title={t('unlinkFailed', 'Not unlinked. The server did not respond. Try again.')} /> : null}
      </Sheet>
    </Section>
  );
}

export interface LinkFamilySheetProps {
  open: boolean;
  onClose: () => void;
  patientUuid: string;
  patientName: string;
  online: boolean;
  types: TrackedResult<Array<RelationshipType>>;
  /** Already linked people (not offered again). */
  linked: Array<string>;
  useSearch: (q: string) => TrackedResult<Array<PersonLite>>;
  /** `uuid` (TASK-0052): the link's client uuid, one per (person, relation), the same on every retry. */
  onLink: (other: PersonLite, opt: RelationOption, uuid: string) => Promise<void>;
  /** TASK-0034: a relative who is not a patient here is added as a person first. Absent = patients only. */
  onCreatePerson?: (input: NewPersonInput, uuid: string) => Promise<{ uuid: string; name: string }>;
}

/** Find the other patient (or add a person) -> choose what they are to this patient -> Link (one tap). */
function LinkFamilySheetBody({ open, onClose, patientUuid, patientName, online, types, linked, useSearch, onLink, onCreatePerson }: LinkFamilySheetProps) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [other, setOther] = useState<PersonLite | null>(null);
  const [rel, setRel] = useState<string | undefined>(undefined);
  const [state, setState] = useState<'idle' | 'saving' | 'failed' | 'unknown' | 'forbidden' | 'conflict'>('idle');
  const [creating, setCreating] = useState(false);
  const [person, setPerson] = useState<NewPersonInput>(emptyPerson());
  const [touched, setTouched] = useState(false);
  // created but not linked yet (the link failed): Link again links them, never a second person record
  const [created, setCreated] = useState<{ uuid: string; name: string } | null>(null);
  // TASK-0052 (ADR 0014): the new person and each (person, relation) link keep one uuid across retries
  const [, renewIds, ids] = useClientUuid();
  const fail = (e: unknown) => {
    if (isSaveConflict(e)) {
      renewIds();
    }
    setState(httpStatus(e) === 403 ? 'forbidden' : isSaveConflict(e) ? 'conflict' : isNotConfirmed(e) ? 'unknown' : 'failed');
  };
  const query = useDebounced(q, 300);
  const results = useSearch(open && !other && !creating ? query : '');
  useEffect(() => {
    if (!open) {
      setQ('');
      setOther(null);
      setRel(undefined);
      setState('idle');
      setCreating(false);
      setPerson(emptyPerson());
      setTouched(false);
      setCreated(null);
      renewIds();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset on close only
  }, [open]);
  const options = useMemo(() => relationOptions(types.data ?? []), [types.data]);
  const picked = options.find((o) => o.key === rel);
  const candidates = (results.data ?? []).filter((p) => p.uuid !== patientUuid && !linked.includes(p.uuid));
  const saving = state === 'saving';
  const problems = newPersonProblems(person);
  const newName = created?.name ?? newPersonName(person);

  const link = async () => {
    if (creating) {
      setTouched(true);
      if (!onCreatePerson || !picked || (!created && Object.keys(problems).length)) {
        return;
      }
      setState('saving');
      try {
        const p = created ?? (await onCreatePerson(person, ids.child('person')));
        setCreated(p);
        await onLink({ uuid: p.uuid, name: p.name, gender: person.sex || undefined }, picked, ids.child(`link:${p.uuid}|${picked.key}`));
        onClose();
      } catch (e) {
        fail(e);
      }
      return;
    }
    if (!other || !picked) {
      return;
    }
    setState('saving');
    try {
      await onLink(other, picked, ids.child(`link:${other.uuid}|${picked.key}`));
      onClose();
    } catch (e) {
      fail(e);
    }
  };

  const relationChoice = (who: string) =>
    types.error && !types.data ? (
      <SectionError message={t('relTypesFailed', "Relation types didn't load. Try again.")} onRetry={types.retry} error={types.error} />
    ) : !types.data ? (
      <SkeletonList rows={3} label={t('loadingRelTypes', 'Loading relation types')} />
    ) : (
      <ChoiceList
        label={t('isPatientsRelation', '{{other}} is {{patient}}’s…', { other: who, patient: patientName })}
        options={options.map((o) => ({ key: o.key, label: o.label }))}
        value={rel}
        onChange={setRel}
      />
    );
  const errors = (
    <>
      {!online ? <p className={kitStyles.small}>{t('offlineLink', 'Offline. Connect to link.')}</p> : null}
      {state === 'unknown' ? <NotConfirmed safeAgain /> : null}
        {state === 'failed' ? <Alert level="critical" role="alert" title={t('linkFailed', 'Not linked. The server did not respond. Try again.')} /> : null}
      {state === 'forbidden' ? (
        <Alert level="critical" role="alert" title={t('linkForbidden', "You don't have access to link patients. Ask your clinic admin.")} />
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
  const back = other || (creating && !created);
  // TASK-0051 handoff: a new relative's typed details ask before X / Back / Cancel throws them away
  const guard = useDiscardGuard(open && !saving && creating && !created && Boolean(person.givenName.trim() || person.familyName.trim() || person.phone?.trim()), onClose);

  return (
    <>
    <Sheet
      open={open}
      onClose={guard.requestClose}
      title={creating ? t('addRelative', 'Add a relative who is not a patient') : t('linkFamily', 'Link family member')}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={guard.requestClose} onClick={back ? () => (other ? setOther(null) : setCreating(false)) : guard.requestClose}>
            {back ? t('back', 'Back') : t('cancel', 'Cancel')}
          </LeaveButton>
          {other || creating ? (
            <Button variant="primary" onClick={link} disabled={saving || !picked || !online}>
              {saving ? t('saving', 'Saving…') : creating ? t('addAndLink', 'Add and link') : t('link', 'Link')}
            </Button>
          ) : null}
        </>
      }
    >
      {creating ? (
        <div className={styles.formGrid}>
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('newRelativeIntro', 'Added as a person only: no patient record, no ID. Their chart cannot be opened from Family.')}
          </p>
          <NewPersonFields value={person} onChange={setPerson} problems={problems} showProblems={touched} disabled={saving || Boolean(created)} />
          {relationChoice(newName || t('thisPerson', 'This person'))}
          <p className={kitStyles.small}>
            {picked && newName
              ? t('linkPreview', '{{other}} will be shown as {{patient}}’s {{relation}}, from today.', {
                  other: newName,
                  patient: patientName,
                  relation: picked.label.toLowerCase(),
                })
              : t('pickRelation', 'Choose what this person is to the patient.')}
          </p>
          {/* BUG-0220: only once the link step really failed, never while it is still saving */}
          {created && !saving ? <Alert level="warning" role="status" title={t('personAddedNotLinkedFamily', '{{name}} was added but not linked yet. Tap Add and link again.', { name: created.name })} /> : null}
          {errors}
        </div>
      ) : !other ? (
        <div className={styles.formGrid}>
          <Field
            label={t('findFamilyMember', 'Find the family member (name or ID)')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            autoComplete="off"
            type="search"
            hint={
              onCreatePerson
                ? t('familySearchPatientsOrAdd', 'Searches patients here. Someone who is not a patient can be added as a person below.')
                : t('familyOnlyPatients', 'Only people registered as patients here can be linked.')
            }
          />
          {!searchable(query) ? null : results.error ? (
            <SectionError message={t('searchFailed', "Search didn't work. Check your connection and try again.")} onRetry={results.retry} error={results.error} />
          ) : !results.data ? (
            <SkeletonList rows={2} label={t('searching', 'Searching…')} />
          ) : candidates.length === 0 ? (
            <p className={kitStyles.small}>{t('noMatchesFamily', 'No other patient matches. Check the spelling or the ID.')}</p>
          ) : (
            <List label={t('matches', 'Matches')}>
              {candidates.slice(0, 10).map((p) => (
                <ListRow
                  key={p.uuid}
                  lead={<Avatar name={p.name} toneKey={p.uuid} />}
                  title={p.name}
                  subtitle={personLine(p, t)}
                  onClick={() => setOther(p)}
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
                  setRel(undefined);
                  setState('idle');
                  setCreating(true);
                }}
              >
                {t('addRelativeButton', 'Not a patient here? Add as a person')}
              </Button>
            </div>
          ) : null}
        </div>
      ) : (
        <div className={styles.formGrid}>
          <p>
            <b>{other.name}</b> <span className={kitStyles.small}>{personLine(other, t)}</span>
          </p>
          {relationChoice(other.name)}
          <p className={kitStyles.small}>
            {picked
              ? t('linkPreview', '{{other}} will be shown as {{patient}}’s {{relation}}, from today.', {
                  other: other.name,
                  patient: patientName,
                  relation: picked.label.toLowerCase(),
                })
              : t('pickRelation', 'Choose what this person is to the patient.')}
          </p>
          {errors}
        </div>
      )}
    </Sheet>
    {guard.prompt}
    </>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const LinkFamilySheet = perOpening(LinkFamilySheetBody, (p) => ({ open: p.open }));

export default function FamilySection({
  patientUuid,
  patientName,
  online,
  birthDate,
}: {
  patientUuid: string;
  patientName: string;
  online: boolean;
  /** TASK-0048: under guardian.childUnderYears, the parent / guardian + consent block shows first. */
  birthDate?: string;
}) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const config = useConfig<AgenticConfig>();
  const show = useShowButton();
  const navigate = useNavigate();
  const revalidate = useRevalidatePatient();
  const exclude = config.patientChart?.familyExcludeRelationshipTypeUuids ?? [];
  const family = useFamily(patientUuid, exclude);
  const [adding, setAdding] = useState(false);
  const types = useRelationshipTypes(adding, exclude);
  const gcfg = useMemo(() => normaliseGuardian(config.guardian), [config.guardian]);
  const child = isChild(birthDate, gcfg.childUnderYears);
  const guardians = useMemo(() => (child ? guardiansOf(family.data, gcfg) : []), [child, family.data, gcfg]);
  const consent = useConsent(child ? patientUuid : '', gcfg);
  const [linkingGuardian, setLinkingGuardian] = useState(false);
  const guardianRels = new Set(guardians.map((g) => g.relationshipUuid));
  const others: TrackedResult<Array<FamilyMember>> = child && family.data ? { ...family, data: family.data.filter((m) => !guardianRels.has(m.uuid)) } : family;
  const afterGuardianChange = (personUuid: string) => {
    revalidate(patientUuid, ALLERGIES_STAY);
    revalidate(personUuid, ALLERGIES_STAY);
  };
  const outcome = useSaveOutcomeCopy();
  // BUG-0223: "Add as a person" / "Add name and phone" only for a session that may create a person (Add People)
  const session = useSession();
  const canAddPerson = personAddAllowed(session?.user as SessionUserLike | undefined);
  return (
    <>
      <FamilySectionView
        patientName={patientName}
        family={others}
        top={
          child && family.data ? (
            <GuardianBlock
              childName={patientName}
              cfg={gcfg}
              guardians={guardians}
              readAt={family.readAt}
              consent={consent}
              online={online}
              canLink={show('family.link')}
              canUnlink={show('family.unlink')}
              onOpen={(uuid) => navigate(`/patient/${encodeURIComponent(uuid)}/summary`)}
              onAddGuardian={() => setLinkingGuardian(true)}
              onUnlink={(g, reason) =>
        atSpot({ item: `link:${g.relationshipUuid}`, what: t('leftUnlink', 'Remove family link'), record: `/patient/${encodeURIComponent(patientUuid)}/summary` }, async (spot) => {
                await unlinkGuardian(g.relationshipUuid, reason, todayIso());
                afterGuardianChange(g.person.uuid);
                spot.toast(t('unlinked', 'Link removed.'));
              })}
              onSavePhone={(g, phone) =>
        atSpot({ item: `phone:${g.person.uuid}`, what: t('leftGuardianPhone', 'Guardian phone'), record: `/patient/${encodeURIComponent(patientUuid)}/summary`, typed: phone }, async (spot) => {
                await saveGuardianPhone(g.person.uuid, phone, gcfg.phoneAttributeType, g.phone?.uuid);
                afterGuardianChange(g.person.uuid);
                spot.toast(t('guardianPhoneSaved', 'Phone saved.'));
              })}
              onRecordConsent={(input, uuid) =>
        atSpot({ item: `consent:${input.scopeId}`, what: t('leftConsent', 'Consent'), record: `/patient/${encodeURIComponent(patientUuid)}/summary` }, async (spot) => {
                // TASK-0052: the consent obs group's uuid comes from the sheet (the same on every retry)
                const res = await saveOnce({
                  uuid,
                  post: () => recordConsent(patientUuid, input, gcfg, new Date(), uuid),
                  verify: verifyObs,
                  sameRecord: ownedBy(patientUuid),
                });
                revalidate(patientUuid, ALLERGIES_STAY);
                outcome.on(spot).announce(res.outcome, false, t('consentSaved', 'Consent saved.'));
              })}
            />
          ) : undefined
        }
        online={online}
        canLink={show('family.link')}
        canUnlink={show('family.unlink')}
        onOpen={(uuid) => navigate(`/patient/${encodeURIComponent(uuid)}/summary`)}
        onAdd={() => setAdding(true)}
        onUnlink={(m) =>
        atSpot({ item: `link:${m.uuid}`, what: t('leftUnlink', 'Remove family link'), record: `/patient/${encodeURIComponent(patientUuid)}/summary` }, async (spot) => {
          await removeRelationship(m.uuid);
          revalidate(patientUuid, ALLERGIES_STAY);
          revalidate(m.person.uuid, ALLERGIES_STAY);
          spot.toast(t('unlinked', 'Link removed.'));
        })}
      />
      <LinkFamilySheet
        open={adding}
        onClose={() => setAdding(false)}
        patientUuid={patientUuid}
        patientName={patientName}
        online={online}
        types={types}
        linked={(family.data ?? []).map((m) => m.person.uuid)}
        useSearch={usePatientSearch}
        onCreatePerson={canAddPerson ? (input, uuid) => createPersonOnce(input, config.patientDetails?.phoneAttributeTypeUuid, uuid) : undefined}
        onLink={(other, opt, uuid) =>
        atSpot({ item: `link-to:${other.uuid}`, what: t('leftLink', 'Family link'), record: `/patient/${encodeURIComponent(patientUuid)}/summary`, typed: other.name }, async (spot) => {
          const res = await addRelationshipOnce(patientUuid, other.uuid, opt, todayIso(), uuid);
          revalidate(patientUuid, ALLERGIES_STAY);
          revalidate(other.uuid, ALLERGIES_STAY);
          if (res.outcome === 'already-saved') {
            outcome.on(spot).announce(res.outcome, false, '');
            return;
          }
          spot.toast(t('linked', '{{name}} linked as {{relation}}.', { name: other.name, relation: opt.label.toLowerCase() }));
        })}
      />
      {child ? (
        <LinkGuardianSheet
          open={linkingGuardian}
          onClose={() => setLinkingGuardian(false)}
          childName={patientName}
          childUuid={patientUuid}
          cfg={gcfg}
          online={online}
          linked={guardians.map((g) => g.person.uuid)}
          useSearch={usePersonSearch}
          onCreatePerson={canAddPerson ? (input, uuid) => createPersonOnce(input, gcfg.phoneAttributeType, uuid) : undefined}
          onLink={(p, typeId, uuid) =>
        atSpot({ item: `link-to:${p.uuid}`, what: t('leftLink', 'Family link'), record: `/patient/${encodeURIComponent(patientUuid)}/summary`, typed: p.name }, async (spot) => {
            const type = gcfg.relationshipTypes.find((x) => x.id === typeId)!;
            await saveOnce({
              uuid,
              post: () => linkGuardian(patientUuid, p.uuid, type, todayIso(), uuid),
              verify: verifyRelationship(patientUuid),
              sameRecord: ownedBy(patientUuid),
            });
            afterGuardianChange(p.uuid);
            spot.toast(t('guardianLinked', '{{name}} linked as parent or guardian.', { name: p.name }));
          })}
        />
      ) : null}
    </>
  );
}

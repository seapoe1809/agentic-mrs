/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { type TFunction } from 'i18next';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { EmptyLine, Section, SectionError, SectionSkeleton } from '../components/section.component';
import { Avatar, Button, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, List, ListRow, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useDebounced, usePatientSearch, searchable } from '../resources/patients.resource';
import {
  type FamilyMember,
  type RelationOption,
  type RelationshipType,
  addRelationship,
  relationOptions,
  removeRelationship,
  useFamily,
  useRelationshipTypes,
} from '../resources/relationships.resource';
import type { PersonLite } from '../resources/today.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { useRevalidatePatient } from '../resources/revalidate';
import { httpStatus } from '../utils/errors';
import { useShowButton } from '../shell/buttons';
import styles from './patient-chart.scss';

// Family (TASK-0029): other patients in the record linked as parent, child, sibling, spouse… (core relationships).
// Each row opens that person's chart. Link and Unlink are each one explicit tap after a review.

const todayIso = () => new Date().toISOString().slice(0, 10);

function personLine(p: FamilyMember['person'] | PersonLite, t: TFunction) {
  const sex = p.gender ? p.gender.charAt(0).toUpperCase() : '';
  return [sex, p.age !== undefined ? t('ageYears', '{{age}} y', { age: p.age }) : '', p.identifier].filter(Boolean).join(' · ');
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
}

export function FamilySectionView({ patientName, family, online, canLink, canUnlink, onOpen, onAdd, onUnlink }: FamilySectionViewProps) {
  const { t } = useTranslation();
  const [unlinking, setUnlinking] = useState<FamilyMember | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const list = family.data;
  const tags = useMemo(() => {
    const m = new Map<string, number>();
    (list ?? []).forEach((f) => m.set(f.relation, (m.get(f.relation) ?? 0) + 1));
    return [...m.entries()];
  }, [list]);

  let body: React.ReactNode;
  if (family.error && !list) {
    body = <SectionError message={t('familyFailed', "Family links didn't load. Try again.")} onRetry={family.retry} />;
  } else if (!list) {
    body = <SectionSkeleton lines={2} label={t('loadingFamily', 'Loading family')} />;
  } else if (!list.length) {
    body = (
      <EmptyLine
        action={
          canLink ? (
            <Button variant="moss" onClick={onAdd} disabled={!online}>
              {t('linkFamily', 'Link family member')}
            </Button>
          ) : undefined
        }
      >
        {t('noFamily', 'No family linked. Link a parent, child, sibling or partner who is also a patient here.')}
      </EmptyLine>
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
                canUnlink ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setError(false);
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
        {canLink ? (
          <div>
            <Button size="sm" variant="secondary" onClick={onAdd} disabled={!online}>
              {t('linkFamily', 'Link family member')}
            </Button>
          </div>
        ) : null}
      </div>
    );
  }
  return (
    <Section id="amrs-family" title={t('family', 'Family')} count={list?.length || undefined}>
      {body}
      <Sheet
        open={Boolean(unlinking)}
        onClose={() => setUnlinking(null)}
        title={t('unlinkQ', 'Unlink {{name}}?', { name: unlinking?.person.name ?? '' })}
        footer={
          <>
            <Button onClick={() => setUnlinking(null)} disabled={busy}>
              {t('keepLink', 'Keep link')}
            </Button>
            <Button
              variant="danger"
              disabled={busy || !online}
              onClick={async () => {
                setBusy(true);
                setError(false);
                try {
                  await onUnlink(unlinking!);
                  setUnlinking(null);
                } catch {
                  setError(true);
                } finally {
                  setBusy(false);
                }
              }}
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
        {error ? <Alert level="critical" role="alert" title={t('unlinkFailed', 'Not unlinked. The server did not respond. Try again.')} /> : null}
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
  onLink: (other: PersonLite, opt: RelationOption) => Promise<void>;
}

/** Find the other patient -> choose what they are to this patient -> Link (one tap). */
export function LinkFamilySheet({ open, onClose, patientUuid, patientName, online, types, linked, useSearch, onLink }: LinkFamilySheetProps) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [other, setOther] = useState<PersonLite | null>(null);
  const [rel, setRel] = useState<string | undefined>(undefined);
  const [state, setState] = useState<'idle' | 'saving' | 'failed' | 'forbidden'>('idle');
  const query = useDebounced(q, 300);
  const results = useSearch(open && !other ? query : '');
  useEffect(() => {
    if (!open) {
      setQ('');
      setOther(null);
      setRel(undefined);
      setState('idle');
    }
  }, [open]);
  const options = useMemo(() => relationOptions(types.data ?? []), [types.data]);
  const picked = options.find((o) => o.key === rel);
  const candidates = (results.data ?? []).filter((p) => p.uuid !== patientUuid && !linked.includes(p.uuid));
  const saving = state === 'saving';

  const link = async () => {
    if (!other || !picked) {
      return;
    }
    setState('saving');
    try {
      await onLink(other, picked);
      onClose();
    } catch (e) {
      setState(httpStatus(e) === 403 ? 'forbidden' : 'failed');
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('linkFamily', 'Link family member')}
      footer={
        <>
          <Button onClick={other ? () => setOther(null) : onClose} disabled={saving}>
            {other ? t('back', 'Back') : t('cancel', 'Cancel')}
          </Button>
          {other ? (
            <Button variant="primary" onClick={link} disabled={saving || !picked || !online}>
              {saving ? t('saving', 'Saving…') : t('link', 'Link')}
            </Button>
          ) : null}
        </>
      }
    >
      {!other ? (
        <div className={styles.formGrid}>
          <Field
            label={t('findFamilyMember', 'Find the family member (name or ID)')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            autoComplete="off"
            type="search"
            hint={t('familyOnlyPatients', 'Only people registered as patients here can be linked.')}
          />
          {!searchable(query) ? null : results.error ? (
            <SectionError message={t('searchFailed', "Search didn't work. Check your connection and try again.")} onRetry={results.retry} />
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
        </div>
      ) : (
        <div className={styles.formGrid}>
          <p>
            <b>{other.name}</b> <span className={kitStyles.small}>{personLine(other, t)}</span>
          </p>
          {types.error && !types.data ? (
            <SectionError message={t('relTypesFailed', "Relation types didn't load. Try again.")} onRetry={types.retry} />
          ) : !types.data ? (
            <SkeletonList rows={3} label={t('loadingRelTypes', 'Loading relation types')} />
          ) : (
            <ChoiceList
              label={t('isPatientsRelation', '{{other}} is {{patient}}’s…', { other: other.name, patient: patientName })}
              options={options.map((o) => ({ key: o.key, label: o.label }))}
              value={rel}
              onChange={setRel}
            />
          )}
          <p className={kitStyles.small}>
            {picked
              ? t('linkPreview', '{{other}} will be shown as {{patient}}’s {{relation}}, from today.', {
                  other: other.name,
                  patient: patientName,
                  relation: picked.label.toLowerCase(),
                })
              : t('pickRelation', 'Choose what this person is to the patient.')}
          </p>
          {!online ? <p className={kitStyles.small}>{t('offlineLink', 'Offline. Connect to link.')}</p> : null}
          {state === 'failed' ? <Alert level="critical" role="alert" title={t('linkFailed', 'Not linked. The server did not respond. Try again.')} /> : null}
          {state === 'forbidden' ? (
            <Alert level="critical" role="alert" title={t('linkForbidden', "You don't have access to link patients. Ask your clinic admin.")} />
          ) : null}
        </div>
      )}
    </Sheet>
  );
}

export default function FamilySection({ patientUuid, patientName, online }: { patientUuid: string; patientName: string; online: boolean }) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const show = useShowButton();
  const navigate = useNavigate();
  const revalidate = useRevalidatePatient();
  const exclude = config.patientChart?.familyExcludeRelationshipTypeUuids ?? [];
  const family = useFamily(patientUuid, exclude);
  const [adding, setAdding] = useState(false);
  const types = useRelationshipTypes(adding, exclude);
  return (
    <>
      <FamilySectionView
        patientName={patientName}
        family={family}
        online={online}
        canLink={show('family.link')}
        canUnlink={show('family.unlink')}
        onOpen={(uuid) => navigate(`/patient/${encodeURIComponent(uuid)}/summary`)}
        onAdd={() => setAdding(true)}
        onUnlink={async (m) => {
          await removeRelationship(m.uuid);
          await Promise.all([revalidate(patientUuid), revalidate(m.person.uuid)]);
          showToast(t('unlinked', 'Link removed.'));
        }}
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
        onLink={async (other, opt) => {
          await addRelationship(patientUuid, other.uuid, opt, todayIso());
          await Promise.all([revalidate(patientUuid), revalidate(other.uuid)]);
          showToast(t('linked', '{{name}} linked as {{relation}}.', { name: other.name, relation: opt.label.toLowerCase() }));
        }}
      />
    </>
  );
}

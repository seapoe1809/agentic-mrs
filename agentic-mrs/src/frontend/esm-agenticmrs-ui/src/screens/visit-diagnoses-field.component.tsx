/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { AlertBadge } from '../components/alert.component';
import { SectionError } from '../components/section.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, List, ListRow, SkeletonList } from '../kit/collections.component';
import type { DiagnosisOption } from '../resources/conditions.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';

// TASK-0036 #16: "Diagnoses for this visit" in the clinician note (desktop O3 visit note parity). Saved INSIDE the
// note's own encounter (encounter diagnoses: rank 1 = primary, 2 = secondary; certainty provisional unless the
// clinician marks it confirmed), so one Save = one POST. Nothing is suggested; the clinician searches and picks.

export interface VisitDiagnosis {
  /** Concept uuid. */
  uuid: string;
  display: string;
  rank: 1 | 2;
  certainty: 'PROVISIONAL' | 'CONFIRMED';
  /** TASK-0041 #13: picked from the active problem list (one tap chip). */
  fromProblemList?: boolean;
  /** TASK-0041 #13: the clinician ticked "Also add to problem list" (never automatic; default off). */
  addToProblems?: boolean;
}

/**
 * TASK-0041 #13: the problem-list additions the clinician ticked, as condition inputs (active, coded). Only rows that
 * are not already on the list; recorded after the note itself is saved (same path as the assistant's ticked ones).
 */
export function problemListAdditions(dx: Array<VisitDiagnosis>): Array<{ concept: { uuid: string; display: string }; status: 'active' }> {
  return dx
    .filter((d) => d.addToProblems && !d.fromProblemList)
    .map((d) => ({ concept: { uuid: d.uuid, display: d.display }, status: 'active' as const }));
}

/** REST encounter `diagnoses` entries (same shape as the O3 visit note). */
export function visitDiagnosesPayload(patientUuid: string, dx: Array<VisitDiagnosis>) {
  return dx.map((d) => ({ patient: patientUuid, diagnosis: { coded: d.uuid }, certainty: d.certainty, rank: d.rank }));
}

/** Add one: the first is primary, later ones secondary; already picked = no change. */
export function addDiagnosis(list: Array<VisitDiagnosis>, o: DiagnosisOption, fromProblemList = false): Array<VisitDiagnosis> {
  if (list.some((d) => d.uuid === o.uuid)) {
    return list;
  }
  return [
    ...list,
    {
      uuid: o.uuid,
      display: o.display,
      rank: list.some((d) => d.rank === 1) ? 2 : 1,
      certainty: 'PROVISIONAL',
      ...(fromProblemList ? { fromProblemList: true } : {}),
    },
  ];
}

/** Make one primary; the old primary becomes secondary (one primary per visit note). */
export function makePrimary(list: Array<VisitDiagnosis>, uuid: string): Array<VisitDiagnosis> {
  return list.map((d) => ({ ...d, rank: d.uuid === uuid ? 1 : 2 }));
}

/** Remove one; if it was the primary, the next one becomes primary. */
export function removeDiagnosis(list: Array<VisitDiagnosis>, uuid: string): Array<VisitDiagnosis> {
  const rest = list.filter((d) => d.uuid !== uuid);
  return rest.length && !rest.some((d) => d.rank === 1) ? rest.map((d, i) => ({ ...d, rank: i === 0 ? 1 : 2 })) : rest;
}

export function VisitDiagnosesField({
  value,
  onChange,
  useSearch,
  disabled,
  activeProblems,
}: {
  value: Array<VisitDiagnosis>;
  onChange: (next: Array<VisitDiagnosis>) => void;
  useSearch: (q: string) => TrackedResult<Array<DiagnosisOption>>;
  disabled?: boolean;
  /** TASK-0041 #13: the patient's active CODED problems (concept uuid + name): one-tap chips. */
  activeProblems?: Array<DiagnosisOption>;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const search = useSearch(query);
  const options = (search.data ?? []).filter((o) => !value.some((d) => d.uuid === o.uuid)).slice(0, 20);
  const onList = new Set((activeProblems ?? []).map((p) => p.uuid));
  const chips = (activeProblems ?? []).filter((p) => !value.some((d) => d.uuid === p.uuid));
  const q = query.trim();
  const name = (d: VisitDiagnosis) => ({ name: d.display, interpolation: { escapeValue: false } });
  return (
    <Card style={{ display: 'grid', gap: 10 }} aria-labelledby="visit-dx-title">
      <h2 id="visit-dx-title" className={kitStyles.label} style={{ margin: 0 }}>
        {t('visitDiagnoses', 'Diagnoses for this visit')} <span className={kitStyles.small}>{t('optional', '(optional)')}</span>
      </h2>
      {chips.length ? (
        <div role="group" aria-label={t('dxFromProblemList', 'From the problem list')} style={{ display: 'grid', gap: 6 }}>
          <span className={kitStyles.small}>{t('dxFromProblemList', 'From the problem list')}</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }} data-testid="dx-problem-chips">
            {chips.map((p) => (
              <Button
                key={p.uuid}
                size="sm"
                disabled={disabled}
                onClick={() => onChange(addDiagnosis(value, p, true))}
                aria-label={t('dxAddProblemNamed', 'Add {{name}} to this visit', { name: p.display, interpolation: { escapeValue: false } })}
              >
                + {p.display}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
      {value.length ? (
        <List label={t('visitDiagnoses', 'Diagnoses for this visit')}>
          {value.map((d) => (
            <ListRow
              key={d.uuid}
              title={d.display}
              extra={
                <>
                  <AlertBadge level={d.rank === 1 ? 'info' : 'neutral'}>{d.rank === 1 ? t('dxPrimary', 'Primary') : t('dxSecondary', 'Secondary')}</AlertBadge>
                  <AlertBadge level={d.certainty === 'CONFIRMED' ? 'success' : 'neutral'}>
                    {d.certainty === 'CONFIRMED' ? t('dxConfirmed', 'Confirmed') : t('dxProvisional', 'Provisional')}
                  </AlertBadge>
                  {d.rank !== 1 ? (
                    <Button variant="ghost" size="sm" disabled={disabled} onClick={() => onChange(makePrimary(value, d.uuid))} aria-label={t('dxMakePrimaryNamed', 'Make {{name}} primary', name(d))}>
                      {t('dxMakePrimary', 'Make primary')}
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={disabled}
                    onClick={() => onChange(value.map((x) => (x.uuid === d.uuid ? { ...x, certainty: x.certainty === 'CONFIRMED' ? 'PROVISIONAL' : 'CONFIRMED' } : x)))}
                    aria-label={
                      d.certainty === 'CONFIRMED'
                        ? t('dxMarkProvisionalNamed', 'Mark {{name}} provisional', name(d))
                        : t('dxMarkConfirmedNamed', 'Mark {{name}} confirmed', name(d))
                    }
                  >
                    {d.certainty === 'CONFIRMED' ? t('dxMarkProvisional', 'Mark provisional') : t('dxMarkConfirmed', 'Mark confirmed')}
                  </Button>
                  <Button variant="ghost" size="sm" disabled={disabled} onClick={() => onChange(removeDiagnosis(value, d.uuid))} aria-label={t('removeFromBasket', 'Remove {{name}}', name(d))}>
                    {t('remove', 'Remove')}
                  </Button>
                  {/* TASK-0041 #13: a new diagnosis reaches the problem list only when ticked (explicit, default off) */}
                  {activeProblems && !d.fromProblemList && !onList.has(d.uuid) ? (
                    <label className={kitStyles.small} style={{ display: 'flex', alignItems: 'center', gap: 8, minHeight: 48, flexBasis: '100%', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(d.addToProblems)}
                        disabled={disabled}
                        onChange={(e) => onChange(value.map((x) => (x.uuid === d.uuid ? { ...x, addToProblems: e.target.checked } : x)))}
                        style={{ width: 24, height: 24, margin: 0, accentColor: 'var(--accent)' }}
                      />
                      {t('dxAlsoAddToProblems', 'Also add to problem list')}
                    </label>
                  ) : d.fromProblemList || onList.has(d.uuid) ? (
                    <span className={kitStyles.small}>{t('dxOnProblemList', 'On the problem list')}</span>
                  ) : null}
                </>
              }
              ariaLabel={[d.display, d.rank === 1 ? t('dxPrimary', 'Primary') : t('dxSecondary', 'Secondary'), d.certainty === 'CONFIRMED' ? t('dxConfirmed', 'Confirmed') : t('dxProvisional', 'Provisional')].join(', ')}
            />
          ))}
        </List>
      ) : null}
      <Field
        label={t('searchDiagnoses', 'Search diagnoses')}
        type="search"
        autoComplete="off"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        disabled={disabled}
        hint={value.length ? undefined : t('visitDxHint', 'Saved with this note, in the same visit. The first one is the primary diagnosis.')}
      />
      {q.length < 2 ? null : search.error ? (
        <SectionError message={t('dxSearchFailed', "Diagnoses didn't load. Try again.")} onRetry={search.retry} error={search.error} />
      ) : !search.data ? (
        <SkeletonList rows={2} label={t('searchingDiagnoses', 'Searching diagnoses')} />
      ) : options.length ? (
        <ChoiceList<string>
          label={t('matchingDiagnoses', 'Matching diagnoses')}
          value={undefined}
          onChange={(uuid) => {
            const o = options.find((x) => x.uuid === uuid);
            if (o) {
              onChange(addDiagnosis(value, o));
              setQuery('');
            }
          }}
          options={options.map((o) => ({ key: o.uuid, label: o.code ? `${o.display} · ${o.code}` : o.display }))}
        />
      ) : (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('noDxMatch', 'No diagnosis matches "{{q}}".', { q })}
        </p>
      )}
    </Card>
  );
}

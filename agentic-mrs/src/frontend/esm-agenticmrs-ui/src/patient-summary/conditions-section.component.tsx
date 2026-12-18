/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { ConfigurableLink } from '@openmrs/esm-framework';
import { EmptyNote, Section, SectionError, SectionNoAccess, SectionSkeleton } from '../components/section.component';
import { isPermissionDenied } from '../utils/errors';
import { List, ListRow } from '../kit/collections.component';
import type { ConditionSummary } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { calendarDay, formatOnset } from '../utils/calendar-date';
import { phonePatientPath } from '../utils/paths';
import { Button } from '../kit/primitives.component';
import styles from './summary-sections.scss';
import chartStyles from '../chart/chart.scss';

const SHOWN = 5;

interface Props {
  result: TrackedResult<ConditionSummary>;
  patientUuid: string;
  chartBasePath: string;
  savedAtStamp?: Date;
  /** Opens the Add diagnoses sheet (TASK-0022). Absent = view only. */
  onAdd?: () => void;
}

export default function ConditionsSection({ result, patientUuid, chartBasePath, savedAtStamp, onAdd }: Props) {
  const { t } = useTranslation();
  const { data, error, isLoading, retry } = result;
  // TASK-0036 #9: one section pattern; the action lives in the head
  const add = onAdd ? (
    <Button variant="secondary" size="sm" onClick={onAdd} aria-label={t('addDiagnoses', 'Add diagnoses')}>
      {t('add', 'Add')}
    </Button>
  ) : undefined;
  let content: React.ReactNode;
  let bare = false;
  if (error && isPermissionDenied(error)) {
    content = <SectionNoAccess />; // TASK-0057: refused for this role, not a load error
  } else if (error) {
    content = <SectionError message={t('conditionsFailed', "Problems didn't load. Try again.")} onRetry={retry} />;
  } else if (isLoading || !data) {
    content = <SectionSkeleton label={t('loadingConditions', 'Loading problems')} />;
  } else if (data.active.length === 0) {
    content = (
      <EmptyNote>{data.everRecorded ? t('noActiveConditions', 'No active problems.') : t('conditionsNotRecorded', 'Problems not recorded.')}</EmptyNote>
    );
  } else {
    bare = true;
    content = (
      <>
        <List>
          {data.active.slice(0, SHOWN).map((c) => (
            <ListRow
              key={c.id}
              title={c.name}
              subtitle={c.since ? t('since', 'Since {{date}}', { date: formatOnset(c.since) }) : undefined}
            />
          ))}
        </List>
        {data.active.length > SHOWN ? (
          <ConfigurableLink className={styles.link} to={phonePatientPath(patientUuid, 'problems')}>
            {t('viewAllConditions', 'View all {{count}} problems', { defaultValue_one: 'View {{count}} problem', count: data.active.length })}
          </ConfigurableLink>
        ) : null}
      </>
    );
  }
  return (
    <Section id="amrs-conditions" title={t('activeProblems', 'Active problems')} count={data?.active.length || undefined} savedAtStamp={savedAtStamp} bare={bare} action={error ? undefined : add}>
      {content}
    </Section>
  );
}

/** TASK-0041 #4: "Diabetes mellitus, type 2 · Essential hypertension +1" (at most `max` names, then "+N"). */
export function problemsLineText(names: Array<string>, max = 3): { shown: string; more: number } {
  const clean = names.map((n) => n.trim()).filter(Boolean);
  return { shown: clean.slice(0, max).join(' · '), more: Math.max(0, clean.length - max) };
}

/**
 * TASK-0041 #4 / #10: the problem list (and enrolled programs) at the top of the summary, inside the header card,
 * so a doctor sees "T2DM · HTN" before anything else (desktop shows Conditions on the first screen). Tap = Problems /
 * Programs. Nothing while loading or on error (the Active problems section further down shows those states); "None
 * recorded" is not shown here either (no extra height for an empty fact). The Active problems section stays.
 */
export function ProblemsHeaderLine({
  conditions,
  programs,
  onOpenProblems,
  onOpenPrograms,
}: {
  conditions?: ConditionSummary;
  /** Active, non-internal enrolments: name + enrolment date (calendar date). */
  programs?: Array<{ name: string; enrolled?: string }>;
  onOpenProblems: () => void;
  onOpenPrograms: () => void;
}) {
  const { t } = useTranslation();
  const names = (conditions?.active ?? []).map((c) => c.name);
  const p = problemsLineText(names);
  const progs = programs ?? [];
  if (!names.length && !progs.length) {
    return null;
  }
  return (
    <div className={chartStyles.t41aHeadLines} data-testid="header-problems">
      {names.length ? (
        <button
          type="button"
          className={chartStyles.t41aHeadLine}
          onClick={onOpenProblems}
          aria-label={t('headerProblemsAria', 'Problems: {{list}}. Open the problem list.', {
            list: names.join(', '),
            interpolation: { escapeValue: false },
          })}
        >
          <span className={chartStyles.t41aHeadKey}>{t('headerProblems', 'Problems')}</span>
          <span className={chartStyles.t41aHeadVal}>
            {p.shown}
            {p.more ? <span className={chartStyles.t41aHeadMore}> +{p.more}</span> : null}
          </span>
          <span aria-hidden="true" className={chartStyles.t41aHeadChevron}>
            ›
          </span>
        </button>
      ) : null}
      {progs.length ? (
        <button
          type="button"
          className={chartStyles.t41aHeadLine}
          onClick={onOpenPrograms}
          aria-label={t('headerProgramsAria', 'Programs: {{list}}. Open programs.', {
            list: progs.map((x) => x.name).join(', '),
            interpolation: { escapeValue: false },
          })}
        >
          <span className={chartStyles.t41aHeadKey}>{t('headerPrograms', 'Programs')}</span>
          <span className={chartStyles.t41aHeadVal}>
            {progs
              .map((x) =>
                x.enrolled
                  ? t('headerProgramSince', '{{name}} (enrolled {{year}})', {
                      name: x.name,
                      year: calendarDay(x.enrolled)?.slice(0, 4),
                      interpolation: { escapeValue: false },
                    })
                  : x.name,
              )
              .join(' · ')}
          </span>
          <span aria-hidden="true" className={chartStyles.t41aHeadChevron}>
            ›
          </span>
        </button>
      ) : null}
    </div>
  );
}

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
import { EmptyLine, Section, SectionError, SectionSkeleton } from '../components/section.component';
import { List, ListRow } from '../kit/collections.component';
import type { ConditionSummary } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { formatDisplayDate } from '../utils/format';
import { phonePatientPath } from '../utils/paths';
import { Button } from '../kit/primitives.component';
import styles from './summary-sections.scss';
import editStyles from './summary-edit.scss';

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
  const add = onAdd ? (
    <Button variant="secondary" size="sm" onClick={onAdd}>
      {t('addDiagnoses', 'Add diagnoses')}
    </Button>
  ) : undefined;
  let content: React.ReactNode;
  let bare = false;
  if (error) {
    content = <SectionError message={t('conditionsFailed', "Problems didn't load. Try again.")} onRetry={retry} />;
  } else if (isLoading || !data) {
    content = <SectionSkeleton label={t('loadingConditions', 'Loading problems')} />;
  } else if (data.active.length === 0) {
    content = (
      <EmptyLine action={add}>
        {data.everRecorded ? t('noActiveConditions', 'No active problems.') : t('conditionsNotRecorded', 'Problems not recorded.')}
      </EmptyLine>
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
              subtitle={c.since ? t('since', 'Since {{date}}', { date: formatDisplayDate(c.since) }) : undefined}
            />
          ))}
        </List>
        {data.active.length > SHOWN ? (
          <ConfigurableLink className={styles.link} to={phonePatientPath(patientUuid, 'problems')}>
            {t('viewAllConditions', 'View all {{count}} problems', { count: data.active.length })}
          </ConfigurableLink>
        ) : null}
        {add ? <div className={editStyles.actions}>{add}</div> : null}
      </>
    );
  }
  return (
    <Section id="amrs-conditions" title={t('activeProblems', 'Active problems')} count={data?.active.length || undefined} savedAtStamp={savedAtStamp} bare={bare}>
      {content}
    </Section>
  );
}

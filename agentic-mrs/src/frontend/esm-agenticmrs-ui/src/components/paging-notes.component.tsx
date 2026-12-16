/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { Alert } from './alert.component';
import { Button, kitStyles } from '../kit/primitives.component';
import type { PageInfo } from '../resources/paging';

/** BUG-0005 / TASK-0027: the rolling window for critical results (config lab.criticalWindowHours, default 72 h). */
export function useCriticalWindowHours(): number {
  const config = useConfig<AgenticConfig>();
  return config?.lab?.criticalWindowHours ?? 72;
}

/** Where the critical list came from: the module's unacknowledged worklist ('ack') or the FHIR lab scan ('scan'). */
export type CriticalSource = 'ack' | 'scan';

/**
 * "Checked 340 lab results from the last 72 h" (W-01). Undefined while unknown (fixtures, loading).
 * BUG-0062: the module worklist ('ack') counts unacknowledged critical values, not lab results, so it names those.
 */
export function useCheckedLine(source?: CriticalSource) {
  const { t } = useTranslation();
  const hours = useCriticalWindowHours();
  return (page: PageInfo | undefined): string | undefined => {
    if (!page) {
      return undefined;
    }
    if (source === 'ack') {
      if (page.complete) {
        return page.fetched === 1
          ? t('checkedOneCriticalValue', 'Checked 1 critical value')
          : t('checkedNCriticalValues', 'Checked {{count}} critical values', { count: page.fetched });
      }
      return page.total !== undefined
        ? t('checkedNofMCriticalValues', 'Checked {{checked}} of {{total}} critical values', { checked: page.fetched, total: page.total })
        : t('checkedNCriticalValuesSoFar', 'Checked {{checked}} critical values so far', { checked: page.fetched });
    }
    if (page.complete) {
      return page.fetched === 1
        ? t('checkedOneResultWindow', 'Checked 1 lab result from the last {{hours}} h', { hours })
        : t('checkedNResultsWindow', 'Checked {{count}} lab results from the last {{hours}} h', { defaultValue_one: 'Checked {{count}} lab result from the last {{hours}} h', count: page.fetched, hours });
    }
    return page.total !== undefined
      ? t('checkedNofMWindow', 'Checked {{checked}} of {{total}} lab results from the last {{hours}} h', { checked: page.fetched, total: page.total, hours })
      : t('checkedNSoFar', 'Checked {{checked}} lab results so far', { checked: page.fetched });
  };
}

/**
 * Critical-level alert when today's lab results were not all checked (paging failed or hit the cap).
 * Safety: shown instead of any "no critical results" message; never dismissible (critical level).
 */
export function CriticalCheckIncomplete({
  page,
  onRetry,
  chartHref,
  source,
}: {
  page: PageInfo;
  onRetry: () => void;
  chartHref?: string;
  source?: CriticalSource;
}) {
  const { t } = useTranslation();
  const checked = useCheckedLine(source)(page);
  const hours = useCriticalWindowHours();
  const why = page.pageError
    ? t('checkStoppedError', 'The connection stopped while checking.')
    : t('checkStoppedCap', 'There are more results than the phone can check.');
  return (
    <Alert
      level="critical"
      role="alert"
      title={
        source === 'ack'
          ? t('couldntCheckAllCriticalWindow', "Couldn't check all critical values from the last {{hours}} h", { hours })
          : t('couldntCheckAllWindow', "Couldn't check all lab results from the last {{hours}} h", { hours })
      }
      actions={
        <>
          <Button variant="moss" onClick={onRetry}>
            {t('tryAgain', 'Try again')}
          </Button>
          {chartHref ? (
            <a className={kitStyles.link} href={chartHref}>
              {t('openLabList', 'Open the lab list')}
            </a>
          ) : null}
        </>
      }
    >
      {`${checked}. ${why} ${t('criticalMayBeMissing', 'A critical result may be missing from this list. Check the lab list in the full system.')}`}
    </Alert>
  );
}

/**
 * List notice (W-02): "Showing the first 500 of 612" when a list stopped at the page cap, or a warning when a
 * later page failed. Nothing when the list is complete.
 */
export function ListCapNotice({ page, onRetry, what }: { page: PageInfo | undefined; onRetry?: () => void; what?: string }) {
  const { t } = useTranslation();
  if (!page || page.complete) {
    return null;
  }
  if (page.pageError) {
    return (
      <Alert
        level="warning"
        role="status"
        title={t('listPartial', 'Only part of the list loaded ({{n}} shown).', { n: page.fetched })}
        actions={
          onRetry ? (
            <Button variant="moss" onClick={onRetry}>
              {t('tryAgain', 'Try again')}
            </Button>
          ) : undefined
        }
      >
        {what ? t('listPartialWhat', 'Some {{what}} may be missing. Try again.', { what }) : t('listPartialBody', 'Some rows may be missing. Try again.')}
      </Alert>
    );
  }
  return (
    <Alert
      level="info"
      title={
        page.total !== undefined
          ? t('showingFirstOf', 'Showing the first {{n}} of {{total}}.', { n: page.fetched, total: page.total })
          : t('showingFirst', 'Showing the first {{n}}.', { n: page.fetched })
      }
    >
      {t('showingFirstBody', 'Open the full list on a computer to see the rest.')}
    </Alert>
  );
}

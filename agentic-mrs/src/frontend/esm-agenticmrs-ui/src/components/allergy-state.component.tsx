/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { isPermissionDenied } from '../utils/errors';
import { Button, kitStyles } from '../kit/primitives.component';
import { useAllergyStatus } from '../resources/allergies.resource';
import type { AllergyItem } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { Alert, AlertBadge } from './alert.component';

// TASK-0089 H1 / H5: what is known about the patient's allergies, in words, never a blank (copy guide 3.2). The same
// states as the Medicines due safety strip (BUG-0351): an empty list says nothing by itself; "No known allergies" only
// when the server's recorded status says so. Display only (owner decision, TASK-0089 O1): nothing here blocks an order.

export type AllergyKind = 'loading' | 'failed' | 'noAccess' | 'list' | 'notRecorded' | 'none' | 'unconfirmed';

/** Severe reaction or high risk: named first, in the critical colour, and never left out of a short chip. */
export const isSevere = (a: AllergyItem) => a.severity === 'severe' || a.highCriticality;

export function useAllergyState(patientUuid: string, allergies: TrackedResult<Array<AllergyItem>> | undefined) {
  const data = allergies?.data;
  // the status only matters when the list came back empty: no extra request otherwise
  const status = useAllergyStatus(data && !data.length ? patientUuid : '');
  const list = [...(data ?? []).filter(isSevere), ...(data ?? []).filter((a) => !isSevere(a))];
  const failed = Boolean(allergies?.error);
  // a list already loaded is kept when only the refresh failed (`stale`): known allergies are never hidden by an error
  // BUG-0445: older than an allergy write, not answered since. What is known shows; an empty list says nothing at all
  const updating = Boolean(allergies?.updating);
  const kind: AllergyKind = list.length
    ? 'list'
    : failed
      ? isPermissionDenied(allergies!.error)
        ? 'noAccess'
        : 'failed'
      : !data || updating || status.updating
        ? 'loading'
        : status.data === 'unknown'
          ? 'notRecorded'
          : status.data === 'none'
            ? 'none'
            : status.error || status.data // no status, or it says there is a list and the list came back empty
              ? 'unconfirmed'
              : 'loading';
  return {
    kind,
    list,
    stale: failed && list.length > 0,
    updating: updating && !failed && list.length > 0,
    /** `updating` for longer than a fast save takes. */
    behind: Boolean(allergies?.behind) && updating && list.length > 0,
    retry: () => {
      allergies?.retry();
      if (status.error || status.data === 'list') {
        status.retry();
      }
    },
  };
}

function useAllergyName() {
  const { t } = useTranslation();
  return (a: AllergyItem) =>
    a.severity === 'severe'
      ? t('allergySevereNamed', '{{name}} (severe)', { name: a.allergen })
      : a.highCriticality
        ? t('allergyHighRiskNamed', '{{name}} (high risk)', { name: a.allergen })
        : a.allergen;
}

/** Room in the one-line header: about two lines of a 360 px phone. The severe ones are always named, whatever the length. */
const CHIP_CHARS = 48;

/** The patient header's chip. A long list is cut with "+2 more" (`full` = never cut). */
export function AllergyChip({
  patientUuid,
  allergies,
  full,
}: {
  patientUuid: string;
  allergies: TrackedResult<Array<AllergyItem>> | undefined;
  full?: boolean;
}) {
  const { t } = useTranslation();
  const nameOf = useAllergyName();
  const { kind, list, behind } = useAllergyState(patientUuid, allergies);
  switch (kind) {
    case 'list': {
      let shown = Math.max(1, list.filter(isSevere).length);
      const text = (n: number) => list.slice(0, n).map(nameOf).join(', ');
      while (shown < list.length && (full || text(shown + 1).length <= CHIP_CHARS)) {
        shown += 1;
      }
      const more = list.length - shown;
      return (
        <AlertBadge level={list.some(isSevere) ? 'critical' : 'warning'}>
          {more
            ? t('allergiesShortMore', 'Allergies: {{list}} +{{more}} more', { list: text(shown), more })
            : t('allergiesShort', 'Allergies: {{list}}', { list: text(shown) })}
          {behind ? ` · ${t('allergiesUpdatingShort', 'updating…')}` : null}
        </AlertBadge>
      );
    }
    case 'none':
      return <AlertBadge level="neutral">{t('noKnownAllergies', 'No known allergies')}</AlertBadge>;
    case 'notRecorded':
      return <AlertBadge level="warning">{t('allergiesNotRecorded', 'Allergies not recorded')}</AlertBadge>;
    case 'failed':
      return <AlertBadge level="warning">{t('allergiesChipFailed', "Allergies didn't load")}</AlertBadge>;
    case 'noAccess':
      return <AlertBadge level="warning">{t('allergiesChipNoAccess', 'Allergies not shown for your role')}</AlertBadge>;
    case 'unconfirmed':
      return <AlertBadge level="warning">{t('allergiesChipUnconfirmed', "Allergies couldn't be checked")}</AlertBadge>;
    default:
      return <AlertBadge level="neutral">{t('marAllergiesLoading', 'Loading allergies…')}</AlertBadge>;
  }
}

/**
 * The state in full, above the order lines. `before` = the action the words name. `onlyProblems` = nothing for a list,
 * "No known allergies" or loading (the header chip says those already).
 */
export function AllergyNotice({
  patientUuid,
  allergies,
  before,
  onlyProblems,
}: {
  patientUuid: string;
  allergies: TrackedResult<Array<AllergyItem>> | undefined;
  before: 'order' | 'cosign';
  onlyProblems?: boolean;
}) {
  const { t } = useTranslation();
  const nameOf = useAllergyName();
  const { kind, list, stale, updating, retry } = useAllergyState(patientUuid, allergies);
  const cosign = before === 'cosign';
  const again = (
    <Button variant="moss" onClick={retry}>
      {t('tryAgain', 'Try again')}
    </Button>
  );
  const problem = (title: string, canRetry: boolean) => (
    <Alert level="warning" role="status" title={title} actions={canRetry ? again : undefined} data-testid="allergy-state" />
  );
  switch (kind) {
    case 'failed':
      return problem(
        cosign
          ? t('allergiesFailedCosign', "Allergies didn't load. Try again before you cosign.")
          : t('allergiesFailedOrder', "Allergies didn't load. Try again before you order."),
        true,
      );
    case 'noAccess':
      return problem(
        cosign
          ? t('allergiesNoAccessCosign', "Your role can't see allergies here. Ask the patient before you cosign.")
          : t('allergiesNoAccessOrder', "Your role can't see allergies here. Ask the patient before you order."),
        false,
      );
    case 'notRecorded':
      return problem(
        cosign
          ? t('allergiesNotRecordedCosign', 'Allergies not recorded. Ask the patient before you cosign.')
          : t('allergiesNotRecordedOrder', 'Allergies not recorded. Ask the patient before you order.'),
        false,
      );
    case 'unconfirmed':
      return problem(
        cosign
          ? t('allergiesUnconfirmedCosign', "Allergies couldn't be checked. Ask the patient before you cosign.")
          : t('allergiesUnconfirmedOrder', "Allergies couldn't be checked. Ask the patient before you order."),
        true,
      );
    case 'list':
      return onlyProblems && !stale && !updating ? null : (
        <Alert
          level={list.some(isSevere) ? 'critical' : 'warning'}
          title={t('allergiesShort', 'Allergies: {{list}}', { list: list.map(nameOf).join(', ') })}
          actions={stale || updating ? again : undefined}
          data-testid="allergy-state"
        >
          {stale
            ? t('allergiesStale', "This list didn't refresh. It may be out of date.")
            : updating
              ? t('allergiesStillLoading', 'Allergies are still loading. There may be more than these.')
              : undefined}
        </Alert>
      );
    default:
      return onlyProblems ? null : (
        <p className={kitStyles.small} style={{ margin: 0 }} role="status" data-testid="allergy-state">
          {kind === 'none' ? t('noKnownAllergies', 'No known allergies') : t('marAllergiesLoading', 'Loading allergies…')}
        </p>
      );
  }
}

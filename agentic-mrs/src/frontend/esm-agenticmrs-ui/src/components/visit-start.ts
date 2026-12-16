/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useConfig } from '@openmrs/esm-framework';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { type VisitType, startVisit, useRefreshVisits, useVisitTypes } from '../resources/visit.resource';
import { isSaveConflict, saveOnce } from '../utils/client-uuid';
import { useClientUuid, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { ownedBy, verifyVisit } from '../resources/verify.resource';

// TASK-0056 part 2: the container wiring of "Start visit" without the sheets, so the patient summary keeps its client
// uuid (ADR 0014) across openings while the sheets' code loads on first use (patient-summary/summary-parts.tsx).

export interface VisitStartProps {
  visitTypes: TrackedResult<Array<VisitType>>;
  defaultVisitTypeUuid?: string;
  locationName?: string;
  onStart: (visitTypeUuid: string) => Promise<void>;
}

/** TASK-0027 item 6: a patient recorded as deceased (FHIR deceasedBoolean / deceasedDateTime). */
export function isDeceased(p: unknown): boolean {
  const x = p as { deceasedBoolean?: boolean; deceasedDateTime?: string } | null | undefined;
  return Boolean(x?.deceasedBoolean || x?.deceasedDateTime);
}

/** No "Start visit" for a deceased patient (research §7c; O3 does the same). Notes and Bill stay available. */
export function unlessDeceased(p: unknown, visitStart: VisitStartProps): VisitStartProps | undefined {
  return isDeceased(p) ? undefined : visitStart;
}

/** Container wiring for the sheet: visit types, config default, session location, the POST, a toast. */
export function useVisitStart(patientUuid: string): VisitStartProps {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const visitTypes = useVisitTypes();
  const location = session?.sessionLocation;
  const refresh = useRefreshVisits();
  // TASK-0052 (ADR 0014): one visit uuid per "Start visit" intent, the same on every retry; new after a confirmed start
  const [visitUuid, renewUuid, uuids] = useClientUuid(patientUuid);
  const outcome = useSaveOutcomeCopy();
  return {
    visitTypes,
    defaultVisitTypeUuid: config.visit?.defaultVisitTypeUuid,
    locationName: location?.display,
    onStart: async (visitTypeUuid) => {
      // the start time is "now" on each try, so only the picked type and place count as an edit
      const edited = uuids.editedSinceFirstTry({ visitTypeUuid, location: location?.uuid });
      let result: Awaited<ReturnType<typeof saveOnce>>;
      try {
        result = await saveOnce({
          uuid: visitUuid,
          post: () => startVisit({ patientUuid, visitTypeUuid, locationUuid: location!.uuid, uuid: visitUuid }),
          verify: verifyVisit,
          sameRecord: ownedBy(patientUuid),
        });
      } catch (e) {
        if (isSaveConflict(e)) {
          renewUuid();
        }
        throw e;
      }
      renewUuid();
      await refresh(patientUuid);
      outcome.announce(result.outcome, edited, t('visitStartedToast', 'Visit started.'));
    },
  };
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
import { useConfig } from '@openmrs/esm-framework';
import { useNavigate } from 'react-router-dom';
import { useNone } from '../hooks/useNone';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import type { SessionUserLike } from '../assistant/privileges';
import { useOnline } from '../hooks/useOnline';
import { useShowButton } from '../shell/buttons';
import { readAllowed } from '../shell/button-privileges';
import { MAR_REFRESH_MS, dueNowCount, groupDue, marKnownMissing, useMarPatientDue } from '../resources/mar.resource';
import { List, ListRow } from '../kit/collections.component';
import { useSummaryLoadPhase } from './summary-load-phase';

/**
 * BUG-0340: the one-tap way from the chart summary into Medicines › Due, for a persona that records doses
 * (medicine.administer switch + privileges + the due-list read); nobody else sees it or makes the request. The row is
 * there from the first render and only its second line changes when the counts arrive, so nothing below it moves. The
 * read waits for the summary's step 2 (never ahead of the safety facts) and shares the Due screen's SWR key. A module
 * without the due list (404, remembered for the session) = no row.
 * SEC-REVIEW-2026-12-22 S1: "No doses due now." only for a list that loaded, is configured and is recent. Everything
 * else says that the doses are not known; old counts are never shown as current.
 */
export default function MedicinesDueEntry({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const navigate = useNavigate();
  const online = useOnline();
  const show = useShowButton();
  const session = useSession();
  const { secondary } = useSummaryLoadPhase();
  const path = useConfig<AgenticConfig>()?.criticalAck?.path;
  const who = session?.user?.uuid;
  const allowed = show('medicine.administer') && readAllowed(session?.user as SessionUserLike | undefined, 'mar.read');
  const due = useMarPatientDue(path, patientUuid, allowed && secondary, who);
  // the age of the list moves while the row is on screen, also when no answer comes
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), MAR_REFRESH_MS / 2);
    return () => window.clearInterval(id);
  }, []);
  if (!allowed || due.availability === 'missing' || marKnownMissing(path, who)) {
    return null;
  }
  const counts = due.data?.counts;
  const n = dueNowCount(counts);
  // one-time doses still to give that the server's counts leave out (ordered before the list's period): the Due screen lists them
  const oneTime = groupDue(due.data).stat.filter((e) => e.slot?.status !== 'overdue' && e.slot?.status !== 'due_now').length;
  const recent = due.savedAt !== undefined && Date.now() - due.savedAt.getTime() <= 2 * MAR_REFRESH_MS;
  let line: string;
  if (!online) {
    line = t('marEntryOffline', "Offline. Can't check doses due.");
  } else if (due.error) {
    // also when a refresh fails after a good load
    line = t('marEntryFailed', "Doses due didn't load. Tap to open.");
  } else if (due.data && !due.data.configured) {
    line = t('marEntryNotConfigured', "Can't show doses due. Not set up yet.");
  } else if (counts && recent) {
    line =
      [
        n ? t('marNDue', '{{n}} due', { n }) : '',
        counts.overdue ? t('marNOverdue', '{{n}} overdue', { n: counts.overdue }) : '',
        oneTime ? t('marNOneTime', '{{n}} one-time', { n: oneTime }) : '',
        counts.no_set_times ? t('marNNoSetTimes', '{{n}} no set times', { n: counts.no_set_times }) : '',
      ]
        .filter(Boolean)
        .join(' · ') || none.say(t('marTasksNothing', 'No doses due now.'));
  } else {
    line = t('marEntryLoading', 'Checking doses…');
  }
  return (
    <List label={t('marTasksTitle', 'Medicines due')}>
      <ListRow
        id="amrs-medicines-due"
        title={t('marTasksTitle', 'Medicines due')}
        subtitle={line}
        onClick={() => navigate(`/patient/${encodeURIComponent(patientUuid)}/medicines?view=due`)}
      />
    </List>
  );
}

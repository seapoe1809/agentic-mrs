/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import { AlertBadge } from '../components/alert.component';
import { List, ListRow, Section } from '../kit/collections.component';
import { ChevronIcon } from '../shell/icons.component';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { type AlertsReply, canViewCredentials, useCredAlerts } from '../resources/credentialing.resource';
import styles from './credentialing.scss';

/**
 * Settings › Staff administration › Credentialing (TASK-0077 §1). The row and its badge are drawn only for a session
 * that holds View Credentials; nothing is fetched for anyone else. Badge = alerts counts.total (critical when anything
 * has expired, else warning), icon + number + word.
 */
export function CredentialingEntryView({ alerts, onOpen }: { alerts: TrackedResult<AlertsReply>; onOpen: () => void }) {
  const { t } = useTranslation();
  const c = alerts.data?.counts;
  const total = c?.total ?? 0;
  const badge = total ? (
    <AlertBadge level={c?.expired ? 'critical' : 'warning'} className={styles.entryBadge}>
      {t('credEntryBadge', '{{n}} due', { n: total })}
    </AlertBadge>
  ) : null;
  return (
    <Section title={t('credStaffAdmin', 'Staff administration')}>
      <List>
        <ListRow
          title={t('credentialing', 'Credentialing')}
          subtitle={t('credEntryHint', 'Licences, DEA, applications and references.')}
          extra={badge ?? undefined}
          end={<ChevronIcon />}
          ariaLabel={
            total
              ? t('credEntryAria', 'Credentialing, {{n}} due for renewal', { n: total })
              : t('credentialing', 'Credentialing')
          }
          onClick={onOpen}
        />
      </List>
    </Section>
  );
}

export default function CredentialingEntry() {
  const session = useSession();
  const allowed = canViewCredentials(session?.user);
  const alerts = useCredAlerts(allowed);
  const navigate = useNavigate();
  if (!allowed) {
    return null;
  }
  return <CredentialingEntryView alerts={alerts} onOpen={() => navigate('/settings/credentialing')} />;
}

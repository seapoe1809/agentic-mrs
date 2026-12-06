/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { Button } from '@carbon/react';
import { Alert, AlertBadge, ALERT_LEVELS, useAlertWord } from '../components/alert.component';
import { useAutoTheme } from '../hooks/useAutoTheme';
import styles from './alerts-gallery.scss';

/**
 * Design gallery for the one alert pattern (docs/design/patterns/alerts.md): every level, both sizes.
 * Static sample text only, no patient data. Route: ${openmrsSpaBase}agenticmrs/design/alerts
 */
export default function AlertsGallery() {
  const { t } = useTranslation();
  const word = useAlertWord();
  const [dismissed, setDismissed] = useState<Array<string>>([]);
  useAutoTheme();
  return (
    <main className={styles.page}>
      <p className={styles.kicker}>{t('designGallery', 'Design gallery')}</p>
      <h1 className={styles.display}>{t('alertsTitle', 'Alerts')}</h1>
      <section className={styles.section} aria-labelledby="amrs-gallery-block">
        <h2 id="amrs-gallery-block" className={styles.heading}>
          {t('blockAlerts', 'Block alerts')}
        </h2>
        <div className={styles.stack}>
          {ALERT_LEVELS.filter((l) => !dismissed.includes(l)).map((level) => (
            <Alert
              key={level}
              level={level}
              title={`${word(level)}: sample title`}
              onDismiss={level === 'info' || level === 'neutral' ? () => setDismissed([...dismissed, level]) : undefined}
              actions={
                level === 'warning' ? (
                  <Button kind="tertiary" size="lg">
                    {t('tryAgain', 'Try again')}
                  </Button>
                ) : undefined
              }
            >
              {level === 'critical' ? 'Critical alerts are never dismissible.' : 'Sample detail line.'}
            </Alert>
          ))}
        </div>
      </section>
      <section className={styles.section} aria-labelledby="amrs-gallery-badge">
        <h2 id="amrs-gallery-badge" className={styles.heading}>
          {t('inlineBadges', 'Inline badges')}
        </h2>
        <div className={styles.badges}>
          <AlertBadge level="critical">Critical high</AlertBadge>
          <AlertBadge level="warning">High</AlertBadge>
          <AlertBadge level="info">Pending</AlertBadge>
          <AlertBadge level="success">Normal</AlertBadge>
          <AlertBadge level="neutral">Not recorded</AlertBadge>
        </div>
      </section>
    </main>
  );
}

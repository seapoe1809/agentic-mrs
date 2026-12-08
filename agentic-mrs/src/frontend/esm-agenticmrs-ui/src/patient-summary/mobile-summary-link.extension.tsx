/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { Button } from '@carbon/react';
import { navigate, useLayoutType } from '@openmrs/esm-framework';
import styles from './mobile-summary-link.scss';

/**
 * Extension in the existing chart summary slot. Renders only on phones (O3 layout "phone"): one 48 dp
 * button to the mobile summary. Desktop and tablet charts are unchanged.
 */
export default function MobileSummaryLink({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const layout = useLayoutType();
  if (layout !== 'phone' || !patientUuid) {
    return null;
  }
  return (
    <div className={styles.wrap}>
      <Button
        kind="primary"
        size="lg"
        className={styles.button}
        onClick={() =>
          navigate({ to: '${openmrsSpaBase}/agenticmrs/patient/' + encodeURIComponent(patientUuid) + '/summary' })
        }
      >
        {t('openMobileSummary', 'Open mobile summary')}
      </Button>
    </div>
  );
}

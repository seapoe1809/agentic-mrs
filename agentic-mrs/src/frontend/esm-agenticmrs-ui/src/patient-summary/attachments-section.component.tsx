/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { Section } from '../components/section.component';
import { Button } from '../kit/primitives.component';
import { useAttachments } from '../resources/attachments.resource';
import { useRevalidatePatient } from '../resources/revalidate';
import { AttachmentList, AttachSheet } from '../notes-ai/attachments.component';
import { useShowButton } from '../shell/buttons';

/**
 * Records (TASK-0023): the patient's scanned records and photos (O3 attachments), newest first, plus "Add record"
 * (camera or file, caption, one Upload tap).
 */
export default function AttachmentsSection({
  patientUuid,
  visitUuid,
  online,
  deceased,
  savedAtStamp,
}: {
  patientUuid: string;
  visitUuid?: string;
  online: boolean;
  deceased?: boolean;
  savedAtStamp?: Date;
}) {
  const { t } = useTranslation();
  const result = useAttachments(patientUuid);
  const revalidate = useRevalidatePatient();
  const [adding, setAdding] = useState(false);
  const show = useShowButton();
  return (
    <Section
      id="amrs-records"
      title={t('records', 'Records')}
      count={result.data?.length || undefined}
      savedAtStamp={savedAtStamp}
      action={
        // TASK-0036 #9: one section pattern, the action in the head
        !deceased && show('record.add') ? (
          <Button variant="secondary" size="sm" onClick={() => setAdding(true)} disabled={!online} aria-label={t('addRecordShort', 'Add record')}>
            {t('add', 'Add')}
          </Button>
        ) : undefined
      }
    >
      <AttachmentList result={result} limit={8} />
      <AttachSheet
        open={adding}
        onClose={() => setAdding(false)}
        patientUuid={patientUuid}
        visitUuid={visitUuid}
        online={online}
        onUploaded={async () => {
          try {
            await revalidate(patientUuid);
          } catch {
            // uploaded; the list loads again on the next visit to the summary
          }
        }}
      />
    </Section>
  );
}

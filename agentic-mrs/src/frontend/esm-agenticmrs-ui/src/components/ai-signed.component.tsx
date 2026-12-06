/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { AlertBadge } from './alert.component';

/**
 * TASK-0027 item 8 (research §7b): a note saved from an AI draft says so, with who reviewed and signed it. The marker is
 * stored with the note (AIAST on the note obs), so the line is the same wherever the note is read.
 */
export function AiSignedLine({ author }: { author?: string }) {
  const { t } = useTranslation();
  return (
    <AlertBadge level="info">
      {author
        ? t('aiSignedBy', 'Drafted with AI assistant · reviewed and signed by {{name}}', { name: author, interpolation: { escapeValue: false } })
        : t('aiSigned', 'Drafted with AI assistant · reviewed and signed by the author')}
    </AlertBadge>
  );
}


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
import { List, ListRow, Section } from '../kit/collections.component';
import { ChevronIcon } from '../shell/icons.component';
import { canManageOrderTemplates } from '../resources/order-templates.resource';

/**
 * Settings › Ordering › Order templates (TASK-0084, button `settings.orderTemplates`). Drawn only for a session that
 * holds Manage OrderTemplates (super_admin); nothing is fetched here. The server refuses writes without it (403).
 */
export default function OrderTemplatesEntry() {
  const { t } = useTranslation();
  const session = useSession();
  const navigate = useNavigate();
  if (!canManageOrderTemplates(session?.user)) {
    return null;
  }
  return (
    <Section title={t('otOrdering', 'Ordering')}>
      <List>
        <ListRow
          title={t('otTitle', 'Order templates')}
          subtitle={t('otEntryHint', 'Standard doses and test choices clinicians tap when they order.')}
          end={<ChevronIcon />}
          ariaLabel={t('otTitle', 'Order templates')}
          onClick={() => navigate('/settings/order-templates')}
        />
      </List>
    </Section>
  );
}

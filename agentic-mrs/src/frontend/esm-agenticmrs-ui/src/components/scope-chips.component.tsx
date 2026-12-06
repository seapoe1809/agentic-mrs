/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { ChipFilter } from '../kit/collections.component';
import type { ListScope } from '../resources/scope';

/** "This location / All locations" chips (W-05). Hidden when there is no session location to scope to. */
export default function ScopeChips({
  scope,
  onChange,
  canScope,
  locationName,
}: {
  scope: ListScope;
  onChange: (s: ListScope) => void;
  canScope: boolean;
  locationName?: string;
}) {
  const { t } = useTranslation();
  if (!canScope) {
    return null;
  }
  return (
    <ChipFilter<ListScope>
      label={t('showPatientsAt', 'Show patients at')}
      value={scope}
      onChange={onChange}
      options={[
        { key: 'location', label: locationName ? t('thisLocationNamed', 'This location ({{name}})', { name: locationName }) : t('thisLocation', 'This location') },
        { key: 'all', label: t('allLocations', 'All locations') },
      ]}
    />
  );
}

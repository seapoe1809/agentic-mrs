/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useScreenCurrency } from '../resources/list-currency';
import { useTranslation } from '../utils/i18n';

/**
 * BUG-0496: "none", "0" and "nothing yet" are only true of a list that is current. While any list on this screen is older
 * than a save, `say` gives the loading words instead of the claim, and `count` gives no number instead of 0.
 * `EmptyLine` / `EmptyNote` (components/section.component.tsx) use this by themselves.
 */
export function useNone() {
  const { t } = useTranslation();
  const state = useScreenCurrency();
  const unsure = state !== 'none';
  return {
    unsure,
    say: (words: string) => (!unsure ? words : state === 'failed' ? t('notUpToDate', 'This page is not up to date.') : t('loading', 'Loading…')),
    count: (n: number | undefined) => (n === 0 && unsure ? undefined : n),
  };
}

/** A number from one list, only while that list is current: not when it is older than a save, or its reload failed. */
export const currentCount = (list: { behind?: boolean; error?: unknown }, n: number | undefined): number | undefined => (list.behind || list.error ? undefined : n);

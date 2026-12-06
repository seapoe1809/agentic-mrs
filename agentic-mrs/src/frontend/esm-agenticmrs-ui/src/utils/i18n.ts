/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useMemo } from 'react';
import { useTranslation as useI18nextTranslation } from 'react-i18next';

// BUG-0022: i18next HTML-escapes interpolated values by default and React escapes text again, so a title like
// "Chest pain / O'Neil & co" showed as "Chest pain &#x2F; O&#39;Neil &amp;amp; co". Every string from t() in this
// app is rendered as React text (never as HTML: no dangerouslySetInnerHTML / innerHTML anywhere in this app), so
// React's escaping is the one that counts and i18next's is switched off here, for this app's calls only.
// Rule: never pass t() output to innerHTML. If that is ever needed, escape there.

type AnyT = (...args: Array<unknown>) => string;

const withNoEscape = (o: unknown) =>
  o && typeof o === 'object' && !Array.isArray(o)
    ? { ...(o as Record<string, unknown>), interpolation: { ...((o as { interpolation?: object }).interpolation ?? {}), escapeValue: false } }
    : o;

/** Wrap a t function so interpolated values are not HTML-escaped (React escapes them). Exported for tests. */
export function noEscapeT<T extends (...args: Array<any>) => any>(t: T): T {
  const inner = t as unknown as AnyT;
  const wrapped = (key: unknown, a?: unknown, b?: unknown) => {
    if (typeof a === 'string') {
      return b === undefined ? inner(key, a) : inner(key, a, withNoEscape(b));
    }
    return a === undefined ? inner(key) : inner(key, withNoEscape(a));
  };
  return wrapped as unknown as T;
}

/** Drop-in for react-i18next's useTranslation (same return shape: { t, i18n, ready }). */
export function useTranslation() {
  const r = useI18nextTranslation();
  const t: typeof r.t = useMemo(() => noEscapeT(r.t), [r.t]);
  return { t, i18n: r.i18n, ready: r.ready };
}

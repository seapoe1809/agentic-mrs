/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useEffect } from 'react';
import { useTranslation } from '../utils/i18n';

// BUG-0016 (stopgap): when the server refuses a form's encounter, the O3 form engine shows the server's message, and
// openmrs-core sends untranslated message keys ("error.value.outOfRange.high"). These map the keys to plain words.
// No limits are written here: the server (concept absolute range) still decides; this only explains its refusal.
const KEYS = ['error.value.outOfRange.high', 'error.value.outOfRange.low'] as const;

export type FormErrorKey = (typeof KEYS)[number];

export function usePlainFormErrors(): Record<FormErrorKey, string> {
  const { t } = useTranslation();
  return {
    'error.value.outOfRange.high': t(
      'formErrOutOfRangeHigh',
      'Not saved: a number is higher than this field allows. Check the numbers you typed and try again.',
    ),
    'error.value.outOfRange.low': t(
      'formErrOutOfRangeLow',
      'Not saved: a number is lower than this field allows. Check the numbers you typed and try again.',
    ),
  };
}

/** Replaces known server message keys inside a text with plain words. Returns the same string if none is found. */
export function plainFormErrorText(text: string, words: Record<FormErrorKey, string>): string {
  let out = text;
  for (const key of KEYS) {
    if (out.includes(key)) {
      out = out.split(key).join(words[key]);
    }
  }
  return out;
}

/**
 * While a form is open, rewrite the server keys in any text the engine paints (its error toast lives outside the
 * form host, in the app's snackbar area). Text-only: the engine's markup and behaviour are untouched.
 */
export function usePlainFormErrorsInPage(active: boolean, root: () => Node | null = () => document.body) {
  const words = usePlainFormErrors();
  const high = words['error.value.outOfRange.high'];
  const low = words['error.value.outOfRange.low'];
  useEffect(() => {
    const node = root();
    if (!active || !node || typeof MutationObserver === 'undefined') {
      return undefined;
    }
    const w = { 'error.value.outOfRange.high': high, 'error.value.outOfRange.low': low };
    const fix = (n: Node) => {
      if (n.nodeType === Node.TEXT_NODE) {
        const v = n.nodeValue ?? '';
        if (v.includes('error.value.')) {
          const next = plainFormErrorText(v, w);
          if (next !== v) {
            n.nodeValue = next;
          }
        }
        return;
      }
      n.childNodes.forEach(fix);
    };
    const obs = new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'characterData') {
          fix(r.target);
        } else {
          r.addedNodes.forEach(fix);
        }
      }
    });
    obs.observe(node, { childList: true, subtree: true, characterData: true });
    return () => obs.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, high, low]);
}

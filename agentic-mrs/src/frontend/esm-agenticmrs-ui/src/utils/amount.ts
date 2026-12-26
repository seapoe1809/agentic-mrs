/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */

/**
 * BUG-0407: an ordered amount, exactly as ordered: 0.0625 -> "0.0625", 650.0 -> "650". Never rounded to fewer decimals.
 * Only float noise is removed (0.1 + 0.2 -> "0.3", 12 significant digits). No exponent, no grouping; '' = no number.
 */
export function formatAmount(n: number | undefined): string {
  if (n === undefined || n === null || !Number.isFinite(n)) {
    return '';
  }
  const s = String(Number(n.toPrecision(12)));
  const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (!m) {
    return s;
  }
  const digits = m[2] + (m[3] ?? '');
  const e = Number(m[4]);
  return m[1] + (e < 0 ? `0.${'0'.repeat(-e - 1)}${digits}` : digits.padEnd(e + 1, '0'));
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { formatMoney, formatMoneySpoken, type MoneyFormat } from '../utils/money';
import styles from './money-amount.scss';

/** Config-driven currency formatting, never abbreviated (copy guide 4.2); currency read out in words. */
export default function MoneyAmount({ amount, format, className }: { amount: number; format: MoneyFormat; className?: string }) {
  return (
    <span className={className}>
      <span aria-hidden="true">{formatMoney(amount, format)}</span>
      <span className={styles.srOnly}>{formatMoneySpoken(amount, format)}</span>
    </span>
  );
}

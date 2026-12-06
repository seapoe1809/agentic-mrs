/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Money helpers. Currency, symbol, rate and decimals are read from knowledgebase-generated config only
 * (copy guide 4.2). Locale controls grouping; config controls the currency. Never inferred from the device.
 */
export interface MoneyFormat {
  currency: string;
  decimals: number;
  locale?: string;
}

export function formatMoney(amount: number, fmt: MoneyFormat): string {
  const locale = fmt.locale || undefined;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: fmt.currency,
    minimumFractionDigits: fmt.decimals,
    maximumFractionDigits: fmt.decimals,
  }).format(amount);
}

/** Spoken form for screen readers: "10,000.00 Indian rupees" (checkout.md accessibility). */
export function formatMoneySpoken(amount: number, fmt: MoneyFormat): string {
  return new Intl.NumberFormat(fmt.locale || undefined, {
    style: 'currency',
    currency: fmt.currency,
    currencyDisplay: 'name',
    minimumFractionDigits: fmt.decimals,
    maximumFractionDigits: fmt.decimals,
  }).format(amount);
}

export interface BillingSetup {
  currency: string;
  currencySymbol?: string;
  unitRate: number;
  ratesEffectiveFrom?: string;
  units: Record<string, number>;
}

const PREFIX = 'agenticmrs.billing.';

/** Parse the jsonkeyvalues mirror. Returns null when the rate or currency is missing or invalid. */
export function parseBillingKeyValues(kv: Record<string, string> | undefined): BillingSetup | null {
  if (!kv) {
    return null;
  }
  const currency = kv[`${PREFIX}currency`];
  const rate = Number(kv[`${PREFIX}unitRate`]);
  if (!currency || !/^[A-Z]{3}$/.test(currency) || !Number.isFinite(rate) || rate <= 0) {
    return null;
  }
  const units: Record<string, number> = {};
  for (const [key, value] of Object.entries(kv)) {
    if (key.startsWith(`${PREFIX}units.`)) {
      const n = Number(value);
      if (Number.isFinite(n)) {
        units[key.slice(`${PREFIX}units.`.length)] = n;
      }
    }
  }
  return {
    currency,
    currencySymbol: kv[`${PREFIX}currencySymbol`],
    unitRate: rate,
    ratesEffectiveFrom: kv[`${PREFIX}ratesEffectiveFrom`],
    units,
  };
}

/** Compare amounts at the configured precision (avoids float noise). */
export function sameAmount(a: number, b: number, decimals: number): boolean {
  const f = Math.pow(10, decimals);
  return Math.round(a * f) === Math.round(b * f);
}

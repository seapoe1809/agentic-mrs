/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { formatAge, formatClinicalDateTime, formatDisplayDate, formatValueUnit } from './format';
import { formatMoney, parseBillingKeyValues, sameAmount } from './money';
import { patientPath, phonePatientPath, resolveSpaTemplate } from './paths';
import { httpStatus } from './errors';
import { testKeyValues } from '../test-utils/fixtures';

const t = ((_k: string, d: string, o?: Record<string, string>) =>
  d.replace(/\{\{(\w+)\}\}/g, (_m, n) => o?.[n] ?? '')) as never;

describe('format', () => {
  const now = new Date('2026-12-03T12:00:00Z');
  it('formats clinical times as Today / Yesterday / D MMM', () => {
    expect(formatClinicalDateTime('2026-12-03T08:15:00Z', t, now)).toBe('Today 08:15');
    expect(formatClinicalDateTime('2026-12-02T18:05:00Z', t, now)).toBe('Yesterday 18:05');
    expect(formatClinicalDateTime('2026-11-30T09:30:00Z', t, now)).toBe('30 Nov 09:30');
    expect(formatClinicalDateTime('2025-11-30T09:30:00Z', t, now)).toBe('30 Nov 2025 09:30');
    expect(formatClinicalDateTime(undefined, t, now)).toBe('');
  });
  it('formats dates unambiguously and ages per copy guide', () => {
    expect(formatDisplayDate('2026-12-03')).toBe('3 Dec 2026');
    expect(formatAge('1991-02-14', now)).toBe('35 y');
    expect(formatAge('2025-04-03', now)).toBe('20 mo');
    expect(formatAge('2026-11-21', now)).toBe('12 d');
  });
  it('always puts a space between value and unit', () => {
    expect(formatValueUnit(98, '%')).toBe('98 %');
    expect(formatValueUnit('37.2', '°C')).toBe('37.2 °C');
    expect(formatValueUnit('', 'kg')).toBe('');
  });
});

describe('money', () => {
  it('parses knowledgebase key-values', () => {
    const s = parseBillingKeyValues(testKeyValues)!;
    expect(s.currency).toBe('USD');
    expect(s.unitRate).toBe(10);
    expect(s.units).toEqual({ 'TST-BASE': 2, 'TST-MOD': 1 });
  });
  it('returns null when rate or currency is missing, so no price is guessed', () => {
    expect(parseBillingKeyValues({})).toBeNull();
    expect(parseBillingKeyValues(undefined)).toBeNull();
    expect(parseBillingKeyValues({ 'agenticmrs.billing.currency': 'USD' })).toBeNull();
    expect(parseBillingKeyValues({ 'agenticmrs.billing.currency': 'usd', 'agenticmrs.billing.unitRate': '5' })).toBeNull();
  });
  it('formats money from config, never abbreviated', () => {
    expect(formatMoney(125000, { currency: 'USD', decimals: 2, locale: 'en-US' })).toBe('$125,000.00');
    expect(sameAmount(0.1 + 0.2, 0.3, 2)).toBe(true);
  });
});

describe('paths and errors', () => {
  it('fills the patient uuid only', () => {
    expect(patientPath('${openmrsSpaBase}patient/${patientUuid}/chart', 'abc', '/x')).toBe('${openmrsSpaBase}patient/abc/chart/x');
  });
  it('reads http status from fetch errors', () => {
    expect(httpStatus({ response: { status: 403 } })).toBe(403);
    expect(httpStatus(undefined)).toBeUndefined();
  });
});

describe('phonePatientPath (TASK-0036 follow-up)', () => {
  it('resolves under the SPA base with a slash: the framework interpolates ${openmrsSpaBase} without its trailing slash', () => {
    const path = phonePatientPath('p 1', 'orders/new?renew=o1');
    expect(path).toBe('${openmrsSpaBase}/agenticmrs/patient/p%201/orders/new?renew=o1');
    // as @openmrs/esm-navigation interpolateUrl does: trimTrailingSlash(getOpenmrsSpaBase())
    expect(path.replace('${openmrsSpaBase}', '/openmrs/spa/'.replace(/\/$/, ''))).toBe('/openmrs/spa/agenticmrs/patient/p%201/orders/new?renew=o1');
  });
});

describe('resolveSpaTemplate (BUG-0033): exactly one slash after the SPA base', () => {
  it.each(['/openmrs/spa/', '/openmrs/spa', '/openmrs/spa//'])('base %s', (base) => {
    expect(resolveSpaTemplate('${openmrsSpaBase}/home/appointments', base)).toBe('/openmrs/spa/home/appointments');
    expect(resolveSpaTemplate('${openmrsSpaBase}home/appointments', base)).toBe('/openmrs/spa/home/appointments');
    expect(resolveSpaTemplate(phonePatientPath('p1', 'summary'), base)).toBe('/openmrs/spa/agenticmrs/patient/p1/summary');
    expect(resolveSpaTemplate('${openmrsSpaBase}', base)).toBe('/openmrs/spa/');
  });
  it('the framework way (base trimmed, then substituted) also gives one slash for every phone path', () => {
    for (const base of ['/openmrs/spa/', '/openmrs/spa']) {
      const trimmed = base.replace(/\/$/, '');
      expect(phonePatientPath('p1', 'orders/new?renew=o1').split('${openmrsSpaBase}').join(trimmed)).toBe('/openmrs/spa/agenticmrs/patient/p1/orders/new?renew=o1');
    }
  });
});

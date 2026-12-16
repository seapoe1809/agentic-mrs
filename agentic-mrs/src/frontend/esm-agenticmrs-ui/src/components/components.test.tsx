/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { useLayoutType } from '@openmrs/esm-framework';
import OfflineBanner from './offline-banner.component';
import ClinicalValue, { flagLevel } from './clinical-value.component';
import PatientBannerCompact, { displayIdentifier, displayName } from './patient-banner-compact.component';
import MoneyAmount from './money-amount.component';
import MobileSummaryLink from '../patient-summary/mobile-summary-link.extension';
import { PATIENT_UUID, fakePatient } from '../test-utils/fixtures';

describe('shared components', () => {
  it('OfflineBanner: words + icon, with and without cached data', () => {
    const { rerender } = render(<OfflineBanner />);
    expect(screen.getByRole('status')).toHaveTextContent("Offline. You can read what's already on screen. Saving needs a connection.");
    rerender(<OfflineBanner savedAt={new Date('2026-12-03T09:42:00')} />);
    expect(screen.getByRole('status')).toHaveTextContent('Offline · showing data saved at 09:42. It may be out of date.');
  });

  it('flagLevel only maps backend interpretation codes', () => {
    expect(flagLevel('HH', ['HH', 'LL'])).toBe('critical-high');
    expect(flagLevel('LL', ['HH', 'LL'])).toBe('critical-low');
    expect(flagLevel('H', ['HH'])).toBe('high');
    expect(flagLevel(undefined, ['HH'])).toBe('none');
  });

  it('ClinicalValue shows the status word, not colour alone', () => {
    render(<ClinicalValue label="K" value="6.9" unit="mmol/L" level="critical-high" />);
    expect(screen.getByText('6.9 mmol/L')).toBeInTheDocument();
    expect(screen.getByText('Critical high')).toBeInTheDocument();
  });

  it('PatientBannerCompact: name, sex, age, DOB, ID; loading skeleton', () => {
    const { rerender } = render(<PatientBannerCompact patient={fakePatient} />);
    expect(screen.getByText('Asha Example')).toBeInTheDocument();
    expect(screen.getByText(/F · \d+ y · 14 Feb 1991 · TEST-000123/)).toBeInTheDocument();
    rerender(<PatientBannerCompact isLoading />);
    expect(screen.getByRole('banner')).toHaveAttribute('aria-busy', 'true');
  });

  it('never shows a national ID in full and never prints "Unknown" for a missing family name', () => {
    expect(displayIdentifier({ value: '0000 0000 1234', type: { text: 'Aadhaar' } })).toBe('XXXX XXXX 1234');
    expect(displayName({ name: [{ given: ['Ravi'] }] })).toBe('Ravi');
  });

  it('MoneyAmount gives screen readers the currency in words', () => {
    render(<MoneyAmount amount={1250} format={{ currency: 'USD', decimals: 2, locale: 'en-US' }} />);
    expect(screen.getByText('$1,250.00')).toBeInTheDocument();
    expect(screen.getByText('1,250.00 US dollars')).toBeInTheDocument();
  });

  it('MobileSummaryLink renders only on phones', () => {
    (useLayoutType as jest.Mock).mockReturnValue('small-desktop');
    const { container, rerender } = render(<MobileSummaryLink patientUuid={PATIENT_UUID} />);
    expect(container).toBeEmptyDOMElement();
    (useLayoutType as jest.Mock).mockReturnValue('phone');
    rerender(<MobileSummaryLink patientUuid={PATIENT_UUID} />);
    expect(screen.getByRole('button', { name: 'Open mobile summary' })).toBeInTheDocument();
  });
});

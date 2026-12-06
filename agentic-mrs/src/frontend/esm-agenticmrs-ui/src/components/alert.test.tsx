/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Alert, AlertBadge, ALERT_LEVELS, type AlertLevel } from './alert.component';
import { alertLevelForFlag } from './clinical-value.component';

const WORDS: Record<AlertLevel, string> = {
  critical: 'Critical',
  warning: 'Warning',
  info: 'Info',
  success: 'OK',
  neutral: 'Note',
};

describe('Alert (the one alert design)', () => {
  it('has exactly five levels', () => {
    expect(ALERT_LEVELS).toEqual(['critical', 'warning', 'info', 'success', 'neutral']);
  });

  it.each(ALERT_LEVELS)('renders the %s block with its fixed word, an icon and the title', (level) => {
    const { container } = render(<Alert level={level} title={`Title ${level}`} />);
    const el = container.querySelector(`[data-level="${level}"]`);
    expect(el).not.toBeNull();
    expect(screen.getByText(WORDS[level])).toBeInTheDocument();
    expect(screen.getByText(`Title ${level}`)).toBeInTheDocument();
    expect(el?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    // no live region unless the caller asks for one
    expect(el).not.toHaveAttribute('role');
  });

  it.each(ALERT_LEVELS)('renders the %s badge with an icon and the given word', (level) => {
    const { container } = render(<AlertBadge level={level}>Word {level}</AlertBadge>);
    const el = container.querySelector(`[data-level="${level}"]`);
    expect(el).toHaveTextContent(`Word ${level}`);
    expect(el?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  });

  it('never offers dismiss on a critical alert', () => {
    render(<Alert level="critical" title="Allergies" onDismiss={() => undefined} />);
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
  });

  it('dismisses non-critical alerts with a labelled 44 px button', async () => {
    const onDismiss = jest.fn();
    render(<Alert level="info" title="Offline" onDismiss={onDismiss} />);
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('passes the live role through when asked', () => {
    render(<Alert level="warning" role="alert" title="Vitals didn't load. Try again." />);
    expect(screen.getByRole('alert')).toHaveTextContent("Warning");
  });

  it('maps backend flags to alert levels without computing anything', () => {
    expect(alertLevelForFlag('critical-high')).toBe('critical');
    expect(alertLevelForFlag('critical-low')).toBe('critical');
    expect(alertLevelForFlag('high')).toBe('warning');
    expect(alertLevelForFlag('low')).toBe('warning');
    expect(alertLevelForFlag('abnormal')).toBe('warning');
    expect(alertLevelForFlag('normal')).toBeNull();
    expect(alertLevelForFlag('none')).toBeNull();
  });
});

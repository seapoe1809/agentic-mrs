/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0097: the six-item bottom bars showed icons only at the default text size ("Assistant" / bold "Summary" did not
// fit 54 px slots). BUG-0098: at 200 % text the summary's identity card clipped the name and printed it over the
// sex · age · DOB · ID line (fixed px line heights and a 2-line clamp). jsdom has no layout: these tests check the
// rendered structure, the fit rule and the stylesheet rules that make it work. Pixel checks (label widths vs slots at
// 360/390, name/meta boxes at 200 %, strip still not moving at 100 %) are for ui-tester. Synthetic data only.
import fs from 'fs';
import path from 'path';
import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { useConfig, useSession } from '@openmrs/esm-framework';
import AppShell from './shell/app-shell.component';
import PatientHeader from './screens/patient-header.component';
import { uiStore } from './assistant/assistant-store';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, fakePatient, testConfig } from './test-utils/fixtures';

/** Stylesheet source without `//` comments (the rules only). */
const scss = (rel: string) =>
  fs
    .readFileSync(path.join(__dirname, rel), 'utf8')
    .split('\n')
    .map((line) => line.replace(/\s*\/\/.*$/, ''))
    .join('\n');
/** The declarations of the first rule whose selector line matches. */
const rule = (source: string, selector: RegExp) => {
  const m = source.match(new RegExp(`${selector.source}\\s*\\{([^}]*)\\}`));
  if (!m) {
    throw new Error(`rule ${selector} not found`);
  }
  return m[1];
};

beforeEach(() => {
  uiStore.reset();
  (useSession as jest.Mock).mockReturnValue({
    authenticated: true,
    user: { display: 'admin', person: { display: 'Nurse Sample' } },
    sessionLocation: { uuid: 'l1', display: 'OPD Block A' },
  });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
});

describe('BUG-0097: bottom bars keep short, always-visible labels', () => {
  const labelsOf = (nav: HTMLElement) =>
    Array.from(nav.querySelectorAll<HTMLElement>('[data-seg-label]')).map((l) => l.textContent ?? '');

  it('six-item bars: single-word labels of at most 8 letters; the compact layout is on', () => {
    const app = renderInApp(<AppShell title="Today">x</AppShell>, '/today');
    const main = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(labelsOf(main)).toEqual(['Today', 'Patients', 'Queue', 'Ask', 'Tasks', 'More']);
    expect(main).toHaveClass('tabbarCompact');
    app.unmount();

    renderInApp(<AppShell title="Summary">x</AppShell>, `/patient/${PATIENT_UUID}/summary`);
    const patient = screen.getByRole('navigation', { name: 'Patient navigation' });
    const words = labelsOf(patient);
    expect(words).toEqual(['Summary', 'Vitals', 'Results', 'Ask', 'Orders', 'Notes']);
    for (const w of words) {
      expect(w).toMatch(/^\S{1,8}$/);
    }
    expect(patient).toHaveClass('tabbarCompact');
  });

  it('the Assistant item: visible "Ask", accessible name starts with it (label in name), still opens the assistant', async () => {
    renderInApp(<AppShell title="Summary">x</AppShell>, `/patient/${PATIENT_UUID}/summary`);
    const nav = screen.getByRole('navigation', { name: 'Patient navigation' });
    const ask = within(nav).getByRole('button', { name: 'Ask the assistant' });
    expect(ask).toHaveTextContent('Ask');
    expect(ask).toHaveAttribute('aria-haspopup', 'dialog');
    ask.click();
    expect(await screen.findByRole('dialog', { name: 'Assistant' })).toBeInTheDocument();
  });

  it('default text: labels that fit their slot keep the labels (no icons-only); 200 % text still falls back to icons', () => {
    // 360 px after the fix: 56 px slots, widest label bold-free "Summary" ~53 px at 11 px
    let labelW = 53;
    const sw = jest.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-seg-label') ? labelW : 0;
    });
    const cw = jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => 56);
    const view = renderInApp(<AppShell title="Summary">x</AppShell>, `/patient/${PATIENT_UUID}/summary`);
    expect(screen.getByRole('navigation', { name: 'Patient navigation' })).not.toHaveAttribute('data-fit');
    view.unmount();

    labelW = 106; // the same word at 200 %
    renderInApp(<AppShell title="Summary">x</AppShell>, `/patient/${PATIENT_UUID}/summary`);
    const nav = screen.getByRole('navigation', { name: 'Patient navigation' });
    expect(nav).toHaveAttribute('data-fit', 'icons');
    // the words stay the accessible names
    expect(within(nav).getByRole('link', { name: 'Summary' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('button', { name: 'Ask the assistant' })).toBeInTheDocument();
    sw.mockRestore();
    cw.mockRestore();
  });

  it('stylesheet: on phones (<= 430 px) six-item bars get 8 px insets, 4 px track padding, 11 px labels at one weight', () => {
    const css = scss('shell/shell.scss');
    const phone = css.slice(css.indexOf('@media (max-width: 430px)'));
    expect(rule(phone, /\.tabbarCompact/)).toMatch(/left:\s*8px;[\s\S]*right:\s*8px;/);
    expect(rule(phone, /\n {2}\.segCompact/)).toMatch(/padding-left:\s*4px;[\s\S]*padding-right:\s*4px;/);
    const label = rule(phone, /\.segCompact \.segBtn\[aria-current='page'\]/);
    expect(label).toMatch(/font-size:\s*11px;/);
    expect(label).toMatch(/font-weight:\s*600;/);
    expect(label).toMatch(/letter-spacing:\s*0;/);
  });
});

describe('BUG-0098: the identity card name is never clipped and never overlaps the meta line', () => {
  const longName = {
    ...fakePatient,
    name: [{ given: ['Test', 'Scenario-CritK', 'Venkata', 'Lakshmi'], family: 'Subramanyam-Chakravarthy', use: 'official' }],
  };

  it('full name and identifiers render in full, as separate rows of the same text column, name first', () => {
    render(<PatientHeader patientUuid={PATIENT_UUID} patient={longName as never} variant="full" onAvatar={() => undefined} />);
    const name = screen.getByRole('heading', { level: 2 });
    expect(name.textContent).toBe('Test Scenario-CritK Venkata Lakshmi Subramanyam-Chakravarthy');
    expect(name).toHaveClass('fullName');
    expect(name).not.toHaveAttribute('style');
    const meta = name.nextElementSibling as HTMLElement;
    expect(meta.tagName).toBe('P');
    expect(meta).toHaveTextContent('TEST-000123');
    expect(name.parentElement).toHaveClass('fullText');
  });

  it('stylesheet: no line clamp or max-height on the name; line heights and the 2-line reservation grow with the text', () => {
    const css = scss('components/patient-banner-compact.scss');
    const fullName = rule(css, /\n\.fullName/);
    expect(fullName).not.toMatch(/line-clamp|max-height|overflow:\s*hidden/);
    // the line-height variables and the reservation: px floor (BUG-0087's 100 % geometry) + em (scales at 200 %)
    expect(css).toMatch(/\$full-name-line:\s*max\(23px,\s*1\.21em\)/);
    expect(css).toMatch(/\$full-meta-line:\s*max\(18px,\s*1\.38em\)/);
    const text = rule(css, /\n\.fullText/);
    expect(text).toMatch(/font-size:\s*13px;/);
    expect(text).toMatch(/min-height:\s*max\(64px,\s*4\.92em\)/);
    const nested = css.slice(css.indexOf('\n.fullText {'), css.indexOf('.fullBadges'));
    expect(nested).not.toMatch(/max-height/);
    expect(nested).not.toMatch(/line-height:\s*\d+px/);
    // em factors are rounded down so the px side wins at 100 % (no new 1-2 px residual from fractions)
    expect(1.21 * 19).toBeLessThanOrEqual(23);
    expect(1.38 * 13).toBeLessThanOrEqual(18);
    expect(4.92 * 13).toBeLessThanOrEqual(64);
    // and at 200 % the em side covers 2 name lines + the meta line
    expect(4.92 * 26).toBeGreaterThanOrEqual(2 * 1.21 * 38 + 1.38 * 26 - 1);
  });

  it('safety strip and alert kickers ("ALLERGY ALERT") have text-relative line heights', () => {
    expect(rule(scss('patient-summary/safety-strip.scss'), /\n\.rowWord/)).toMatch(/line-height:\s*max\(18px,\s*1\.5em\)/);
    expect(rule(scss('components/alert.scss'), /\n\.word/)).toMatch(/line-height:\s*max\(22px,\s*1\.83em\)/);
  });
});

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0088 (200 % text: the Segmented control grows wider than the screen) and BUG-0089 (200 % text: "Change" breaks
// mid-word next to a picked allergen). jsdom does no layout: the stylesheet rules and the DOM structure they rely on are
// guarded here; widths are measured live by ui-tester. Synthetic data only.
import fs from 'fs';
import path from 'path';
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SEG_NEED_MAX, SEG_NEED_MIN, Segmented, segNeedEm } from './kit/collections.component';
import AllergySheet from './patient-summary/allergy-sheet.component';
import { tracked } from './test-utils/fixtures';

const read = (rel: string) => fs.readFileSync(path.join(__dirname, rel), 'utf8');
/** Body of a top-level rule `sel { … }` (up to its closing brace at column 0). */
const block = (scss: string, sel: string) => {
  const m = scss.match(new RegExp(`(?:^|\\n)\\${sel} \\{([\\s\\S]*?)\\n\\}`));
  if (!m) {
    throw new Error(`no ${sel} block`);
  }
  return m[1];
};

const SEX = [
  { key: 'F', label: 'Female' },
  { key: 'M', label: 'Male' },
  { key: 'O', label: 'Other' },
  { key: 'U', label: 'Unknown' },
] as const;

function SexPicker({ onChange = () => undefined }: { onChange?: (k: string) => void }) {
  const [v, setV] = React.useState<string>('F');
  return (
    <Segmented<string>
      label="Sex"
      value={v}
      onChange={(k) => {
        setV(k);
        onChange(k);
      }}
      options={[...SEX]}
    />
  );
}

describe('BUG-0088: Segmented wraps instead of growing past its card', () => {
  it('stylesheet: a size container on its own text size; flex rows that wrap; options never shrink below a word', () => {
    const kit = read('kit/kit.scss');
    const box = block(kit, '.segBox');
    expect(box).toMatch(/container:\s*amrs-seg \/ inline-size/);
    expect(box).toMatch(/font-size:\s*var\(--fs-sm\)/); // em in the container rules = one option character
    expect(box).toMatch(/min-width:\s*0/);

    const seg = block(kit, '.segmented');
    expect(seg).toMatch(/display:\s*flex/);
    expect(seg).toMatch(/flex-wrap:\s*wrap/);
    expect(seg).toMatch(/max-width:\s*100%/);
    expect(seg).not.toMatch(/grid-auto-columns:\s*1fr/); // the BUG-0088 cause: a 1fr track's minimum is min-content

    const opt = block(kit, '.segOption');
    expect(opt).toMatch(/flex:\s*1 1 0/); // equal segments when they fit
    expect(opt).toMatch(/max-width:\s*100%/); // caps the word minimum at the row
    expect(opt).not.toMatch(/min-width:\s*0/); // min-width stays auto = the longest word: no "Unk / nown"
    expect(opt).toMatch(/overflow-wrap:\s*break-word/);
    expect(opt).toMatch(/min-height:\s*40px/); // + the 4 px track padding (::after inset -4px) = 48 px target
    expect(opt).toMatch(/&::after \{\s*content: '';\s*position: absolute;\s*inset: -4px 0;/);
    expect(seg).toMatch(/gap:\s*8px 4px/); // rows 8 px apart: two rows' 48 px hit areas never overlap
  });

  it('stylesheet: one container rule per need value, 2 options per row below it', () => {
    const kit = read('kit/kit.scss');
    expect(kit).toMatch(
      new RegExp(
        `@for \\$need from ${SEG_NEED_MIN} through ${SEG_NEED_MAX} \\{\\s*@container amrs-seg \\(max-width: #\\{\\$need\\}em\\) \\{\\s*\\.segmented\\[data-need='#\\{\\$need\\}'\\] > \\.segOption \\{\\s*flex-basis: 40%;`,
      ),
    );
    // the opt-in `wrap` variant no longer lets a pill shrink below its word either
    expect(block(kit, '.segWrap')).not.toMatch(/min-width:\s*0/);
  });

  it('segNeedEm: equal segments as wide as the longest word; one row at 100 % on a phone card, not at 200 %', () => {
    const need = segNeedEm(SEX.map((o) => o.label));
    expect(need).toBe(21);
    // register card on a 360 px phone: ~296 px of 13 px option text = 22.8em at 100 %, 11.4em at "double"
    expect(296 / 13).toBeGreaterThan(need);
    expect(296 / 26).toBeLessThan(need);
    expect(segNeedEm(['Clinician note', 'Quick note', 'Hand-over'])).toBeLessThanOrEqual(296 / 13);
    expect(segNeedEm(['A'])).toBe(SEG_NEED_MIN);
    expect(segNeedEm(['Supercalifragilisticexpialidocious'.repeat(3), 'B', 'C'])).toBe(SEG_NEED_MAX);
  });

  it('DOM: container > radiogroup (with data-need) > radios; one tab stop on the chosen option', () => {
    render(<SexPicker />);
    const group = screen.getByRole('radiogroup', { name: 'Sex' });
    expect(group).toHaveClass('segmented');
    expect(group.parentElement).toHaveClass('segBox');
    expect(group).toHaveAttribute('data-need', '21');
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((r) => r.textContent)).toEqual(['Female', 'Male', 'Other', 'Unknown']);
    radios.forEach((r) => expect(r).toHaveClass('segOption'));
    expect(radios.map((r) => r.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1']);
  });

  it('keys (WAI-ARIA radio group): arrows move and choose, wrapping round; Home / End; Tab leaves the group', async () => {
    const onChange = jest.fn();
    render(
      <>
        <SexPicker onChange={onChange} />
        <button type="button">After</button>
      </>,
    );
    await userEvent.tab();
    expect(screen.getByRole('radio', { name: 'Female' })).toHaveFocus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Male' })).toHaveFocus();
    expect(screen.getByRole('radio', { name: 'Male' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Male' })).toHaveAttribute('tabindex', '0');
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('radio', { name: 'Other' })).toHaveFocus();
    await userEvent.keyboard('{End}');
    expect(screen.getByRole('radio', { name: 'Unknown' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.keyboard('{ArrowRight}'); // wraps to the first
    expect(screen.getByRole('radio', { name: 'Female' })).toHaveFocus();
    await userEvent.keyboard('{ArrowLeft}'); // and back to the last
    expect(screen.getByRole('radio', { name: 'Unknown' })).toHaveFocus();
    await userEvent.keyboard('{Home}{ArrowUp}');
    expect(screen.getByRole('radio', { name: 'Unknown' })).toHaveAttribute('aria-checked', 'true');
    expect(onChange.mock.calls.map((c) => c[0])).toEqual(['M', 'O', 'U', 'F', 'U', 'F', 'U']);
    await userEvent.tab();
    expect(screen.getByRole('button', { name: 'After' })).toHaveFocus();
  });

  it('no option chosen yet: the first option is the tab stop', () => {
    render(<Segmented<string> label="Priority" value="" onChange={() => undefined} options={[{ key: 'a', label: 'Routine' }, { key: 'b', label: 'STAT' }]} />);
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('tabindex'))).toEqual(['0', '-1']);
  });
});

describe('BUG-0089: "Change" next to a picked name keeps its word whole', () => {
  it.each([
    ['patient-summary/summary-edit.scss'], // allergy, diagnoses, immunization sheets
    ['chart/chart.scss'], // order form: test, medicine, order set
  ])('%s .picked: the name breaks anywhere, the button stays nowrap and the row wraps', (file) => {
    const picked = block(read(file), '.picked');
    expect(picked).toMatch(/flex-wrap:\s*wrap/);
    // anywhere only on the name, never on the row (it was inherited by the button: "Chan / ge")
    const rowOwn = picked.replace(/\n {2}> [^{]+\{[\s\S]*?\n {2}\}/g, '');
    expect(rowOwn).not.toMatch(/overflow-wrap/);
    expect(picked).toMatch(/> :first-child \{\s*flex: 1 1 12em;\s*min-width: 0;\s*overflow-wrap: anywhere;/);
    expect(picked).toMatch(/> button \{\s*flex: none;[\s\S]*?white-space: nowrap;\s*overflow-wrap: normal;/);
  });

  it('kit buttons never inherit overflow-wrap: anywhere (only .btnWrap opts in)', () => {
    const kit = read('kit/kit.scss');
    expect(block(kit, '.btn')).toMatch(/overflow-wrap:\s*break-word/);
    expect(block(kit, '.btnWrap')).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it('allergy sheet DOM: .picked > [name span, "Change" button], so the rules above hit the right elements', async () => {
    render(
      <AllergySheet
        open
        onClose={jest.fn()}
        online
        existing={[]}
        allergens={tracked({ data: [{ uuid: 'a1', display: 'Test-penicillins', type: 'DRUG' as const }] })}
        reactions={tracked({ data: [{ uuid: 'r1', display: 'Rash' }] })}
        onSave={jest.fn(() => Promise.resolve())}
      />,
    );
    await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('dialog'));
    const dialog = screen.getByRole('dialog', { name: 'Add allergy' });
    await userEvent.type(within(dialog).getByLabelText('Search allergens'), 'peni');
    await userEvent.click(within(dialog).getByRole('radio', { name: /Test-penicillins/ }));
    const change = within(dialog).getByRole('button', { name: 'Change' });
    const row = change.parentElement!;
    expect(row).toHaveClass('picked');
    expect(row.firstElementChild?.tagName).toBe('SPAN');
    expect(row.firstElementChild).toHaveTextContent('Test-penicillins');
    expect(row.lastElementChild).toBe(change);
    // the severity Segmented in the same sheet still works by tap
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Severe' }));
    expect(within(dialog).getByRole('radio', { name: 'Severe' })).toHaveAttribute('aria-checked', 'true');
  });
});

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * VERIFY23 follow-ups (2026-12-18e). Layout only (no read, no rule, nothing written). Synthetic data only.
 *  - BUG-0200: in a held sheet the body is the scroll container (a focusable named region) and the footer is docked as
 *    the last flex child, so a body taller than the held height scrolls instead of pushing the footer off the sheet.
 *  - BUG-0161 (rest): each Finish visit row reserves its widest answer ("Not yet" + action) while "Checking…", so a
 *    row that wraps at 360 px / 200 % text has that height from the first frame.
 */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { openmrsFetch } from '@openmrs/esm-framework';
import { Sheet, SheetSkeleton } from './kit/overlays.component';
import { EndVisitSheet } from './components/visit-sheets.component';
import { renderInApp } from './test-utils/render';

const fetchMock = openmrsFetch as jest.Mock;

/** The body of one top-level rule in kit.scss (brace-matched), e.g. `.sheetHeld`. */
function scssBlock(selector: string): string {
  const src = fs.readFileSync(path.join(__dirname, 'kit', 'kit.scss'), 'utf8');
  const start = src.indexOf(`\n${selector} {`);
  expect(start).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    if (src[i] === '}' && --depth === 0) {
      return src.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed ${selector}`);
}

describe('BUG-0200: a held sheet scrolls its body, the footer stays docked', () => {
  // a closing placeholder hands its hold to a sheet opening in the same task; let that hand-off lapse between cases
  afterEach(async () => {
    cleanup();
    await new Promise((r) => setTimeout(r, 0));
  });

  it('kit.scss: the held sheet does not scroll itself; its body may shrink and scrolls; the footer never shrinks', () => {
    const held = scssBlock('.sheetHeld');
    expect(held).toMatch(/overflow:\s*hidden;/);
    const body = held.slice(held.indexOf('> .stack'));
    expect(body).toMatch(/flex:\s*1 1 auto;/);
    expect(body).toMatch(/min-height:\s*0;/);
    expect(body).toMatch(/overflow-y:\s*auto;/);
    expect(held).not.toMatch(/flex:\s*1 0 auto/);
    expect(scssBlock('.sheetHeldFoot')).toMatch(/flex:\s*0 0 auto;/);
  });

  it('held Sheet: the body is a focusable region named by the title (BUG-0052) and the footer is its last child, after the body', () => {
    render(
      <Sheet open onClose={jest.fn()} title="Add to queue" ready={false} footer={<button type="button">Start visit and add</button>}>
        <p>rows</p>
      </Sheet>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Add to queue' });
    expect(dialog).toHaveAttribute('data-held', 'true');
    expect(dialog).toHaveClass('sheetHeld');
    const body = within(dialog).getByRole('region', { name: 'Add to queue' });
    expect(body).toHaveClass('stack', 'sheetBody');
    expect(body).toHaveAttribute('tabindex', '0');
    expect(body).toHaveAttribute('data-scroll-body', 'true');
    const foot = dialog.querySelector('[data-sheet-foot]') as HTMLElement;
    expect(foot).toHaveClass('grid2', 'sheetHeldFoot');
    expect(foot.style.marginTop).toBe('');
    expect(dialog.lastElementChild).toBe(foot);
    expect(foot.previousElementSibling).toBe(body);
  });

  it('a held placeholder (SheetSkeleton hold) has the same scrolling body and docked footer', () => {
    render(<SheetSkeleton onClose={jest.fn()} title="Add to queue" label="Loading the queues" hold footer={['Cancel', 'Start visit and add']} />);
    const dialog = screen.getByRole('dialog', { name: 'Add to queue' });
    expect(within(dialog).getByRole('region', { name: 'Add to queue' })).toHaveClass('sheetBody');
    expect(dialog.lastElementChild).toHaveClass('sheetHeldFoot');
  });

  it('a natural-height sheet is unchanged: plain body (no region), footer with its 16px gap; the sheet itself scrolls', () => {
    render(
      <Sheet open onClose={jest.fn()} title="Edit allergy" footer={<button type="button">Save</button>}>
        <p>rows</p>
      </Sheet>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Edit allergy' });
    expect(dialog).not.toHaveAttribute('data-held');
    expect(within(dialog).queryByRole('region')).not.toBeInTheDocument();
    const foot = dialog.querySelector('[data-sheet-foot]') as HTMLElement;
    expect(foot).not.toHaveClass('sheetHeldFoot');
    expect(foot.style.marginTop).toBe('16px');
  });

  it('a full sheet keeps its own scrolling body and dock', () => {
    render(
      <Sheet open full onClose={jest.fn()} title="Assistant" footer={<button type="button">Send</button>}>
        <p>chat</p>
      </Sheet>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Assistant' });
    expect(dialog).not.toHaveAttribute('data-held');
    expect(within(dialog).getByRole('region', { name: 'Assistant' })).toHaveClass('sheetBody');
    expect(dialog.querySelector('.sheetDock')).toBeInTheDocument();
  });
});

describe('BUG-0161 (rest): Finish visit rows have their final width while "Checking…"', () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockReturnValue(new Promise(() => undefined));
  });

  it('every row reserves "Not yet" + its action in the same cell as "Checking…"; the reserve is hidden from people and AT', () => {
    renderInApp(
      <Routes>
        <Route
          path="/patient/:patientUuid/summary"
          element={<EndVisitSheet open onClose={jest.fn()} visit={{ uuid: 'v1', type: 'OPD', started: '2026-12-18T08:00:00Z' } as never} patientName="Asha Example" online onEnd={jest.fn()} />}
        />
      </Routes>,
      '/patient/fx-0001/summary',
    );
    const sheet = screen.getByRole('dialog', { name: 'Finish visit' });
    expect(sheet).toHaveAttribute('data-held', 'true');
    for (const id of ['note', 'diagnoses', 'followup', 'prescription']) {
      const status = within(sheet).getByTestId(`finish-${id}-status`);
      const reserve = within(sheet).getByTestId(`finish-${id}-reserve`);
      expect(status).toContainElement(reserve);
      expect(status.style.display).toBe('inline-grid');
      expect(reserve).toHaveAttribute('aria-hidden', 'true');
      expect(reserve.style.visibility).toBe('hidden');
      expect(reserve.style.gridArea).toBe('1 / 1');
      expect(reserve).toHaveTextContent('Not yet');
      const shown = reserve.nextElementSibling as HTMLElement;
      expect(shown.style.gridArea).toBe('1 / 1');
      expect(shown.style.visibility).toBe('visible');
      expect(shown).toHaveTextContent('Checking…');
    }
    // the note row's action is in the reserve (same width as the answered row), but it is not a button anyone can reach
    const noteReserve = within(sheet).getByTestId('finish-note-reserve');
    expect(noteReserve).toHaveTextContent('Write note');
    expect(within(noteReserve).getByText('Write note').closest('button')).toHaveAttribute('tabindex', '-1');
    expect(within(sheet).queryByRole('button', { name: /Write note/ })).not.toBeInTheDocument();
  });
});

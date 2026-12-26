/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Avatar, Button, Tile, initials, toneFor } from './primitives.component';
import { ColumnBars, ProgressBar, Sparkline, sparkPath } from './charts.component';
import { breakAtSlash, ChipFilter, Field, ListRow, Segmented, SkeletonList, SwitchRow } from './collections.component';
import { Sheet, ToastHost, showToast } from './overlays.component';

describe('kit primitives', () => {
  it('Button is a real 44 px pill button that never submits by accident', () => {
    render(<Button variant="primary">Save</Button>);
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'button');
  });

  it('initials and avatar tone are stable and ignore Synthea digits', () => {
    expect(initials('Alda400 Medhurst46')).toBe('AM');
    expect(initials('Ravi')).toBe('R');
    expect(toneFor('abc')).toBe(toneFor('abc'));
    render(<Avatar name="Asha Example" />);
    expect(screen.getByText('AE')).toHaveAttribute('aria-hidden', 'true');
  });

  it('Tile: label, big number + unit, aside; critical ring is paired with the caller badge', () => {
    render(<Tile label="SpO₂" value={82} unit="%" critical aside={<span>Critical low</span>} ariaLabel="SpO₂, 82 %, Critical low" />);
    expect(screen.getByRole('group', { name: 'SpO₂, 82 %, Critical low' })).toHaveClass('tileCritical');
    expect(screen.getByText('Critical low')).toBeInTheDocument();
  });

  it('charts are decorative or labelled, never colour-only', () => {
    expect(sparkPath([1])).toBe('');
    expect(sparkPath([0, 10])).toBe('M0.0 26.0 L100.0 4.0');
    const { container } = render(
      <>
        <Sparkline values={[1, 2, 3]} />
        <ProgressBar value={2} />
        <ColumnBars values={[1, 3]} labels={['M', 'T']} label="Visits per day: Mon 1, Tue 3" />
      </>,
    );
    expect(screen.getByTestId('sparkline')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('img', { name: 'Visits per day: Mon 1, Tue 3' })).toBeInTheDocument();
    expect((container.querySelector('.bar > i') as HTMLElement).style.getPropertyValue('--v')).toBe('1.000'); // clamped
  });
});

describe('kit collections', () => {
  it('ChipFilter is single-select with aria-pressed', async () => {
    function Host() {
      const [v, setV] = useState<'all' | 'w'>('all');
      return <ChipFilter<'all' | 'w'> label="Filter" value={v} onChange={setV} options={[{ key: 'all', label: 'All', count: 3 }, { key: 'w', label: 'Waiting', count: 1 }]} />;
    }
    render(<Host />);
    const waiting = screen.getByRole('button', { name: 'Waiting 1' });
    expect(waiting).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(waiting);
    expect(waiting).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'All 3' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('ListRow: BUG-0038 a slash in the title is a break point (<wbr>), text unchanged', () => {
    const { container } = render(
      <ul>
        <ListRow title="Oxycodone/Acetaminophen 5mg+325mg" />
      </ul>,
    );
    const b = container.querySelector('b')!;
    expect(b.textContent).toBe('Oxycodone/Acetaminophen 5mg+325mg');
    expect(b.innerHTML).toBe('Oxycodone/<wbr>Acetaminophen 5mg+325mg');
    expect(screen.getByText('Oxycodone/Acetaminophen 5mg+325mg')).toBe(b);
    expect(breakAtSlash('Metformin 500 mg')).toBe('Metformin 500 mg');
  });

  it('ListRow: whole row is one button with the spoken label', async () => {
    const onClick = jest.fn();
    render(
      <ul>
        <ListRow title="Asha Example" subtitle="F · 35 y" end="08:05" endSub="Waiting" onClick={onClick} ariaLabel="Asha Example, F · 35 y, Waiting" />
      </ul>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Asha Example, F · 35 y, Waiting' }));
    expect(onClick).toHaveBeenCalled();
  });

  it('Field: 16 px input with label, unit, and error wired to aria', () => {
    render(<Field label="Temperature" unit="°C" error="Enter a number." defaultValue="x" />);
    const input = screen.getByLabelText('Temperature');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Enter a number.');
    expect(screen.getByText('°C')).toHaveAttribute('aria-hidden', 'true');
  });

  it('Segmented and SwitchRow expose radio / switch semantics', async () => {
    const onChange = jest.fn();
    render(
      <>
        <Segmented label="Theme" value="system" onChange={onChange} options={[{ key: 'system', label: 'System' }, { key: 'dark', label: 'Dark' }]} />
        <SwitchRow label="Dark mode" checked={false} onChange={onChange} />
      </>,
    );
    expect(screen.getByRole('radio', { name: 'System' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(onChange).toHaveBeenCalledWith('dark');
    await userEvent.click(screen.getByRole('switch', { name: 'Dark mode' }));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('SkeletonList announces loading', () => {
    render(<SkeletonList rows={2} label="Loading patients" />);
    expect(screen.getByRole('status', { name: 'Loading patients' })).toHaveAttribute('aria-busy', 'true');
  });
});

describe('kit overlays', () => {
  it('BUG-0475 Escape after the focus fell back to the page (a button that went off): closes the top sheet only', () => {
    const under = jest.fn();
    const Two = () => {
      const [on, setOn] = useState(true);
      return (
        <>
          <Sheet open onClose={under} title="Under">
            <button type="button">u</button>
          </Sheet>
          <Sheet open={on} onClose={() => setOn(false)} title="Top">
            <button type="button">t</button>
          </Sheet>
        </>
      );
    };
    render(<Two />);
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Top' })).toBeNull();
    expect(under).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(under).toHaveBeenCalledTimes(1);
  });

  it('Sheet: modal dialog, Escape and close button close it, page behind is inert', async () => {
    const onClose = jest.fn();
    render(
      <div data-amrs-shell-root="">
        <Sheet open onClose={onClose} title="Discard these vitals?">
          <p>Body</p>
        </Sheet>
      </div>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Discard these vitals?' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(document.querySelector('[data-amrs-shell-root]')).toHaveAttribute('inert');
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Sheet: focus moves in on open, but never pulls focus back from a field the user already reached (BUG-0043)', () => {
    jest.useFakeTimers();
    try {
      const { unmount } = render(
        <Sheet open onClose={jest.fn()} title="Results">
          <input aria-label="Value" />
        </Sheet>,
      );
      act(() => {
        jest.advanceTimersByTime(50);
      });
      expect(screen.getByRole('dialog', { name: 'Results' })).toHaveFocus();
      unmount();
      render(
        <Sheet open onClose={jest.fn()} title="Results">
          <input aria-label="Value" />
        </Sheet>,
      );
      const field = screen.getByLabelText('Value');
      act(() => field.focus()); // before the open timer fires
      act(() => {
        jest.advanceTimersByTime(50);
      });
      expect(field).toHaveFocus();
    } finally {
      jest.useRealTimers();
    }
  });

  it('toasts: polite live region, icon + text, auto-dismiss', () => {
    jest.useFakeTimers();
    render(<ToastHost />);
    act(() => showToast('Vitals saved.'));
    expect(screen.getByRole('status')).toHaveTextContent('Vitals saved.');
    act(() => {
      jest.advanceTimersByTime(4000);
    });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    jest.useRealTimers();
  });
});

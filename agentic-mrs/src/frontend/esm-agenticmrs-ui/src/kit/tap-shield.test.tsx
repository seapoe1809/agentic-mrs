/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useDiscardGuard } from '../components/discard-guard.component';
import { Drawer, Sheet } from './overlays.component';
import { HOLD_MAX_MS, TAP_SHIELD_MS } from './tap-shield';

// BUG-0461. jsdom has no hit testing: here only that the layer is there, for how long, and what it leaves alone. That
// taps really don't get through is shown in a browser (harness/board/BUG-0461.md).

const layer = () => screen.queryByTestId('tap-shield');
const wait = (ms: number) => act(() => void jest.advanceTimersByTime(ms));
const pointer = (type: string, id: number) => window.dispatchEvent(Object.assign(new Event(type), { pointerId: id }));

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  pointer('pointercancel', 1);
  wait(TAP_SHIELD_MS + HOLD_MAX_MS + 100);
  jest.useRealTimers();
});

function Host({ open }: { open: boolean }) {
  return (
    <Sheet open={open} onClose={jest.fn()} title="Add reference">
      <button type="button">Save</button>
    </Sheet>
  );
}

describe('BUG-0461 the layer that takes the second tap', () => {
  it('there with the opening and with the closing, gone after the double-tap time', () => {
    const { rerender } = render(<Host open={false} />);
    expect(layer()).toBeNull();
    rerender(<Host open />);
    expect(layer()).toBeInTheDocument();
    wait(TAP_SHIELD_MS);
    expect(layer()).toBeNull();
    rerender(<Host open={false} />);
    expect(layer()).toBeInTheDocument();
    wait(400);
    expect(layer()).toBeInTheDocument();
    wait(TAP_SHIELD_MS - 400);
    expect(layer()).toBeNull();
  });

  it('the sheet is unmounted without being closed (screen gone, error): there, and gone by itself', () => {
    const { unmount } = render(<Host open />);
    wait(TAP_SHIELD_MS);
    unmount();
    expect(layer()).toBeInTheDocument();
    wait(TAP_SHIELD_MS);
    expect(layer()).toBeNull();
  });

  it('the drawer has it too', () => {
    const { unmount } = render(
      <Drawer open onClose={jest.fn()} label="Menu">
        x
      </Drawer>,
    );
    wait(TAP_SHIELD_MS);
    unmount();
    expect(layer()).toBeInTheDocument();
  });

  it('a prompt over a sheet: again for the prompt, and once for both when both close; never two layers', () => {
    const onClose = jest.fn();
    const Guarded = () => {
      const g = useDiscardGuard(true, onClose);
      return (
        <>
          <Sheet open onClose={g.requestClose} title="Add reference">
            x
          </Sheet>
          {g.prompt}
        </>
      );
    };
    render(<Guarded />);
    wait(TAP_SHIELD_MS);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getAllByTestId('tap-shield')).toHaveLength(1);
    wait(TAP_SHIELD_MS);
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTestId('tap-shield')).toHaveLength(1);
  });

  it('a finger still down waits for its lift, and never longer than the limit', () => {
    const { rerender } = render(<Host open />);
    wait(TAP_SHIELD_MS);
    pointer('pointerdown', 1);
    rerender(<Host open={false} />);
    wait(TAP_SHIELD_MS + 200);
    expect(layer()).toBeInTheDocument();
    pointer('pointerup', 1);
    wait(100);
    expect(layer()).toBeNull();
    // the lift is never reported
    pointer('pointerdown', 1);
    rerender(<Host open />);
    wait(TAP_SHIELD_MS + HOLD_MAX_MS + 30);
    expect(layer()).toBeNull();
  });

  it('keyboard and assistive technology: hidden from them, focus goes back to the opener, a key-made click works at once', () => {
    const onBehind = jest.fn();
    const App = ({ open }: { open: boolean }) => (
      <>
        <button type="button" onClick={onBehind}>
          Behind
        </button>
        <Host open={open} />
      </>
    );
    const { rerender } = render(<App open={false} />);
    const behind = screen.getByRole('button', { name: 'Behind' });
    behind.focus();
    rerender(<App open />);
    wait(50);
    rerender(<App open={false} />);
    expect(layer()).toHaveAttribute('aria-hidden', 'true');
    expect(layer()).not.toHaveAttribute('tabindex');
    expect(behind).toHaveFocus();
    behind.click(); // what Enter, Space and a screen reader's "activate" do
    expect(onBehind).toHaveBeenCalledTimes(1);
  });

  it('the clock of the phone is set back: not blocked for longer', () => {
    render(<Host open />);
    jest.setSystemTime(Date.now() - 3600_000);
    wait(TAP_SHIELD_MS);
    expect(layer()).toBeNull();
  });

  it('the page was busy past the time: the layer still takes the tap that waited, then goes', () => {
    render(<Host open />);
    const t0 = performance.now();
    let busy = 700; // the timer runs, but this much later than asked
    const clock = jest.spyOn(performance, 'now').mockImplementation(() => t0 + busy);
    try {
      wait(TAP_SHIELD_MS);
      expect(layer()).toBeInTheDocument();
      busy = 800;
      wait(100);
      expect(layer()).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });
});

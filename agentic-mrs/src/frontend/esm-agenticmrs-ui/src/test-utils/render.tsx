/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

function LocationProbe() {
  const { pathname, search, hash } = useLocation();
  return <output data-testid="location">{`${pathname}${search}${hash}`}</output>;
}

/** Render a screen inside the app router (basename-free paths, as in root.component.tsx). */
export function renderInApp(ui: React.ReactElement, route = '/today') {
  return render(
    <MemoryRouter initialEntries={[route]}>
      {ui}
      <LocationProbe />
    </MemoryRouter>,
  );
}

/**
 * BUG-0087: the summary's action dock shows a skeleton until the visit / queue / allergy facts answer, and ignores taps
 * for DOCK_SETTLE_MS after its buttons change. Returns the named dock button once a real user could tap it.
 */
export async function findDockButton(name: string | RegExp): Promise<HTMLElement> {
  const dock = await screen.findByRole('group', { name: 'Visit actions' });
  await within(dock).findByRole('button', { name });
  await waitFor(() => expect(screen.getByTestId('action-dock')).not.toHaveAttribute('data-settling'), { timeout: 2000 });
  return within(screen.getByRole('group', { name: 'Visit actions' })).getByRole('button', { name });
}

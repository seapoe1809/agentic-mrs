/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { resetListScope, setListScope, useListScope } from './scope';
import ScopeChips from '../components/scope-chips.component';

afterEach(() => act(() => resetListScope()));

describe('list scope (W-05)', () => {
  it('defaults to the session location from config; "All" clears the filter; reset on sign-out', () => {
    const { result } = renderHook(() => useListScope(true, 'loc-1'));
    expect(result.current).toMatchObject({ scope: 'location', location: 'loc-1', canScope: true });
    act(() => setListScope('all'));
    expect(result.current).toMatchObject({ scope: 'all', location: undefined });
    act(() => resetListScope());
    expect(result.current.scope).toBe('location');
  });

  it('config can default to all; no session location = clinic-wide and no chips', () => {
    expect(renderHook(() => useListScope(false, 'loc-1')).result.current.scope).toBe('all');
    expect(renderHook(() => useListScope(true, undefined)).result.current).toMatchObject({ scope: 'all', canScope: false });
    const { container } = render(<ScopeChips scope="all" onChange={jest.fn()} canScope={false} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('chips: pressed state + one tap switches', async () => {
    const onChange = jest.fn();
    render(<ScopeChips scope="location" onChange={onChange} canScope locationName="Outpatient Clinic" />);
    expect(screen.getByRole('button', { name: 'This location (Outpatient Clinic)' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'All locations' }));
    expect(onChange).toHaveBeenCalledWith('all');
  });
});

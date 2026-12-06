/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { FlowsheetTilesView } from './flowsheet-tiles.component';

describe('Summary Vitals+ tiles (TASK-0024)', () => {
  it('value + unit, I/O window label, band as a word (colour is never the only signal)', () => {
    render(
      <FlowsheetTilesView
        unitLabels={{}}
        tiles={[
          { key: 'glucose', label: 'Point-of-care glucose', value: '112', unit: 'mg/dL' },
          { key: 'io', label: 'Intake & output', value: '+400', unit: 'mL', windowHours: 24 },
          {
            key: 'gcs',
            label: 'Glasgow Coma Scale',
            value: '7',
            band: { min: 3, max: 8, label: 'Severe', level: 'critical' },
          },
        ]}
      />,
    );
    expect(screen.getByText('I/O 24 h')).toBeInTheDocument();
    expect(screen.getByText('+400')).toBeInTheDocument();
    expect(screen.getByText('Severe')).toBeInTheDocument();
    expect(screen.getByLabelText(/Glasgow Coma Scale, 7, Severe/)).toBeInTheDocument();
  });

  it('nothing to show: renders nothing', () => {
    const { container } = render(<FlowsheetTilesView unitLabels={{}} tiles={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

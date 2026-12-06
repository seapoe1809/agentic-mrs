/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { Alert } from './components/alert.component';
import { SaveErrorAlert, toSaveError } from './patient-summary/edit-common';
import { serverMessage } from './utils/errors';
import { plainFormErrorText, usePlainFormErrors, usePlainFormErrorsInPage } from './chart/form-errors';

describe('BUG-0015: error alerts are not called "Critical"; no "[null]" detail', () => {
  it('serverMessage treats null-ish server text as no message', () => {
    for (const message of [null, '[null]', 'null', ' [ null ] ', '[]', '']) {
      expect(serverMessage({ responseBody: { error: { message } } })).toBeUndefined();
    }
    expect(serverMessage({ responseBody: { error: { message: 'Problem is in use' } } })).toBe('Problem is in use');
  });

  it('SaveErrorAlert says "Not saved", and shows no "The server said:" line without a message', () => {
    const err = toSaveError({ response: { status: 500 }, responseBody: { error: { message: '[null]' } } });
    render(<SaveErrorAlert error={err} forbidden="No access" failed="Not saved. Try again." />);
    expect(screen.getByText('Not saved')).toBeInTheDocument();
    expect(screen.queryByText(/Critical/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/server said/i)).not.toBeInTheDocument();
  });

  it('a critical alert with role="alert" says "Error"; other critical alerts keep "Critical"', () => {
    const { rerender } = render(<Alert level="critical" role="alert" title="Not sent" />);
    expect(screen.getByText('Error')).toBeInTheDocument();
    rerender(<Alert level="critical" title="Critical results" />);
    expect(screen.getByText('Critical')).toBeInTheDocument();
  });
});

describe('BUG-0016: server range refusal keys become plain words', () => {
  function Probe() {
    const words = usePlainFormErrors();
    usePlainFormErrorsInPage(true);
    return <span data-testid="probe">{plainFormErrorText('Error saving encounter: error.value.outOfRange.high', words)}</span>;
  }

  it('maps the key in text and in toasts painted later by the engine (no limits in our code)', async () => {
    render(<Probe />);
    expect(screen.getByTestId('probe')).toHaveTextContent('Error saving encounter: Not saved: a number is higher than this field allows.');
    const toast = document.createElement('div');
    toast.textContent = 'error.value.outOfRange.low';
    document.body.appendChild(toast);
    await waitFor(() => expect(toast).toHaveTextContent('a number is lower than this field allows'));
    expect(toast.textContent).not.toContain('error.value');
    toast.remove();
  });
});

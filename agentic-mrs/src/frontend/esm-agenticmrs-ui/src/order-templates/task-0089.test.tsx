/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0089 H9: closing the template form asks first, only when something was entered or changed. O5 (handoff from lane A):
// the large-count dose notice (draft rule, not clinically approved) on the template form. Synthetic data only.
import React from 'react';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ok } from '../design-gallery/fixtures';
import type { OrderEntryConfig } from '../resources/orders.resource';
import { type TemplateApi, parseOrderTemplates } from '../resources/order-templates.resource';
import { renderInApp } from '../test-utils/render';
import { TemplateFormSheet } from './template-form-sheet.component';

const OTHER = 'c-other';
const cfg = { doseUnits: [], routes: [], frequencies: [], durationUnits: [], dispensingUnits: [], careSettingUuid: 'cs', drugOrderTypeUuid: 'ot' } as unknown as OrderEntryConfig;
const [template] = parseOrderTemplates(
  {
    results: [
      {
        uuid: 'tpl-1',
        name: 'Physio',
        description: 'Physiotherapy review · Routine',
        retired: false,
        concept: { uuid: OTHER, display: 'Other order' },
        drug: null,
        template: JSON.stringify({ type: 'agenticmrs/order/template/test/v1', agenticmrs: { v: 1, kind: 'other', urgency: 'ROUTINE', text: 'Physiotherapy review', replaces: null } }),
      },
    ],
  },
  OTHER,
);
const TAB = '1513'.padEnd(36, 'A'); // CIEL tablet: the knowledgebase rule lists forms by code
const DAILY = 'f-od';
const drugCfg = {
  ...cfg,
  doseUnits: [{ uuid: TAB, display: 'Tablet' }, { uuid: 'u-mg', display: 'Milligram' }],
  frequencies: [{ uuid: DAILY, display: 'Once daily' }],
} as unknown as OrderEntryConfig;
const [medicine] = parseOrderTemplates(
  {
    results: [
      {
        uuid: 'tpl-2',
        name: 'Test tablet',
        description: 'Test',
        retired: false,
        concept: { uuid: 'c-test', display: 'Test medicine' },
        drug: { uuid: 'dr-test', display: 'Test medicine 500mg', strength: '500mg', dosageForm: { uuid: TAB, display: 'Tablet' } },
        template: JSON.stringify({
          type: 'https://schema.openmrs.org/order/template/drug/simple/v1',
          dosingType: 'org.openmrs.SimpleDosingInstructions',
          dosingInstructions: { dose: [{ value: 1, default: true }], units: [{ value: 'Tablet', valueCoded: TAB, default: true }], frequency: [{ value: 'Once daily', valueCoded: DAILY, default: true }] },
          agenticmrs: { v: 1, kind: 'drug' },
        }),
      },
    ],
  },
  OTHER,
);
const ASK = 'Discard what you entered?';

function open(over: Partial<React.ComponentProps<typeof TemplateFormSheet>> = {}, api: Partial<TemplateApi> = {}) {
  const onClose = jest.fn();
  renderInApp(
    <TemplateFormSheet
      active={[template]}
      orderConfig={ok(cfg)}
      labTests={ok([])}
      useDrugs={() => ok([])}
      otherConceptUuid={OTHER}
      api={{ create: jest.fn(async () => ({ uuid: 'new-1' })), retire: jest.fn(async () => undefined), rename: jest.fn(async () => undefined), names: jest.fn(async () => []), ...api } as unknown as TemplateApi}
      online
      onClose={onClose}
      onSaved={jest.fn()}
      {...over}
    />,
    '/settings/order-templates',
  );
  return onClose;
}
const form = () => screen.getAllByRole('dialog')[0];
const ways: Array<[string, () => unknown]> = [
  ['Cancel', () => userEvent.click(within(form()).getByRole('button', { name: 'Cancel' }))],
  ['X', () => userEvent.click(within(form()).getByRole('button', { name: 'Close' }))],
  ['a tap outside', () => userEvent.click(screen.getAllByTestId('sheet-scrim')[0])],
  ['Escape', () => fireEvent.keyDown(form(), { key: 'Escape' })],
  ['phone Back', () => window.history.back()],
];

describe('H9 template form: discard question', () => {
  it.each(ways)('%s with something typed asks; Keep editing keeps it; Discard closes', async (_n, close) => {
    // two real history entries, so Back has somewhere to go
    window.history.pushState({ idx: 0 }, '', '/settings');
    window.history.pushState({ idx: 1 }, '', '/settings/here');
    const onClose = open();
    await userEvent.click(screen.getByRole('button', { name: 'Other' }));
    await userEvent.type(screen.getByLabelText('Order words'), 'Dressing change');
    await close();
    await userEvent.click(within(await screen.findByRole('dialog', { name: ASK })).getByRole('button', { name: 'Keep editing' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Order words')).toHaveValue('Dressing change');
    await close();
    await userEvent.click(within(await screen.findByRole('dialog', { name: ASK })).getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('nothing entered (also with only the kind chosen, or typed and cleared again): closes at once', async () => {
    const onClose = open();
    await userEvent.click(within(form()).getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Other' }));
    await userEvent.type(screen.getByLabelText('Order words'), 'x');
    await userEvent.clear(screen.getByLabelText('Order words'));
    await userEvent.click(within(form()).getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog', { name: ASK })).not.toBeInTheDocument();
  });

  it('Edit: unchanged closes at once; a changed name asks', async () => {
    const onClose = open({ editing: template });
    await userEvent.click(within(form()).getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.type(screen.getByLabelText('Template name'), ' 2');
    await userEvent.click(within(form()).getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('dialog', { name: ASK })).toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Save closes without a question; when only the old version is left to retire, Close does not ask either', async () => {
    const done = open({ editing: template });
    await userEvent.type(screen.getByLabelText('Order words'), ' today');
    await userEvent.click(screen.getByRole('button', { name: 'Save template' }));
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog', { name: ASK })).not.toBeInTheDocument();
    cleanup();
    const onClose = open({ editing: template }, { retire: jest.fn().mockRejectedValue(new Error('net')) });
    await userEvent.type(screen.getByLabelText('Order words'), ' today');
    await userEvent.click(screen.getByRole('button', { name: 'Save template' }));
    await screen.findByText(/The new version is saved, but the old one is still active/);
    await userEvent.click(screen.getByTestId('sheet-scrim'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('while saving nothing asks and the sheet can be left (BUG-0475); a refused save keeps the entries', async () => {
    let fail: (e: Error) => void = () => undefined;
    const onClose = open({}, { create: jest.fn(() => new Promise((_r, rej) => (fail = rej))) as never });
    await userEvent.click(screen.getByRole('button', { name: 'Other' }));
    await userEvent.type(screen.getByLabelText('Order words'), 'Dressing change');
    await userEvent.click(screen.getByRole('button', { name: 'Save template' }));
    await userEvent.click(screen.getByTestId('sheet-scrim'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: ASK })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled());
    fail(new Error('net'));
    expect(await screen.findByText("The template wasn't saved. Check your connection and try again.")).toBeInTheDocument();
    expect(screen.getByLabelText('Order words')).toHaveValue('Dressing change');
  });
});

describe('O5 template form: a large count per dose', () => {
  it('says the arithmetic, offers no change, never blocks Save; 10 tablets says nothing', async () => {
    const create = jest.fn(async (_body: unknown) => ({ uuid: 'new-1' }));
    open({ editing: medicine, orderConfig: ok(drugCfg) }, { create: create as never });
    const dose = screen.getByLabelText('Dose');
    await userEvent.clear(dose);
    await userEvent.type(dose, '10');
    expect(screen.queryByText(/tablets per dose/)).not.toBeInTheDocument();
    await userEvent.clear(dose);
    await userEvent.type(dose, '1000');
    expect(screen.getByText('1000 tablets per dose is 500,000 mg.')).toBeInTheDocument();
    expect(screen.getByText('Check the dose.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Change to/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save template' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(create.mock.calls[0][0])).toContain('1000');
  });
});

describe('BUG-0431 another kind with something entered', () => {
  const words = () => screen.getByLabelText('Order words');
  const chip = (name: string) => within(form()).getByRole('button', { name });

  it('asks; Keep editing keeps kind and entries; Discard starts the other kind empty', async () => {
    const onClose = open();
    await userEvent.click(chip('Other'));
    await userEvent.type(words(), 'Physio review');
    await userEvent.type(screen.getByLabelText('Template name'), ' mine');
    await userEvent.click(chip('Test'));
    await userEvent.click(within(await screen.findByRole('dialog', { name: ASK })).getByRole('button', { name: 'Keep editing' }));
    expect(words()).toHaveValue('Physio review');
    await userEvent.click(chip('Test'));
    await userEvent.click(within(await screen.findByRole('dialog', { name: ASK })).getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Search tests')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.click(chip('Other')); // nothing entered in Test: no question
    expect(screen.queryByRole('dialog', { name: ASK })).not.toBeInTheDocument();
    expect(words()).toHaveValue('');
    await userEvent.type(words(), 'Dressing');
    expect(screen.getByLabelText('Template name')).toHaveValue('Dressing'); // filled in from the content again
  });

  it('nothing entered, or the same kind tapped again: no question', async () => {
    open();
    await userEvent.click(chip('Other'));
    await userEvent.click(chip('Test'));
    await userEvent.type(screen.getByLabelText('Search tests'), 'blood'); // a search alone is nothing to lose, as in H9
    await userEvent.click(chip('Other'));
    expect(screen.queryByRole('dialog', { name: ASK })).not.toBeInTheDocument();
    await userEvent.type(words(), 'Physio');
    await userEvent.click(chip('Other'));
    expect(screen.queryByRole('dialog', { name: ASK })).not.toBeInTheDocument();
    expect(words()).toHaveValue('Physio');
  });

  it('while saving, a kind chip does nothing', async () => {
    open({}, { create: jest.fn(() => new Promise(() => undefined)) as never });
    await userEvent.click(chip('Other'));
    await userEvent.type(words(), 'Dressing change');
    await userEvent.click(screen.getByRole('button', { name: 'Save template' }));
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await userEvent.click(chip('Test'));
    expect(screen.queryByRole('dialog', { name: ASK })).not.toBeInTheDocument();
    expect(words()).toHaveValue('Dressing change');
  });
});

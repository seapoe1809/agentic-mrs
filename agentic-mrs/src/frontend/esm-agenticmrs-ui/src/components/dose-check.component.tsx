/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { formatAmount } from '../utils/amount';
import { Alert } from './alert.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { type DoseNotice, isLargeCount } from '../resources/order-defaults';
import type { CodedOption } from '../resources/orders.resource';

export interface DoseFix {
  dose: number;
  unit: CodedOption;
}

/** "500,000", "0.0625": one separator style whatever the phone's language ("500.000 mg" would read as 500 mg). */
const grouped = (n: number) => formatAmount(n).replace(/^\d+/, (x) => x.replace(/\B(?=(\d{3})+$)/g, ','));

/**
 * TASK-0089: also "1000 tablets per dose is 500,000 mg." (`largeCount`, DRAFT). The number may be right: no corrections.
 *
 * BUG-0397: "500 tablets per dose?" (order form, review, order-template form). The rule is `strengthTypedAsCount`: DRAFT
 * clinical logic, awaiting owner sign-off. A notice with two one-tap corrections; it never blocks, and nothing changes
 * unless one is tapped. Without `onFix` (Order for cosign) it is display only: the same words, no buttons. After a tap the line that says what changed takes the focus (the tapped button is gone).
 */
export function DoseCheckNotice({
  check,
  dose,
  unitUuid,
  hasQuantity,
  onFix,
  disabled,
  drugName,
  next,
}: {
  check: DoseNotice | undefined;
  /** The dose and unit now in the form / on the order (the "changed" line goes when they change again). */
  dose: number | undefined;
  unitUuid: string;
  hasQuantity: boolean;
  /** Absent = display only. */
  onFix?: (fix: DoseFix) => void;
  disabled?: boolean;
  /** Says which medicine when the notice does not sit in that medicine's own card. */
  drugName?: string;
  /** H21: how to correct it on a screen without `onFix`. */
  next?: string;
}) {
  const { t } = useTranslation();
  const [fixed, setFixed] = useState<DoseFix | null>(null);
  const doneRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (fixed) {
      doneRef.current?.focus();
    }
  }, [fixed]);

  if (!check) {
    return fixed && fixed.dose === dose && fixed.unit.uuid === unitUuid ? (
      <p ref={doneRef} tabIndex={-1} role="status" className={kitStyles.small} style={{ margin: 0 }}>
        {t('doseCheckChanged', 'Dose changed to {{dose}} {{unit}}.', { dose: fixed.dose, unit: fixed.unit.display })}
        {hasQuantity ? ` ${t('doseCheckQuantity', 'Check the quantity to dispense too.')}` : ''}
      </p>
    ) : null;
  }
  const form = check.form.display.toLowerCase();
  if (isLargeCount(check)) {
    const { total } = check;
    const o = { count: check.dose, form, total: total ? `${grouped(total.value)} ${total.unit}` : '' };
    const line =
      form === 'tablet'
        ? total
          ? t('doseCountTabletsTotal', '{{count}} tablets per dose is {{total}}.', { defaultValue_one: '{{count}} tablet per dose is {{total}}.', ...o })
          : t('doseCountTablets', '{{count}} tablets per dose.', { defaultValue_one: '{{count}} tablet per dose.', ...o })
        : form === 'capsule'
          ? total
            ? t('doseCountCapsulesTotal', '{{count}} capsules per dose is {{total}}.', { defaultValue_one: '{{count}} capsule per dose is {{total}}.', ...o })
            : t('doseCountCapsules', '{{count}} capsules per dose.', { defaultValue_one: '{{count}} capsule per dose.', ...o })
          : total
            ? t('doseCountOtherTotal', 'Dose: {{dose}} × {{form}} is {{total}}.', { dose: check.dose, form, total: o.total })
            : t('doseCountOther', 'Dose: {{dose}} × {{form}}.', { dose: check.dose, form });
    return (
      <Alert level="warning" role="status" title={drugName ? `${drugName}: ${line}` : line}>
        {t('doseCountCheck', 'Check the dose.')}
        {next ? ` ${next}` : ''}
      </Alert>
    );
  }
  const title =
    form === 'tablet'
      ? t('doseCheckTablets', '{{count}} tablets per dose?', { defaultValue_one: '{{count}} tablet per dose?', count: check.dose })
      : form === 'capsule'
        ? t('doseCheckCapsules', '{{count}} capsules per dose?', { defaultValue_one: '{{count}} capsule per dose?', count: check.dose })
        : t('doseCheckOther', 'Dose: {{dose}} {{form}}?', { dose: check.dose, form });
  const button = (fix: DoseFix) => (
    <Button
      variant="secondary"
      disabled={disabled}
      onClick={() => {
        setFixed(fix);
        onFix?.(fix);
      }}
    >
      {t('doseCheckFix', 'Change to {{dose}} {{unit}}', { dose: fix.dose, unit: fix.unit.display })}
    </Button>
  );
  return (
    <Alert
      level="warning"
      role="status"
      title={drugName ? `${drugName}: ${title}` : title}
      actions={
        onFix ? (
          <>
            {button({ dose: 1, unit: check.form })}
            {check.strengthUnit ? button({ dose: check.dose, unit: check.strengthUnit }) : null}
          </>
        ) : undefined
      }
    >
      {t('doseCheckBody', 'This medicine is {{strength}} per {{form}}. Check the dose and unit.', { strength: check.strength, form })}
      {next ? ` ${next}` : ''}
    </Alert>
  );
}

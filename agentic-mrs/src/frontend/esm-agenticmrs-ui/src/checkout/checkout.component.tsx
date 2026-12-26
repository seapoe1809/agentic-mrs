/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useMemo } from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import { navigate as o3Navigate, useConfig } from '@openmrs/esm-framework';
import { usePatient } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import BottomActionBar from '../components/bottom-action-bar.component';
import MoneyAmount from '../components/money-amount.component';
import OfflineBanner from '../components/offline-banner.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { EmptyLine, Section, SectionError, SectionSkeleton } from '../components/section.component';
import { Button, Card, GlowCard, kitStyles } from '../kit/primitives.component';
import { List, ListRow, Skeleton } from '../kit/collections.component';
import { useOnline } from '../hooks/useOnline';
import { exitFormTo } from '../hooks/useLeaveGuard';
import AppShell from '../shell/app-shell.component';
import { buildCheckoutModel, useBillableServices, usePatientBill, usePaymentModes } from '../resources/checkout.resource';
import { formatDisplayDate } from '../utils/format';
import { type MoneyFormat, formatMoney, parseBillingKeyValues } from '../utils/money';
import { patientPath } from '../utils/paths';
import PatientHeader from '../screens/patient-header.component';
import screenStyles from '../screens/screens.scss';
import { useShowButton } from '../shell/buttons';

/** "OP-NEW" -> "OP": the first word of the code, never half a dash. */
const badgeOf = (code: string) => (code.split(/[^\p{L}\p{N}]+/u).find(Boolean) ?? '').slice(0, 3).toUpperCase();

/**
 * Checkout (TASK-0011 screen 6, docs/design/screens/checkout.md). READ-ONLY: shows the bill with units ×
 * rate maths from the knowledgebase config, then hands off to @openmrs/esm-billing-app to take payment.
 * This screen never creates a bill, line item, payment or claim.
 */
export default function Checkout({ patientUuid }: { patientUuid: string }) {
  const showButton = useShowButton();
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const online = useOnline();
  const navigate = useNavigate();
  const { patient, isLoading: patientLoading } = usePatient(patientUuid);
  const bill = usePatientBill(patientUuid);
  const services = useBillableServices();
  const modes = usePaymentModes();

  const setup = useMemo(() => parseBillingKeyValues(config.billing?.keyValues), [config.billing?.keyValues]);
  const decimals = config.billing?.currencyDecimals ?? 2;
  const money: MoneyFormat | null = setup ? { currency: setup.currency, decimals, locale: config.billing?.numberLocale } : null;

  const loading = bill.isLoading || services.isLoading;
  const error = bill.error || services.error;
  const model = useMemo(
    () =>
      setup && bill.data && services.data
        ? buildCheckoutModel(bill.data, services.data, setup, config.billing?.modifierCodes ?? [], decimals)
        : null,
    [setup, bill.data, services.data, config.billing?.modifierCodes, decimals],
  );
  const mismatch = model?.lines.some((l) => l.priceMismatch) ?? false;
  const handoff = () => o3Navigate({ to: patientPath(config.billing.paymentHandoffPath, patientUuid) });
  const summaryPath = `/patient/${patientUuid}/summary`;
  const name = patient ? displayName(patient as BannerPatient) : '';

  let items: React.ReactNode;
  let bare = false;
  if (!setup || !money) {
    items = <Alert level="critical" role="alert" title={t('pricesNotSetUp', "Prices aren't set up. Ask your clinic admin to check the billing setup.")} />;
  } else if (error) {
    items = (
      <SectionError
        blocking
        message={t('billFailed', "The bill didn't load. Try again.")}
        onRetry={() => {
          bill.retry();
          services.retry();
        }}
      />
    );
  } else if (loading || bill.data === undefined) {
    items = <SectionSkeleton lines={4} label={t('loadingBill', 'Loading bill')} />;
  } else if (!model || model.lines.length === 0) {
    items = (
      <EmptyLine
        action={
          showButton('checkout.addItem') ? (
            <Button variant="moss" onClick={handoff} disabled={!online}>
              {t('addItemInBilling', 'Add item in Billing')}
            </Button>
          ) : undefined
        }
      >
        {t('nothingToBill', 'Nothing to bill yet. Items appear when the visit has a work-unit code.')}
      </EmptyLine>
    );
  } else {
    bare = true;
    items = (
      <List>
        {model.lines.map((l) => (
          <ListRow
            key={l.id}
            lead={
              <span className={kitStyles.avatar} aria-hidden="true" style={{ '--tone': l.isModifier ? 'var(--sage)' : 'var(--clay)' } as React.CSSProperties}>
                {l.isModifier ? '+' : badgeOf(l.code || l.name)}
              </span>
            }
            title={
              <>
                {l.code && !l.name.startsWith(l.code) ? `${l.code} · ` : ''}
                {l.name}
              </>
            }
            subtitle={
              l.units !== undefined
                ? t('unitMath', '{{count}} units × {{rate}} = {{amount}}', { defaultValue_one: '{{count}} unit × {{rate}} = {{amount}}',
                    count: l.units,
                    rate: formatMoney(setup.unitRate, money),
                    amount: formatMoney(l.amount, money),
                  })
                : undefined
            }
            end={<MoneyAmount amount={l.amount} format={money} />}
            extra={
              l.isModifier || l.priceMismatch ? (
                <>
                  {l.isModifier ? <AlertBadge level="neutral">{t('modifier', 'Modifier')}</AlertBadge> : null}
                  {l.priceMismatch ? (
                    <Alert
                      level="critical"
                      title={t('priceMismatch', "The price for {{code}} doesn't match the current rate. Ask your clinic admin before you take payment.", {
                        code: l.code || l.name,
                      })}
                    />
                  ) : null}
                </>
              ) : undefined
            }
          />
        ))}
      </List>
    );
  }

  const payNote = !online
    ? t('offlinePayments', 'Offline. You can view the bill. Payments need a connection.')
    : mismatch
      ? t('fixPricesFirst', 'Fix the price mismatch before you take payment.')
      : undefined;

  return (
    <AppShell
      title={name || t('checkout', 'Checkout')}
      crumb={t('checkout', 'Checkout')}
      back={{ label: t('backToSummary', 'Back to summary'), to: summaryPath }}
      offlineBanner={<OfflineBanner savedAt={bill.savedAt} />}
      actionBar={
        <BottomActionBar note={payNote} noteLevel={online && mismatch ? 'critical' : 'info'}>
          {model?.fullyPaid ? (
            <Button variant="primary" onClick={() => exitFormTo(navigate, summaryPath)}>
              {t('done', 'Done')}
            </Button>
          ) : (
            <>
              <Button variant="secondary" onClick={() => exitFormTo(navigate, summaryPath)}>
                {t('backToSummary', 'Back to summary')}
              </Button>
              {showButton('checkout.takePayment') ? (
                <Button variant="primary" onClick={handoff} disabled={!online || mismatch || !setup}>
                  {t('takePaymentInBilling', 'Take payment in Billing')}
                </Button>
              ) : null}
            </>
          )}
        </BottomActionBar>
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient as BannerPatient | undefined} isLoading={patientLoading} />

      {model && money && model.lines.length ? (
        <GlowCard
          label={t('balanceDue', 'Balance due')}
          value={<MoneyAmount amount={model.balance} format={money} />}
          meta={t('totalPaid', 'Total {{total}} · Paid {{paid}}', { total: formatMoney(model.total, money), paid: formatMoney(model.paid, money) })}
          badge={model.totalUnits !== undefined ? t('nUnits', '{{count}} units', { defaultValue_one: '{{count}} unit', count: model.totalUnits }) : undefined}
          data-testid="balance-hero"
        />
      ) : setup && !error && (loading || bill.data === undefined) ? (
        <Card aria-busy="true">
          <Skeleton width="40%" height={12} />
          <div style={{ height: 12 }} />
          <Skeleton width="60%" height={40} />
        </Card>
      ) : null}

      {model?.fullyPaid ? <Alert level="success" role="status" title={t('billFullyPaid', 'This bill is fully paid.')} /> : null}

      {bill.page && !bill.page.complete ? (
        <Alert
          level="warning"
          role="status"
          title={t('billsPartial', "Not all of this patient's bills loaded ({{n}} read).", { n: bill.page.fetched })}
          actions={
            <Button variant="moss" onClick={bill.retry}>
              {t('tryAgain', 'Try again')}
            </Button>
          }
        >
          {t('billsPartialBody', 'The bill shown may not be the newest one. Check in Billing before you take payment.')}
        </Alert>
      ) : null}

      <Section id="amrs-bill" title={t('billItems', 'Bill items')} count={model?.lines.length || undefined} bare={bare}>
        {items}
      </Section>

      {model && money && setup && model.lines.length ? (
        <Section id="amrs-totals" title={t('totals', 'Totals')}>
          <dl className={screenStyles.totals}>
            {model.totalUnits !== undefined ? (
              <div>
                <dt>{t('totalUnits', 'Total units')}</dt>
                <dd>{model.totalUnits}</dd>
              </div>
            ) : null}
            <div>
              <dt>{t('unitRate', 'Unit rate')}</dt>
              <dd>
                {setup.ratesEffectiveFrom
                  ? t('ratePerUnitFrom', '{{rate}} per unit (from {{date}})', { rate: formatMoney(setup.unitRate, money), date: formatDisplayDate(setup.ratesEffectiveFrom) })
                  : t('ratePerUnit', '{{rate}} per unit', { rate: formatMoney(setup.unitRate, money) })}
              </dd>
            </div>
            <div>
              <dt>{t('total', 'Total')}</dt>
              <dd>
                <MoneyAmount amount={model.total} format={money} />
              </dd>
            </div>
            <div>
              <dt>{t('paid', 'Paid')}</dt>
              <dd>
                <MoneyAmount amount={model.paid} format={money} />
              </dd>
            </div>
          </dl>
        </Section>
      ) : null}

      <Section id="amrs-modes" title={t('paymentModes', 'Payment modes')} meta={t('takenInBilling', 'Taken in Billing')}>
        {modes.error ? (
          <SectionError message={t('modesFailed', "Payment modes didn't load. Try again.")} onRetry={modes.retry} error={modes.error} />
        ) : modes.isLoading || !modes.data ? (
          <SectionSkeleton lines={2} label={t('loadingModes', 'Loading payment modes')} />
        ) : modes.data.length === 0 ? (
          <EmptyLine always>{t('noModes', 'No payment modes are set up. Ask your clinic admin.')}</EmptyLine>
        ) : (
          <>
            <ul className={`${screenStyles.modeChips} ${screenStyles.plainList}`}>
              {modes.data.map((m) => (
                <li key={m.uuid}>{m.name}</li>
              ))}
            </ul>
            <p className={kitStyles.small}>{t('paymentTakenInBilling', 'Payment is taken in Billing.')}</p>
          </>
        )}
      </Section>
    </AppShell>
  );
}

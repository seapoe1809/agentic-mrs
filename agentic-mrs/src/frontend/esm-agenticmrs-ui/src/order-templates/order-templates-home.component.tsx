/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useMemo, useState } from 'react';
import { useConfig } from '@openmrs/esm-framework';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert } from '../components/alert.component';
import { EmptyLine, Section, SectionError } from '../components/section.component';
import { Button } from '../kit/primitives.component';
import { Field, List, ListRow, SkeletonList } from '../kit/collections.component';
import AppShell from '../shell/app-shell.component';
import { ChevronIcon, PlusIcon } from '../shell/icons.component';
import { useOnline } from '../hooks/useOnline';
import type { TrackedResult } from '../resources/use-tracked-swr';
import {
  type DrugItem,
  type LabTest,
  type OrderEntryConfig,
  useDrugSearch,
  useOrderEntryConfig,
  useVisibleLabOrderables,
} from '../resources/orders.resource';
import { KB_ORDER_DEFAULTS, type OrderDefaults } from '../resources/order-defaults';
import {
  type OrderTemplate,
  type TemplateApi,
  type TemplateKind,
  canManageOrderTemplates,
  useRevalidateOrderTemplates,
  templateApi,
  useOrderTemplates,
} from '../resources/order-templates.resource';
import { TemplateFormSheet } from './template-form-sheet.component';
import { RetireTemplateSheet, TemplateDetailSheet, TemplateHistorySheet } from './template-sheets.component';

// TASK-0084 Settings › Order templates (docs/design/screens/order-templates.md). Admin-built standard order templates
// (stock ordertemplates module, ADR 0021). Every write is one human tap on Save / Retire. Templates only prefill the
// order form; they never order anything, are never pre-selected, and every order check still runs.

type Loaded<T> = Pick<TrackedResult<T>, 'data' | 'error' | 'retry'>;

export interface OrderTemplatesViewProps {
  canManage: boolean;
  online: boolean;
  /** Active templates. */
  templates: Loaded<Array<OrderTemplate>>;
  /** Every version (includeAll), read only while History is open. */
  useHistory: (enabled: boolean) => Loaded<Array<OrderTemplate>>;
  orderConfig: Loaded<OrderEntryConfig>;
  labTests: Loaded<Array<LabTest>>;
  useDrugs: (query: string) => Loaded<Array<DrugItem>>;
  otherConceptUuid?: string;
  orderDefaults?: OrderDefaults;
  api: TemplateApi;
  /** After a save / retire: lists and order-form picks load again. */
  onSaved: () => void;
}

type Open =
  | { mode: 'detail' | 'retire' | 'history' | 'edit'; template: OrderTemplate }
  | { mode: 'new' }
  | null;

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
const GROUPS: Array<TemplateKind> = ['drug', 'lab', 'other'];

export function OrderTemplatesView(props: OrderTemplatesViewProps) {
  const { canManage, online, templates, useHistory, orderConfig, labTests, useDrugs, otherConceptUuid, orderDefaults, api, onSaved } = props;
  const { t } = useTranslation();
  const [open, setOpen] = useState<Open>(null);
  const [q, setQ] = useState('');
  const history = useHistory(open?.mode === 'history');
  const list = templates.data ?? [];
  const shown = useMemo(() => {
    const needle = norm(q.trim());
    const rows = needle
      ? list.filter((x) => norm(`${x.name} ${x.description} ${x.drug?.display ?? ''} ${x.concept.display ?? ''}`).includes(needle))
      : list;
    return [...rows].sort((a, b) => a.name.localeCompare(b.name));
  }, [list, q]);
  const groupTitle = (k: TemplateKind) =>
    k === 'drug' ? t('otGroupDrug', 'Medicines') : k === 'lab' ? t('otGroupLab', 'Tests') : t('otGroupOther', 'Other');

  const add = canManage ? (
    <Button variant="primary" size="lg" onClick={() => setOpen({ mode: 'new' })} disabled={!online}>
      <PlusIcon />
      {t('otNew', 'New template')}
    </Button>
  ) : undefined;

  let body: React.ReactNode;
  if (!canManage) {
    body = <EmptyLine>{t('otForbidden', 'Only a system administrator can manage order templates.')}</EmptyLine>;
  } else if (templates.error) {
    body = <SectionError message={t('otListFailed', "Order templates didn't load. Try again.")} onRetry={templates.retry} error={templates.error} />;
  } else if (!templates.data) {
    body = <SkeletonList rows={4} label={t('otLoading', 'Loading order templates')} />;
  } else if (!list.length) {
    body = (
      <EmptyLine
        action={
          <Button variant="primary" onClick={() => setOpen({ mode: 'new' })} disabled={!online}>
            {t('otAddFirst', 'Add the first template')}
          </Button>
        }
      >
        {t('otEmpty', 'No order templates yet. Add one: clinicians then fill in that order in one tap, and still check and sign it.')}
      </EmptyLine>
    );
  } else {
    body = (
      <>
        <Field label={t('otSearch', 'Search templates')} type="search" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} />
        {GROUPS.map((k) => {
          const rows = shown.filter((x) => x.kind === k);
          return rows.length ? (
            <Section key={k} id={`ot-${k}`} title={groupTitle(k)} count={rows.length} bare>
              <List label={groupTitle(k)}>
                {rows.map((x) => (
                  <ListRow
                    key={x.uuid}
                    title={x.name}
                    subtitle={x.description || undefined}
                    end={<ChevronIcon />}
                    onClick={() => setOpen({ mode: 'detail', template: x })}
                  />
                ))}
              </List>
            </Section>
          ) : null;
        })}
        {!shown.length ? <EmptyLine>{t('otNoMatch', 'No template matches "{{q}}".', { q: q.trim() })}</EmptyLine> : null}
      </>
    );
  }

  return (
    <AppShell
      title={t('otTitle', 'Order templates')}
      back={{ label: t('settings', 'Settings'), to: -1, fallback: '/settings' }}
      fab={canManage && (list.length || templates.error) ? add : undefined}
    >
      {!online && canManage ? <Alert level="info" role="status" title={t('otOffline', 'Offline. Connect to add or change templates.')} /> : null}
      {body}
      {open?.mode === 'detail' ? (
        <TemplateDetailSheet
          template={open.template}
          canEdit={online && (open.template.kind !== 'drug' || Boolean(orderConfig.data))}
          onClose={() => setOpen(null)}
          onEdit={() => setOpen({ mode: 'edit', template: open.template })}
          onRetire={() => setOpen({ mode: 'retire', template: open.template })}
          onHistory={() => setOpen({ mode: 'history', template: open.template })}
        />
      ) : null}
      {open?.mode === 'new' || open?.mode === 'edit' ? (
        <TemplateFormSheet
          key={open.mode === 'edit' ? open.template.uuid : 'new'}
          editing={open.mode === 'edit' ? open.template : undefined}
          active={list}
          orderConfig={orderConfig}
          labTests={labTests}
          useDrugs={useDrugs}
          otherConceptUuid={otherConceptUuid}
          orderDefaults={orderDefaults}
          api={api}
          online={online}
          onClose={() => setOpen(null)}
          onSaved={onSaved}
        />
      ) : null}
      {open?.mode === 'retire' ? (
        <RetireTemplateSheet
          template={open.template}
          api={api}
          online={online}
          onClose={() => setOpen(null)}
          onDone={() => {
            onSaved();
            setOpen(null);
          }}
        />
      ) : null}
      {open?.mode === 'history' ? <TemplateHistorySheet template={open.template} all={history} onClose={() => setOpen(null)} /> : null}
    </AppShell>
  );
}

export default function OrderTemplatesScreen() {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const online = useOnline();
  const canManage = canManageOrderTemplates(session?.user);
  const otherConceptUuid = config?.orders?.otherConceptUuid;
  const templates = useOrderTemplates({ enabled: canManage, otherConceptUuid });
  const orderConfig = useOrderEntryConfig(canManage);
  const labTests = useVisibleLabOrderables(canManage ? config?.orders?.labOrderablesConceptSetUuid : undefined);
  const revalidateTemplates = useRevalidateOrderTemplates();
  return (
    <OrderTemplatesView
      canManage={canManage}
      online={online}
      templates={templates}
      useHistory={(enabled) => useOrderTemplates({ includeAll: true, enabled: enabled && canManage, otherConceptUuid })}
      orderConfig={orderConfig}
      labTests={labTests}
      useDrugs={useDrugSearch}
      otherConceptUuid={otherConceptUuid}
      orderDefaults={KB_ORDER_DEFAULTS}
      api={templateApi}
      onSaved={() => void revalidateTemplates()}
    />
  );
}

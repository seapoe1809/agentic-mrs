/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { RowWaitBadge } from '../components/row-wait.component';
import { SETTLE_MS, isNotConfirmed } from '../utils/settle';
import { within } from '../utils/within';
import { useEnded } from '../resources/list-currency';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { EmptyLine, Section, SectionError } from '../components/section.component';
import { Button } from '../kit/primitives.component';
import { Field, List, ListRow, SkeletonList } from '../kit/collections.component';
import { showToast } from '../kit/overlays.component';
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
  replacedReason,
  retireTemplate,
  nameLeftOver,
  olderActive,
  putNameBack,
  supersededTemplates,
  useRevalidateOrderTemplates,
  templateApi,
  useOrderTemplates,
} from '../resources/order-templates.resource';
import { type KeptTemplate, TemplateFormSheet, keptTemplate } from './template-form-sheet.component';
import { RetireTemplateSheet, TemplateDetailSheet, TemplateHistorySheet } from './template-sheets.component';

// TASK-0084 Settings › Order templates (docs/design/screens/order-templates.md). Admin-built standard order templates
// (stock ordertemplates module, ADR 0021). Every write is one human tap on Save / Retire. Templates only prefill the
// order form; they never order anything, are never pre-selected, and every order check still runs.

type Loaded<T> = Pick<TrackedResult<T>, 'data' | 'error' | 'retry'>;

export interface OrderTemplatesViewProps {
  canManage: boolean;
  online: boolean;
  /** Active templates. */
  templates: Loaded<Array<OrderTemplate>> & Pick<TrackedResult<unknown>, 'readAt' | 'updating'>;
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
  | { mode: 'detail' | 'retire' | 'history'; template: OrderTemplate }
  | { mode: 'edit'; template: OrderTemplate; draft?: KeptTemplate }
  | { mode: 'new'; draft?: KeptTemplate }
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
  const ended = useEnded(templates.readAt); // BUG-0478
  const superseded = supersededTemplates(list);
  // "Open the form" of a template that was not saved after its sheet was closed: opened with what was entered
  const me = useSession()?.user?.uuid;
  const [params, setParams] = useSearchParams();
  const draftId = params.get('draft');
  useEffect(() => {
    if (!draftId) {
      return;
    }
    const draft = keptTemplate(draftId, me);
    if (draft && canManage) {
      setOpen(draft.editing ? { mode: 'edit', template: draft.editing, draft } : { mode: 'new', draft });
    }
    setParams((p) => (p.delete('draft'), p), { replace: true });
  }, [draftId, me, canManage, setParams]);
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
    body = <EmptyLine always>{t('otForbidden', 'Only a clinic admin can manage order templates.')}</EmptyLine>;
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
        {nameLeftOver(list).map((x) => (
          <NameRepair key={x.uuid} template={x} api={api} paused={!online || Boolean(open) || Boolean(templates.updating)} onSaved={onSaved} />
        ))}
        {superseded.map((x) => (
          <OldVersionAlert key={x.old.uuid} {...x} api={api} online={online} onSaved={onSaved} waiting={Boolean(ended(x.old.uuid))} />
        ))}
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
                    extra={
                      ended(x.uuid) ? (
                        <RowWaitBadge wait={ended(x.uuid)!} />
                      ) : superseded.some((s) => s.old.uuid === x.uuid) ? (
                        <AlertBadge level="warning">{t('otOldVersionWord', 'Old version')}</AlertBadge>
                      ) : undefined
                    }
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
          wait={ended(open.template.uuid)}
          onRetryList={templates.retry}
          canEdit={online && (open.template.kind !== 'drug' || Boolean(orderConfig.data))}
          onClose={() => setOpen(null)}
          onEdit={() => setOpen({ mode: 'edit', template: open.template })}
          onRetire={() => setOpen({ mode: 'retire', template: open.template })}
          onHistory={() => setOpen({ mode: 'history', template: open.template })}
        />
      ) : null}
      {open?.mode === 'new' || open?.mode === 'edit' ? (
        <TemplateFormSheet
          key={open.draft?.id ?? (open.mode === 'edit' ? open.template.uuid : 'new')}
          draft={open.draft}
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
          older={olderActive(list, open.template)}
          api={api}
          online={online}
          onClose={() => setOpen(null)}
          onSaved={onSaved}
        />
      ) : null}
      {open?.mode === 'history' ? <TemplateHistorySheet template={open.template} all={history} onClose={() => setOpen(null)} /> : null}
    </AppShell>
  );
}

/** Longer than an Edit on another phone needs between its two writes: its new version is there by then. */
export const NAME_REPAIR_MS = 4000;

/**
 * BUG-0560: a save that broke off left the current template with an "(old version …)" name, so the order form doubts it.
 * The phone puts the name back by itself when an admin opens this list; only when that does not work it is said here.
 */
function NameRepair({ template, api, paused, onSaved }: { template: OrderTemplate; api: TemplateApi; paused: boolean; onSaved: () => void }) {
  const { t } = useTranslation();
  const [state, setState] = useState<'wait' | 'busy' | 'failed' | 'done'>('wait');
  const [shown, setShown] = useState(false); // from the first try that did not work
  const name = { name: template.name, interpolation: { escapeValue: false } };
  const go = async () => {
    setState('busy');
    try {
      const put = await within(putNameBack(api, template.uuid), SETTLE_MS);
      setState('done');
      onSaved();
      if (put) {
        showToast(t('otNameBack', 'The name of "{{name}}" is put back. An earlier save had broken off.', name), 'info');
      }
    } catch {
      setShown(true);
      setState('failed');
    }
  };
  useEffect(() => {
    if (paused) {
      setState((s) => (s === 'failed' ? 'wait' : s)); // back online: once more by itself
    }
  }, [paused]);
  useEffect(() => {
    if (paused || state !== 'wait') {
      return;
    }
    const timer = setTimeout(() => void go(), NAME_REPAIR_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per opening, when nothing else is going on
  }, [paused, state]);
  if (!shown || state === 'done') {
    return null;
  }
  return (
    <Alert
      level="warning"
      role="status"
      title={t('otNameLeft', 'A save of "{{name}}" broke off. The order form says that it may be an old version.', name)}
      actions={
        <Button variant="secondary" onClick={() => void go()} disabled={paused || state === 'busy'}>
          {state === 'busy' ? t('saving', 'Saving…') : t('otPutNameBack', 'Put the name back')}
        </Button>
      }
    />
  );
}

/** An Edit whose second step (retire the old version) did not finish, whoever made it and whenever: said until it is done. */
function OldVersionAlert({ old, newer, api, online, onSaved, waiting }: { old: OrderTemplate; newer: OrderTemplate; api: TemplateApi; online: boolean; onSaved: () => void; waiting: boolean }) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'unknown' | 'failed' | null>(null);
  const name = { name: old.name, interpolation: { escapeValue: false } };
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await atSpot({ what: t('otSpotOld', 'Old version of "{{name}}"', name), noPatient: true, item: `order-template|${old.uuid}`, record: '/settings/order-templates' }, async (spot) => {
        await retireTemplate(api, old.uuid, replacedReason(newer.uuid));
        onSaved();
        spot.toast(t('otOldRetired', 'Old version retired.'));
      });
    } catch (e) {
      setError(isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      setBusy(false);
    }
  };
  if (waiting) {
    return null;
  }
  return (
    <Alert
      level="warning"
      role="status"
      title={t('otTwoActive', 'Two versions of "{{name}}" are active. The order form offers only the new one.', name)}
      actions={
        <Button variant="secondary" onClick={go} disabled={busy || !online}>
          {busy ? t('retiring', 'Retiring…') : t('otRetireOld', 'Retire the old version')}
        </Button>
      }
    >
      <p style={{ margin: 0 }}>{t('otTwoActiveLines', 'New: {{newer}}. Old: {{old}}.', { newer: newer.description || newer.name, old: old.description || old.name, interpolation: { escapeValue: false } })}</p>
      {error ? (
        <p role="alert" style={{ margin: '4px 0 0' }}>
          {error === 'unknown'
            ? t('otOldUnknown', 'Not confirmed. The server did not answer. Tap again: it checks first.')
            : t('otRetireFailed', "The template wasn't retired. Check your connection and try again.")}
        </p>
      ) : null}
    </Alert>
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

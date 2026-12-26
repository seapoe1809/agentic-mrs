/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge, type AlertLevel } from '../components/alert.component';
import { SectionError } from '../components/section.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { Section, SkeletonList } from '../kit/collections.component';
import { showToast } from '../kit/overlays.component';
import AppShell from '../shell/app-shell.component';
import type { TrackedResult } from '../resources/use-tracked-swr';
import {
  type EngineHealth,
  type EngineId,
  type EngineSettings,
  type EngineSettingsClient,
  ENGINE_IDS,
  SettingsError,
  engineSettingsClient,
  mockEngineSettingsClient,
} from '../assistant/settings-client';
import CredentialingEntry from '../credentialing/settings-entry.component';
import OrderTemplatesEntry from '../order-templates/settings-entry.component';
import styles from './settings.scss';

export interface SettingsViewProps {
  settings: TrackedResult<EngineSettings>;
  /** Saves the engine choice; resolves when the gateway has stored it. */
  onChoose: (engine: EngineId) => Promise<void>;
  onRefresh: () => void;
  /** TASK-0077: Staff administration › Credentialing (SettingsScreen passes CredentialingEntry; it draws nothing without the privilege). */
  credentialing?: React.ReactNode;
  /** TASK-0084: Ordering › Order templates (SettingsScreen passes OrderTemplatesEntry; it draws nothing without the privilege). */
  orderTemplates?: React.ReactNode;
}

function useEngineText() {
  const { t } = useTranslation();
  return {
    label: (e: EngineId) =>
      e === 'medgemma' ? t('engineMedgemma', 'MedGemma — on this computer') : e === 'claude-code' ? t('engineClaude', 'Claude Code — dev only') : t('engineAuto', 'Auto'),
    short: (e: string) => (e === 'medgemma' ? 'MedGemma' : e === 'claude-code' ? 'Claude Code' : e === 'rules' ? t('engineRules', 'simple rules') : e),
    sub: (e: EngineId) =>
      e === 'medgemma'
        ? t('engineMedgemmaSub', 'Messages stay on this computer. Private, a little slower.')
        : e === 'claude-code'
          ? t('engineClaudeSub', 'Cloud model through the developer’s login. Test data only, never real patients.')
          : t('engineAutoSub', 'Claude Code first, then MedGemma, then simple rules.'),
  };
}

function statusOf(e: EngineHealth | undefined, t: (k: string, d: string, o?: Record<string, unknown>) => string): { level: AlertLevel; text: string } {
  if (!e) {
    return { level: 'neutral', text: t('engineUnknown', 'Unknown') };
  }
  switch (e.status) {
    case 'ready':
      return { level: 'success', text: t('engineReady', 'Reachable') };
    case 'model_missing':
      return { level: 'warning', text: t('engineModelMissing', 'Model not installed') };
    case 'not_installed':
      return { level: 'warning', text: t('engineNotInstalled', 'Not installed') };
    case 'unreachable':
      return { level: 'warning', text: t('engineUnreachable', 'Not reachable') };
    case 'disabled':
      return { level: 'neutral', text: t('engineDisabled', 'Off on this server') };
    default:
      return { level: 'neutral', text: t('engineUnknown', 'Unknown') };
  }
}

function lastCallText(e: EngineHealth | undefined, t: (k: string, d: string, o?: Record<string, unknown>) => string): string | null {
  const l = e?.lastCall;
  if (!l) {
    return null;
  }
  if (l.ok) {
    return l.latencyMs !== undefined ? t('engineLastOk', 'Last answer took {{s}} s', { s: (l.latencyMs / 1000).toFixed(1) }) : t('engineLastOkPlain', 'Last answer OK');
  }
  return l.reason === 'timeout' ? t('engineLastTimeout', 'Last try was too slow') : t('engineLastFailed', 'Last try failed');
}

/**
 * Settings (TASK-0019, docs/design/screens/settings.md): the assistant engine. One radio group (MedGemma on this computer /
 * Claude Code dev only / Auto) with a status badge per engine (icon + word, never colour alone). Read-only unless the
 * gateway says this user may change it (System Developer); the gateway enforces that again.
 */
export function SettingsView({ settings, onChoose, onRefresh, credentialing, orderTemplates }: SettingsViewProps) {
  const { t } = useTranslation();
  const text = useEngineText();
  const [busy, setBusy] = useState<EngineId | null>(null);
  const s = settings.data;
  const health = useMemo(() => new Map((s?.engines ?? []).map((e) => [e.id, e])), [s?.engines]);
  const readOnly = !s?.canEdit;
  const uid = useId();

  const choose = async (e: EngineId) => {
    if (readOnly || busy || !s || e === s.engine) {
      return;
    }
    setBusy(e);
    try {
      await onChoose(e);
      showToast(t('engineSaved', 'Assistant engine: {{name}}.', { name: text.label(e) }));
    } catch (err) {
      const code = err instanceof SettingsError ? err.status : 0;
      showToast(
        code === 403
          ? t('engineForbidden', 'Only a system administrator can change this.')
          : code === 409
            ? t('engineUnavailable', 'That engine is not available on this server.')
            : [0, 502, 503, 504].includes(code)
              ? t('engineNotConfirmed', 'Not confirmed. The server did not answer. Tap Check again to see which engine is on.')
              : t('engineSaveFailed', "Didn't save. Try again."),
        'warning',
      );
    } finally {
      setBusy(null);
    }
  };

  const badgeFor = (e: EngineId) => {
    if (e !== 'auto') {
      return statusOf(health.get(e), t);
    }
    const any = [...health.values()].some((h) => h.status === 'ready');
    return any ? { level: 'success' as AlertLevel, text: t('engineReady', 'Reachable') } : { level: 'warning' as AlertLevel, text: t('engineRulesOnly', 'Simple rules only') };
  };

  return (
    <AppShell title={t('settings', 'Settings')} back={{ label: t('tabMore', 'More'), to: -1, fallback: '/more' }}>
      {credentialing}
      {orderTemplates}
      <Section title={t('assistantEngine', 'Assistant engine')}>
        {settings.error ? (
          <SectionError message={t('engineLoadFailed', "Assistant settings didn't load. Try again.")} onRetry={settings.retry} error={settings.error} />
        ) : !s ? (
          <SkeletonList rows={3} label={t('loadingEngines', 'Loading assistant engines')} />
        ) : (
          <>
            <p className={kitStyles.small}>
              {t('engineIntro', 'Which AI answers the Assistant. It only suggests: nothing is saved until you confirm.')}
            </p>
            {!s.assistantEnabled ? (
              <Alert level="info" title={t('assistantOffServer', 'The AI assistant is off on this server. It uses simple rules only.')} />
            ) : null}
            {readOnly ? <p className={styles.readOnly}>{t('engineReadOnly', 'Only a system administrator can change this.')}</p> : null}
            <div className={styles.engines} role="radiogroup" aria-label={t('assistantEngine', 'Assistant engine')} aria-readonly={readOnly || undefined}>
              {ENGINE_IDS.map((e) => {
                const on = s.engine === e;
                const badge = badgeFor(e);
                const last = e !== 'auto' ? lastCallText(health.get(e), t) : null;
                const unavailable = s.available[e] === false;
                const model = e !== 'auto' ? health.get(e)?.model : null;
                return (
                  <button
                    key={e}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    aria-disabled={readOnly || unavailable || undefined}
                    aria-labelledby={`${uid}-${e}`}
                    aria-describedby={`${uid}-${e}-d`}
                    className={kitStyles.choice}
                    onClick={() => (unavailable ? undefined : choose(e))}
                  >
                    <span className={kitStyles.choiceText}>
                      <span id={`${uid}-${e}`}>{text.label(e)}</span>
                      <small id={`${uid}-${e}-d`}>{text.sub(e)}</small>
                      <span className={styles.badges}>
                        <AlertBadge level={badge.level}>{badge.text}</AlertBadge>
                        {model && e === 'medgemma' ? <small className={styles.model}>{model}</small> : null}
                        {busy === e ? <small>{t('saving', 'Saving…')}</small> : null}
                      </span>
                      {last ? <small>{last}</small> : null}
                    </span>
                    <span className={kitStyles.choiceMark} aria-hidden="true">
                      {on ? '✓' : ''}
                    </span>
                  </button>
                );
              })}
            </div>
            <Card flat className={styles.order}>
              <p className={kitStyles.small}>
                {t('engineOrder', 'Tried in this order: {{order}}.', { order: s.order.map(text.short).join(' → ') })}{' '}
                {s.saved ? t('engineSavedHere', 'Chosen in Settings.') : t('engineDefault', 'Server default.')}
              </p>
            </Card>
            <Button variant="ghost" block onClick={onRefresh}>
              {t('checkAgain', 'Check again')}
            </Button>
          </>
        )}
      </Section>
    </AppShell>
  );
}

/** Loads /v1/settings once (and on "Check again" with a fresh probe); saving replaces the state with the server's answer. */
export function useEngineSettings(client: EngineSettingsClient) {
  const [data, setData] = useState<EngineSettings | undefined>(undefined);
  const [error, setError] = useState<Error | undefined>(undefined);
  const [savedAt, setSavedAt] = useState<Date | undefined>(undefined);
  const [tick, setTick] = useState({ n: 0, refresh: false });

  useEffect(() => {
    const ctl = new AbortController();
    setError(undefined);
    client
      .get(tick.refresh, ctl.signal)
      .then((d) => {
        setData(d);
        setSavedAt(new Date());
      })
      .catch((e) => {
        if (!ctl.signal.aborted) {
          setError(e instanceof Error ? e : new Error(String(e)));
        }
      });
    return () => ctl.abort();
  }, [client, tick]);

  const retry = useCallback(() => setTick((x) => ({ n: x.n + 1, refresh: false })), []);
  const refresh = useCallback(() => setTick((x) => ({ n: x.n + 1, refresh: true })), []);
  const choose = useCallback(
    async (e: EngineId) => {
      setData(await client.set(e));
    },
    [client],
  );
  const settings: TrackedResult<EngineSettings> = { data, error, isLoading: !data && !error, savedAt, retry };
  return { settings, choose, refresh };
}

export default function SettingsScreen() {
  const config = useConfig<AgenticConfig>();
  const a = config?.assistant;
  const client = useMemo(
    () => (a?.useMock ? mockEngineSettingsClient() : engineSettingsClient(a?.baseUrl ?? '/agenticmrs-ai/v1')),
    [a?.useMock, a?.baseUrl],
  );
  const { settings, choose, refresh } = useEngineSettings(client);
  return <SettingsView settings={settings} onChoose={choose} onRefresh={refresh} credentialing={<CredentialingEntry />} orderTemplates={<OrderTemplatesEntry />} />;
}

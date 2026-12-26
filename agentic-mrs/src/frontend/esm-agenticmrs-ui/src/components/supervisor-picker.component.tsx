/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { isNotConfirmed } from '../utils/settle';
import { useTranslation } from '../utils/i18n';
import { Alert } from './alert.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { Section, SkeletonList } from '../kit/collections.component';
import { Combobox } from '../kit/combobox.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import { useCosignerLine } from './cosign.component';
import { type SupervisorFeature, useSupervisorFeature } from './supervisor.component';
import { COSIGNER_MIN_CHARS, type Cosigner, useCosignerSearch } from '../resources/pending-order.resource';
import { type MySupervisor, saveMySupervisor, supervisorCandidatesUrl, supervisorSaveErrorText } from '../resources/supervisor.resource';

// TASK-0071 (PERSONAS.md §6, ADR 0016): the supervising-doctor picker (same type-ahead as the cosigner box, TASK-0070),
// the sign-in step "Who is supervising you today?", More > Supervising doctor and the "Choose your supervising doctor
// first" gate on Sign order / Save note / Cosign. Spec: docs/design/screens/supervisor.md.

const named = (name: string) => ({ name, interpolation: { escapeValue: false } });
/** "Dr Okafor" for a doctor row, else the full name (an admin who may supervise has no "Dr"). */
export const supervisorShortName = (c: Pick<Cosigner, 'name' | 'familyName' | 'label'>) =>
  c.label === 'Doctor' && c.familyName ? `Dr ${c.familyName}` : c.name;

export interface SupervisorPickerProps {
  path?: string;
  online: boolean;
  value: Cosigner | null;
  onChange: (c: Cosigner | null) => void;
  /** The text box is open (Change): the caller hides its own Keep / Continue until a row is picked. */
  onEditingChange?: (editing: boolean) => void;
  error?: React.ReactNode;
  disabled?: boolean;
  /** "The doctor you chose last time" under the chosen row. */
  sourceText?: string;
}

/**
 * The supervising-doctor box. A chosen doctor shows as a row with Change. Change (or none yet) = the type-ahead: 2+
 * letters of a last name, GET /supervisor/candidates?q= after a 250 ms pause, the previous request aborted; the server
 * lists only doctors who may supervise (never you, never a mid-level). Same Combobox, keys and ARIA as the cosigner box.
 */
export function SupervisorPicker({ path, online, value, onChange, onEditingChange, error, disabled, sourceText }: SupervisorPickerProps) {
  const { t } = useTranslation();
  const line = useCosignerLine();
  const [editing, setEditingState] = useState(false);
  const [query, setQuery] = useState('');
  const [previous, setPrevious] = useState<Cosigner | null>(null);
  const [focus, setFocus] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const chosenLabel = useId();
  const urlOf = useCallback((q: string) => supervisorCandidatesUrl(path, q), [path]);
  const search = useCosignerSearch(path, query, { enabled: editing || !value, online, urlOf });
  const setEditing = (e: boolean) => {
    setEditingState(e);
    onEditingChange?.(e);
  };
  useEffect(() => {
    if (focus && input.current) {
      input.current.focus();
      setFocus(false);
    }
  }, [focus, editing]);

  if (value && !editing) {
    const sub = [line({ ...value, label: value.label ?? t('supervisorCanSupervise', 'Can supervise') }), sourceText].filter(Boolean).join(' · ');
    return (
      <div className={kitStyles.stack} style={{ gap: 6 }}>
        <span className={kitStyles.label} id={chosenLabel}>
          {t('supervisorLabel', 'Supervising doctor')}
        </span>
        <div className={kitStyles.comboChosen} role="group" aria-labelledby={chosenLabel} data-testid="supervisor-chosen">
          <span className={kitStyles.meta}>
            <b>{value.name}</b>
            {sub ? <span>{sub}</span> : null}
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled}
            onClick={() => {
              setPrevious(value);
              setQuery('');
              setEditing(true);
              setFocus(true);
            }}
            aria-label={t('supervisorChangeNamed', 'Change supervising doctor, now {{name}}', named(value.name))}
          >
            {t('change', 'Change')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className={kitStyles.stack} style={{ gap: 6 }}>
      <Combobox
        inputRef={input}
        label={t('supervisorLabel', 'Supervising doctor')}
        placeholder={t('cosignTypeLastName', 'Type a last name')}
        hint={
          query.trim().length < COSIGNER_MIN_CHARS
            ? t('supervisorHint', 'Type 2 or more letters of the last name. Only doctors who can supervise you are listed.')
            : undefined
        }
        query={query}
        onQueryChange={setQuery}
        options={search.results.map((c) => ({ ...c, id: c.uuid, label: c.name, sub: line({ ...c, label: c.label ?? t('supervisorCanSupervise', 'Can supervise') }) }))}
        status={search.status}
        onSelect={(o) => {
          // the row as the server sent it (the option's `label` is the display name, not the role)
          onChange(search.results.find((c) => c.uuid === o.id) ?? o);
          setEditing(false);
          setQuery('');
        }}
        listLabel={t('supervisorWhoCan', 'Doctors who can supervise you')}
        minChars={COSIGNER_MIN_CHARS}
        loadingText={t('searching', 'Searching…')}
        emptyText={t('supervisorNoOne', 'No doctor found who can supervise you. Check the spelling, or ask your clinic admin.')}
        offlineText={t('supervisorOfflineSearch', 'Offline. Connect to find a supervising doctor.')}
        errorText={t('cosignSearchFailed', "The search didn't work. Check your connection and try again.")}
        onRetry={search.retry}
        retryLabel={t('tryAgain', 'Try again')}
        countText={(n) => t('supervisorNFound', '{{count}} doctors found. Use the up and down arrows to choose.', { defaultValue_one: '{{count}} doctor found. Use the up and down arrows to choose.', count: n })}
        error={error}
        disabled={disabled}
      />
      {previous ? (
        <span>
          <Button
            variant="ghost"
            onClick={() => {
              onChange(previous);
              setEditing(false);
              setQuery('');
            }}
          >
            {t('cosignKeep', 'Keep {{name}}', named(previous.name))}
          </Button>
        </span>
      ) : null}
    </div>
  );
}

export interface SupervisorChooserProps {
  feature: Pick<SupervisorFeature, 'path' | 'supervisor' | 'reason' | 'update'>;
  online: boolean;
  /** signin: Keep / Continue with … / Not now. sheet and more: Save (only when the choice changed). */
  context: 'signin' | 'sheet' | 'more';
  /** After Keep, a saved choice (the server's answer) or Not now (null). */
  onDone?: (next: MySupervisor | null) => void;
  /** Injectable for tests. */
  save?: (path: string | undefined, uuid: string) => Promise<MySupervisor>;
}

/** The picker plus its buttons. ONE POST /me/supervisor per Continue / Save tap; Keep and Not now write nothing. */
export function SupervisorChooser({ feature, online, context, onDone, save = saveMySupervisor }: SupervisorChooserProps) {
  const { t } = useTranslation();
  const saved = feature.supervisor;
  const [value, setValue] = useState<Cosigner | null>(saved);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const inFlight = useRef(false);
  const atSpot = useSaveSpot();
  const changed = Boolean(value && value.uuid !== saved?.uuid);

  const commit = async () => {
    if (!value) {
      setMissing(true);
      return;
    }
    if (inFlight.current) {
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await atSpot({ what: `${t('supervisorLabel', 'Supervising doctor')}: ${value.name}`, noPatient: true }, async (spot) => {
      const next = await save(feature.path, value.uuid);
      feature.update(next);
      spot.toast(t('supervisorSavedToast', 'Supervising doctor: {{name}}. Your orders and notes record them.', named(next.supervisor?.name ?? value.name)));
      spot.leave(() => onDone?.(next)); // BUG-0475: "Not now" already went on
      });
    } catch (e) {
      setError(
        supervisorSaveErrorText(e) ??
          (isNotConfirmed(e) ? t('supervisorNotConfirmed', 'Not confirmed. The server did not answer. Your choice is kept: tap Save again.') : t('supervisorSaveFailed', "Not saved. The server did not respond. Check your connection and try again.")),
      );
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <div className={kitStyles.stack} style={{ gap: 12 }}>
      {feature.reason === 'notEligible' && !changed ? (
        <Alert level="warning" role="status" title={t('supervisorNotEligible', 'The doctor you chose last time can no longer supervise.')}>
          {t('supervisorNotEligibleNext', 'Choose another supervising doctor.')}
        </Alert>
      ) : null}
      <SupervisorPicker
        path={feature.path}
        online={online}
        value={value}
        onChange={(c) => {
          setValue(c);
          setMissing(false);
          setError(null);
        }}
        onEditingChange={setEditing}
        sourceText={value && saved && value.uuid === saved.uuid ? t('cosignDefaultLast', 'The doctor you chose last time') : undefined}
        error={missing && !value ? t('supervisorChooseWho', 'Choose your supervising doctor.') : undefined}
        disabled={busy}
      />
      {error ? <Alert level="critical" role="alert" title={error} /> : null}
      {!online ? <p className={kitStyles.small}>{t('supervisorOffline', 'Offline. Connect to save your supervising doctor.')}</p> : null}
      {editing ? null : (
        <div className={kitStyles.stack} style={{ gap: 8 }}>
          {context === 'signin' && value && !changed ? (
            <Button variant="primary" size="lg" block onClick={() => onDone?.(null)} disabled={busy}>
              {t('supervisorKeep', 'Keep {{name}}', named(supervisorShortName(value)))}
            </Button>
          ) : null}
          {changed || (!value && context !== 'more') ? (
            <Button variant="primary" size={context === 'signin' ? 'lg' : 'md'} block={context !== 'more'} onClick={() => void commit()} disabled={busy || !online}>
              {busy
                ? t('saving', 'Saving…')
                : context === 'signin'
                  ? value
                    ? t('supervisorContinueWith', 'Continue with {{name}}', named(supervisorShortName(value)))
                    : t('continue', 'Continue')
                  : t('supervisorSave', 'Save supervising doctor')}
            </Button>
          ) : null}
          {context === 'signin' && !saved ? (
            <Button variant="ghost" block onClick={() => onDone?.(null)}>
              {t('notNow', 'Not now')}
            </Button>
          ) : null}
          {context === 'signin' && !saved ? (
            <p className={kitStyles.small} style={{ margin: 0 }}>
              {t('supervisorSkipHint', 'Without one you cannot sign orders or save notes. You can choose later on More.')}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** Sign in, after Choose a location: "Who is supervising you today?" Passes straight on for anyone else. */
export function SupervisorSignInStep({ onDone, titleClassName }: { onDone: () => void; titleClassName?: string }) {
  const { t } = useTranslation();
  const online = useOnline();
  const feature = useSupervisorFeature();
  const passOn = feature.status === 'off' || feature.status === 'unknown' || (feature.status === 'ready' && (!feature.active || !feature.canChoose));
  useEffect(() => {
    if (passOn) {
      onDone();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [passOn]);
  if (passOn) {
    return null;
  }
  return (
    <>
      <div>
        <span className={kitStyles.label}>{t('signedIn', 'Signed in')}</span>
        <h1 className={titleClassName}>
          {t('supervisorWho', 'Who is supervising you today?')}
        </h1>
      </div>
      {feature.status === 'checking' ? (
        <SkeletonList rows={1} label={t('supervisorChecking', 'Checking your supervising doctor')} />
      ) : (
        <Card className={kitStyles.stack}>
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('supervisorWhy', 'Your orders and notes are saved with your supervising doctor’s name. They are not asked to approve them.')}
          </p>
          {feature.configured ? null : <NotConfiguredNote />}
          <SupervisorChooser feature={feature} online={online} context="signin" onDone={() => onDone()} />
        </Card>
      )}
    </>
  );
}

function NotConfiguredNote() {
  const { t } = useTranslation();
  return (
    <Alert level="warning" role="status" title={t('supervisorNotConfigured', 'Supervising doctors are not set up on this server yet.')}>
      {t('supervisorNotConfiguredNext', 'Your orders and notes cannot be saved until they are. Ask your clinic admin.')}
    </Alert>
  );
}

/** More > Supervising doctor (a mid-level only). */
export function SupervisorMoreSection() {
  const { t } = useTranslation();
  const online = useOnline();
  const feature = useSupervisorFeature();
  if (!feature.canChoose) {
    return null;
  }
  return (
    <Section title={t('supervisorLabel', 'Supervising doctor')}>
      <Card className={kitStyles.stack}>
        {feature.configured ? null : <NotConfiguredNote />}
        {/* remount after a save, so the box shows the new choice as the saved one */}
        <SupervisorChooser key={feature.supervisor?.uuid ?? 'none'} feature={feature} online={online} context="more" />
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('supervisorMoreHint', 'Recorded on every order and note you save. Also your default at the next sign-in.')}
        </p>
      </Card>
    </Section>
  );
}

export interface SupervisorGateProps {
  feature: SupervisorFeature;
  online: boolean;
}

/**
 * "Choose your supervising doctor first" with a button that opens the picker in a sheet over the form (the order or the
 * note stays as typed). Renders nothing unless the feature blocks. Not configured on the server = the words only.
 */
export function SupervisorGate({ feature, online }: SupervisorGateProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!feature.blocked) {
    return null;
  }
  if (!feature.configured) {
    return <NotConfiguredNote />;
  }
  return (
    <>
      <Alert
        level="warning"
        role="status"
        title={t('supervisorFirst', 'Choose your supervising doctor first')}
        actions={
          feature.canChoose ? (
            <Button variant="primary" onClick={() => setOpen(true)} data-testid="supervisor-gate-open">
              {t('supervisorChoose', 'Choose supervising doctor')}
            </Button>
          ) : undefined
        }
      >
        {feature.reason === 'notEligible'
          ? t('supervisorGateNotEligible', 'The doctor you chose last time can no longer supervise. Your orders and notes are saved with a supervising doctor’s name.')
          : t('supervisorGateWhy', 'As a mid-level provider, your orders and notes are saved with a supervising doctor’s name.')}
      </Alert>
      <Sheet open={open} onClose={() => setOpen(false)} title={t('supervisorWho', 'Who is supervising you today?')}>
        <SupervisorChooser feature={feature} online={online} context="sheet" onDone={() => setOpen(false)} />
      </Sheet>
    </>
  );
}

/** The words under a disabled Sign / Save while the gate is shown (BottomActionBar note). */
export function useSupervisorBlockedText() {
  const { t } = useTranslation();
  return (feature: Pick<SupervisorFeature, 'blocked' | 'configured'>) =>
    !feature.blocked
      ? undefined
      : feature.configured
        ? t('supervisorFirstNote', 'Choose your supervising doctor first.')
        : t('supervisorNotConfiguredShort', 'Supervising doctors are not set up on this server yet. Ask your clinic admin.');
}

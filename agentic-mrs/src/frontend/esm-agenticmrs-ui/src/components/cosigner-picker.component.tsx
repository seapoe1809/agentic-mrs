/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { Button, kitStyles } from '../kit/primitives.component';
import { Skeleton } from '../kit/collections.component';
import { Combobox } from '../kit/combobox.component';
import { useCosignerLine } from './cosign.component';
import { COSIGNER_MIN_CHARS, type Cosigner, useCosignerSearch, useDefaultCosigner } from '../resources/pending-order.resource';

// TASK-0070: the cosigner box on the New order review step (Send for cosign). Its own module: only New order loads it.

export interface CosignerPickerProps {
  path?: string;
  /** The visit the orders go to: the default is the doctor on it (else the last cosigner I chose). */
  visitUuid?: string;
  online: boolean;
  value: Cosigner | null;
  onChange: (c: Cosigner | null) => void;
  /** "Choose who cosigns." after a Send tap without one. */
  error?: React.ReactNode;
  disabled?: boolean;
}

/**
 * The cosigner box on the New order review step. Pre-filled from GET cosigners/default (the doctor on this visit, else
 * the last one used), shown as a chosen row with Change. Change (or no default) = the type-ahead: 2+ letters of a last
 * name, GET cosigners?q= after a 250 ms pause, the previous request aborted; the server lists only people who may
 * cosign (never you).
 */
export function CosignerPicker({ path, visitUuid, online, value, onChange, error, disabled }: CosignerPickerProps) {
  const { t } = useTranslation();
  const line = useCosignerLine();
  const def = useDefaultCosigner(path, visitUuid, true);
  const touched = useRef(false);
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState('');
  const [previous, setPrevious] = useState<Cosigner | null>(null);
  const [focus, setFocus] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const chosenLabel = useId();
  const search = useCosignerSearch(path, query, { enabled: editing || !value, online });

  // pre-fill once, unless the user already chose
  useEffect(() => {
    if (!touched.current && !value && def.data?.cosigner) {
      onChange(def.data.cosigner);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [def.data]);
  useEffect(() => {
    if (focus && input.current) {
      input.current.focus();
      setFocus(false);
    }
  }, [focus, editing]);

  const source =
    value && def.data?.cosigner?.uuid === value.uuid && !touched.current
      ? def.data.source === 'visit'
        ? t('cosignDefaultVisit', 'Doctor on this visit')
        : def.data.source === 'lastUsed'
          ? t('cosignDefaultLast', 'The doctor you chose last time')
          : undefined
      : undefined;

  if (value && !editing) {
    const sub = [line(value), source].filter(Boolean).join(' · ');
    return (
      <div className={kitStyles.stack} style={{ gap: 6 }}>
        <span className={kitStyles.label} id={chosenLabel}>
          {t('cosignCosigner', 'Cosigning doctor')}
        </span>
        <div className={kitStyles.comboChosen} role="group" aria-labelledby={chosenLabel} data-testid="cosigner-chosen">
          <span className={kitStyles.meta}>
            <b>{value.name}</b>
            {sub ? <span>{sub}</span> : null}
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled}
            onClick={() => {
              touched.current = true;
              setPrevious(value);
              setQuery('');
              setEditing(true);
              setFocus(true);
            }}
            aria-label={t('cosignChangeNamed', 'Change cosigning doctor, now {{name}}', { name: value.name, interpolation: { escapeValue: false } })}
          >
            {t('change', 'Change')}
          </Button>
        </div>
      </div>
    );
  }

  if (!value && !touched.current && def.isLoading) {
    return (
      <div className={kitStyles.stack} style={{ gap: 6 }} aria-busy="true" role="status" aria-label={t('cosignLoadingDefault', 'Finding the doctor on this visit')}>
        <span className={kitStyles.label}>{t('cosignCosigner', 'Cosigning doctor')}</span>
        <div className={kitStyles.comboChosen} aria-hidden="true">
          <span className={kitStyles.meta} style={{ display: 'grid', gap: 6 }}>
            <Skeleton width="50%" height={14} />
            <Skeleton width="30%" height={11} />
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className={kitStyles.stack} style={{ gap: 6 }}>
      <Combobox
        inputRef={input}
        label={t('cosignCosigner', 'Cosigning doctor')}
        placeholder={t('cosignTypeLastName', 'Type a last name')}
        hint={
          query.trim().length < COSIGNER_MIN_CHARS
            ? t('cosignHint', 'Type 2 or more letters of the last name. Only people who can cosign are listed.')
            : undefined
        }
        query={query}
        onQueryChange={setQuery}
        options={search.results.map((c) => ({ ...c, id: c.uuid, label: c.name, sub: line(c) }))}
        status={search.status}
        onSelect={(o) => {
          touched.current = true;
          // TASK-0071: the row as the server sent it (the option's `label` is the display name, not the role "Doctor")
          onChange(search.results.find((c) => c.uuid === o.id) ?? o);
          setEditing(false);
          setQuery('');
        }}
        listLabel={t('cosignWhoCanCosign', 'Who can cosign')}
        minChars={COSIGNER_MIN_CHARS}
        loadingText={t('searching', 'Searching…')}
        emptyText={t('cosignNoOne', 'No one found who can cosign. Check the spelling, or ask your clinic admin who can cosign orders.')}
        offlineText={t('cosignOfflineSearch', 'Offline. Connect to find a cosigning doctor.')}
        errorText={t('cosignSearchFailed', "The search didn't work. Check your connection and try again.")}
        onRetry={search.retry}
        retryLabel={t('tryAgain', 'Try again')}
        countText={(n) => t('cosignNFound', '{{count}} people found. Use the up and down arrows to choose.', { defaultValue_one: '{{count}} person found. Use the up and down arrows to choose.', count: n })}
        error={error}
        disabled={disabled}
      />
      {previous ? (
        <span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              onChange(previous);
              setEditing(false);
              setQuery('');
            }}
          >
            {t('cosignKeep', 'Keep {{name}}', { name: previous.name, interpolation: { escapeValue: false } })}
          </Button>
        </span>
      ) : null}
    </div>
  );
}

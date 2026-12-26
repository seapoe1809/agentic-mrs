/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { isNotConfirmed } from '../utils/settle';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from './leave-button.component';
import { useTranslation } from '../utils/i18n';
import classNames from 'classnames';
import { useSWRConfig } from 'swr';
import { Alert } from './alert.component';
import { SectionError } from './section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Field, SkeletonList } from '../kit/collections.component';
import { Sheet, useBackCloses } from '../kit/overlays.component';
import { useShowButton } from '../shell/buttons';
import { PlusIcon } from '../shell/icons.component';
import {
  type LoginLocation,
  createLocation,
  isLoginLocationsKey,
  useLocationTags,
} from '../resources/session.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { httpStatus } from '../utils/errors';
import styles from './location-picker.scss';

/** More than this many locations: a search field sits on top of the list. */
export const LOCATION_SEARCH_FROM = 8;
/** Tag every new location gets preselected, so it shows in this picker (H5 picker list). */
export const LOGIN_LOCATION_TAG = 'Login Location';

export interface LocationPickerProps {
  label: string;
  /** Current location uuid (marked, shown on the closed control). */
  value?: string;
  /** Shown on the closed control when nothing is chosen yet. */
  placeholder?: string;
  locations: Pick<TrackedResult<Array<LoginLocation>>, 'data' | 'error' | 'retry'>;
  onPick: (l: LoginLocation) => void;
  /** Location being saved: its row says "Saving…" and the list is locked. */
  busyUuid?: string | null;
  /** Open on arrival (sign-in: the list is the whole step, so choosing stays one tap). */
  defaultOpen?: boolean;
  hint?: React.ReactNode;
}

/**
 * TASK-0028 location dropdown (sign-in and More): a 48 px control showing the current location; tapping it opens a
 * scrollable list right below (rows 48 px, search on top when the list is long, the current one ticked). Admins
 * (button location.add) get "Add location" at the end of the list. Inline, not floating, so nothing is clipped on a
 * small phone and the list scrolls inside the page.
 */
export default function LocationPicker({
  label,
  value,
  placeholder,
  locations,
  onPick,
  busyUuid,
  defaultOpen = false,
  hint,
}: LocationPickerProps) {
  const { t } = useTranslation();
  const show = useShowButton();
  const [open, setOpen] = useState(defaultOpen);
  const [filter, setFilter] = useState('');
  const [adding, setAdding] = useState(false);
  const labelId = useId();
  const valueId = useId();
  const listId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const all = locations.data ?? [];
  const current = all.find((l) => l.uuid === value);
  const q = filter.trim().toLowerCase();
  const list = q ? all.filter((l) => l.name.toLowerCase().includes(q)) : all;
  const canAdd = show('location.add');

  const close = () => {
    setOpen(false);
    setFilter('');
    trigger.current?.focus();
  };
  useBackCloses(open && !defaultOpen, close); // BUG-0540; at sign-in the list is the step itself

  let panel: React.ReactNode = null;
  if (open) {
    panel = locations.error ? (
      <SectionError message={t('locationsFailed', "Locations didn't load. Try again.")} onRetry={locations.retry} error={locations.error} />
    ) : !locations.data ? (
      <SkeletonList rows={4} label={t('loadingLocations', 'Loading locations')} />
    ) : (
      <div className={styles.panel} id={listId}>
        {all.length > LOCATION_SEARCH_FROM ? (
          <Field
            label={t('findLocation', 'Find a location')}
            hideLabel
            type="search"
            placeholder={t('findLocation', 'Find a location')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className={styles.search}
            autoComplete="off"
          />
        ) : null}
        {all.length === 0 ? (
          <p className={styles.empty}>
            {t('noLoginLocations', 'No work locations are set up yet. Ask your clinic admin to add one.')}
          </p>
        ) : list.length === 0 ? (
          <p className={styles.empty} role="status">
            {t('noLocationMatch', "No location matches '{{q}}'.", { q: filter.trim(), interpolation: { escapeValue: false } })}
          </p>
        ) : (
          <ul className={styles.list} aria-labelledby={labelId}>
            {list.map((l) => {
              const isCurrent = l.uuid === value;
              return (
                <li key={l.uuid}>
                  <button
                    type="button"
                    className={classNames(styles.option, { [styles.optionCurrent]: isCurrent })}
                    aria-current={isCurrent ? 'true' : undefined}
                    disabled={Boolean(busyUuid)}
                    onClick={() => onPick(l)}
                  >
                    <span className={styles.optionName}>{l.name}</span>
                    {busyUuid === l.uuid ? (
                      <small>{t('saving', 'Saving…')}</small>
                    ) : isCurrent ? (
                      <small>{t('current', 'Current')}</small>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {canAdd ? (
          <Button variant="ghost" className={styles.add} onClick={() => setAdding(true)}>
            <PlusIcon />
            {t('addLocation', 'Add location')}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    // BUG-0025: Escape closes the open list wherever focus is inside the picker (the trigger button or a row);
    // focus goes back to the button. While closed, Escape is left alone (a sheet or drawer around it may use it).
    <div
      className={styles.picker}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open && !adding) {
          e.stopPropagation();
          close();
        }
      }}
    >
      <span className={kitStyles.label} id={labelId}>
        {label}
      </span>
      <button
        ref={trigger}
        type="button"
        className={styles.trigger}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-labelledby={`${labelId} ${valueId}`}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span id={valueId} className={classNames(styles.value, { [styles.placeholder]: !current })}>
          {current?.name ?? (locations.data || locations.error ? placeholder ?? t('chooseLocationPh', 'Choose a location') : t('loadingLocations', 'Loading locations'))}
        </span>
        <svg className={styles.chevron} width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {panel}
      {hint ? <p className={styles.hint}>{hint}</p> : null}
      {adding ? (
        <AddLocationSheet
          onClose={() => setAdding(false)}
          onAdded={(l) => {
            setAdding(false);
            setFilter('');
            onPick(l);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Admin "Add location" (button location.add): name + tags (existing location tags; "Login Location" preselected so
 * the new place shows in this picker). One Save tap = one POST /location; the new location is then chosen.
 */
function AddLocationSheetBody({ onClose, onAdded }: { onClose: () => void; onAdded: (l: LoginLocation) => void }) {
  const { t } = useTranslation();
  const { mutate } = useSWRConfig();
  const atSpot = useSaveSpot();
  const tags = useLocationTags(true);
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<Array<string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'forbidden' | 'unknown' | 'failed' | null>(null);
  const login = tags.data?.find((x) => x.name === LOGIN_LOCATION_TAG);
  useEffect(() => {
    if (picked === null && tags.data) {
      setPicked(login ? [login.uuid] : []);
    }
  }, [picked, tags.data, login]);
  const chosen = picked ?? [];
  const toggle = (uuid: string) => setPicked(chosen.includes(uuid) ? chosen.filter((x) => x !== uuid) : [...chosen, uuid]);
  const trimmed = name.trim();
  const save = async () => {
    if (!trimmed || busy) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await atSpot({ what: `${t('addLocation', 'Add location')}: ${trimmed}`, noPatient: true }, async (spot) => {
        const l = await createLocation(trimmed, chosen);
        // Refresh every login-location list in the background (sign-in, More); the new place is chosen right away
        // (BUG-0475: not when the user has closed the sheet)
        void (mutate as (m: (k: unknown) => boolean) => Promise<unknown>)(isLoginLocationsKey);
        spot.leave(() => onAdded(l));
      });
    } catch (e) {
      setError(httpStatus(e) === 403 || httpStatus(e) === 401 ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
      if (isNotConfirmed(e)) {
        void (mutate as (m: (k: unknown) => boolean) => Promise<unknown>)(isLoginLocationsKey);
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      kicker={t('workLocation', 'Work location')}
      title={t('addLocation', 'Add location')}
      footer={
        <>
          <LeaveButton saving={busy} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={save} disabled={busy || !trimmed}>
            {busy ? t('saving', 'Saving…') : t('addAndUse', 'Add and use')}
          </Button>
        </>
      }
    >
      {error ? (
        <Alert
          level="critical"
          role="alert"
          title={
            error === 'forbidden'
              ? t('noLocationWriteAccess', "You don't have access to add locations. Ask your clinic admin.")
              : error === 'unknown'
                ? t('addLocationNotConfirmed', 'Not confirmed. The server did not answer, so the location may already be added. Close this and check the list before you add it again.')
                : t('addLocationFailed', "The location wasn't added. Check your connection and try again.")
          }
        />
      ) : null}
      <Field
        label={t('locationName', 'Name')}
        value={name}
        maxLength={255}
        autoComplete="off"
        onChange={(e) => setName(e.target.value)}
        hint={t('locationNameHint', 'As staff say it, e.g. "Ward 4" or "Eye clinic".')}
      />
      <p className={kitStyles.label}>{t('locationTags', 'Used for')}</p>
      {tags.error ? (
        <SectionError message={t('tagsFailed', "Location types didn't load. Try again.")} onRetry={tags.retry} error={tags.error} />
      ) : !tags.data ? (
        <SkeletonList rows={2} label={t('loadingTags', 'Loading location types')} />
      ) : (
        <div className={styles.tags} role="group" aria-label={t('locationTags', 'Used for')}>
          {tags.data.map((x) => (
            <button
              key={x.uuid}
              type="button"
              className={kitStyles.chip}
              aria-pressed={chosen.includes(x.uuid)}
              onClick={() => toggle(x.uuid)}
            >
              {x.name}
            </button>
          ))}
        </div>
      )}
      {login && !chosen.includes(login.uuid) ? (
        <Alert level="info" title={t('notLoginTag', 'Without "Login Location" it will not show in this list.')} />
      ) : null}
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const AddLocationSheet = perOpening(AddLocationSheetBody, (p) => ({ open: true }));

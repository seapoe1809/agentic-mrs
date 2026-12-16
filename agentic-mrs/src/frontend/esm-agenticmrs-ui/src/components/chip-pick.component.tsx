/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useId } from 'react';
import classNames from 'classnames';
import { useTranslation } from '../utils/i18n';
import styles from './chip-pick.scss';

export interface ChipPickOption {
  uuid: string;
  display: string;
}

/**
 * BUG-0078: single choice as one-tap chips (the common options, 48 px) plus "More", the phone's own picker with every
 * option. Replaces a native drop-down (2 taps each) where a few options cover most orders. The chosen chip is moss with
 * a tick (colour is never the only signal); a choice from "More" shows its name in the "More" chip. The picker's
 * accessible name is the field's label, so the field reads and tests like the drop-down it replaces.
 */
export function ChipPick({
  label,
  value,
  options,
  common,
  onChange,
  error,
  hint,
  disabled,
}: {
  label: string;
  /** The chosen option's uuid ('' = none). */
  value: string;
  /** Every option (server list). */
  options: Array<ChipPickOption>;
  /** The shortlist shown as chips (a subset of `options`); empty = only the picker. */
  common: Array<ChipPickOption>;
  onChange: (uuid: string) => void;
  error?: string;
  hint?: React.ReactNode;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const chips = common.filter((c) => options.some((o) => o.uuid === c.uuid));
  const onChip = chips.some((c) => c.uuid === value);
  const fromMore = !onChip && Boolean(value) && options.some((o) => o.uuid === value);
  const msgId = `${id}-msg`;
  return (
    <fieldset
      className={styles.group}
      data-invalid={error ? '' : undefined}
      aria-describedby={error || hint ? msgId : undefined}
      disabled={disabled}
    >
      <legend className={styles.legend}>{label}</legend>
      <div className={styles.row}>
        {chips.map((c) => {
          const on = c.uuid === value;
          return (
            <button
              key={c.uuid}
              type="button"
              className={styles.chip}
              aria-pressed={on}
              onClick={() => onChange(c.uuid)}
            >
              {on ? (
                <span className={styles.tick} aria-hidden="true">
                  ✓
                </span>
              ) : null}
              {c.display}
            </button>
          );
        })}
        <span className={classNames(styles.chip, styles.more, { [styles.on]: fromMore })}>
          <select
            aria-label={label}
            value={fromMore ? value : ''}
            onChange={(e) => {
              if (e.target.value) {
                onChange(e.target.value);
              }
            }}
            aria-invalid={error ? true : undefined}
          >
            <option value="">{chips.length ? t('chipMore', 'More…') : t('choose', 'Choose…')}</option>
            {options.map((o) => (
              <option key={o.uuid} value={o.uuid}>
                {o.display}
              </option>
            ))}
          </select>
        </span>
      </div>
      {error ? (
        <span id={msgId} className={styles.error}>
          {error}
        </span>
      ) : hint ? (
        <span id={msgId} className={styles.hint}>
          {hint}
        </span>
      ) : null}
    </fieldset>
  );
}

/**
 * BUG-0078: one-tap chips that each fill several values (order sentences "1 Tablet · Thrice daily", durations "5 days").
 * Nothing is pre-selected; a chip shows as chosen (moss + tick) while the form holds exactly its values.
 */
export function ChipChoices<K extends string>({
  label,
  options,
  value,
  onChange,
  after,
  error,
}: {
  label: string;
  options: Array<{ key: K; label: string }>;
  value: K | undefined;
  onChange: (key: K) => void;
  /** One more chip at the end (e.g. "Other"). */
  after?: React.ReactNode;
  error?: string;
}) {
  const id = useId();
  return (
    <fieldset
      className={styles.group}
      data-invalid={error ? '' : undefined}
      aria-describedby={error ? `${id}-msg` : undefined}
    >
      <legend className={styles.legend}>{label}</legend>
      <div className={styles.row}>
        {options.map((o) => {
          const on = o.key === value;
          return (
            <button key={o.key} type="button" className={styles.chip} aria-pressed={on} onClick={() => onChange(o.key)}>
              {on ? (
                <span className={styles.tick} aria-hidden="true">
                  ✓
                </span>
              ) : null}
              {o.label}
            </button>
          );
        })}
        {after}
      </div>
      {error ? (
        <span id={`${id}-msg`} className={styles.error}>
          {error}
        </span>
      ) : null}
    </fieldset>
  );
}

/** A plain chip (same look) for an extra action inside a chip row, e.g. "Other". */
export function ChipButton({
  children,
  pressed,
  onClick,
}: {
  children: React.ReactNode;
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <button type="button" className={styles.chip} aria-pressed={pressed} onClick={onClick}>
      {pressed ? (
        <span className={styles.tick} aria-hidden="true">
          ✓
        </span>
      ) : null}
      {children}
    </button>
  );
}

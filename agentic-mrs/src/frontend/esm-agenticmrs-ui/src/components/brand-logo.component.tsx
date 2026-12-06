/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import classNames from 'classnames';
import styles from './brand-logo.scss';

/**
 * Crop of the owner's logo (docker/frontend/agenticmrs-logo*.svg, 1408 x 768 canvas with wide margins): the
 * heart + wordmark only, so it reads at phone size. Both variants share the canvas, so one crop fits both.
 */
export const LOGO_CROP = '300 205 815 365';
export const LOGO_ASPECT = 815 / 365;

/**
 * TASK-0028 brand logo on the phone (sign-in, no-access, More). The served files are used as they are (frontend
 * container mounts): on-light on light pages, on-dark (no background, light wordmark) on dark pages. Which one shows
 * follows the app theme, as the Smoother tokens do (tokens.css): explicit theme first, else the phone's setting.
 */
export default function BrandLogo({ height = 40, className }: { height?: number; className?: string }) {
  const base = typeof window.getOpenmrsSpaBase === 'function' ? window.getOpenmrsSpaBase() : '/openmrs/spa/';
  const art = (file: string, cls: string) => (
    <svg className={cls} viewBox={LOGO_CROP} width={Math.round(height * LOGO_ASPECT)} height={height} aria-hidden="true" focusable="false">
      <image href={`${base}${file}`} x="0" y="0" width="1408" height="768" />
    </svg>
  );
  return (
    <span className={classNames(styles.logo, className)} role="img" aria-label="AgenticMRS" data-testid="brand-logo">
      {art('agenticmrs-logo-on-light.svg', styles.onLight)}
      {art('agenticmrs-logo-on-dark.svg', styles.onDark)}
    </span>
  );
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { type TFunction } from 'i18next';
import { useConfig } from '@openmrs/esm-framework';
import { useNone } from '../hooks/useNone';
import { useTranslation } from '../utils/i18n';
import type { AgenticConfig } from '../config-schema';
import { useFamily } from '../resources/relationships.resource';
import { type Guardian, guardiansOf, isChild, normaliseGuardian, telHref } from '../resources/guardian.resource';
import { buttonClass } from '../kit/primitives.component';
import chartStyles from '../chart/chart.scss';
import styles from './guardian.scss';

// TASK-0044 #9 + TASK-0048 (ADR 0012): a child's chart says who the parent / guardian is, at the top, with a tap to
// call them. The guardian = a current relationship whose type uuid and side are in config `guardian.relationshipTypes`
// (never the relation words). The phone is the guardian's own Telephone Number attribute. Under
// `guardian.childUnderYears` only. Same SWR key as the Family section (no extra request when both render).

export { guardiansOf };

// SEC[P2|PHI-ACCESS|SEC-1191]: the child's chart header shows the linked parent / guardian's name and phone to anyone who can open the chart, and one tap opens that person's own chart; no persona scope, no "protected child / restricted guardian" handling, no read audit (same gap as SEC-0731, Family) — scope before production

/** Role words translated by config type id + sex (v3 GUARD / MTH / FTH / PRN), never the server's words. */
export function guardianRole(g: Pick<Guardian, 'role' | 'configLabel'>, t: TFunction): string {
  switch (g.role) {
    case 'mother':
      return t('guardianMother', 'Mother');
    case 'father':
      return t('guardianFather', 'Father');
    case 'parent':
      return t('guardianParent', 'Parent');
    case 'guardian':
      return t('guardianGuardian', 'Guardian');
    default:
      return g.configLabel;
  }
}

/** The guardian's phone as its own 48 px call target (tel:), or "No phone". */
export function GuardianCall({ g, role }: { g: Guardian; role: string }) {
  const { t } = useTranslation();
  if (!g.phone) {
    return <span className={styles.noPhone}>{t('guardianNoPhone', 'No phone')}</span>;
  }
  return (
    <a
      className={`${buttonClass('secondary')} ${styles.call}`}
      href={telHref(g.phone.value)}
      aria-label={t('callGuardian', 'Call {{name}} ({{role}}) on {{phone}}', { name: g.person.name, role, phone: g.phone.value })}
    >
      {g.phone.value}
    </a>
  );
}

export function GuardianHeaderLine({
  patientUuid,
  birthDate,
  onOpenPerson,
  onLink,
}: {
  patientUuid: string;
  birthDate?: string;
  /** Opens a guardian who is also a patient (their chart). */
  onOpenPerson: (personUuid: string) => void;
  /** No guardian linked, or a guardian who is not a patient: go to the Family section (guardian, link, consent). */
  onLink: () => void;
}) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const config = useConfig<AgenticConfig>();
  const cfg = normaliseGuardian(config.guardian);
  const child = isChild(birthDate, cfg.childUnderYears);
  const family = useFamily(child ? patientUuid : '');
  if (!child || !family.data) {
    return null;
  }
  const g = guardiansOf(family.data, cfg);
  if (!g.length) {
    return (
      <div className={chartStyles.t41aHeadLines} data-testid="header-guardian">
        <button
          type="button"
          className={chartStyles.t41aHeadLine}
          onClick={onLink}
          aria-label={none.unsure ? undefined : t('headerNoGuardianAria', 'No parent or guardian linked. Go to Family to link one.')}
        >
          <span className={chartStyles.t41aHeadKey}>{t('headerGuardian', 'Parent/guardian')}</span>
          {/* BUG-0070: the visible line says the whole fact (TASK-0044 #9 acceptance), then the action */}
          <span className={chartStyles.t41aHeadVal}>
            {none.say(t('headerNoGuardian', 'No parent or guardian linked.'))} · {t('headerGuardianLink', 'Link')}
          </span>
          <span aria-hidden="true" className={chartStyles.t41aHeadChevron}>
            ›
          </span>
        </button>
      </div>
    );
  }
  return (
    <div className={chartStyles.t41aHeadLines} data-testid="header-guardian">
      {g.map((x) => {
        const role = guardianRole(x, t);
        return (
          <div key={x.relationshipUuid} className={styles.row}>
            <button
              type="button"
              className={chartStyles.t41aHeadLine}
              onClick={() => (x.person.isPatient ? onOpenPerson(x.person.uuid) : onLink())}
              aria-label={
                x.person.isPatient
                  ? t('headerGuardianOpen', '{{role}}: {{name}}. Open their chart.', { role, name: x.person.name })
                  : t('headerGuardianFamily', '{{role}}: {{name}}. Go to Family.', { role, name: x.person.name })
              }
            >
              <span className={chartStyles.t41aHeadKey}>{role}</span>
              <span className={chartStyles.t41aHeadVal}>{x.person.name}</span>
              <span aria-hidden="true" className={chartStyles.t41aHeadChevron}>
                ›
              </span>
            </button>
            <GuardianCall g={x} role={role} />
          </div>
        );
      })}
    </div>
  );
}

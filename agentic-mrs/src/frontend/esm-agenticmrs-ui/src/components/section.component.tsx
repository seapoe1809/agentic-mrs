/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useNone } from '../hooks/useNone';
import { useTranslation } from '../utils/i18n';
import dayjs from 'dayjs';
import { Alert } from './alert.component';
import { useOnline } from '../hooks/useOnline';
import { isPermissionDenied } from '../utils/errors';
import { Button } from '../kit/primitives.component';
import { SectionHead, Skeleton } from '../kit/collections.component';
import styles from './section.scss';

interface SectionProps {
  id: string;
  title: string;
  /** Count shown next to the heading, e.g. "Active medicines (7)". */
  count?: number;
  /** Offline: "Saved at 09:42" stamp on every section. */
  savedAtStamp?: Date;
  /** Uppercase meta on the right of the head (when not offline). */
  meta?: React.ReactNode;
  /** Card (default) or bare (content brings its own surfaces: tiles, lists). */
  bare?: boolean;
  /**
   * TASK-0036 #9 (one section pattern): the section's one trailing action in the head (Add, Book, Record): a
   * `<Button size="sm">` (36 px visual, 48 px hit). Empty sections show `EmptyNote` + this action, no alert box.
   */
  action?: React.ReactNode;
  children: React.ReactNode;
}

/** A summary section: sticky Smoother section head (h2, so screen-reader users can jump) over a soft card. */
export function Section({ id, title, count, savedAtStamp, meta, bare, action, children }: SectionProps) {
  const { t } = useTranslation();
  const headingId = `${id}-heading`;
  return (
    <section className={styles.section} aria-labelledby={headingId} id={id}>
      <SectionHead
        id={headingId}
        title={
          <>
            {title}
            {count !== undefined ? <span className={styles.count}> ({count})</span> : null}
          </>
        }
        meta={savedAtStamp ? t('savedAt', 'Saved at {{time}}', { time: dayjs(savedAtStamp).format('HH:mm') }) : meta}
        action={action}
      />
      <div className={bare ? styles.bare : styles.body}>{children}</div>
    </section>
  );
}

export function SectionSkeleton({ lines = 3, label }: { lines?: number; label: string }) {
  return (
    <div aria-busy="true" aria-label={label} role="status" data-testid="section-skeleton" className={styles.skeleton}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton key={i} width={`${92 - (i % 3) * 18}%`} height={14} />
      ))}
    </div>
  );
}

/** Copy guide 3.1: what happened, then what to do. Retry is a real 44 px pill. Uses the one alert design. */
export function SectionError({
  message,
  onRetry,
  blocking = false,
  error,
}: {
  message: string;
  onRetry: () => void;
  blocking?: boolean;
  /**
   * BUG-0227: the read's error. A refusal for this role (utils/errors.ts isPermissionDenied: REST 403, or a 500 / 400
   * that wraps "Privileges required") is not a load failure: "Not available for your role.", no Try again (retrying
   * cannot help; the BUG-0113 pattern), wherever a section, tile list or sheet uses this one helper.
   */
  error?: unknown;
}) {
  const { t } = useTranslation();
  const online = useOnline();
  if (error !== undefined && error !== null && isPermissionDenied(error)) {
    return <SectionNoAccess />;
  }
  // TASK-0044 #3: offline, "Try again" cannot work yet; say why and that it reloads by itself (SWR revalidates every
  // mounted key on reconnect). Try again stays for the moment the connection is back.
  return (
    <Alert
      level={blocking ? 'critical' : 'warning'}
      role={blocking ? 'alert' : 'status'}
      title={online ? message : t('sectionOfflineNotLoaded', "Not loaded before the connection dropped. It loads again when you're back online.")}
      actions={
        <Button variant="moss" onClick={onRetry}>
          {t('tryAgain', 'Try again')}
        </Button>
      }
    />
  );
}

/**
 * TASK-0057: the server refused this section's read for the user's role (utils/errors.ts isPermissionDenied), e.g.
 * front desk on clinical sections. One grey line in place of the content, no Try again (retrying cannot help), and the
 * section head stays so nobody reads a missing section as "nothing recorded".
 */
export function SectionNoAccess() {
  const { t } = useTranslation();
  return <EmptyNote always>{t('notForYourRole', 'Not available for your role.')}</EmptyNote>;
}

/**
 * Empty state: why it is empty, plus the next action when there is one (neutral alert). `always` (also on EmptyNote) =
 * the words are not about records (not set up, no access, offline), so they stay while a list is being updated.
 */
export function EmptyLine({ children, action, always }: { children: React.ReactNode; action?: React.ReactNode; always?: boolean }) {
  return <Alert level="neutral" title={<NoneText always={always}>{children}</NoneText>} actions={action} />;
}

/** BUG-0496: the claim that there is nothing, only while the lists on this screen are current. */
export function NoneText({ children, always }: { children: React.ReactNode; always?: boolean }) {
  const none = useNone();
  return <>{always || !none.unsure ? children : none.say('')}</>;
}

/**
 * TASK-0036 #9: empty summary section = one plain grey line (empty is not a warning, so no alert box). The section's
 * action (Add, Record) sits in the head.
 */
export function EmptyNote({ children, always }: { children: React.ReactNode; always?: boolean }) {
  return (
    <p className={styles.empty}>
      <NoneText always={always}>{children}</NoneText>
    </p>
  );
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert } from '../components/alert.component';
import { Button } from '../kit/primitives.component';
import { type SessionUserLike, userHasPrivileges } from '../assistant/access';
import { BrandMark } from '../screens/login.component';
import { signOut } from './sign-out.component';
import styles from '../screens/screens.scss';

/** L-12 (test-plan §1): signed in, but without the access the app needs. Sign out is the only action. */
export function NoAccessView({ name, onSignOut }: { name?: string; onSignOut: () => void }) {
  const { t } = useTranslation();
  return (
    <main className={styles.loginPage}>
      <div className={styles.brand}>
        <BrandMark />
        AgenticMRS
      </div>
      <div className={styles.loginBody}>
        <h1 className={styles.loginTitle}>{t('noAppAccessTitle', "You don't have access to this app")}</h1>
        <Alert
          level="warning"
          role="alert"
          title={t('noAppAccessBody', 'Your account can’t open patient records here.')}
        >
          {t('noAppAccessNext', 'Ask your clinic admin to add the access you need, then sign in again.')}
        </Alert>
        {name ? (
          <p>{t('signedInAs', 'Signed in as {{name}}', { name, interpolation: { escapeValue: false } })}</p>
        ) : null}
        <div className={styles.loginActions}>
          <Button variant="primary" size="lg" onClick={onSignOut}>
            {t('signOut', 'Sign out')}
          </Button>
        </div>
      </div>
    </main>
  );
}

/**
 * Display gate only. A signed-in user without the configured EXISTING O3 privileges (config access.requiredPrivileges;
 * "System Developer" passes, as in the framework) sees NoAccessView instead of screens that would all fail. Nothing is
 * granted or removed; the server checks every request.
 */
// SEC[P3|AUTHZ|SEC-0483]: UI-only app access gate from the cached session's privileges; the REST/FHIR privilege checks are the real control. Review access.requiredPrivileges against the persona matrix before production
export default function AccessGate({ children }: { children: React.ReactNode }) {
  const session = useSession();
  const config = useConfig<AgenticConfig>();
  const user = session?.user as (SessionUserLike & { display?: string }) | undefined;
  if (session?.authenticated && user && !userHasPrivileges(user, config?.access?.requiredPrivileges)) {
    return <NoAccessView name={user.display} onSignOut={signOut} />;
  }
  return <>{children}</>;
}

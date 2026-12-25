/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useLayoutEffect, useReducer } from 'react';
import { useTranslation } from '../utils/i18n';
import { Navigate, useLocation } from 'react-router-dom';
import { useSession } from '../utils/server-text';
import { Alert } from '../components/alert.component';
import { Button } from '../kit/primitives.component';
import { useAppAccess } from './app-access';
import { BrandMark } from '../screens/login.component';
import { signOut } from './sign-out.component';
import { applyTheme } from './theme';
import styles from '../screens/screens.scss';
import { needsPasswordChange } from '../resources/password.resource';
import SetPasswordScreen from '../screens/set-password.component';

/** L-12 (test-plan §1): signed in, but without the access the app needs. Sign out is the only action. */
export function NoAccessView({ name, onSignOut }: { name?: string; onSignOut: () => void }) {
  const { t } = useTranslation();
  // BUG-0061: this page does not mount AppShell, so mark <html> the same way (as the sign-in page does). The phone rule
  // in shell/shell.scss then hides the stock O3 chrome (top nav, 40 px Help button); Sign out is the only control.
  // Our module only: the O3 help-menu app itself is untouched.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const had = root.hasAttribute('data-amrs-shell');
    const hadTheme = root.hasAttribute('data-amrs-auto-theme');
    root.setAttribute('data-amrs-shell', '');
    root.setAttribute('data-amrs-auto-theme', '');
    applyTheme();
    return () => {
      if (!had) {
        root.removeAttribute('data-amrs-shell');
      }
      if (!hadTheme) {
        root.removeAttribute('data-amrs-auto-theme');
      }
    };
  }, []);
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

/** Limited mode (L-12): a path outside the entry goes to the entry's landing screen (replace: Back does not loop). */
function LimitedRoutes({ entryPath, allowed, children }: { entryPath: string; allowed: (p: string) => boolean; children: React.ReactNode }) {
  const { pathname } = useLocation();
  return allowed(pathname) ? <>{children}</> : <Navigate to={entryPath} replace />;
}

/**
 * Display gate only (L-12, TASK-0035; shell/app-access.ts). Full access: the app. A user who lacks the configured
 * EXISTING O3 privileges but matches a limited entry (e.g. a pharmacist on role Inventory Dispensing) gets only that
 * entry's screens plus More/Settings. Anyone else sees NoAccessView. Nothing is granted or removed; the server checks
 * every request.
 */
// SEC[P3|AUTHZ|SEC-0483]: UI-only app access gate from the cached session's privileges; limited mode (access.limitedEntries) is navigation only, and the REST/FHIR privilege checks are the real control. Review access.requiredPrivileges and access.limitedEntries against the persona matrix before production
export default function AccessGate({ children }: { children: React.ReactNode }) {
  const session = useSession();
  const access = useAppAccess();
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const user = session?.user as { uuid?: string; display?: string; username?: string; person?: { display?: string } } | undefined;
  // TASK-0088: a temporary password (core user property forcePassword = "true") is changed before anything else
  // SEC[P2|AUTHN|SEC-1890]: the first-sign-in password change is a phone display gate only; the server does not refuse REST calls while forcePassword is "true" (legacyui ForcePasswordChangeFilter skips /ws, deploy cycle 9), so any REST client with the temporary password keeps its role's full access until a server-side check exists
  if (needsPasswordChange(session as Parameters<typeof needsPasswordChange>[0])) {
    return (
      <SetPasswordScreen
        userUuid={user?.uuid}
        name={user?.person?.display ?? user?.display}
        username={user?.username}
        onSignOut={signOut}
        onDone={rerender}
      />
    );
  }
  if (access.mode === 'none') {
    return <NoAccessView name={user?.display} onSignOut={signOut} />;
  }
  if (access.mode === 'limited' && access.entry) {
    return (
      <LimitedRoutes entryPath={access.entry.path} allowed={access.allowed}>
        {children}
      </LimitedRoutes>
    );
  }
  return <>{children}</>;
}

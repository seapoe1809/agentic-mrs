/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { Alert } from './alert.component';
import { Button } from '../kit/primitives.component';
import { Field } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { onSignInRequested } from '../utils/reauth';
import { type SignInResult, signIn } from '../resources/session.resource';

/**
 * TASK-0052 / security review 2026-12-16b: "Sign in again" over the current screen, opened when a save's check got
 * 401 (the sign-in ended mid-retry). The form under it stays as it was, with the same record uuid, so the next Save
 * tap cannot make a second record. Nothing is resent from here (CLAUDE.md rule 3: the user taps Save).
 */
// SEC[P3|AUTHN|SEC-1290]: in-place re-sign-in after a 401 during a save check: the password goes to the same session endpoint as the login screen (refetchCurrentUser), but a different user may sign in here and the open form then saves under that user; decide with the e-signature / shared-device policy (SEC-0320) whether the re-sign-in must be the same user before production
export default function ReauthSheet() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SignInResult | null>(null);
  useEffect(
    () =>
      onSignInRequested(() => {
        setPassword('');
        setError(null);
        setOpen(true);
      }),
    [],
  );
  const submit = async () => {
    if (busy || !username.trim() || !password) {
      return;
    }
    setBusy(true);
    setError(null);
    const result = await signIn(username.trim(), password);
    setBusy(false);
    setPassword('');
    if (result === 'ok') {
      setOpen(false);
      showToast(t('reauthDone', 'Signed in. Tap Save again. It is sent once, so it will not be saved twice.'), 'success', 6000);
    } else {
      setError(result);
    }
  };
  return (
    <Sheet
      open={open}
      onClose={() => setOpen(false)}
      title={t('reauthTitle', 'Sign in again to save')}
      footer={
        <>
          <Button onClick={() => setOpen(false)} disabled={busy}>
            {t('notNow', 'Not now')}
          </Button>
          <Button variant="primary" onClick={submit} disabled={busy || !username.trim() || !password}>
            {busy ? t('signingIn', 'Signing in…') : t('signIn', 'Sign in')}
          </Button>
        </>
      }
    >
      <div style={{ display: 'grid', gap: 14 }}>
        <p style={{ margin: 0 }}>
          {t('reauthBody', 'Your sign-in ended, so the app could not check whether your last save reached the server. Sign in, then tap Save again. Your entries are kept.')}
        </p>
        <Field
          label={t('username', 'Username')}
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
        <Field
          label={t('password', 'Password')}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              void submit();
            }
          }}
        />
        {error ? (
          <Alert
            level={error === 'unreachable' ? 'warning' : 'critical'}
            role="alert"
            title={
              error === 'wrong-credentials'
                ? t('wrongCredentials', 'Username or password is wrong. Try again.')
                : t('unreachable', "Can't reach the server. Check the Wi-Fi or mobile data, then try again.")
            }
          />
        ) : null}
      </div>
    </Sheet>
  );
}

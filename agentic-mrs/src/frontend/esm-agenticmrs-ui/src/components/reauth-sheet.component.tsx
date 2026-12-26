/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useSWRConfig } from 'swr';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { useTranslation } from '../utils/i18n';
import { Alert } from './alert.component';
import { Button } from '../kit/primitives.component';
import { Field } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import LocationPicker from './location-picker.component';
import { type SignInReason, onSignInRequested } from '../utils/reauth';
import { phoneAppOnScreen } from '../utils/auth-guard';
import { type RememberedLocation, rememberedSession, signedInThisPage, startSessionMemory } from '../utils/session-memory';
import { type LoginLocation, type SignInResult, chooseLocation, signInAgain, useLoginLocations } from '../resources/session.resource';

/** "Not now": reads that fail again within this time do not reopen the sheet (a save that needs it still does). */
const QUIET_MS = 2 * 60 * 1000;

/** The phone app's own sign-in page shows its own form: no sheet over it. */
const onLoginScreen = () => phoneAppOnScreen() && /\/agenticmrs\/login\/?$/.test(window.location.pathname);

/** BUG-0122: the app's sign-in page for this screen (`returnToUrl` brings the user back here after it). */
export const loginPathFor = (pathname: string, search: string) => `/login?returnToUrl=${encodeURIComponent(`${pathname}${search}`)}`;

/** BUG-0122: goes to the app's sign-in page once (replace: Back does not return to the empty screen). */
function GoToLogin({ to, onDone }: { to: string; onDone: () => void }) {
  const navigate = useNavigate();
  useEffect(() => {
    navigate(to, { replace: true });
    onDone();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once
  }, []);
  return null;
}

/**
 * TASK-0052 / security review 2026-12-16b: "Sign in again" over the current screen, opened when a save's check got
 * 401 (the sign-in ended mid-retry). The form under it stays as it was, with the same record uuid, so the next Save
 * tap cannot make a second record. Nothing is resent from here (CLAUDE.md rule 3: the user taps Save).
 * BUG-0103: also opened by any REST / FHIR 401 while the app is on screen (utils/auth-guard.ts), with plainer copy.
 * BUG-0385: an upload refused with 401 (known not stored; the file is not kept) has its own "pick the file again" copy.
 */
// SEC[P3|AUTHN|SEC-1290]: in-place re-sign-in after a 401 during a save check: the password goes to the same session endpoint as the login screen (refetchCurrentUser), but a different user may sign in here and the open form then saves under that user; decide with the e-signature / shared-device policy (SEC-0320) whether the re-sign-in must be the same user before production
// BUG-0121 / BUG-0130: the sign-in puts the earlier work location back (same user only); another user, or a location the
// server refuses, chooses one in the sheet. Nothing about the location is decided silently.
export default function ReauthSheet() {
  const { t } = useTranslation();
  const { mutate } = useSWRConfig();
  const inRouter = useInRouterContext();
  const [toLogin, setToLogin] = useState<string | null>(null);
  // BUG-0121: signed in, the work location is chosen in the sheet ('location'); null = the sign-in fields
  const [picking, setPicking] = useState<{ previous: RememberedLocation | null } | null>(null);
  const [pickBusy, setPickBusy] = useState<string | null>(null);
  const [pickFailed, setPickFailed] = useState(false);
  const locations = useLoginLocations(Boolean(picking));
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<SignInReason>('save');
  // BUG-0385: an upload's sheet after a revoked session says "You were signed out" (the guard's 'revoked' comes first)
  const [revoked, setRevoked] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SignInResult | null>(null);
  const isOpen = useRef(false);
  const inRouterRef = useRef(inRouter);
  inRouterRef.current = inRouter;
  // BUG-0103: after "Not now", reads that keep failing do not reopen the sheet at once (a save does)
  const quietUntil = useRef(0);
  useEffect(() => startSessionMemory(), []);
  useEffect(
    () =>
      onSignInRequested((why) => {
        const ended = why === 'session' || why === 'revoked';
        if (ended && (Date.now() < quietUntil.current || onLoginScreen())) {
          return;
        }
        // BUG-0122: no sign-in since this page loaded (a new phone, or a session that ended before the app opened):
        // nothing was typed and nothing "ended" for the user, so the normal sign-in page (with its location step),
        // returning here after it. "Sign in again" is for a sign-in that ends while the app is in use.
        // (Outside the app's router, e.g. a unit test of this sheet alone, it opens as before.)
        if (ended && !isOpen.current && inRouterRef.current && !signedInThisPage()) {
          setToLogin(loginPathFor(window.location.pathname, window.location.search));
          return;
        }
        if (isOpen.current) {
          // already open (several reads failed at once): keep what the user is typing; a save's reason wins, then an
          // upload's (BUG-0385: the guard's 'session' / 'revoked' for the same 401 comes first), then 'revoked'
          if (why === 'save') {
            setReason('save');
          } else if (why === 'upload') {
            setReason((r) => (r === 'save' ? r : 'upload'));
          } else if (why === 'revoked') {
            setRevoked(true);
            setReason((r) => (r === 'save' || r === 'upload' ? r : 'revoked'));
          }
          return;
        }
        isOpen.current = true;
        setReason(why);
        setRevoked(why === 'revoked');
        setPassword('');
        setError(null);
        setOpen(true);
      }),
    [],
  );
  const close = (notNow: boolean) => {
    isOpen.current = false;
    if (notNow) {
      quietUntil.current = Date.now() + QUIET_MS;
    }
    setPicking(null);
    setPickFailed(false);
    setOpen(false);
  };
  const finish = () => {
    close(false);
    quietUntil.current = 0;
    // BUG-0103: the reads that got 401 while signed out load again (nothing is written: SWR reads only)
    void mutate(() => true);
    showToast(
      reason === 'save'
        ? t('reauthDone', 'Signed in. Tap Save again. It is sent once, so it will not be saved twice.')
        : reason === 'upload'
          ? t('reauthDoneUpload', 'Signed in. Pick the file again to upload it.')
          : t('reauthDoneSession', 'Signed in. You can carry on.'),
      'success',
      6000,
    );
  };
  const submit = async () => {
    if (busy || !username.trim() || !password) {
      return;
    }
    setBusy(true);
    setError(null);
    // BUG-0121: read what to keep BEFORE signing in (the new session replaces it in the framework store)
    const before = rememberedSession();
    const result = await signInAgain(username.trim(), password, { locationUuid: before.location?.uuid, userUuid: before.userUuid });
    setBusy(false);
    setPassword('');
    if (result === 'ok') {
      finish();
    } else if (result === 'pick-location' && !isOpen.current) {
      closeLocationStep(); // closed with "Not now" while it was signing in: say what is still to do
    } else if (result === 'pick-location') {
      setPickFailed(false);
      setPicking({ previous: before.location });
    } else {
      setError(result);
    }
  };
  const pick = async (l: LoginLocation) => {
    if (pickBusy) {
      return;
    }
    setPickBusy(l.uuid);
    setPickFailed(false);
    try {
      await chooseLocation(l.uuid);
      finish();
    } catch {
      setPickFailed(true);
    } finally {
      setPickBusy(null);
    }
  };
  // BUG-0121: closing the location step keeps the sign-in but says the location was not chosen (never silent)
  const closeLocationStep = () => {
    close(false);
    quietUntil.current = 0;
    void mutate(() => true);
    showToast(t('reauthLocationNotChosen', 'Signed in, but no work location was chosen. Check it on More before you save.'), 'warning', 8000);
  };
  if (toLogin) {
    return <GoToLogin to={toLogin} onDone={() => setToLogin(null)} />;
  }
  if (picking) {
    return (
      <Sheet
        open={open}
        onClose={closeLocationStep}
        title={t('whereWorking', 'Where are you working?')}
        footer={
          <Button onClick={closeLocationStep}>
            {t('notNow', 'Not now')}
          </Button>
        }
      >
        <div style={{ display: 'grid', gap: 14 }}>
          <p style={{ margin: 0 }}>
            {picking.previous?.display
              ? t('reauthPickLocationWas', 'Signed in. Choose where you are working. Before, it was {{name}}.', {
                  name: picking.previous.display,
                  interpolation: { escapeValue: false },
                })
              : t('reauthPickLocation', 'Signed in. Choose where you are working.')}
          </p>
          {pickFailed ? <Alert level="critical" role="alert" title={t('locationFailed', "Location didn't change. Try again.")} /> : null}
          <LocationPicker
            label={t('workLocation', 'Work location')}
            locations={locations}
            defaultOpen
            busyUuid={pickBusy}
            onPick={(l) => void pick(l)}
          />
        </div>
      </Sheet>
    );
  }
  return (
    <Sheet
      open={open}
      onClose={() => close(true)}
      title={
        reason === 'save'
          ? t('reauthTitle', 'Sign in again to save')
          : reason === 'upload'
            ? t('reauthTitleUpload', 'Sign in again to upload')
            : t('reauthTitleSession', 'Sign in again')
      }
      footer={
        <>
          <Button onClick={() => close(true)}>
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
          {reason === 'save'
            ? t('reauthBody', 'Your sign-in ended, so the app could not check whether your last save reached the server. Sign in, then tap Save again. Your entries are kept.')
            : reason === 'upload'
              ? revoked
                ? t('reauthBodyUploadRevoked', "You were signed out, so the file wasn't uploaded. Sign in, then pick the file again.")
                : t('reauthBodyUpload', "Your sign-in ended, so the file wasn't uploaded. Sign in, then pick the file again.")
              : reason === 'revoked'
                ? t('reauthBodyRevoked', 'You were signed out. Sign in again.')
                : t('reauthBodySession', 'Your sign-in ended. Sign in to carry on. What you entered is kept.')}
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

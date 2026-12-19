/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useLayoutEffect, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useLocation, useNavigate } from 'react-router-dom';
import { useSession } from '../utils/server-text';
import { Alert } from '../components/alert.component';
import { SectionError } from '../components/section.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { Field } from '../kit/collections.component';
import BrandLogo from '../components/brand-logo.component';
import LocationPicker from '../components/location-picker.component';
import { SupervisorSignInStep } from '../components/supervisor-picker.component';
import { useOnline } from '../hooks/useOnline';
import { applyTheme } from '../shell/theme';
import { refetchCurrentUser } from '@openmrs/esm-framework';
import {
  type LoginLocation,
  type SignInResult,
  chooseLocation,
  fetchDefaultLocation,
  saveDefaultLocation,
  signIn,
  useLoginLocations,
} from '../resources/session.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import styles from './screens.scss';

// TASK-0071: 'supervisor' = a mid-level's "Who is supervising you today?" after the location (passes on for anyone else)
export type LoginStep = 'credentials' | 'location' | 'supervisor';

export interface LoginViewProps {
  step: LoginStep;
  busy: boolean;
  error?: SignInResult | 'no-locations' | 'location-failed';
  online: boolean;
  onSubmit: (username: string, password: string) => void;
  locations: TrackedResult<Array<LoginLocation>>;
  onPickLocation: (l: LoginLocation) => void;
  /** TASK-0071: the supervisor step's content (step 'supervisor'). */
  supervisorStep?: React.ReactNode;
}

/** TASK-0028: the owner's logo (light/dark variants) wherever the phone shows the brand. */
export const BrandMark = () => <BrandLogo height={36} />;

/**
 * Sign in (TASK-0011 screen 1, login-biometric.md B + C). Smoother look over the existing O3 session
 * login: username + password, then one tap on a location. Biometric unlock is out of scope (needs the
 * security ADR), so nothing about it is shown.
 */
export function LoginView({ step, busy, error, online, onSubmit, locations, onPickLocation, supervisorStep }: LoginViewProps) {
  const { t } = useTranslation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [picking, setPicking] = useState<string | null>(null);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-amrs-shell', '');
    root.setAttribute('data-amrs-auto-theme', '');
    applyTheme();
    return () => {
      root.removeAttribute('data-amrs-shell');
      root.removeAttribute('data-amrs-auto-theme');
    };
  }, []);

  const errorText =
    error === 'wrong-credentials'
      ? t('wrongCredentials', 'Username or password is wrong. Try again.')
      : error === 'unreachable'
        ? t('unreachable', "Can't reach the server. Check the Wi-Fi or mobile data, then try again.")
        : error === 'no-locations'
          ? t('noLocations', 'Your account has no work location. Ask your clinic admin to add one.')
          : error === 'location-failed'
            ? t('locationFailed', "Location didn't change. Try again.")
            : undefined;

  return (
    <main className={styles.loginPage}>
      <div className={styles.brand}>
        <BrandMark />
        AgenticMRS
      </div>

      {step === 'credentials' ? (
        <form
          className={styles.loginBody}
          onSubmit={(e) => {
            e.preventDefault();
            if (username && password) {
              onSubmit(username.trim(), password);
            }
          }}
          noValidate
        >
          <div>
            <span className={kitStyles.label}>{t('welcomeBack', 'Welcome')}</span>
            <h1 className={styles.loginTitle}>{t('signIn', 'Sign in')}</h1>
          </div>
          {errorText ? <Alert level={error === 'unreachable' ? 'warning' : 'critical'} role="alert" title={errorText} /> : null}
          {!online ? <Alert level="info" role="status" title={t('needConnection', 'You need a connection to sign in.')} /> : null}
          <Card style={{ display: 'grid', gap: 14 }}>
            <Field
              label={t('username', 'Username')}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus
            />
            <div className={styles.passwordRow}>
              <Field
                label={t('password', 'Password')}
                type={show ? 'text' : 'password'}
                autoComplete="current-password"
                enterKeyHint="go"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={error === 'wrong-credentials' ? true : undefined}
                className={styles.passwordField}
              />
              <Button
                variant="ghost"
                size="sm"
                className={styles.reveal}
                aria-pressed={show}
                aria-label={show ? t('hidePassword', 'Hide password') : t('showPassword', 'Show password')}
                onClick={() => setShow((s) => !s)}
              >
                {show ? t('hide', 'Hide') : t('show', 'Show')}
              </Button>
            </div>
            <Button variant="ghost" size="sm" onClick={() => setForgot(true)} style={{ justifySelf: 'start', paddingLeft: 4 }}>
              {t('forgotPassword', 'Forgot password?')}
            </Button>
            {forgot ? <Alert level="info" title={t('askAdminReset', 'Ask your clinic admin to reset it.')} /> : null}
          </Card>
          <div className={styles.loginActions}>
            <Button type="submit" variant="primary" size="lg" block disabled={busy || !online || !username || !password}>
              {busy ? t('signingIn', 'Signing in…') : t('signIn', 'Sign in')}
            </Button>
          </div>
        </form>
      ) : step === 'supervisor' ? (
        <div className={styles.loginBody}>{supervisorStep}</div>
      ) : (
        <div className={styles.loginBody}>
          <div>
            <span className={kitStyles.label}>{t('signedIn', 'Signed in')}</span>
            <h1 className={styles.loginTitle}>{t('whereWorking', 'Where are you working?')}</h1>
          </div>
          {errorText ? <Alert level="critical" role="alert" title={errorText} /> : null}
          {/* TASK-0028: dropdown, open on arrival (choosing stays one tap); the choice becomes the default. */}
          <LocationPicker
            label={t('workLocation', 'Work location')}
            locations={locations}
            defaultOpen
            busyUuid={busy ? picking : null}
            onPick={(l) => {
              if (!busy) {
                setPicking(l.uuid);
                onPickLocation(l);
              }
            }}
            hint={t('locationRemembered', 'Saved as your default for the next sign-in. Change it any time on More.')}
          />
        </div>
      )}
      <p className={styles.about}>{t('about', 'AgenticMRS · built on OpenMRS')}</p>
    </main>
  );
}

/** Container: O3 session login, then location; returns to ?returnToUrl= (ours only) or Today. */
export default function LoginScreen() {
  const navigate = useNavigate();
  const { search } = useLocation();
  const session = useSession();
  const online = useOnline();
  const [step, setStep] = useState<LoginStep>('credentials');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<LoginViewProps['error']>();
  const authed = Boolean(session?.authenticated);
  const locations = useLoginLocations(authed && step === 'location');

  const done = () => {
    const back = new URLSearchParams(search).get('returnToUrl');
    const base = `${window.getOpenmrsSpaBase()}agenticmrs`;
    navigate(back && back.startsWith(`${base}/`) && !back.startsWith(`${base}/login`) ? back.slice(base.length) : '/today', { replace: true });
  };

  // Already signed in with a location (e.g. came back to this URL): go straight on.
  // BUG-0103: the cached session can still say "signed in" after the server's session ended (the app was sent here by a
  // 401). Ask the server once before leaving: an explicit "not signed in" keeps the sign-in form (the framework store
  // updates, so `authed` turns false); no answer keeps today's behaviour (go on; the next read asks again).
  const [serverChecked, setServerChecked] = useState(false);
  useEffect(() => {
    if (!authed || serverChecked) {
      return;
    }
    let live = true;
    Promise.resolve()
      .then(() => refetchCurrentUser())
      .catch(() => undefined)
      .then(() => live && setServerChecked(true));
    return () => {
      live = false;
    };
  }, [authed, serverChecked]);
  useEffect(() => {
    if (!serverChecked) {
      return;
    }
    if (authed && session?.sessionLocation && step === 'credentials' && !busy) {
      done();
    } else if (authed && !session?.sessionLocation && step === 'credentials') {
      setStep('location');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authed, session?.sessionLocation, serverChecked]);

  // TASK-0028 (H5): the user's saved default location (user property defaultLocation); undefined = still checking.
  const [savedDefault, setSavedDefault] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!authed || step !== 'location') {
      return;
    }
    const ctl = new AbortController();
    fetchDefaultLocation(ctl.signal)
      .then(setSavedDefault)
      .catch(() => !ctl.signal.aborted && setSavedDefault(null)); // can't read it: the user picks, as before
    return () => ctl.abort();
  }, [authed, step]);

  // Saved default that is still a sign-in location: use it (J1.4, as O3's login). One location only: pick it (J1.4).
  useEffect(() => {
    if (step === 'location' && locations.data && savedDefault !== undefined && !busy) {
      const remembered = savedDefault ? locations.data.find((l) => l.uuid === savedDefault) : undefined;
      if (locations.data.length === 0) {
        setError('no-locations');
      } else if (remembered) {
        pick(remembered, false);
      } else if (locations.data.length === 1) {
        pick(locations.data[0]);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, locations.data, savedDefault]);

  const pick = async (l: LoginLocation, remember = true) => {
    setBusy(true);
    setError(undefined);
    try {
      await chooseLocation(l.uuid);
      if (remember) {
        // Not blocking: a default that didn't save only means the picker shows again next time.
        await saveDefaultLocation(l.uuid).catch(() => undefined);
      }
      // TASK-0071: a mid-level picks the supervising doctor next; everyone else goes straight on (the step passes on)
      setStep('supervisor');
    } catch {
      setError('location-failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <LoginView
      step={step}
      busy={busy}
      error={error}
      online={online}
      locations={locations}
      onPickLocation={pick}
      supervisorStep={step === 'supervisor' ? <SupervisorSignInStep onDone={done} titleClassName={styles.loginTitle} /> : undefined}
      onSubmit={async (u, p) => {
        setBusy(true);
        setError(undefined);
        const result = await signIn(u, p);
        setBusy(false);
        if (result === 'ok') {
          setServerChecked(true); // the server just said "signed in": no second check
          setStep('location');
        } else {
          setError(result);
        }
      }}
    />
  );
}

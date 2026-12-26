/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { refetchCurrentUser } from '@openmrs/esm-framework';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { Field } from '../kit/collections.component';
import { showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import { useStandalonePage } from '../shell/standalone-page';
import { BrandMark } from './login.component';
import {
  DEFAULT_PASSWORD_RULES,
  type FormProblem,
  type PasswordErrorKind,
  type PasswordRules,
  type RuleKey,
  changeOwnPassword,
  checkPasswordForm,
  fetchPasswordRules,
  markPasswordChanged,
  passwordErrorKind,
  ruleChecks,
  serverClearsForcePassword,
  settleAfterPasswordChange,
} from '../resources/password.resource';
import styles from './screens.scss';

type TFn = ReturnType<typeof useTranslation>['t'];

function ruleText(t: TFn, key: RuleKey, rules: PasswordRules): string {
  switch (key) {
    case 'length':
      return t('pwRuleLength', 'At least {{n}} characters', { n: rules.minLength });
    case 'mixedCase':
      return t('pwRuleMixedCase', 'Upper- and lower-case letters (A and a)');
    case 'digit':
      return t('pwRuleDigit', 'At least one number (0-9)');
    case 'letter':
      return t('pwRuleLetter', 'Not only numbers');
    case 'notUsername':
      return t('pwRuleNotUsername', 'Not the same as your username');
  }
}

function problemText(t: TFn, p: FormProblem | undefined): string | undefined {
  switch (p) {
    case 'currentMissing':
      return t('pwCurrentMissing', 'Enter the temporary password you were given.');
    case 'newMissing':
      return t('pwNewMissing', 'Enter a new password.');
    case 'sameAsCurrent':
      return t('pwSameAsCurrent', 'The new password must be different from the temporary one.');
    case 'rules':
      return t('pwRulesNotMet', 'The new password does not meet the rules below yet.');
    case 'confirmMismatch':
      return t('pwConfirmMismatch', "The two new passwords don't match. Type it again.");
    default:
      return undefined;
  }
}

/** Server refusal -> plain words (what happened, what to do). `field` = which box to mark, if any. */
function serverText(t: TFn, e: PasswordErrorKind): { text: string; field?: 'current' | 'next' } {
  switch (e.kind) {
    case 'wrongCurrent':
      return { text: t('pwErrWrongCurrent', 'The temporary password is wrong. Enter it again, exactly as you were given it.'), field: 'current' };
    case 'sameAsCurrent':
      return { text: t('pwSameAsCurrent', 'The new password must be different from the temporary one.'), field: 'next' };
    case 'tooShort':
      return {
        text: e.min
          ? t('pwErrTooShort', 'Password not changed. Use at least {{n}} characters.', { n: e.min })
          : t('pwErrTooShortN', 'Password not changed. Use a longer password.'),
        field: 'next',
      };
    case 'mixedCase':
      return { text: t('pwErrMixedCase', 'Password not changed. Use both upper- and lower-case letters.'), field: 'next' };
    case 'digit':
      return { text: t('pwErrDigit', 'Password not changed. Add at least one number.'), field: 'next' };
    case 'letter':
      return { text: t('pwErrLetter', 'Password not changed. Add at least one letter.'), field: 'next' };
    case 'weak':
      return { text: t('pwErrWeak', 'Password not changed. Choose a stronger one that is not your username.'), field: 'next' };
    case 'custom':
      return { text: t('pwErrCustom', "Password not changed. It doesn't meet this server's own rule. Try a different password."), field: 'next' };
    case 'locked':
      return { text: t('pwErrLocked', "This account's password can't be changed here. Ask your system administrator.") };
    case 'signedOut':
      return { text: t('pwErrSignedOut', 'Your sign-in ended, so the password was not changed. Sign out, then sign in again with the temporary password.') };
    case 'forbidden':
      return { text: t('pwErrForbidden', "Your account can't change its password here. Ask your clinic admin.") };
    case 'unreachable':
      return { text: t('pwErrNotConfirmed', 'Not confirmed. The server did not answer, so the password may already be changed. Check the Wi-Fi or mobile data, then try again. If the temporary password is refused, sign out and sign in with the new one.') };
    default:
      return { text: t('pwErrOther', "Password not changed. Try again. If it keeps failing, ask your clinic admin.") };
  }
}

export interface SetPasswordViewProps {
  name?: string;
  username?: string;
  rules: PasswordRules;
  online: boolean;
  /** Sends the change; rejects with the server's error. The view never keeps the values after success. */
  onChange: (current: string, next: string) => Promise<void>;
  onSignOut: () => void;
}

/**
 * TASK-0088: "Set a new password" (docs/design/screens/first-password.md). Full screen, before anything else, for a
 * login whose user property forcePassword is "true". Three fields, the server's rules, Save new password; no skip,
 * only Sign out.
 */
// SEC[P3|SECRETS|SEC-1891]: the temporary and new passwords sit in React state (JS heap) until the change succeeds or the page closes; never stored, logged or put in a URL, but not zeroed either (JS strings can't be wiped)
export function SetPasswordView({ name, username, rules, online, onChange, onSignOut }: SetPasswordViewProps) {
  const { t } = useTranslation();
  useStandalonePage();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [server, setServer] = useState<{ text: string; field?: 'current' | 'next' } | null>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const currentRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);

  const problems = checkPasswordForm({ current, next, confirm }, rules, username);
  const shown = tried ? problems : {};
  const checks = ruleChecks(rules, next, username);

  const submit = async () => {
    setTried(true);
    setServer(null);
    if (Object.keys(problems).length) {
      (problems.current ? currentRef : problems.next ? nextRef : confirmRef).current?.focus();
      return;
    }
    setBusy(true);
    try {
      await onChange(current, next);
      // success: the parent moves on; drop the values now
      setCurrent('');
      setNext('');
      setConfirm('');
    } catch (e) {
      const s = serverText(t, passwordErrorKind(e));
      setServer(s);
      if (s.field === 'current') {
        setCurrent('');
        currentRef.current?.focus();
      } else if (s.field === 'next') {
        nextRef.current?.focus();
      } else {
        window.setTimeout(() => alertRef.current?.focus(), 0);
      }
    } finally {
      setBusy(false);
    }
  };

  const type = show ? 'text' : 'password';
  // keyboard Next / Enter moves to the next box (no extra tap); Enter in the last box saves
  const toNext = (target: React.RefObject<HTMLInputElement>) => (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      target.current?.focus();
    }
  };
  return (
    <main className={styles.loginPage}>
      <div className={styles.brand}>
        <BrandMark />
        AgenticMRS
      </div>
      <form
        className={styles.loginBody}
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) {
            submit();
          }
        }}
        noValidate
        aria-labelledby="amrs-set-password-title"
      >
        <div>
          <span className={kitStyles.label}>
            {name ? t('signedInAs', 'Signed in as {{name}}', { name, interpolation: { escapeValue: false } }) : t('signedIn', 'Signed in')}
          </span>
          <h1 id="amrs-set-password-title" className={styles.loginTitle}>
            {t('setNewPassword', 'Set a new password')}
          </h1>
        </div>
        <p>{t('setNewPasswordWhy', 'You signed in with a temporary password. Choose your own password to carry on.')}</p>
        {server ? (
          <div ref={alertRef} tabIndex={-1}>
            <Alert level="critical" role="alert" title={server.text} />
          </div>
        ) : null}
        {!online ? <Alert level="info" role="status" title={t('pwNeedConnection', 'You need a connection to change your password.')} /> : null}
        <Card style={{ display: 'grid', gap: 14 }}>
          {/* a hidden username lets password managers save the new password for the right account */}
          {username ? <input type="text" name="username" autoComplete="username" value={username} readOnly hidden /> : null}
          {/* H23: above the boxes, so the keyboard does not cover it */}
          <Button variant="ghost" size="sm" aria-pressed={show} onClick={() => setShow((s) => !s)} className={styles.pwShow}>
            {show ? t('pwHide', 'Hide passwords') : t('pwShow', 'Show passwords')}
          </Button>
          <Field
            ref={currentRef}
            label={t('pwCurrent', 'Temporary password')}
            type={type}
            autoComplete="current-password"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            enterKeyHint="next"
            onKeyDown={toNext(nextRef)}
            error={problemText(t, shown.current) ?? (server?.field === 'current' ? server.text : undefined)}
            autoFocus
          />
          <Field
            ref={nextRef}
            label={t('pwNew', 'New password')}
            type={type}
            autoComplete="new-password"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={next}
            onChange={(e) => setNext(e.target.value)}
            enterKeyHint="next"
            onKeyDown={toNext(confirmRef)}
            error={problemText(t, shown.next) ?? (server?.field === 'next' ? server.text : undefined)}
          />
          {/* H23: the rules sit right under the box they are about (were below all three, behind the keyboard) */}
          <section aria-labelledby="amrs-pw-rules" className={styles.pwRules}>
            <h2 id="amrs-pw-rules" className={kitStyles.label}>
              {t('pwRulesTitle', 'Your new password needs')}
            </h2>
            <ul>
              {checks.map((c) => (
                <li key={c.key} data-met={c.met || undefined}>
                  <span aria-hidden="true" className={styles.pwMark}>
                    {c.met ? '✓' : '○'}
                  </span>
                  <span>{ruleText(t, c.key, rules)}</span>
                  <span className={kitStyles.srOnly}>{c.met ? t('pwRuleMet', '(done)') : t('pwRuleNotMet', '(not yet)')}</span>
                </li>
              ))}
              {rules.custom ? <li>{t('pwRuleCustom', "This server also has its own rule. If the password doesn't meet it, you'll be told.")}</li> : null}
            </ul>
            {!rules.known ? (
              <p className={kitStyles.small}>{t('pwRulesUsual', "These are the usual rules. If this server asks for something else, it will say so when you save.")}</p>
            ) : null}
          </section>
          <Field
            ref={confirmRef}
            label={t('pwConfirm', 'Type the new password again')}
            type={type}
            autoComplete="new-password"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            enterKeyHint="done"
            error={problemText(t, shown.confirm)}
          />
        </Card>
        <div className={styles.loginActions}>
          <Button type="submit" variant="primary" size="lg" block disabled={busy || !online} aria-busy={busy || undefined}>
            {busy ? t('pwSaving', 'Saving…') : t('pwSave', 'Save new password')}
          </Button>
          <Button variant="ghost" size="lg" block onClick={onSignOut} disabled={busy}>
            {t('signOut', 'Sign out')}
          </Button>
        </div>
      </form>
      <p className={styles.about}>{t('about', 'AgenticMRS · built on OpenMRS')}</p>
    </main>
  );
}

/**
 * Container (used by AccessGate): reads the rules once, sends the change, refreshes the session, then carries on to
 * Today (on the sign-in page the sign-in flow carries on: work location, then Today).
 */
export default function SetPasswordScreen({
  userUuid,
  name,
  username,
  onSignOut,
  onDone,
}: {
  userUuid?: string;
  name?: string;
  username?: string;
  onSignOut: () => void;
  /** The change is done: the gate lets the app show. */
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const online = useOnline();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [rules, setRules] = useState<PasswordRules>(DEFAULT_PASSWORD_RULES);
  useEffect(() => {
    const ctl = new AbortController();
    fetchPasswordRules(ctl.signal).then((r) => !ctl.signal.aborted && setRules(r));
    return () => ctl.abort();
  }, []);
  const onChange = async (current: string, next: string) => {
    await changeOwnPassword(current, next);
    // in-page bypass first (the temporary password stops working now, so the step must not come back on a stale session)
    markPasswordChanged(userUuid);
    // re-read GET /session; episodes >= 1.9.4 cleared forcePassword with the change, so the bypass is dropped once the
    // fresh session confirms it (older servers keep the bypass for this page). A failed refresh still lets this page carry on.
    const [clears, fresh] = await Promise.all([
      serverClearsForcePassword(),
      Promise.resolve()
        .then(() => refetchCurrentUser())
        .catch(() => undefined),
    ]);
    settleAfterPasswordChange(userUuid, clears, (fresh as { session?: Parameters<typeof settleAfterPasswordChange>[2] } | undefined)?.session);
    showToast(t('pwChanged', 'Password changed. Use it next time you sign in.'));
    if (!pathname.startsWith('/login')) {
      navigate('/today', { replace: true });
    }
    onDone(); // re-render the gate even if the session store did not change
  };
  return <SetPasswordView name={name} username={username} rules={rules} online={online} onChange={onChange} onSignOut={onSignOut} />;
}

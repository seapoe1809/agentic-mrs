/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Alert } from '../components/alert.component';
import { ChipChoices } from '../components/chip-pick.component';
import { useDiscardGuard } from '../components/discard-guard.component';
import { SectionError } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Field, List, ListRow, SkeletonList } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { type AddStaffBody, type AddStaffReply, type CheckIssue, type StaffDuplicate, type StaffPersona, CredError, addStaff, suggestUsername, todayIso } from '../resources/credentialing.resource';
import { ChevronIcon } from '../shell/icons.component';
import { newClientUuid } from '../utils/client-uuid';
import { useRoleOrdering } from './role-ordering';
import { dateText, issueText, useCredT } from './shared.component';
import { isNotConfirmed } from '../utils/settle';
import { unsureCloseCopy } from './credential-sheets.component';
import { PartlySaved, staffPage, typedLines, useStaffSave } from './staff-save';
import styles from './credentialing.scss';

// TASK-0088 (docs/design/screens/credentialing.md §8): Settings › Credentialing › Add staff member. One sheet makes the
// person, their provider record (ordering OFF: "Not credentialed") and their login in one server transaction. The
// temporary password is shown once in NewLoginSheet and lives only in that sheet's props (never stored, cached, logged).

type T = ReturnType<typeof useCredT>;

/** The two calls, injectable for tests. */
export interface AddStaffApi {
  suggest: typeof suggestUsername;
  add: typeof addStaff;
}
export const addStaffApi: AddStaffApi = { suggest: suggestUsername, add: addStaff };

// the server's rules (CredentialingServiceImpl, REST contract in TASK-0088), checked here first so most mistakes never leave the phone
const NAME_RX = /^[^\u0000-\u001f<>{}[\]\\]{1,50}$/;
const ID_RX = /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,49}$/;
const USERNAME_RX = /^[a-z][a-z0-9._-]{2,49}$/;
const EMAIL_RX = /^[^@\s<>]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const PHONE_RX = /^\+?[0-9 ()-]{3,30}$/;
const EARLIEST_BIRTHDATE = '1900-01-01';

type FieldKey = 'givenName' | 'familyName' | 'identifier' | 'persona' | 'username' | 'email' | 'phone' | 'birthdate';
interface Form {
  givenName: string;
  familyName: string;
  identifier: string;
  persona: string;
  username: string;
  email: string;
  phone: string;
  birthdate: string;
}
const EMPTY: Form = { givenName: '', familyName: '', identifier: '', persona: '', username: '', email: '', phone: '', birthdate: '' };

/** The words for one refusal of one field (server code or the phone's own check). */
function fieldText(field: string | undefined, c: string, t: T): string {
  if (c === 'required') {
    switch (field) {
      case 'givenName':
        return t('staffErrGivenRequired', 'Enter the first name.');
      case 'familyName':
        return t('staffErrFamilyRequired', 'Enter the last name.');
      case 'identifier':
        return t('staffErrIdRequired', 'Enter the staff ID.');
      case 'persona':
        return t('staffErrRoleRequired', 'Choose a role.');
      default:
        return t('staffErrRequired', 'Fill in this field.');
    }
  }
  if (c === 'tooLong') {
    return t('staffErrTooLong', 'Keep it under 50 characters.');
  }
  if (c === 'duplicateIdentifier') {
    return t('staffErrDuplicateId', 'Another staff member already has this ID. Check the ID.');
  }
  if (c === 'usernameTaken') {
    return t('staffErrUsernameTaken', 'This username is already taken.');
  }
  if (c === 'roleNotAllowed') {
    return t('staffErrRoleNotAllowed', "This role can't be given here. Choose another role.");
  }
  if (c === 'roleNotAvailable') {
    return t('staffErrRoleNotAvailable', "This role isn't set up on this server. Ask your system administrator.");
  }
  switch (field) {
    case 'identifier':
      return t('staffErrIdChars', 'Use letters, numbers, spaces and . _ / - only. Start with a letter or number.');
    case 'username':
      return t('staffErrUsername', '3 to 50 lower-case letters, numbers and . _ - , starting with a letter.');
    case 'email':
      return issueText({ code: 'badEmail' }, t);
    case 'phone':
      return t('staffErrPhone', 'Use numbers, spaces, ( ) - and a + at the start.');
    case 'birthdate':
      return t('staffErrBirthdate', 'Enter a date between 1 Jan 1900 and today.');
    case 'givenName':
    case 'familyName':
      return t('staffErrNameChars', 'Remove the symbols < > { } [ ] \\ from the name.');
    default:
      return t('credErrInvalid', 'Something in the form is not right. Check it and try again.');
  }
}

const FIELD_OF: Record<string, FieldKey> = { duplicateIdentifier: 'identifier', usernameTaken: 'username', roleNotAllowed: 'persona', roleNotAvailable: 'persona' };

/** The phone's own checks (same rules as the server); empty = fine to send. */
export function checkStaffForm(f: Form, today = todayIso()): Array<CheckIssue> {
  const out: Array<CheckIssue> = [];
  const req = (k: FieldKey) => !f[k].trim() && out.push({ code: 'required', field: k });
  (['givenName', 'familyName'] as const).forEach((k) => {
    if (!req(k) && !NAME_RX.test(f[k].trim())) {
      out.push({ code: f[k].trim().length > 50 ? 'tooLong' : 'invalid', field: k });
    }
  });
  if (!req('identifier') && !ID_RX.test(f.identifier.trim())) {
    out.push({ code: f.identifier.trim().length > 50 ? 'tooLong' : 'invalid', field: 'identifier' });
  }
  req('persona');
  if (f.username.trim() && !USERNAME_RX.test(f.username.trim())) {
    out.push({ code: 'invalid', field: 'username' });
  }
  if (f.email.trim() && (f.email.trim().length > 255 || !EMAIL_RX.test(f.email.trim()))) {
    out.push({ code: 'invalid', field: 'email' });
  }
  if (f.phone.trim() && !PHONE_RX.test(f.phone.trim())) {
    out.push({ code: 'invalid', field: 'phone' });
  }
  if (f.birthdate && (!/^\d{4}-\d{2}-\d{2}$/.test(f.birthdate) || f.birthdate < EARLIEST_BIRTHDATE || f.birthdate > today)) {
    out.push({ code: 'invalid', field: 'birthdate' });
  }
  return out;
}

export interface AddStaffSheetProps {
  open: boolean;
  onClose: () => void;
  /** GET /staff-personas: the role chips (fixed server allow-list, never an admin role). */
  personas: TrackedResult<Array<StaffPersona>>;
  api: AddStaffApi;
  /** The stored staff member (with the one-time password). The caller shows NewLoginSheet. */
  onAdded: (reply: AddStaffReply) => void;
  /** The user closed the sheet before the answer and the person was added: the lists only. Never with the password. */
  onAddedLater?: (reply: AddStaffReply) => void;
  /** H19: open a possible duplicate's page (asked first: the form is dropped). Absent = the matches are only listed. */
  onOpenPerson?: (providerUuid: string) => void;
}

export function AddStaffSheet(props: AddStaffSheetProps) {
  return props.open ? <AddStaffSheetBody {...props} /> : null;
}

function AddStaffSheetBody({ onClose, personas, api, onAdded, onAddedLater, onOpenPerson }: AddStaffSheetProps) {
  const t = useCredT();
  // ADR 0014: one client uuid per sheet; a lost answer + Save again = the same staff member, never two
  const [uuid, setUuid] = useState(() => newClientUuid());
  const [f, setF] = useState<Form>(EMPTY);
  const [issues, setIssues] = useState<Array<CheckIssue>>([]);
  const [top, setTop] = useState<string | null>(null);
  const [duplicates, setDuplicates] = useState<Array<StaffDuplicate> | null>(null);
  const [suggestion, setSuggestion] = useState<string | null>(null);
  // 1.9.4 `saveFailed`: core / the database refused the store, nothing was stored ('password' = the server's password rules refused the generated temporary password)
  const [storeFailed, setStoreFailed] = useState<'save' | 'password' | null>(null);
  const [busy, setBusy] = useState(false);
  const lastConfirm = useRef(false);
  const sending = useRef(false);
  const userTypedUsername = useRef(false);
  const asked = useRef('');
  const live = useRef(true);
  // BUG-0396: a refused save is brought into view and takes the focus (the alerts are above the fold of a long sheet)
  const alerts = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const [failure, setFailure] = useState<{ at: 'alert' | 'field' } | null>(null);
  useEffect(() => {
    if (!failure) {
      return;
    }
    const el =
      failure.at === 'alert'
        ? alerts.current?.querySelector<HTMLElement>('[role="alert"]')
        : formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid] button');
    el?.scrollIntoView?.({ block: 'center' });
    el?.focus({ preventScroll: true });
  }, [failure]);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  const dirty = Object.values(f).some((v) => v.trim() !== '');
  const [unsure, setUnsure] = useState(false); // an earlier tap may have added them
  const save = useStaffSave(`${f.givenName.trim()} ${f.familyName.trim()}`.trim(), staffPage(uuid));
  // H3 / BUG-0475: leaving is always possible. Closing drops the reply, and with it the one-time password, so it asks first
  const guard = useDiscardGuard(
    dirty,
    onClose,
    busy
      ? {
          title: t('staffLeaveSavingQ', 'Close before the answer?'),
          body: t('staffLeaveSavingNote', 'The temporary password is shown only here, once. If you close now, nobody will see it, and your clinic admin must reset it.'),
          keep: t('staffKeepWaiting', 'Keep waiting'),
          leave: t('close', 'Close'),
          leaveSpoken: t('staffCloseNoPassword', 'Close without the password'),
        }
      : unsure
        ? unsureCloseCopy(t)
        : undefined,
  );
  const requestClose = guard.requestClose;
  // H19: "tap one to check": the same question before the form is dropped
  const match = useRef('');
  const openGuard = useDiscardGuard(dirty, () => onOpenPerson?.(match.current), unsure ? unsureCloseCopy(t) : undefined);
  const ordering = useRoleOrdering(f.persona);
  const set = (k: FieldKey, v: string) => {
    setF((x) => ({ ...x, [k]: v }));
    setIssues((l) => l.filter((i) => i.field !== k));
    if (k === 'givenName' || k === 'familyName' || k === 'birthdate') {
      setDuplicates(null);
    }
  };

  // the server's free username for these names, once both are in; never over what the user typed
  const askSuggestion = async () => {
    const g = f.givenName.trim();
    const fam = f.familyName.trim();
    const key = `${g}\u0000${fam}`;
    if (!g || !fam || userTypedUsername.current || asked.current === key) {
      return;
    }
    asked.current = key;
    const s = await api.suggest(g, fam);
    if (live.current && s && !userTypedUsername.current && asked.current === key) {
      setF((x) => ({ ...x, username: s }));
    }
  };

  const errOf = (k: FieldKey) => {
    const i = issues.find((x) => (x.field ?? FIELD_OF[x.code]) === k);
    return i ? fieldText(k, i.code, t) : undefined;
  };

  const send = async (confirmDuplicate: boolean) => {
    if (sending.current) {
      return;
    }
    const own = checkStaffForm(f);
    if (own.length) {
      setIssues(own);
      setTop(null);
      setStoreFailed(null);
      setFailure({ at: 'field' });
      return;
    }
    sending.current = true;
    lastConfirm.current = confirmDuplicate;
    setBusy(true);
    setTop(null);
    setStoreFailed(null);
    setIssues([]);
    setSuggestion(null);
    const v = (s: string) => (s.trim() ? s.trim() : undefined);
    const body: AddStaffBody = Object.fromEntries(
      Object.entries({
        uuid,
        givenName: f.givenName.trim(),
        familyName: f.familyName.trim(),
        identifier: f.identifier.trim(),
        persona: f.persona,
        username: v(f.username.toLowerCase()),
        email: v(f.email),
        phone: v(f.phone),
        birthdate: f.birthdate || undefined,
        confirmDuplicate: confirmDuplicate || undefined,
      }).filter(([, x]) => x !== undefined),
    ) as unknown as AddStaffBody;
    try {
      await save(
        {
          key: `staff:${uuid}`,
          what: t('staffNew', 'New staff member'),
          typed: typedLines([`${body.givenName} ${body.familyName}`, body.identifier, body.username, body.email, body.phone, body.birthdate ? dateText(body.birthdate) : null]),
          unsure: t('staffUnsureLeft', 'The server did not answer, so the login may exist. Look for them on the staff list before you add them again. If they are there, ask your clinic admin to reset their password.'),
        },
        async () => {
          const r = await api.add(body);
          if (live.current) {
            onAdded(r);
            return;
          }
          // The user left: the password is dropped here and now. It goes into no message, list or memory.
          const { username } = r.account;
          onAddedLater?.({ ...r, account: { ...r.account, temporaryPassword: null } });
          throw new PartlySaved(
            username
              ? t('staffLeftReset', 'The login {{username}} was created, but its temporary password was not shown and is gone. Ask your clinic admin to reset the password.', { username })
              : t('staffLeftResetNoName', 'The login was created, but its temporary password was not shown and is gone. Ask your clinic admin to reset the password.'),
          );
        },
        () => live.current,
      );
    } catch (e) {
      if (!live.current) {
        return;
      }
      setUnsure((u) => u || isNotConfirmed(e));
      const ce = e instanceof CredError ? e : new CredError('failed');
      if (ce.kind !== 'signIn') {
        setFailure({ at: 'alert' }); // signed out: the sign-in sheet is on top and keeps the focus
      }
      if (ce.kind === 'invalid') {
        const list = ce.issues.map((i) => ({ ...i, field: i.field ?? FIELD_OF[i.code] }));
        if (list.some((i) => i.code === 'possibleDuplicate')) {
          setDuplicates(ce.detail?.duplicates ?? []);
        } else {
          setDuplicates(null);
        }
        if (list.some((i) => i.code === 'uuidUsed')) {
          setUuid(newClientUuid()); // the id is someone else's: a fresh one for the next tap (nothing was stored)
        }
        setSuggestion(ce.detail?.suggestion ?? null);
        const failedStore = list.find((i) => i.code === 'saveFailed');
        if (failedStore) {
          // the server's fixed text (never core's) only tells the two causes apart; the uuid stays, so a late commit replays on Try again
          setStoreFailed(/password rules/i.test(failedStore.message ?? '') ? 'password' : 'save');
        }
        const fieldIssues = list.filter((i) => i.field && i.code !== 'possibleDuplicate' && i.code !== 'saveFailed');
        const others = list.filter((i) => !i.field && i.code !== 'possibleDuplicate' && i.code !== 'saveFailed');
        setIssues(fieldIssues);
        setTop(
          others.length
            ? Array.from(
                new Set(
                  others.map((i) =>
                    i.code === 'notConfigured'
                      ? t('staffErrNotConfigured', 'Adding staff is not set up on this server yet. Ask your system administrator.')
                      : i.code === 'uuidUsed'
                        ? t('staffErrUuidUsed', 'Something clashed on the server. Tap Add staff member again.')
                        : issueText(i, t, t('staffErrRefused', "The staff member wasn't added. The server didn't accept it. Check the details and try again. If it happens again, ask your system administrator.")),
                  ),
                ),
              ).join(' ')
            : fieldIssues.length
              ? t('staffFixFields', 'Fix the fields marked below, then tap Add staff member.')
              : null,
        );
      } else {
        setDuplicates(null);
        setTop(
          ce.kind === 'forbidden'
            ? t('staffErrForbidden', "You don't have access to add staff. Ask your clinic admin.")
            : ce.kind === 'signIn'
              ? t('staffErrSignIn', "Sign in again, then tap Add staff member again. It is sent once, so they won't be added twice.")
              : isNotConfirmed(e)
                ? t('staffErrUnsure', 'Not confirmed. The server did not answer, so they may already be added. Your entries are kept. Tap Add staff member again: it checks first and never adds them twice.')
                : t('credSaveFailed', "Didn't save. Check the connection and try again."),
        );
      }
    } finally {
      sending.current = false;
      if (live.current) {
        setBusy(false);
      }
    }
  };

  const roles = personas.data ?? [];
  const today = todayIso();
  return (
    <>
      <Sheet
        open
        onClose={requestClose}
        title={t('staffAdd', 'Add staff member')}
        kicker={t('credentialing', 'Credentialing')}
        footer={
          <>
            <Button onClick={requestClose}>
              {busy ? t('close', 'Close') : t('cancel', 'Cancel')}
            </Button>
            <Button variant="primary" onClick={() => send(false)} disabled={busy || !personas.data}>
              {busy ? t('saving', 'Saving…') : t('staffAdd', 'Add staff member')}
            </Button>
          </>
        }
      >
        <div className={styles.form} ref={formRef}>
          <p className={kitStyles.small}>
            {ordering === 'none'
              ? t('staffAddNoteNoOrders', 'This makes their staff record and their sign-in. This role doesn’t place orders.')
              : t('staffAddNote', 'This makes their staff record and their sign-in. They can’t order until you mark them credentialed.')}
          </p>
          {top || storeFailed || duplicates ? (
            <div className={styles.form} ref={alerts}>
              {top ? <Alert level="critical" role="alert" tabIndex={-1} title={top} /> : null}
              {storeFailed ? (
                <Alert
                  level="critical"
                  role="alert"
                  tabIndex={-1}
                  aria-label={t('staffErrSaveFailed', "The staff member wasn't added. Nothing was saved.")}
                  title={t('staffErrSaveFailed', "The staff member wasn't added. Nothing was saved.")}
                  actions={
                    <Button variant="secondary" onClick={() => send(lastConfirm.current)} disabled={busy}>
                      {t('tryAgain', 'Try again')}
                    </Button>
                  }
                >
                  <p>
                    {storeFailed === 'password'
                      ? t('staffErrPasswordRules', "This server's password rules refused the temporary password it made. Try again. If it happens again, ask your clinic admin to check the password settings.")
                      : t('staffErrSaveFailedNext', "Try again. It is sent once, so they won't be added twice. If it happens again, ask your system administrator.")}
                  </p>
                </Alert>
              ) : null}
              {duplicates ? (
                <Alert
                  level="warning"
                  role="alert"
                  tabIndex={-1}
                  aria-label={t('staffDupTitle', 'This person may already be here')}
                  title={t('staffDupTitle', 'This person may already be here')}
                  actions={
                    <Button variant="secondary" onClick={() => send(true)} disabled={busy}>
                      {t('staffAddAnyway', 'Add anyway')}
                    </Button>
                  }
                >
                  <p>
                    {onOpenPerson && duplicates.length
                      ? t('staffDupNoteTap', 'Staff with the same name and date of birth. Nothing was added. Tap one to check, or add anyway if this is a different person.')
                      : t('staffDupNoteCheck', 'Staff with the same name and date of birth. Nothing was added. Add anyway if this is a different person.')}
                  </p>
                  {duplicates.length ? (
                    <List label={t('staffDupList', 'Possible matches')}>
                      {duplicates.map((d) => (
                        <ListRow
                          key={d.provider.uuid}
                          title={d.provider.display}
                          subtitle={[
                            d.provider.identifier,
                            d.birthdate ? t('staffBorn', 'born {{date}}', { date: dateText(d.birthdate) }) : null,
                            d.active === false ? t('credOrderingDeactivated', 'Deactivated') : t('credWorkingHere', 'Working here'),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                          extra={
                            d.active === false ? (
                              <span className={kitStyles.small}>{t('staffDupInactive', 'They were deactivated. You may only need to reactivate them.')}</span>
                            ) : undefined
                          }
                          end={onOpenPerson ? <ChevronIcon /> : undefined}
                          onClick={
                            onOpenPerson
                              ? () => {
                                  if (!busy) {
                                    match.current = d.provider.uuid;
                                    openGuard.requestClose();
                                  }
                                }
                              : undefined
                          }
                        />
                      ))}
                    </List>
                  ) : null}
                </Alert>
              ) : null}
            </div>
          ) : null}
          <Field
            label={t('staffGivenName', 'First name')}
            value={f.givenName}
            maxLength={50}
            autoComplete="off"
            autoCapitalize="words"
            onChange={(e) => set('givenName', e.target.value)}
            onBlur={askSuggestion}
            disabled={busy}
            error={errOf('givenName')}
          />
          <Field
            label={t('staffFamilyName', 'Last name')}
            value={f.familyName}
            maxLength={50}
            autoComplete="off"
            autoCapitalize="words"
            onChange={(e) => set('familyName', e.target.value)}
            onBlur={askSuggestion}
            disabled={busy}
            error={errOf('familyName')}
          />
          <Field
            label={t('staffId', 'Staff ID')}
            value={f.identifier}
            maxLength={50}
            autoComplete="off"
            autoCapitalize="characters"
            onChange={(e) => set('identifier', e.target.value)}
            disabled={busy}
            error={errOf('identifier')}
            hint={t('staffIdHint', 'Employee or provider number, e.g. DR-0042.')}
          />
          {personas.error ? (
            <SectionError message={t('staffRolesFailed', "The roles didn't load, so you can't add staff yet. Try again.")} onRetry={personas.retry} error={personas.error} />
          ) : !personas.data ? (
            <SkeletonList rows={1} label={t('staffRolesLoading', 'Loading roles')} />
          ) : roles.length === 0 ? (
            <Alert level="neutral" title={t('staffNoRoles', 'No roles can be given on this server. Ask your system administrator.')} />
          ) : (
            <ChipChoices<string>
              label={t('staffRole', 'Role')}
              options={roles.map((p) => ({ key: p.key, label: p.category }))}
              value={f.persona || undefined}
              onChange={(k) => set('persona', k)}
              error={errOf('persona')}
            />
          )}
          <Field
            label={t('staffUsername', 'Username')}
            value={f.username}
            maxLength={50}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            onChange={(e) => {
              userTypedUsername.current = true;
              setSuggestion(null);
              set('username', e.target.value);
            }}
            disabled={busy}
            error={errOf('username')}
            hint={t('staffUsernameHint', 'They sign in with this. Suggested from the name; you can change it.')}
            below={
              suggestion ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    userTypedUsername.current = true;
                    set('username', suggestion);
                    setSuggestion(null);
                  }}
                >
                  {t('staffUseSuggestion', 'Use {{name}}', { name: suggestion })}
                </Button>
              ) : undefined
            }
          />
          <Field
            label={t('staffEmail', 'Email')}
            type="email"
            inputMode="email"
            autoComplete="off"
            value={f.email}
            maxLength={255}
            onChange={(e) => set('email', e.target.value)}
            disabled={busy}
            error={errOf('email')}
            hint={t('credOptional', 'Optional')}
          />
          <Field
            label={t('staffPhone', 'Phone')}
            type="tel"
            inputMode="tel"
            autoComplete="off"
            value={f.phone}
            maxLength={30}
            onChange={(e) => set('phone', e.target.value)}
            disabled={busy}
            error={errOf('phone')}
            hint={t('credOptional', 'Optional')}
          />
          <Field
            label={t('staffBirthdate', 'Date of birth')}
            type="date"
            min={EARLIEST_BIRTHDATE}
            max={today}
            value={f.birthdate}
            onChange={(e) => set('birthdate', e.target.value)}
            disabled={busy}
            error={errOf('birthdate')}
            hint={t('staffBirthdateHint', 'Optional. Helps catch the same person added twice.')}
          />
        </div>
      </Sheet>
      {guard.prompt}
      {openGuard.prompt}
    </>
  );
}

// ---------------------------------------------------------------- the one-time password

/**
 * Shown once, right after Add staff member: the username and the temporary password, with Copy. The password is only
 * in `reply` (the caller's state, dropped on Done / close); it is never put in storage, the URL, the SWR cache or a log.
 * H3: while it is on screen only Done closes at once; X, a tap outside, a swipe, Escape and system Back ask first.
 */
// SEC[P2|SECRETS|SEC-1862]: Copy password puts the temporary password on the system clipboard, where other apps and clipboard history can read it and nothing clears it; the sheet also shows it in clear (screenshots, shoulder surfing). Decide clipboard auto-clear / no-copy and FLAG_SECURE (Capacitor) for this sheet before production (owner: security + humanizer)
export function NewLoginSheet({ reply, onDone }: { reply: AddStaffReply; onDone: () => void }) {
  const t = useCredT();
  const [copied, setCopied] = useState<'no' | 'yes' | 'failed'>('no');
  const pwd = reply.account.temporaryPassword;
  const name = reply.provider.display;
  const guard = useDiscardGuard(Boolean(pwd), onDone, {
    title: t('staffLosePasswordQ', 'Close without the password?'),
    keep: t('keepItOpen', 'Keep it open'),
    leave: t('close', 'Close'),
    leaveSpoken: t('staffCloseNoPassword', 'Close without the password'),
    body: t('staffLosePasswordNote', "It can't be shown again. Copy it or write it down first."),
  });
  const ordering = useRoleOrdering(reply.account.persona);
  const copy = async () => {
    try {
      if (!pwd || !navigator.clipboard?.writeText) {
        throw new Error('no clipboard');
      }
      await navigator.clipboard.writeText(pwd);
      setCopied('yes');
    } catch {
      setCopied('failed');
    }
  };
  const contactLost = reply.warnings.some((w) => w.code === 'contactNotStored');
  return (
    <>
      <Sheet
        open
        onClose={guard.requestClose}
        title={reply.created ? t('staffAddedTitle', '{{name}} is added', { name }) : t('staffAlreadyTitle', '{{name}} was already added', { name })}
        kicker={t('credentialing', 'Credentialing')}
        footer={
          <Button variant="primary" block onClick={onDone}>
            {t('staffOpenPage', 'Done, open their page')}
          </Button>
        }
      >
        <div className={styles.form}>
          {pwd ? (
            <>
              <p className={kitStyles.small}>{t('staffGiveLogin', 'Give them this sign-in in person.')}</p>
              <dl className={styles.facts}>
                <div>
                  <dt>{t('staffUsername', 'Username')}</dt>
                  <dd>{reply.account.username}</dd>
                </div>
                <div>
                  <dt>{t('staffTempPassword', 'Temporary password')}</dt>
                  <dd className={styles.secret} translate="no" data-private="">
                    {pwd}
                  </dd>
                </div>
              </dl>
              <Button variant="secondary" block onClick={copy}>
                {copied === 'yes' ? t('staffCopied', 'Copied') : t('staffCopy', 'Copy password')}
              </Button>
              {copied === 'failed' ? <p className={kitStyles.small} role="status">{t('staffCopyFailed', "Couldn't copy. Write it down instead.")}</p> : null}
              <Alert level="info" title={t('staffMustChange', 'They must change it at first sign-in.')}>
                {t('staffShownOnce', 'The password is shown only this once. It is not kept on this phone. If it is lost, ask your clinic admin to reset it.')}
              </Alert>
            </>
          ) : (
            <Alert level="info" title={t('staffAlreadyAdded', 'This staff member was already added: your first tap reached the server.')}>
              {!reply.account.username
                ? t('staffNoPasswordNoName', 'The temporary password can’t be shown again. Ask your clinic admin to reset it and to tell you the username.')
                : t('staffNoPasswordAgain', 'Username {{username}}. The temporary password can’t be shown again. Ask your clinic admin to reset it.', {
                username: reply.account.username,
              })}
            </Alert>
          )}
          <p className={kitStyles.small}>
            {ordering === 'none'
              ? t('staffRoleNoOrders', 'This role doesn’t place orders.')
              : t('staffOrderingOff', 'Ordering: Not credentialed. They can’t sign or send orders until you mark them credentialed.')}
          </p>
          {reply.changedSince ? (
            <Alert level="warning" title={t('staffChangedSince', 'What you changed after the first tap is not saved. Check their details with your clinic admin.')} />
          ) : null}
          {contactLost ? <p className={kitStyles.small}>{t('staffContactNotStored', "The email and phone weren't stored on this server. Add them later in their account.")}</p> : null}
        </div>
      </Sheet>
      {guard.prompt}
    </>
  );
}

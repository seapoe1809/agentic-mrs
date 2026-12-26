/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { useTranslation } from '../utils/i18n';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import classNames from 'classnames';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Field, List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import { Avatar, Button, Card, kitStyles } from '../kit/primitives.component';
import { Sheet } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import { MailIcon, PlusIcon, SendIcon } from '../shell/icons.component';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { ClientUuidError } from '../utils/client-uuid';
import { isNotConfirmed } from '../utils/settle';
import { FirstMessageArrived, type RelayStatus, messagesStore, useMessagesState } from './messages-store';
import { type Colleague, type ColleagueDirectory, COLLEAGUE_MIN_CHARS, type SenderName, createMyIdentity, makeReachable, rememberColleague, rememberedColleague, useColleagueSearch, useColleagues, useMissingColleagues, useMyIdentity } from './messaging.resource';
import { type DirectMessage, type Thread, MAX_TEXT, chartLink, groupThreads, mailtoHref, npubFromPubkey, pubkeyFromNpub, relayWsUrl, splitChartLinks } from './nostr';
import styles from './messages.scss';
import { useShowButton } from '../shell/buttons';

/**
 * Messages (TASK-0021): clinician-to-clinician texts, end-to-end encrypted over Nostr (NIP-17), and Email via mailto:.
 * Screens: inbox (threads by colleague, unread), thread (bubbles + compose), colleague picker (compose / about a patient).
 * Nothing is sent without the human tapping Send; the assistant only prefills the composer.
 */

/** Route state for /messages/:pubkey (from the picker, "Message about this patient" or the assistant). */
export interface MessageDraftState {
  messageDraft?: { text?: string; patientUuid?: string; fromAssistant?: boolean };
}

/** `unsure`: the reply about the new key was lost, so messaging may be set up already. */
export type IdentityState = 'ready' | 'creating' | 'no-provider' | 'failed' | 'unsure';

const nameWords = (m: SenderName, t: ReturnType<typeof useTranslation>['t']) =>
  m === 'loading' ? t('senderLoading', 'Loading name…') : m === 'failed' ? t('senderFailed', "Name didn't load") : t('unknownSender', 'Unknown sender');

const timeLabel = (at: number, now: Date, t: ReturnType<typeof useTranslation>['t']) => {
  const d = dayjs.unix(at);
  return d.isSame(now, 'day') ? d.format('HH:mm') : d.isSame(dayjs(now).subtract(1, 'day'), 'day') ? t('yesterday', 'Yesterday') : d.format('D MMM');
};

function RelayLine({ status, online, onRetry }: { status: RelayStatus; online: boolean; onRetry: () => void }) {
  const { t } = useTranslation();
  if (!online) {
    return null; // the shell shows the offline banner
  }
  if (status === 'offline') {
    return (
      <Alert
        level="warning"
        role="status"
        title={t('relayDown', "Messages can't connect right now.")}
        actions={
          <Button size="sm" onClick={onRetry}>
            {t('tryAgain', 'Try again')}
          </Button>
        }
      >
        {t('relayDownBody', 'New messages arrive when the connection is back. You can still email a colleague.')}
      </Alert>
    );
  }
  if (status === 'connecting' || status === 'idle') {
    return (
      <p className={kitStyles.small} role="status">
        {t('relayConnecting', 'Connecting to messages…')}
      </p>
    );
  }
  return null;
}

/** BUG-0526: colleagues cannot (surely) write to this person. Never left out while that is so. */
function ListedNotice({ listed, checking, onRetry }: { listed: boolean | 'unsure'; checking?: boolean; onRetry?: () => void }) {
  const { t } = useTranslation();
  if (listed === true) {
    return null;
  }
  return (
    <Alert
      level="warning"
      role="status"
      title={listed === 'unsure' ? t('listedUnsure', 'It is not confirmed that colleagues can find you.') : t('notListed', 'Colleagues can’t find you yet.')}
      actions={
        onRetry ? (
          <Button size="sm" onClick={onRetry} disabled={checking}>
            {checking ? t('checking', 'Checking…') : t('tryAgain', 'Try again')}
          </Button>
        ) : undefined
      }
    >
      {listed === 'unsure'
        ? t('listedUnsureBody', 'The server did not answer. You can read and send messages, but a colleague may not be able to write to you first. Try again.')
        : t('notListedBody', 'You can read and send messages. So colleagues can write to you first, ask your clinic admin to turn on messages for you.')}
    </Alert>
  );
}

// ---------------- colleague picker ----------------

export function ColleaguePicker({
  open,
  onClose,
  colleagues,
  online = true,
  me,
  initialQuery = '',
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  /** The first page; `more` when there are others: then typing searches on the server (BUG-0463). */
  colleagues: ColleagueDirectory;
  online?: boolean;
  me?: string;
  initialQuery?: string;
  onPick: (c: Colleague) => void;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState(initialQuery);
  useEffect(() => {
    if (open) {
      setQ(initialQuery);
    }
  }, [open, initialQuery]);
  const list = (colleagues.data ?? []).filter((c) => c.pubkey !== me);
  const needle = q.trim().toLowerCase().replace(/^dr\.?\s+/, '');
  // the first page is everybody: search in it, ask nothing. Not everybody, or not here (yet): the server searches too
  const partial = !colleagues.data || Boolean(colleagues.more);
  const search = useColleagueSearch(needle, { enabled: open && partial, online });
  const here = needle ? list.filter((c) => `${c.name} ${c.identifier} ${c.category ?? ''}`.toLowerCase().includes(needle)) : list;
  const found = search.results.filter((c) => c.pubkey !== me);
  const foundIds = new Set(found.map((c) => c.providerUuid));
  const shown = found.length ? [...found, ...here.filter((c) => !foundIds.has(c.providerUuid))].sort((a, b) => a.name.localeCompare(b.name)) : here;
  // the server searches names and IDs; a role is found on the first page only
  const roleGap = Boolean(colleagues.more) && search.status === 'ready' && here.some((c) => !foundIds.has(c.providerUuid));
  const asking = needle.length >= COLLEAGUE_MIN_CHARS && partial;
  const note =
    search.status === 'loading' && colleagues.data
      ? t('searching', 'Searching…')
      : search.status === 'offline'
        ? t('colleagueOffline', 'You are offline, so only the colleagues already on this phone are searched.')
        : search.more
          ? t('colleagueMoreMatch', 'More people match. Type more of the name or the ID.')
          : roleGap || (colleagues.more && search.status === 'ready' && !shown.length)
            ? t('colleagueRoleNote', 'Roles are searched in the first {{n}} colleagues only. To find anyone else, type a name or an ID.', { n: list.length })
            : colleagues.more && !asking
              ? t('colleagueFirstPage', 'Only the first {{n}} colleagues are listed. To find anyone else, type at least 2 letters of a name or an ID.', { n: list.length })
              : null;
  return (
    <Sheet open={open} onClose={onClose} title={t('newMessage', 'New message')} kicker={t('chooseColleague', 'Choose a colleague')}>
      <Field label={t('searchColleagues', 'Search colleagues')} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('colleaguePh', 'Name, ID or role')} autoComplete="off" />
      {/* always there, so a screen reader hears the change */}
      <p className={note ? kitStyles.small : kitStyles.srOnly} role="status" data-testid="colleague-note">
        {note}
      </p>
      {search.status === 'error' ? (
        <SectionError message={t('colleagueSearchFailed', "The search didn't work, so someone may be missing. Try again.")} onRetry={search.retry} />
      ) : null}
      {colleagues.error && !asking ? (
        <SectionError message={t('colleaguesFailed', "The staff list didn't load. Try again.")} onRetry={colleagues.retry} error={colleagues.error} />
      ) : !shown.length && ((!colleagues.data && !asking) || search.status === 'loading' || (colleagues.behind && !colleagues.error)) ? (
        <SkeletonList rows={3} label={t('loadingColleagues', 'Loading colleagues')} />
      ) : !shown.length && (search.status === 'error' || (search.status === 'offline' && !colleagues.data)) ? null : shown.length === 0 ? (
        <EmptyLine>{t('noColleagues', 'No colleague matches.')}</EmptyLine>
      ) : (
        <List label={t('colleagues', 'Colleagues')}>
          {shown.map((c) => (
            <ListRow
              key={c.providerUuid}
              lead={<Avatar name={c.name} toneKey={c.providerUuid} />}
              title={c.name}
              subtitle={[c.category, c.identifier].filter(Boolean).join(' · ')}
              extra={
                c.pubkey ? undefined : (
                  <AlertBadge level="neutral">{c.email ? t('emailOnly', 'Email only') : t('cantReachYet', "Can't be reached here yet")}</AlertBadge>
                )
              }
              // BUG-0432: no messages and no email = nothing to open, so the row is plain text, not a button
              onClick={c.pubkey || c.email ? () => onPick(c) : undefined}
            />
          ))}
        </List>
      )}
    </Sheet>
  );
}

// ---------------- inbox ----------------

export interface InboxViewProps {
  identity: IdentityState;
  listed?: boolean | 'unsure';
  threads: Array<Thread>;
  loaded: boolean;
  status: RelayStatus;
  online: boolean;
  colleagues: TrackedResult<Array<Colleague>>;
  /** People who are not on the first page (useMissingColleagues). Absent = the first page is everybody. */
  others?: Pick<ReturnType<typeof useMissingColleagues>, 'find' | 'missing' | 'failed' | 'retry'>;
  me?: string;
  onOpen: (peer: string) => void;
  onCompose: () => void;
  onRetry: () => void;
  onRetryIdentity: () => void;
  /** The address on the staff record is being sent again. */
  checking?: boolean;
  onRetryListed?: () => void;
  now?: Date;
}

export function MessagesInboxView({ identity, listed = true, threads, loaded, status, online, colleagues, others, onOpen, onCompose, onRetry, onRetryIdentity, checking, onRetryListed, now = new Date() }: InboxViewProps) {
  const { t } = useTranslation();
  const showButton = useShowButton();
  const byKey = useMemo(() => new Map((colleagues.data ?? []).filter((c) => c.pubkey).map((c) => [c.pubkey!, c])), [colleagues.data]);
  const unread = threads.reduce((n, th) => n + th.unread, 0);
  return (
    <AppShell
      title={t('messages', 'Messages')}
      crumb={unread ? t('unreadCount', '{{count}} unread', { count: unread }) : t('messagesCrumb', 'Colleagues')}
      fab={
        identity === 'ready' && showButton('message.new') ? (
          <Button variant="primary" onClick={onCompose}>
            <PlusIcon />
            {t('newMessage', 'New message')}
          </Button>
        ) : undefined
      }
    >
      {identity === 'creating' ? (
        <p className={kitStyles.small} role="status">
          {t('settingUpMessaging', 'Setting up secure messaging on this account…')}
        </p>
      ) : identity === 'no-provider' ? (
        <Alert level="info" title={t('needProvider', 'Messaging is for clinic staff with a provider record.')}>
          {t('needProviderBody', 'Ask your clinic admin to add one for your account.')}
        </Alert>
      ) : identity === 'unsure' ? (
        <Alert
          level="warning"
          role="alert"
          title={t('identityUnsure', 'Not confirmed. The server did not answer.')}
          actions={
            <Button size="sm" onClick={onRetryIdentity}>
              {t('tryAgain', 'Try again')}
            </Button>
          }
        >
          {t('identityUnsureBody', 'Messaging may already be set up for your account. Try again: the phone checks first.')}
        </Alert>
      ) : identity === 'failed' ? (
        <Alert
          level="warning"
          role="alert"
          title={t('identityFailed', "Messaging couldn't be set up for your account.")}
          actions={
            <Button size="sm" onClick={onRetryIdentity}>
              {t('tryAgain', 'Try again')}
            </Button>
          }
        >
          {t('identityFailedBody', 'Check the connection and try again. If it keeps failing, ask your clinic admin.')}
        </Alert>
      ) : (
        <>
          <ListedNotice listed={listed} checking={checking} onRetry={onRetryListed} />
          <RelayLine status={status} online={online} onRetry={onRetry} />
          <p className={styles.e2e}>{t('e2eNote', 'Texts are end-to-end encrypted. Share only what your colleague needs; link a chart instead of copying it.')}</p>
          <Section title={t('conversations', 'Conversations')} meta={threads.length ? String(threads.length) : undefined}>
            {others?.failed && threads.length ? (
              <SectionError message={t('senderNamesFailed', "Some names didn't load. Try again.")} onRetry={others.retry} />
            ) : null}
            {threads.length === 0 && (!online || status === 'offline') ? (
              <EmptyLine always>{t('messagesNotLoaded', "Your messages can't be shown until the connection is back.")}</EmptyLine>
            ) : threads.length === 0 && (!loaded || status !== 'connected') ? (
              <SkeletonList rows={3} label={t('loadingMessages', 'Loading messages')} />
            ) : threads.length === 0 ? (
              <EmptyLine
                action={
                  showButton('message.new') ? (
                    <Button variant="ghost" onClick={onCompose}>
                      {t('startConversation', 'Message a colleague')}
                    </Button>
                  ) : undefined
                }
              >
                {t('noMessages', 'No messages yet.')}
              </EmptyLine>
            ) : (
              <List label={t('conversations', 'Conversations')}>
                {threads.map((th) => {
                  const c = byKey.get(th.peer) ?? rememberedColleague(th.peer) ?? others?.find(th.peer);
                  const name = c?.name ?? nameWords(others?.missing(th.peer) ?? 'unknown', t);
                  const preview = `${th.last.mine ? t('youPrefix', 'You: ') : ''}${th.last.text.replace(/\s+/g, ' ')}`;
                  return (
                    <ListRow
                      key={th.peer}
                      lead={<Avatar name={name} toneKey={c?.providerUuid ?? th.peer} />}
                      title={name}
                      subtitle={preview.length > 80 ? `${preview.slice(0, 77)}…` : preview}
                      end={timeLabel(th.last.at, now, t)}
                      extra={th.unread ? <AlertBadge level="info">{t('unreadCount', '{{count}} unread', { count: th.unread })}</AlertBadge> : undefined}
                      onClick={() => onOpen(th.peer)}
                      ariaLabel={`${name}${th.unread ? `, ${t('unreadCount', '{{count}} unread', { count: th.unread })}` : ''}: ${preview}`}
                    />
                  );
                })}
              </List>
            )}
          </Section>
        </>
      )}
    </AppShell>
  );
}

// ---------------- thread ----------------

function MessageText({ text, onOpenChart }: { text: string; onOpenChart: (uuid: string) => void }) {
  const { t } = useTranslation();
  return (
    <>
      {splitChartLinks(text).map((p, i) =>
        p.kind === 'text' ? (
          <React.Fragment key={i}>{p.text}</React.Fragment>
        ) : (
          <button key={i} type="button" className={styles.chartLink} onClick={() => onOpenChart(p.patientUuid)}>
            {t('openLinkedChart', 'Open patient chart')}
          </button>
        ),
      )}
    </>
  );
}

export interface ThreadViewProps {
  peer: string;
  colleague?: Colleague;
  /** Why there is no `colleague`. */
  nameless?: SenderName;
  /** The history from the relay is here: only then "no messages yet" is true. */
  loaded?: boolean;
  messages: Array<DirectMessage>;
  status: RelayStatus;
  online: boolean;
  myName: string;
  draft?: MessageDraftState['messageDraft'];
  onSend: (text: string) => Promise<void>;
  onRetry: () => void;
  onOpenChart: (patientUuid: string) => void;
  /** Shown above the conversation, e.g. that colleagues cannot find you. */
  notice?: React.ReactNode;
  now?: Date;
}

export function ThreadView({ peer, colleague, nameless = 'unknown', loaded = true, messages, status, online, myName, draft, onSend, onRetry, onOpenChart, notice, now = new Date() }: ThreadViewProps) {
  const { t } = useTranslation();
  const showButton = useShowButton();
  const [text, setText] = useState(draft?.text ?? '');
  const [patientUuid, setPatientUuid] = useState(draft?.patientUuid);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<'not-sent' | 'unsure' | 'first' | null>(null);
  const fieldId = useId();
  const end = useRef<HTMLDivElement>(null);
  const name = colleague?.name ?? nameWords(nameless, t);
  const canSend = online && status === 'connected' && !sending && (text.trim().length > 0 || Boolean(patientUuid));
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' });
  }, [messages.length]);

  const send = async () => {
    if (!canSend) {
      return;
    }
    const body = [text.trim(), patientUuid ? chartLink(patientUuid) : ''].filter(Boolean).join('\n');
    if (body.length > MAX_TEXT) {
      setError('not-sent');
      return;
    }
    setSending(true);
    setError(null);
    try {
      await onSend(body);
      setText('');
      setPatientUuid(undefined);
    } catch (e) {
      setError(e instanceof FirstMessageArrived ? 'first' : e instanceof ClientUuidError && e.unchecked ? 'unsure' : 'not-sent');
    } finally {
      setSending(false);
    }
  };

  const subject = t('emailSubject', 'Message from {{name}}', { name: myName || t('aColleague', 'a colleague') });
  return (
    <AppShell
      title={name}
      crumb={colleague?.category ?? t('messages', 'Messages')}
      back={{ label: t('backToMessages', 'Back to messages'), to: '/messages' }}
      actionBar={
        <div className={styles.composer}>
          {patientUuid ? (
            <div className={styles.attachment}>
              <span>{t('chartLinkAttached', 'Patient chart link attached (link only, no chart details)')}</span>
              <Button size="sm" variant="ghost" onClick={() => setPatientUuid(undefined)}>
                {t('remove', 'Remove')}
              </Button>
            </div>
          ) : null}
          <div className={styles.composeRow}>
            <label htmlFor={fieldId} className={kitStyles.srOnly}>
              {t('messageTo', 'Message to {{name}}', { name })}
            </label>
            <textarea
              id={fieldId}
              className={styles.input}
              rows={1}
              maxLength={MAX_TEXT}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t('messagePh', 'Message')}
              disabled={sending}
            />
            {showButton('message.send') ? (
            <Button variant="primary" iconOnly onClick={send} disabled={!canSend} aria-label={sending ? t('sending', 'Sending…') : t('send', 'Send')}>
              <SendIcon />
            </Button>
            ) : null}
          </div>
        </div>
      }
    >
      {/* H26: no email on file = nothing here (it said so at the top of every chat, and nobody can act on it) */}
      {colleague?.email ? (
        <div className={styles.threadHead}>
          <a className={styles.emailBtn} href={mailtoHref(colleague.email, subject)}>
            <MailIcon />
            {t('email', 'Email')}
          </a>
        </div>
      ) : null}
      {draft?.fromAssistant ? (
        <Alert level="info" role="status" title={t('draftFromAssistantMsg', 'Draft from Assistant: check it, then tap Send')}>
          {t('draftMsgBody', 'Nothing is sent until you tap Send.')}
        </Alert>
      ) : null}
      {notice}
      <RelayLine status={status} online={online} onRetry={onRetry} />
      {error === 'unsure' ? (
        <Alert level="warning" role="alert" title={t('sentUnsure', 'Not confirmed. There was no answer, so your message may already be sent. Your text is kept. Tap Send again: it checks first and never sends it twice.')} />
      ) : error === 'first' ? (
        <Alert level="warning" role="alert" title={t('sentFirst', 'Your first message did arrive: it is in the conversation. The changed text is not sent. Tap Send to send it too.')} />
      ) : error ? (
        <Alert level="critical" role="alert" title={t('notSent', 'Not sent. Your text is kept. Try again.')} />
      ) : null}
      <Card flat className={styles.thread}>
        {messages.length === 0 && (!online || status === 'offline') ? (
          <EmptyLine always>{t('messagesNotLoaded', "Your messages can't be shown until the connection is back.")}</EmptyLine>
        ) : messages.length === 0 && (!loaded || status !== 'connected') ? (
          <SkeletonList rows={2} label={t('loadingMessages', 'Loading messages')} />
        ) : messages.length === 0 ? (
          <EmptyLine>{t('noMessagesWith', 'No messages with {{name}} yet.', { name })}</EmptyLine>
        ) : (
          <ol className={styles.bubbles} aria-label={t('conversationWith', 'Conversation with {{name}}', { name })}>
            {messages.map((m) => (
              <li key={m.id} className={classNames(styles.msg, { [styles.mine]: m.mine })}>
                <span className={styles.bubble}>
                  <MessageText text={m.text} onOpenChart={onOpenChart} />
                </span>
                <span className={styles.meta}>
                  {m.mine ? t('you', 'You') : name} · {timeLabel(m.at, now, t)}
                </span>
              </li>
            ))}
          </ol>
        )}
        <div ref={end} />
      </Card>
    </AppShell>
  );
}

// ---------------- screens (wiring) ----------------

/** Users whose address was confirmed on this page load: colleagues can write to them, so it is not asked again. */
const reachable = new Set<string>();
/** Tests. */
export const forgetReachable = () => reachable.clear();

function useIdentityState() {
  const session = useSession();
  const config = useConfig<AgenticConfig>();
  const my = useMyIdentity();
  const { identity, providerUuid, loaded, failed } = my;
  const [state, setState] = useState<IdentityState>(identity ? 'ready' : providerUuid ? 'creating' : 'no-provider');
  const [listed, setListed] = useState<boolean | 'unsure'>(true);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState(0);
  const userUuid = session?.user?.uuid;
  const attr = config?.messaging?.nostrAttributeTypeUuid ?? 'a9e1c021-0000-4000-8000-000000000001';
  // BUG-0526: a key that was there already says nothing about colleagues: the address must be on the staff record too. Sent
  // again (the same address changes nothing), and said when it did not work, also in a conversation.
  const { reload } = my;
  useEffect(() => {
    if (!identity || !userUuid) {
      return;
    }
    if (!providerUuid) {
      setListed(false);
      return;
    }
    const who = `${userUuid}|${identity.npub}`;
    if (reachable.has(who)) {
      setListed(true);
      return;
    }
    let on = true;
    setChecking(true);
    makeReachable(identity, attr)
      .then((r) => {
        if (!on) {
          return;
        }
        setChecking(false);
        if (r.identity.npub !== identity.npub) {
          reload(); // another key is stored since: that one is used
          return;
        }
        if (r.listed === true) {
          reachable.add(who);
        }
        setListed(r.listed);
        void r.late?.then((ok) => {
          if (on) {
            if (ok) {
              reachable.add(who);
            }
            setListed(ok); // BUG-0558
          }
        });
      })
      .catch(() => {
        if (on) {
          setChecking(false);
          setListed('unsure');
        }
      });
    return () => {
      on = false;
    };
  }, [identity, userUuid, providerUuid, attr, check, reload]);
  const [attempt, setAttempt] = useState(0);
  // BUG-0557: also when making or reading the key did not work: back online, the phone tries by itself, as "Try again" does
  const noKey = state === 'failed' || state === 'unsure';
  useEffect(() => {
    if (listed === true && !noKey) {
      return;
    }
    const again = () => {
      if (noKey) {
        setAttempt((n) => n + 1);
      }
      return identity ? setCheck((n) => n + 1) : reload();
    };
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, [listed, noKey, identity, reload]);
  const started = useRef(-1);
  useEffect(() => {
    if (identity) {
      setState('ready');
      messagesStore.start(identity, relayWsUrl(config?.messaging?.relayUrl ?? '/relay'));
      return;
    }
    if (!providerUuid || !session?.user?.uuid) {
      setState('no-provider');
      return;
    }
    // SEC-1786 / 1.8.2: the key is read from /me/messaging-key. Never make a new key before that read has answered
    // "no key" (it would replace the stored one and lose every earlier message), nor after a failed read.
    if (failed) {
      setState('failed');
      return;
    }
    if (!loaded) {
      setState('creating');
      return;
    }
    if (started.current === attempt) {
      return;
    }
    started.current = attempt;
    setState('creating');
    createMyIdentity(providerUuid, attr, session.user.uuid)
      .then((r) => {
        setListed(r.listed);
        if (r.listed === true) {
          reachable.add(`${session.user!.uuid}|${r.identity.npub}`);
        }
        void r.late?.then((ok) => {
          if (ok) {
            reachable.add(`${session.user!.uuid}|${r.identity.npub}`);
          }
          setListed(ok); // BUG-0558: the answer came after the phone had stopped waiting
        });
        messagesStore.start(r.identity, relayWsUrl(config?.messaging?.relayUrl ?? '/relay'));
        setState('ready');
      })
      .catch((e) => setState(isNotConfirmed(e) ? 'unsure' : 'failed'));
  }, [identity, providerUuid, session?.user, loaded, failed, attempt, config?.messaging?.relayUrl, attr]);
  // "Try again" always reads the stored key first; only when that read says "no key" is one made
  const retry = () => {
    setAttempt((n) => n + 1);
    my.reload();
  };
  // a key made just now is not read again: "Try again" for the address reads it first
  const retryListed = () => (identity ? setCheck((n) => n + 1) : my.reload());
  return { state, listed, checking, retry, retryListed };
}

/** Assistant draft ({to, text}) or "about this patient" -> the picker, then the thread with the draft. */
export default function MessagesScreen() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const online = useOnline();
  const id = useIdentityState();
  const s = useMessagesState();
  const colleagues = useColleagues();
  const incoming = useRef((location.state as { assistantDraft?: { message?: { to?: string; text?: string } } } | null)?.assistantDraft?.message);
  const about = params.get('about') ?? undefined;
  const [picker, setPicker] = useState<{ query: string } | null>(incoming.current || about || params.get('compose') ? { query: incoming.current?.to ?? '' } : null);
  const threads = useMemo(() => groupThreads(s.messages, s.lastRead), [s.messages, s.lastRead]);
  const others = useMissingColleagues(
    threads.map((th) => th.peer),
    colleagues,
  );

  useEffect(() => {
    if (location.state) {
      navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
    }
    // once: drop the draft from history so Back / reload does not bring it back
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openThread = (pubkey: string, draft?: MessageDraftState['messageDraft']) =>
    navigate(`/messages/${npubFromPubkey(pubkey)}`, draft ? { state: { messageDraft: draft } } : undefined);

  // Assistant: exactly one colleague with a key matches "to" -> straight to the thread, prefilled (still needs Send).
  useEffect(() => {
    const d = incoming.current;
    // BUG-0463: one match on an incomplete list may not be the only one: the picker shows them all, the user chooses
    if (!d?.to || !colleagues.data || colleagues.more) {
      return;
    }
    const needle = d.to.toLowerCase().replace(/^dr\.?\s+/, '');
    const hits = colleagues.data.filter((c) => c.pubkey && c.pubkey !== s.me && c.name.toLowerCase().includes(needle));
    if (hits.length === 1) {
      incoming.current = undefined;
      openThread(hits[0].pubkey!, { text: d.text, fromAssistant: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colleagues.data, colleagues.more]);

  return (
    <>
      <MessagesInboxView
        identity={id.state}
        listed={id.listed}
        threads={threads}
        loaded={s.loaded}
        status={s.status}
        online={online}
        colleagues={colleagues}
        others={others}
        me={s.me}
        onOpen={(peer) => openThread(peer)}
        onCompose={() => setPicker({ query: '' })}
        onRetry={() => messagesStore.retry()}
        onRetryIdentity={id.retry}
        checking={id.checking}
        onRetryListed={id.retryListed}
      />
      <ColleaguePicker
        open={Boolean(picker) && id.state === 'ready'}
        onClose={() => setPicker(null)}
        colleagues={colleagues}
        online={online}
        me={s.me}
        initialQuery={picker?.query}
        onPick={(c) => {
          const d = incoming.current;
          incoming.current = undefined;
          setPicker(null);
          if (c.pubkey) {
            rememberColleague(c);
            openThread(c.pubkey, { text: d?.text, patientUuid: about, fromAssistant: Boolean(d) });
          } else if (c.email) {
            window.location.href = mailtoHref(c.email, t('emailSubjectShort', 'Message'));
          }
        }}
      />
    </>
  );
}

export function ThreadScreen() {
  const { t } = useTranslation();
  const { pubkey: param } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const online = useOnline();
  const session = useSession();
  const id = useIdentityState();
  const s = useMessagesState();
  const colleagues = useColleagues();
  const peer = pubkeyFromNpub(param) ?? '';
  const [draft] = useState(() => (location.state as MessageDraftState | null)?.messageDraft);
  useEffect(() => {
    if (location.state) {
      navigate(location.pathname, { replace: true, state: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const messages = useMemo(() => s.messages.filter((m) => m.peer === peer).sort((a, b) => a.at - b.at), [s.messages, peer]);
  useEffect(() => {
    if (peer && messages.length) {
      messagesStore.markRead(peer);
    }
  }, [peer, messages.length]);
  const others = useMissingColleagues(peer ? [peer] : [], colleagues);
  const colleague = others.find(peer);
  const atSpot = useSaveSpot();
  if (!peer) {
    return (
      <AppShell title={t('messages', 'Messages')} back={{ label: t('backToMessages', 'Back to messages'), to: '/messages' }}>
        <Alert level="warning" title={t('badConversation', 'This conversation link is not valid.')} />
      </AppShell>
    );
  }
  return (
    <ThreadView
      key={peer} // another conversation never keeps this one's text
      peer={peer}
      colleague={colleague}
      nameless={others.missing(peer)}
      loaded={s.loaded}
      messages={messages}
      status={s.status}
      online={online}
      myName={session?.user?.person?.display ?? ''}
      draft={draft}
      onSend={(text) => {
        const name = colleague?.name ?? nameWords(others.missing(peer), t);
        return atSpot(
          {
            what: t('messageWhat', 'Message'),
            patientName: name,
            record: `/messages/${npubFromPubkey(peer)}`,
            typed: text,
            item: peer,
            tell: (e) =>
              e instanceof FirstMessageArrived
                ? { detail: t('sentFirstLeft', 'Your first message did arrive. The changed text is not sent.') }
                : isNotConfirmed(e)
                  ? { detail: t('sentUnsureLeft', 'It may already be sent. To check, open the conversation and send the same text again: it is never sent twice.') }
                  : { detail: t('notSentLeft', 'Your message was not sent.') },
          },
          async (spot) => {
            await messagesStore.send(peer, text);
            spot.toast(spot.here() ? t('messageSent', 'Sent.') : t('messageSentTo', 'Message sent to {{name}}.', { name }));
          },
        );
      }}
      onRetry={() => messagesStore.retry()}
      notice={id.state === 'ready' ? <ListedNotice listed={id.listed} checking={id.checking} onRetry={id.retryListed} /> : undefined}
      onOpenChart={(uuid) => navigate(`/patient/${encodeURIComponent(uuid)}/summary`)}
    />
  );
}

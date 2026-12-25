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
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import { MailIcon, PlusIcon, SendIcon } from '../shell/icons.component';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { type RelayStatus, messagesStore, useMessagesState } from './messages-store';
import { type Colleague, createMyIdentity, useColleagues, useMyIdentity } from './messaging.resource';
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

export type IdentityState = 'ready' | 'creating' | 'no-provider' | 'failed';

const timeLabel = (at: number, now: Date) => {
  const d = dayjs.unix(at);
  return d.isSame(now, 'day') ? d.format('HH:mm') : d.isSame(dayjs(now).subtract(1, 'day'), 'day') ? 'Yesterday' : d.format('D MMM');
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

// ---------------- colleague picker ----------------

export function ColleaguePicker({
  open,
  onClose,
  colleagues,
  me,
  initialQuery = '',
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  colleagues: TrackedResult<Array<Colleague>>;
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
  const shown = needle ? list.filter((c) => `${c.name} ${c.identifier} ${c.category ?? ''}`.toLowerCase().includes(needle)) : list;
  return (
    <Sheet open={open} onClose={onClose} title={t('newMessage', 'New message')} kicker={t('chooseColleague', 'Choose a colleague')}>
      <Field label={t('searchColleagues', 'Search colleagues')} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('colleaguePh', 'Name, ID or role')} autoComplete="off" />
      {colleagues.error ? (
        <SectionError message={t('colleaguesFailed', "The staff list didn't load. Try again.")} onRetry={colleagues.retry} error={colleagues.error} />
      ) : !colleagues.data ? (
        <SkeletonList rows={3} label={t('loadingColleagues', 'Loading colleagues')} />
      ) : shown.length === 0 ? (
        <EmptyLine>{t('noColleagues', 'No colleague matches.')}</EmptyLine>
      ) : (
        <List label={t('colleagues', 'Colleagues')}>
          {shown.map((c) => (
            <ListRow
              key={c.providerUuid}
              lead={<Avatar name={c.name} toneKey={c.providerUuid} />}
              title={c.name}
              subtitle={[c.category, c.identifier].filter(Boolean).join(' · ')}
              extra={c.pubkey ? undefined : <AlertBadge level="neutral">{t('emailOnly', 'Email only')}</AlertBadge>}
              onClick={() => onPick(c)}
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
  listed?: boolean;
  threads: Array<Thread>;
  loaded: boolean;
  status: RelayStatus;
  online: boolean;
  colleagues: TrackedResult<Array<Colleague>>;
  me?: string;
  onOpen: (peer: string) => void;
  onCompose: () => void;
  onRetry: () => void;
  onRetryIdentity: () => void;
  now?: Date;
}

export function MessagesInboxView({ identity, listed = true, threads, loaded, status, online, colleagues, onOpen, onCompose, onRetry, onRetryIdentity, now = new Date() }: InboxViewProps) {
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
          {!listed ? (
            <Alert level="info" role="status" title={t('notListed', 'Colleagues can’t find you yet.')}>
              {t('notListedBody', 'You can read and send messages. Ask your clinic admin to add your messaging key to your staff record.')}
            </Alert>
          ) : null}
          <RelayLine status={status} online={online} onRetry={onRetry} />
          <p className={styles.e2e}>{t('e2eNote', 'Texts are end-to-end encrypted. Share only what your colleague needs; link a chart instead of copying it.')}</p>
          <Section title={t('conversations', 'Conversations')} meta={threads.length ? String(threads.length) : undefined}>
            {!loaded && threads.length === 0 && status !== 'offline' ? (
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
                  const c = byKey.get(th.peer);
                  const name = c?.name ?? t('unknownSender', 'Unknown sender');
                  const preview = `${th.last.mine ? t('youPrefix', 'You: ') : ''}${th.last.text.replace(/\s+/g, ' ')}`;
                  return (
                    <ListRow
                      key={th.peer}
                      lead={<Avatar name={name} toneKey={c?.providerUuid ?? th.peer} />}
                      title={name}
                      subtitle={preview.length > 80 ? `${preview.slice(0, 77)}…` : preview}
                      end={timeLabel(th.last.at, now)}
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
  messages: Array<DirectMessage>;
  status: RelayStatus;
  online: boolean;
  myName: string;
  draft?: MessageDraftState['messageDraft'];
  onSend: (text: string) => Promise<void>;
  onRetry: () => void;
  onOpenChart: (patientUuid: string) => void;
  now?: Date;
}

export function ThreadView({ peer, colleague, messages, status, online, myName, draft, onSend, onRetry, onOpenChart, now = new Date() }: ThreadViewProps) {
  const { t } = useTranslation();
  const showButton = useShowButton();
  const [text, setText] = useState(draft?.text ?? '');
  const [patientUuid, setPatientUuid] = useState(draft?.patientUuid);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const fieldId = useId();
  const end = useRef<HTMLDivElement>(null);
  const name = colleague?.name ?? t('unknownSender', 'Unknown sender');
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
      setError(true);
      return;
    }
    setSending(true);
    setError(false);
    try {
      await onSend(body);
      setText('');
      setPatientUuid(undefined);
    } catch {
      setError(true);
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
      <div className={styles.threadHead}>
        {colleague?.email ? (
          <a className={styles.emailBtn} href={mailtoHref(colleague.email, subject)}>
            <MailIcon />
            {t('email', 'Email')}
          </a>
        ) : (
          <span className={kitStyles.small}>{t('noEmail', 'No email on file')}</span>
        )}
      </div>
      {draft?.fromAssistant ? (
        <Alert level="info" role="status" title={t('draftFromAssistantMsg', 'Draft from Assistant: check it, then tap Send')}>
          {t('draftMsgBody', 'Nothing is sent until you tap Send.')}
        </Alert>
      ) : null}
      <RelayLine status={status} online={online} onRetry={onRetry} />
      {error ? <Alert level="critical" role="alert" title={t('notSent', 'Not sent. Your text is kept. Try again.')} /> : null}
      <Card flat className={styles.thread}>
        {messages.length === 0 ? (
          <EmptyLine>{t('noMessagesWith', 'No messages with {{name}} yet.', { name })}</EmptyLine>
        ) : (
          <ol className={styles.bubbles} aria-label={t('conversationWith', 'Conversation with {{name}}', { name })}>
            {messages.map((m) => (
              <li key={m.id} className={classNames(styles.msg, { [styles.mine]: m.mine })}>
                <span className={styles.bubble}>
                  <MessageText text={m.text} onOpenChart={onOpenChart} />
                </span>
                <span className={styles.meta}>
                  {m.mine ? t('you', 'You') : name} · {timeLabel(m.at, now)}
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

function useIdentityState() {
  const session = useSession();
  const config = useConfig<AgenticConfig>();
  const my = useMyIdentity();
  const { identity, providerUuid, loaded, failed } = my;
  const [state, setState] = useState<IdentityState>(identity ? 'ready' : providerUuid ? 'creating' : 'no-provider');
  const [listed, setListed] = useState(true);
  const [attempt, setAttempt] = useState(0);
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
    createMyIdentity(providerUuid, config?.messaging?.nostrAttributeTypeUuid ?? 'a9e1c021-0000-4000-8000-000000000001')
      .then((r) => {
        setListed(r.listed);
        messagesStore.start(r.identity, relayWsUrl(config?.messaging?.relayUrl ?? '/relay'));
        setState('ready');
      })
      .catch(() => setState('failed'));
  }, [identity, providerUuid, session?.user, loaded, failed, attempt, config?.messaging?.relayUrl, config?.messaging?.nostrAttributeTypeUuid]);
  // "Try again": a failed read reads the key again; a failed create creates again
  const retry = () => (failed ? my.reload() : setAttempt((n) => n + 1));
  return { state, listed, retry };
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
    if (!d?.to || !colleagues.data) {
      return;
    }
    const needle = d.to.toLowerCase().replace(/^dr\.?\s+/, '');
    const hits = colleagues.data.filter((c) => c.pubkey && c.pubkey !== s.me && c.name.toLowerCase().includes(needle));
    if (hits.length === 1) {
      incoming.current = undefined;
      openThread(hits[0].pubkey!, { text: d.text, fromAssistant: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [colleagues.data]);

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
        me={s.me}
        onOpen={(peer) => openThread(peer)}
        onCompose={() => setPicker({ query: '' })}
        onRetry={() => messagesStore.retry()}
        onRetryIdentity={id.retry}
      />
      <ColleaguePicker
        open={Boolean(picker) && id.state === 'ready'}
        onClose={() => setPicker(null)}
        colleagues={colleagues}
        me={s.me}
        initialQuery={picker?.query}
        onPick={(c) => {
          const d = incoming.current;
          incoming.current = undefined;
          setPicker(null);
          if (c.pubkey) {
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
  useIdentityState();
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
  const colleague = colleagues.data?.find((c) => c.pubkey === peer);
  if (!peer) {
    return (
      <AppShell title={t('messages', 'Messages')} back={{ label: t('backToMessages', 'Back to messages'), to: '/messages' }}>
        <Alert level="warning" title={t('badConversation', 'This conversation link is not valid.')} />
      </AppShell>
    );
  }
  return (
    <ThreadView
      peer={peer}
      colleague={colleague}
      messages={messages}
      status={s.status}
      online={online}
      myName={session?.user?.person?.display ?? ''}
      draft={draft}
      onSend={async (text) => {
        await messagesStore.send(peer, text);
        showToast(t('messageSent', 'Sent.'));
      }}
      onRetry={() => messagesStore.retry()}
      onOpenChart={(uuid) => navigate(`/patient/${encodeURIComponent(uuid)}/summary`)}
    />
  );
}

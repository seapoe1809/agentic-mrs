/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useId, useState } from 'react';
import { currentCount } from '../hooks/useNone';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import classNames from 'classnames';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Avatar, Button, initials } from '../kit/primitives.component';
import { Drawer, SheetSkeleton } from '../kit/overlays.component';
import { SectionError } from '../components/section.component';
import { useRecentPatients } from '../resources/patients.resource';
import { uiStore, useUiStore } from '../assistant/assistant-store';
import { contextFromPath } from '../assistant/screens';
import { openFullSystem } from './desktop-links';
import type { AddToQueueForProps } from '../queue/add-to-queue-for.component';
import { lazyPart } from './lazy-part';
import {
  AssistantIcon,
  ExternalIcon,
  MoreIcon,
  PatientsIcon,
  TasksIcon,
  TodayIcon,
  QueueIcon,
  QueueAddIcon,
  SettingsIcon,
  MessagesIcon,
  OrdersIcon,
} from './icons.component';
import { useUnreadCount } from '../messages/unread';
import { useShellPath } from './shell-path';
import { SignOutSheet } from './sign-out.component';
import styles from './nav.scss';
import { useCosignFeature } from '../components/cosign.component';
import { useConsultFeature } from '../components/consult.component';
import { useShowButton } from './buttons';
import { useAppAccess, useEntryLabel } from './app-access';

function NavGroup({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section className={styles.group} aria-labelledby={id}>
      <h2 id={id} className={styles.groupTitle}>
        {title}
      </h2>
      {hint ? <p className={styles.groupHint}>{hint}</p> : null}
      <ul className={styles.items}>{children}</ul>
    </section>
  );
}

function NavItem({
  label,
  sub,
  icon,
  href,
  current,
  external,
  onSelect,
}: {
  label: string;
  sub?: string;
  icon?: React.ReactNode;
  href?: string;
  current?: boolean;
  external?: boolean;
  onSelect: () => void;
}) {
  const { t } = useTranslation();
  const body = (
    <>
      {icon ? <span className={styles.itemIcon}>{icon}</span> : null}
      <span className={styles.itemText}>
        <span>{label}</span>
        {sub ? <small>{sub}</small> : null}
      </span>
      {external ? (
        <span className={styles.itemEnd} title={t('opensDesktop', 'Opens the full desktop view')}>
          <ExternalIcon />
          <span className={styles.srOnly}>{t('opensDesktopShort', '(full desktop view)')}</span>
        </span>
      ) : null}
    </>
  );
  return (
    <li>
      <a
        className={classNames(styles.item, { [styles.itemCurrent]: current })}
        href={href ?? '#'}
        aria-current={current ? 'page' : undefined}
        onClick={(e) => {
          e.preventDefault();
          onSelect();
        }}
      >
        {body}
      </a>
    </li>
  );
}

/**
 * Top-left menu (TASK-0013, docs/design/screens/navigation.md): who and where, this patient (on patient
 * screens), this app, recent patients, the clinic's stock O3 apps, full system, sign out.
 */
// TASK-0056: "Add to queue" (the queue sheets, visit start) is fetched when it is first opened, not with every screen.
const addToQueuePart = lazyPart<AddToQueueForProps>(() => import('../queue/add-to-queue-for.component'));

/** The add-to-queue sheet's frame while its code downloads (or failed to). */
function AddToQueueFrame({ patientName, onClose, failed }: { patientName?: string; onClose: () => void; failed?: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <SheetSkeleton
      onClose={onClose}
      title={t('addToQueue', 'Add to queue')}
      kicker={patientName}
      label={t('addToQueueLoading', 'Loading the queues')}
      failed={failed}
    />
  );
}

export default function NavDrawer() {
  const { t } = useTranslation();
  const { drawerOpen } = useUiStore();
  const navigate = useNavigate();
  const { pathname } = useShellPath();
  const session = useSession();
  const config = useConfig<AgenticConfig>();
  const showButton = useShowButton();
  const cosign = useCosignFeature();
  const consults = useConsultFeature();
  // BUG-0496: no number from a list that is older than a save, or did not load again
  const cosignN = currentCount(cosign.inbox, cosign.inbox.data?.total);
  const consultsN = currentCount(consults.inbox, consults.inbox.data?.total);
  const recent = useRecentPatients();
  const unread = useUnreadCount();
  const messaging = config?.messaging?.enabled !== false;
  const [confirmOut, setConfirmOut] = useState(false);
  const [queueing, setQueueing] = useState(false);
  const context = contextFromPath(pathname);
  const access = useAppAccess();
  const entryLabel = useEntryLabel();
  const limited = access.mode === 'limited' ? access.entry : undefined;

  const person = session?.user?.person?.display ?? session?.user?.display ?? '';
  const location = session?.sessionLocation?.display;
  const base = `${window.getOpenmrsSpaBase()}agenticmrs`;
  const close = () => uiStore.closeDrawer();
  const go = (path: string) => {
    close();
    navigate(path);
  };

  const app: Array<{ key: string; label: string; path: string; Icon: React.ComponentType }> = [
    { key: 'today', label: t('tabToday', 'Today'), path: '/today', Icon: TodayIcon },
    { key: 'patients', label: t('tabPatients', 'Patients'), path: '/patients', Icon: PatientsIcon },
    { key: 'tasks', label: t('tabTasks', 'Tasks'), path: '/tasks', Icon: TasksIcon },
    { key: 'queue', label: t('queueTitle', 'Queue'), path: '/queue', Icon: QueueIcon },
  ];

  const recentName = recent.find((p) => p.uuid === context.patientUuid)?.name;

  return (
    <>
      <Drawer
        open={drawerOpen}
        onClose={close}
        label={t('menu', 'Menu')}
        header={
          // TASK-0038 #19: Sign out lives with the account (top), out of the thumb zone where Bill and checkout sit;
          // it still asks first (SignOutSheet)
          <div className={styles.who}>
            <span className={styles.whoAvatar} aria-hidden="true">
              {person ? initials(person) : '·'}
            </span>
            <span className={styles.whoText}>
              <b>{person || t('signedIn', 'Signed in')}</b>
              <small>{location ?? t('noLocation', 'No location chosen')}</small>
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                close();
                setConfirmOut(true);
              }}
              className={styles.signOut}
              data-testid="menu-sign-out"
            >
              {t('signOut', 'Sign out')}
            </Button>
          </div>
        }
      >
        <nav aria-label={t('menu', 'Menu')}>
          {limited ? (
            // L-12 limited mode (e.g. pharmacist): only the screens this account can use; no patients, no recent patients
            <NavGroup title={t('thisApp', 'This app')}>
              <NavItem
                label={entryLabel(limited.key)}
                sub={limited.key === 'dispensing' ? t('dispensingSub', 'Prescriptions to dispense') : undefined}
                icon={<OrdersIcon />}
                href={`${base}${limited.path}`}
                current={pathname === limited.path}
                onSelect={() => go(limited.path)}
              />
              {/* BUG-0173: the screens the persona file turns on (access.screens / access.assistant), same items as full mode */}
              {access.screens?.includes('queue') ? (
                <NavItem
                  label={t('queueTitle', 'Queue')}
                  icon={<QueueIcon />}
                  href={`${base}/queue`}
                  current={pathname === '/queue'}
                  onSelect={() => go('/queue')}
                />
              ) : null}
              {messaging && access.screens?.includes('messages') ? (
                <NavItem
                  label={t('messages', 'Messages')}
                  sub={
                    unread
                      ? t('unreadCount', '{{count}} unread', { count: unread })
                      : t('messagesSub', 'Texts and email to colleagues')
                  }
                  icon={<MessagesIcon />}
                  href={`${base}/messages`}
                  current={pathname === '/messages' || pathname.startsWith('/messages/')}
                  onSelect={() => go('/messages')}
                />
              ) : null}
              {access.assistant && config?.assistant?.enabled !== false && showButton('assistant.open') ? (
                <NavItem label={t('assistant', 'Assistant')} icon={<AssistantIcon />} onSelect={() => uiStore.openAssistant()} />
              ) : null}
              <NavItem
                label={t('tabMore', 'More')}
                sub={t('moreSub', 'Profile, location, theme')}
                icon={<MoreIcon />}
                href={`${base}/more`}
                current={pathname === '/more'}
                onSelect={() => go('/more')}
              />
              <NavItem
                label={t('settings', 'Settings')}
                sub={t('settingsSub', 'Assistant engine')}
                icon={<SettingsIcon />}
                href={`${base}/settings`}
                current={pathname === '/settings'}
                onSelect={() => go('/settings')}
              />
            </NavGroup>
          ) : null}
          {!limited && context.patientUuid
            ? (() => {
                // TASK-0036 #13: two groups, clinical first; 1 tap to any part of the chart. Summary-only sections
                // (immunizations, records, family, episodes) open the summary scrolled to that section.
                const pu = context.patientUuid!;
                const at = (seg: string) => `/patient/${pu}/${seg}`;
                const item = (key: string, label: string, sub: string | undefined, path: string, isCurrent?: boolean) => (
                  <NavItem
                    key={key}
                    label={label}
                    sub={sub}
                    href={`${base}${path}`}
                    current={isCurrent ?? pathname === path}
                    onSelect={() => go(path)}
                  />
                );
                const clinical: Array<[string, string, string | undefined, string, boolean?]> = [
                  ['problems', t('problems', 'Problems'), t('problemsSub', 'Active and resolved'), at('problems')],
                  ['allergies', t('allergies', 'Allergies'), t('allergiesSub', 'Edit or delete'), at('allergies')],
                  ['medicines', t('medicines', 'Medicines'), t('medicinesSub', 'Active and past'), at('medicines')],
                  ['immunizations', t('immunizations', 'Immunizations'), t('immunizationsSub', 'Doses, due and overdue'), at('immunizations')],
                  ['records', t('records', 'Records'), t('recordsSub', 'Scanned records and photos'), at('records')],
                  ['family', t('family', 'Family'), t('onSummarySub', 'On the summary'), `${at('summary')}#family`, false],
                  // TASK-0038 #19: primary care provider, proxy, specialists (summary section amrs-careteam)
                  ['careteam', t('careTeam', 'Care team'), t('onSummarySub', 'On the summary'), `${at('summary')}#careteam`, false],
                  ['episodes', t('episodesOfCare', 'Episodes of care'), t('onSummarySub', 'On the summary'), `${at('summary')}#episodes`, false],
                  ['visits', t('visits', 'Visits'), t('visitsSub', 'Past visits and what was recorded'), at('visits')],
                  ['programs', t('programs', 'Programs'), t('programsSub', 'Enrol, status, complete'), at('programs')],
                  ['forms', t('clinicalForms', 'Clinical forms'), t('clinicalFormsSub', 'Fill a form for this visit'), at('forms'), pathname.startsWith(at('forms'))],
                  ['vitalsHistory', t('vitalsHistory', 'Vitals history'), t('vitalsHistorySub', 'Every reading, with flags'), at('vitals/history')],
                  // TASK-0072: this patient's consults (only once the consult module answers for this user)
                  ...(consults.on ? [['consults', t('consults', 'Consults'), t('consultsSub', 'Asked of a service or a colleague'), at('consults'), pathname.startsWith(at('consults'))] as [string, string, string, string, boolean]] : []),
                ];
                return (
                  <>
                    <NavGroup title={t('thisPatientClinical', 'This patient · Clinical')}>
                      {clinical
                        .filter(([k]) => k !== 'episodes' || Boolean(config?.patientChart?.episodeProgramUuid))
                        .map(([k, label, sub, path, cur]) => item(k, label, sub, path, cur))}
                    </NavGroup>
                    <NavGroup title={t('thisPatientAdmin', 'This patient · Admin')}>
                      {item('appointments', t('appointments', 'Appointments'), undefined, at('appointments'))}
                      {/* TASK-0022: Orders and Results are in the patient bar; Bill (checkout) is here. */}
                      {item('checkout', t('billCheckout', 'Bill and checkout'), undefined, at('checkout'))}
                      {/* TASK-0042 #7: admission starts on the phone (sheet on the summary; its own tap is the only write) */}
                      {showButton('ward.admit') || showButton('ward.transfer') ? item('admit', t('admitMenu', 'Admit to ward…'), t('admitMenuSub', 'Request admission or admit now'), `${at('summary')}?open=admit`, false) : null}
                      {showButton('patient.edit')
                        ? item('edit', t('editPatientDetails', 'Edit patient details'), t('editPatientDetailsSub', 'Name, sex, date of birth'), at('edit'))
                        : null}
                      {messaging ? (
                        <NavItem
                          label={t('messageAboutPatient', 'Message about this patient')}
                          sub={t('messageAboutPatientSub', 'Sends a chart link only')}
                          href={`${base}/messages?about=${encodeURIComponent(pu)}`}
                          onSelect={() => go(`/messages?about=${encodeURIComponent(pu)}`)}
                        />
                      ) : null}
                      {/* TASK-0028: Add to queue from any chart screen (same sheet as the summary and the Patients row). */}
                      {showButton('queue.add') ? (
                        <NavItem
                          label={t('addToQueue', 'Add to queue')}
                          sub={t('addToQueueSub', 'Queue at this location')}
                          icon={<QueueAddIcon />}
                          onSelect={() => {
                            close();
                            setQueueing(true);
                          }}
                        />
                      ) : null}
                    </NavGroup>
                  </>
                );
              })()
            : null}

          {limited ? null : (
          <NavGroup title={t('thisApp', 'This app')}>
            {app.map(({ key, label, path, Icon }) => (
              <NavItem
                key={key}
                label={label}
                icon={<Icon />}
                href={`${base}${path}`}
                current={pathname === path}
                onSelect={() => go(path)}
              />
            ))}
            {messaging ? (
              <NavItem
                label={t('messages', 'Messages')}
                sub={
                  unread
                    ? t('unreadCount', '{{count}} unread', { count: unread })
                    : t('messagesSub', 'Texts and email to colleagues')
                }
                icon={<MessagesIcon />}
                href={`${base}/messages`}
                current={pathname === '/messages' || pathname.startsWith('/messages/')}
                onSelect={() => go('/messages')}
              />
            ) : null}
            {config?.assistant?.enabled !== false && showButton('assistant.open') ? (
              <NavItem
                label={t('assistant', 'Assistant')}
                icon={<AssistantIcon />}
                onSelect={() => uiStore.openAssistant()}
              />
            ) : null}
            {/* TASK-0070: Awaiting cosign (cosigner; hidden until the pending-order module answers) */}
            {cosign.inboxOn ? (
              <NavItem
                label={t('cosignInbox', 'Awaiting cosign')}
                sub={
                  cosignN !== undefined
                    ? t('cosignMenuN', '{{count}} waiting for you', { count: cosignN })
                    : t('cosignMenuSub', 'Nurse orders to cosign')
                }
                href={`${base}/cosign`}
                current={pathname === '/cosign' || pathname.startsWith('/cosign/')}
                onSelect={() => go('/cosign')}
              />
            ) : null}
            {/* TASK-0072: Consults for me (consultant) and My consult requests (requester); hidden until the module answers */}
            {consults.canRespond ? (
              <NavItem
                label={t('consultsForMe', 'Consults for me')}
                sub={consultsN !== undefined ? t('consultMenuN', '{{count}} waiting for you', { count: consultsN }) : t('consultTileSub', 'Colleagues asking for your opinion')}
                href={`${base}/consults`}
                current={pathname === '/consults' || pathname.startsWith('/consult/')}
                onSelect={() => go('/consults')}
              />
            ) : null}
            {consults.canRequest ? (
              <NavItem
                label={t('myConsultRequests', 'My consult requests')}
                sub={t('consultMenuMineSub', 'Answers and declines')}
                href={`${base}/consults/mine`}
                current={pathname === '/consults/mine'}
                onSelect={() => go('/consults/mine')}
              />
            ) : null}
            {/* TASK-0026 P4: laboratory worklist + results entry (desktop "Laboratory") */}
            <NavItem
              label={t('laboratory', 'Laboratory')}
              sub={t('laboratorySub', 'Test requests and results entry')}
              href={`${base}/lab`}
              current={pathname === '/lab'}
              onSelect={() => go('/lab')}
            />
            {/* TASK-0026 P7: pharmacy worklist + dispense (desktop "Dispensing") */}
            <NavItem
              label={t('dispensing', 'Dispensing')}
              sub={t('dispensingSub', 'Prescriptions to dispense')}
              href={`${base}/dispensing`}
              current={pathname === '/dispensing'}
              onSelect={() => go('/dispensing')}
            />
            {/* TASK-0026 P8: wards, inpatients, admission requests, beds (desktop "Wards") */}
            <NavItem
              label={t('wards', 'Wards')}
              sub={t('wardsSub', 'Inpatients, admissions and beds')}
              href={`${base}/ward`}
              current={pathname === '/ward' || pathname.startsWith('/ward/')}
              onSelect={() => go('/ward')}
            />
            {/* TASK-0059: admin Manage queues (queue.create / queue.edit / queue.retire) */}
            {showButton('queue.create') || showButton('queue.edit') || showButton('queue.retire') ? (
              <NavItem
                label={t('manageQueues', 'Manage queues')}
                sub={t('manageQueuesSub', 'Add, rename or retire queues')}
                href={`${base}/queue/manage`}
                current={pathname === '/queue/manage'}
                onSelect={() => go('/queue/manage')}
              />
            ) : null}
            {showButton('patient.register') ? (
              <NavItem
                label={t('registerPatient', 'Register patient')}
                sub={t('registerPatientSub', 'New patient record')}
                href={`${base}/register`}
                current={pathname === '/register'}
                onSelect={() => go('/register')}
              />
            ) : null}
            <NavItem
              label={t('tabMore', 'More')}
              sub={t('moreSub', 'Profile, location, theme')}
              icon={<MoreIcon />}
              href={`${base}/more`}
              current={pathname === '/more'}
              onSelect={() => go('/more')}
            />
            <NavItem
              label={t('settings', 'Settings')}
              sub={t('settingsSub', 'Assistant engine')}
              icon={<SettingsIcon />}
              href={`${base}/settings`}
              current={pathname === '/settings'}
              onSelect={() => go('/settings')}
            />
            {config?.navigation?.showDesignGallery ? (
              <NavItem
                label={t('designGallery', 'Design gallery')}
                sub={t('designGallerySub', 'Synthetic data only')}
                href={`${base}/design/kit`}
                onSelect={() => go('/design/kit')}
              />
            ) : null}
          </NavGroup>
          )}

          {!limited && recent.length ? (
            <NavGroup title={t('recentPatients', 'Recent patients')}>
              {recent.map((p) => (
                <NavItem
                  key={p.uuid}
                  label={p.name}
                  sub={p.identifier}
                  icon={<Avatar name={p.name} toneKey={p.uuid} className={styles.miniAvatar} />}
                  href={`${base}/patient/${p.uuid}/summary`}
                  current={context.patientUuid === p.uuid}
                  onSelect={() => go(`/patient/${p.uuid}/summary`)}
                />
              ))}
            </NavGroup>
          ) : null}

          {/* TASK-0028: phone first. No desktop links in this menu; on patient screens this menu IS the top-right
              menu, so it carries the one way to the desktop, "Full system" (app screens: the account menu). */}
          {!limited && context.patientUuid ? (
            <NavGroup title={t('fullSystemGroup', 'Desktop')}>
              <NavItem
                label={t('fullSystem', 'Full system')}
                sub={t('fullSystemSub', 'All clinic apps, desktop layout')}
                href={`${window.getOpenmrsSpaBase()}home`}
                external
                onSelect={() => {
                  close();
                  openFullSystem();
                }}
              />
            </NavGroup>
          ) : null}
        </nav>
      </Drawer>
      <SignOutSheet open={confirmOut} onClose={() => setConfirmOut(false)} />
      {queueing && context.patientUuid ? (
        <addToQueuePart.Part
          props={{ patientUuid: context.patientUuid, patientName: recentName, onClose: () => setQueueing(false) }}
          loading={<AddToQueueFrame patientName={recentName} onClose={() => setQueueing(false)} />}
          failed={(retry) => (
            <AddToQueueFrame
              patientName={recentName}
              onClose={() => setQueueing(false)}
              failed={<SectionError message={t('queueSheetLoadFailed', "This didn't open. Check your connection and try again.")} onRetry={retry} />}
            />
          )}
        />
      ) : null}
    </>
  );
}

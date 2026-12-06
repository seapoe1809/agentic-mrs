/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useId, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import classNames from 'classnames';
import { useConfig, useSession } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { Avatar, Button, initials } from '../kit/primitives.component';
import { Drawer } from '../kit/overlays.component';
import { useRecentPatients } from '../resources/patients.resource';
import { uiStore, useUiStore } from '../assistant/assistant-store';
import { contextFromPath } from '../assistant/contract';
import { openFullSystem } from './desktop-links';
import AddToQueueFor from '../queue/add-to-queue-for.component';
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
} from './icons.component';
import { useUnreadCount } from '../messages/unread';
import { useShellPath } from './shell-path';
import { SignOutSheet } from './sign-out.component';
import styles from './nav.scss';
import { useShowButton } from './buttons';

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
export default function NavDrawer() {
  const { t } = useTranslation();
  const { drawerOpen } = useUiStore();
  const navigate = useNavigate();
  const { pathname } = useShellPath();
  const session = useSession();
  const config = useConfig<AgenticConfig>();
  const showButton = useShowButton();
  const recent = useRecentPatients();
  const unread = useUnreadCount();
  const messaging = config?.messaging?.enabled !== false;
  const [confirmOut, setConfirmOut] = useState(false);
  const [queueing, setQueueing] = useState(false);
  const context = contextFromPath(pathname);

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
          <div className={styles.who}>
            <span className={styles.whoAvatar} aria-hidden="true">
              {person ? initials(person) : '·'}
            </span>
            <span className={styles.whoText}>
              <b>{person || t('signedIn', 'Signed in')}</b>
              <small>{location ?? t('noLocation', 'No location chosen')}</small>
            </span>
          </div>
        }
        footer={
          <Button
            variant="ghost"
            block
            onClick={() => {
              close();
              setConfirmOut(true);
            }}
            className={styles.signOut}
          >
            {t('signOut', 'Sign out')}
          </Button>
        }
      >
        <nav aria-label={t('menu', 'Menu')}>
          {context.patientUuid ? (
            <NavGroup title={t('thisPatient', 'This patient')}>
              <NavItem
                label={t('appointments', 'Appointments')}
                href={`${base}/patient/${context.patientUuid}/appointments`}
                current={pathname === `/patient/${context.patientUuid}/appointments`}
                onSelect={() => go(`/patient/${context.patientUuid}/appointments`)}
              />
              {showButton('patient.edit') ? (
                <NavItem
                  label={t('editPatientDetails', 'Edit patient details')}
                  sub={t('editPatientDetailsSub', 'Name, sex, date of birth')}
                  href={`${base}/patient/${context.patientUuid}/edit`}
                  current={pathname === `/patient/${context.patientUuid}/edit`}
                  onSelect={() => go(`/patient/${context.patientUuid}/edit`)}
                />
              ) : null}
              {/* Parity #3: vitals history (desktop "Vitals & biometrics" table) */}
              <NavItem
                label={t('vitalsHistory', 'Vitals history')}
                sub={t('vitalsHistorySub', 'Every reading, with flags')}
                href={`${base}/patient/${context.patientUuid}/vitals/history`}
                current={pathname === `/patient/${context.patientUuid}/vitals/history`}
                onSelect={() => go(`/patient/${context.patientUuid}/vitals/history`)}
              />
              {/* TASK-0026 P1: visit history (desktop "Visits") */}
              <NavItem
                label={t('visits', 'Visits')}
                sub={t('visitsSub', 'Past visits and what was recorded')}
                href={`${base}/patient/${context.patientUuid}/visits`}
                current={pathname === `/patient/${context.patientUuid}/visits`}
                onSelect={() => go(`/patient/${context.patientUuid}/visits`)}
              />
              {/* TASK-0026 P3: programs (desktop "Programs") */}
              <NavItem
                label={t('programs', 'Programs')}
                sub={t('programsSub', 'Enrol, status, complete')}
                href={`${base}/patient/${context.patientUuid}/programs`}
                current={pathname === `/patient/${context.patientUuid}/programs`}
                onSelect={() => go(`/patient/${context.patientUuid}/programs`)}
              />
              {/* TASK-0026 P6: clinical forms (desktop "Clinical forms", the server's form engine) */}
              <NavItem
                label={t('clinicalForms', 'Clinical forms')}
                sub={t('clinicalFormsSub', 'Fill a form for this visit')}
                href={`${base}/patient/${context.patientUuid}/forms`}
                current={pathname.startsWith(`/patient/${context.patientUuid}/forms`)}
                onSelect={() => go(`/patient/${context.patientUuid}/forms`)}
              />
              {/* TASK-0022: Orders and Results are in the patient bar; Bill (checkout) moved here from the bar. */}
              <NavItem
                label={t('billCheckout', 'Bill and checkout')}
                href={`${base}/patient/${context.patientUuid}/checkout`}
                current={pathname === `/patient/${context.patientUuid}/checkout`}
                onSelect={() => go(`/patient/${context.patientUuid}/checkout`)}
              />
              {messaging ? (
                <NavItem
                  label={t('messageAboutPatient', 'Message about this patient')}
                  sub={t('messageAboutPatientSub', 'Sends a chart link only')}
                  href={`${base}/messages?about=${encodeURIComponent(context.patientUuid)}`}
                  onSelect={() => go(`/messages?about=${encodeURIComponent(context.patientUuid!)}`)}
                />
              ) : null}
              {/* TASK-0026 P5: allergies, problems and medicines on the phone (desktop links removed) */}
              {(
                [
                  ['allergies', t('allergies', 'Allergies'), t('allergiesSub', 'Edit or delete')],
                  ['problems', t('problems', 'Problems'), t('problemsSub', 'Active and resolved')],
                  ['medicines', t('medicines', 'Medicines'), t('medicinesSub', 'Active and past')],
                ] as const
              ).map(([seg, label, sub]) => (
                <NavItem
                  key={seg}
                  label={label}
                  sub={sub}
                  href={`${base}/patient/${context.patientUuid}/${seg}`}
                  current={pathname === `/patient/${context.patientUuid}/${seg}`}
                  onSelect={() => go(`/patient/${context.patientUuid}/${seg}`)}
                />
              ))}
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
          ) : null}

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

          {recent.length ? (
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
          {context.patientUuid ? (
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
        <AddToQueueFor
          patientUuid={context.patientUuid}
          patientName={recentName}
          onClose={() => setQueueing(false)}
        />
      ) : null}
    </>
  );
}

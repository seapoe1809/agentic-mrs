/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useLocation, useNavigate } from 'react-router-dom';
import classNames from 'classnames';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Button, initials, kitStyles } from '../kit/primitives.component';
import { SwitchRow } from '../kit/collections.component';
import { GlassMenu, MenuItem, MenuSeparator, ToastHost } from '../kit/overlays.component';
import OfflineBanner from '../components/offline-banner.component';
import { useOnline } from '../hooks/useOnline';
import AssistantSheet from '../assistant/assistant-sheet.component';
import { uiStore, useUiStore } from '../assistant/assistant-store';
import { contextFromPath } from '../assistant/contract';
import {
  AssistantIcon,
  BackIcon,
  ExternalIcon,
  MenuIcon,
  MoreIcon,
  NotesIcon,
  OrdersIcon,
  PatientsIcon,
  ResultsIcon,
  SummaryIcon,
  TasksIcon,
  TodayIcon,
  VitalsIcon,
} from './icons.component';
import NavDrawer from './nav-drawer.component';
import { openFullSystem } from './desktop-links';
import { hasMessagingKey, useUnreadCount } from '../messages/unread';
import { useShellPath } from './shell-path';
import { applyTheme, useThemePreference } from './theme';
import styles from './shell.scss';
import { useShowButton } from './buttons';

export type TabKey = 'today' | 'patients' | 'tasks' | 'more';

interface AppShellProps {
  title: string;
  /** Uppercase line above the title (location, context). */
  crumb?: string;
  /**
   * Sub-screens (patient): back chevron. `to: -1` = previous screen, falling back to `fallback`.
   * `onBack` replaces the navigation (e.g. ask "Discard this form?" first).
   */
  back?: { label: string; to: string | -1; fallback?: string; onBack?: () => void };
  /** Floating pill action above the tab bar (one per screen). */
  fab?: React.ReactNode;
  /** Full-width glass dock above the tab bar (bottom search field). */
  dock?: React.ReactNode;
  /** <BottomActionBar> for form screens (vitals, note compose, checkout); replaces the bottom bar. */
  actionBar?: React.ReactNode;
  /** Replaces the default offline banner (e.g. with "showing data saved at 09:42"). */
  offlineBanner?: React.ReactNode;
  children: React.ReactNode;
}

/** Keeps <html> marked while the shell is mounted, and the O3 nav height in a CSS var (0 on phones). */
function useShellChrome() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-amrs-shell', '');
    root.setAttribute('data-amrs-auto-theme', ''); // lets the dark tokens apply on our screens only
    applyTheme();
    const measure = () => {
      const nav = document.getElementById('omrs-top-nav-app-container');
      const h = nav && getComputedStyle(nav).display !== 'none' ? nav.getBoundingClientRect().height : 0;
      root.style.setProperty('--amrs-nav-h', `${Math.round(h)}px`);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      root.removeAttribute('data-amrs-shell');
      root.removeAttribute('data-amrs-auto-theme');
      root.style.removeProperty('--amrs-nav-h');
    };
  }, []);
}

/** Top-left menu trigger (opens the glass drawer). */
function MenuButton() {
  const { t } = useTranslation();
  const { drawerOpen } = useUiStore();
  const unread = useUnreadCount();
  return (
    <button
      type="button"
      className={styles.me}
      aria-label={
        unread ? t('openMenuUnread', 'Menu, {{count}} unread messages', { count: unread }) : t('openMenu', 'Menu')
      }
      aria-haspopup="dialog"
      aria-expanded={drawerOpen}
      onClick={() => uiStore.openDrawer()}
      data-testid="menu-button"
    >
      <MenuIcon />
      {unread ? (
        <span className={styles.menuBadge} aria-hidden="true">
          {unread > 9 ? '9+' : unread}
        </span>
      ) : null}
    </button>
  );
}

/** Relay connection + unread badge on every screen once the user has a messaging key (TASK-0021). Lazy: no crypto in the shell chunk. */
const MessagingConnector = React.lazy(() => import('../messages/connector.component'));
function Messaging() {
  const session = useSession();
  const config = useConfig<AgenticConfig>();
  return config?.messaging?.enabled !== false && hasMessagingKey(session as Parameters<typeof hasMessagingKey>[0]) ? (
    <React.Suspense fallback={null}>
      <MessagingConnector />
    </React.Suspense>
  ) : null;
}

/**
 * Glass app bar. App screens: [Menu] title [Account]. Patient screens keep Back on the left (thumb-reach
 * "up" stays where people expect it) and the Menu takes the account avatar's place on the right; the
 * account items (theme, settings) are in the menu and on More (docs/design/screens/navigation.md).
 */
export function AppBar({ title, crumb, back }: Pick<AppShellProps, 'title' | 'crumb' | 'back'>) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const session = useSession();
  const [theme, setTheme] = useThemePreference();
  const dark =
    theme === 'dark' ||
    (theme === 'system' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-color-scheme: dark)').matches);
  const person = session?.user?.person?.display ?? session?.user?.display ?? '';
  return (
    <header className={classNames(styles.appbar, styles.appbarLead)}>
      {back ? (
        <Button
          variant="ghost"
          iconOnly
          onClick={() => {
            if (back.onBack) {
              back.onBack();
            } else if (back.to === -1 && window.history.state?.idx > 0) {
              navigate(-1);
            } else {
              navigate(back.to === -1 ? (back.fallback ?? '/today') : back.to);
            }
          }}
          aria-label={back.label}
        >
          <BackIcon />
        </Button>
      ) : (
        <MenuButton />
      )}
      <div className={styles.titles}>
        {crumb ? <span className={styles.crumb}>{crumb}</span> : null}
        <h1>{title}</h1>
      </div>
      {back ? (
        <MenuButton />
      ) : (
        <GlassMenu
          label={t('accountMenu', 'Account menu')}
          trigger={(p) => (
            <button
              type="button"
              className={styles.me}
              aria-label={t('accountMenuFor', 'Account menu, {{name}}', { name: person })}
              {...p}
            >
              <span className={styles.meInner} aria-hidden="true">
                {person ? initials(person) : '·'}
              </span>
            </button>
          )}
        >
          {(close) => (
            <>
              <SwitchRow
                label={t('darkMode', 'Dark mode')}
                checked={dark}
                onChange={(on) => setTheme(on ? 'dark' : 'light')}
              />
              <MenuSeparator />
              <MenuItem
                onClick={() => {
                  close();
                  navigate('/more');
                }}
              >
                {t('settingsAndAccount', 'Settings and account')}
              </MenuItem>
              {/* TASK-0028: the one way from the phone to the desktop (top-right menu). */}
              <MenuItem
                onClick={() => {
                  close();
                  openFullSystem();
                }}
              >
                {t('fullSystem', 'Full system')}
                <span className={styles.menuItemEnd} aria-hidden="true">
                  <ExternalIcon />
                </span>
                <span className={kitStyles.srOnly}>{t('opensDesktopShort', '(full desktop view)')}</span>
              </MenuItem>
            </>
          )}
        </GlassMenu>
      )}
    </header>
  );
}

const TABS: Array<{ key: TabKey; path: string; Icon: React.ComponentType }> = [
  { key: 'today', path: '/today', Icon: TodayIcon },
  { key: 'patients', path: '/patients', Icon: PatientsIcon },
  { key: 'tasks', path: '/tasks', Icon: TasksIcon },
  { key: 'more', path: '/more', Icon: MoreIcon },
];

export function activeTab(pathname: string): TabKey | null {
  return TABS.find((x) => pathname === x.path || pathname.startsWith(`${x.path}/`))?.key ?? null;
}

// TASK-0022: Results and Orders moved into the bar, Bill (checkout) moved to the menu's "This patient" group.
type PatientTab = 'summary' | 'vitals' | 'results' | 'orders' | 'notes';
const PATIENT_TABS: Array<{ key: PatientTab; Icon: React.ComponentType }> = [
  { key: 'summary', Icon: SummaryIcon },
  { key: 'vitals', Icon: VitalsIcon },
  { key: 'results', Icon: ResultsIcon },
  { key: 'orders', Icon: OrdersIcon },
  { key: 'notes', Icon: NotesIcon },
];

interface BarItem {
  key: string;
  label: string;
  path?: string;
  Icon: React.ComponentType;
  assistant?: boolean;
}

/**
 * Glass segmented bottom bar with a sliding indicator (Smoother .seg). Two sets (TASK-0013):
 * app screens  Today · Patients · [Assistant] · Tasks · More
 * patient      Summary · Vitals · Results · [Assistant] · Orders · Notes (TASK-0022; Bill is in the menu)
 * The Assistant is the centre terracotta pill and opens the chat sheet; the rest are links.
 */
export function TabBar() {
  const { t } = useTranslation();
  const { pathname } = useShellPath();
  const navigate = useNavigate();
  const config = useConfig<AgenticConfig>();
  const { assistantOpen } = useUiStore();
  const seg = useRef<HTMLDivElement>(null);
  const [ind, setInd] = useState<{ x: number; w: number } | null>(null);
  const { patientUuid } = contextFromPath(pathname);
  const showButton = useShowButton();
  const withAssistant = config?.assistant?.enabled !== false && showButton('assistant.open');

  const assistant: BarItem = {
    key: 'assistant',
    label: t('assistant', 'Assistant'),
    Icon: AssistantIcon,
    assistant: true,
  };
  let items: Array<BarItem>;
  let current: string | null;
  if (patientUuid) {
    const labels: Record<PatientTab, string> = {
      summary: t('tabSummary', 'Summary'),
      vitals: t('tabVitals', 'Vitals'),
      results: t('tabResults', 'Results'),
      orders: t('tabOrders', 'Orders'),
      notes: t('tabNotes', 'Notes'),
    };
    const p = `/patient/${encodeURIComponent(patientUuid)}`;
    items = PATIENT_TABS.map(({ key, Icon }) => ({ key, label: labels[key], path: `${p}/${key}`, Icon }));
    current =
      PATIENT_TABS.find(
        ({ key }) => pathname.startsWith(`/patient/${patientUuid}/${key}`) || pathname.startsWith(`${p}/${key}`),
      )?.key ?? null;
  } else {
    const labels: Record<TabKey, string> = {
      today: t('tabToday', 'Today'),
      patients: t('tabPatients', 'Patients'),
      tasks: t('tabTasks', 'Tasks'),
      more: t('tabMore', 'More'),
    };
    items = TABS.map(({ key, path, Icon }) => ({ key, label: labels[key], path, Icon }));
    current = activeTab(pathname);
  }
  if (withAssistant) {
    const mid = Math.ceil(items.length / 2); // centre slot: 2 of 4 (app), 3 of 5 (patient)
    items = [...items.slice(0, mid), assistant, ...items.slice(mid)];
  }

  useLayoutEffect(() => {
    const place = () => {
      const el = seg.current?.querySelector<HTMLElement>('[aria-current="page"]');
      setInd(el ? { x: el.offsetLeft, w: el.offsetWidth } : null);
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [current, patientUuid]);

  const base = `${window.getOpenmrsSpaBase()}agenticmrs`;
  return (
    <nav
      className={styles.tabbar}
      aria-label={patientUuid ? t('patientNavigation', 'Patient navigation') : t('mainNavigation', 'Main navigation')}
      data-variant={patientUuid ? 'patient' : 'app'}
    >
      <div className={classNames(styles.seg, { [styles.segCompact]: items.length > 5 })} ref={seg}>
        <span
          className={styles.segInd}
          aria-hidden="true"
          style={ind ? { transform: `translateX(${ind.x}px)`, width: ind.w } : { opacity: 0 }}
        />
        {items.map(({ key, label, path, Icon, assistant: isAssistant }) =>
          isAssistant ? (
            <button
              key={key}
              type="button"
              className={classNames(styles.segBtn, styles.segAssist)}
              aria-haspopup="dialog"
              aria-expanded={assistantOpen}
              onClick={() => uiStore.openAssistant()}
            >
              <span className={styles.assistPill} aria-hidden="true">
                <Icon />
              </span>
              {label}
            </button>
          ) : (
            <a
              key={key}
              href={`${base}${path}`}
              className={styles.segBtn}
              aria-current={current === key ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault();
                navigate(path!);
              }}
            >
              <Icon />
              {label}
            </a>
          ),
        )}
      </div>
    </nav>
  );
}

/** Phone app shell: glass app bar, content, FAB, glass tab bar or action bar, toasts. */
export default function AppShell({ title, crumb, back, fab, dock, actionBar, offlineBanner, children }: AppShellProps) {
  useShellChrome();
  const online = useOnline();
  const main = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo?.(0, 0);
  }, [pathname]);
  // TASK-0028: patient chart background (shell.scss); <html> too, so the overscroll area matches.
  const shellPath = useShellPath().pathname;
  const inChart = Boolean(contextFromPath(shellPath).patientUuid);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (inChart) {
      root.setAttribute('data-amrs-chart', '');
    } else {
      root.removeAttribute('data-amrs-chart');
    }
    return () => root.removeAttribute('data-amrs-chart');
  }, [inChart]);
  return (
    <>
      <div className={styles.shell} data-amrs-shell-root="" data-amrs-chart={inChart ? '' : undefined}>
        <AppBar title={title} crumb={crumb} back={back} />
        <main
          ref={main}
          className={classNames(styles.screen, {
            [styles.screenNoFab]: !fab && !dock && !actionBar,
            [styles.screenDock]: dock,
          })}
          id="amrs-main"
          tabIndex={-1}
        >
          {!online ? (offlineBanner ?? <OfflineBanner />) : null}
          {children}
        </main>
        {fab ? <div className={styles.fab}>{fab}</div> : null}
        {dock ? <div className={styles.dock}>{dock}</div> : null}
        {actionBar ?? <TabBar />}
      </div>
      <NavDrawer />
      <Messaging />
      <AssistantSheet />
      <ToastHost />
    </>
  );
}

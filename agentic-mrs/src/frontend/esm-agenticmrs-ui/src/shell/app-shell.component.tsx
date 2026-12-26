/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import ToastPlace from '../components/toast-place.component';
import { useTranslation } from '../utils/i18n';
import { useLocation, useNavigate } from 'react-router-dom';
import classNames from 'classnames';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Button, initials, kitStyles } from '../kit/primitives.component';
import { SwitchRow } from '../kit/collections.component';
import { GlassMenu, MenuItem, MenuNote, MenuSeparator, SheetSkeleton } from '../kit/overlays.component';
import OfflineBanner from '../components/offline-banner.component';
import UpdatingStrip, { useUpdatingWord } from '../components/updating-strip.component';
import LeftSaves from '../components/left-saves.component';
import LateAllergyChecks from '../components/late-allergy-check.component';
import { SectionError } from '../components/section.component';
import { useOnline } from '../hooks/useOnline';
import { uiStore, useUiStore } from '../assistant/assistant-store';
import { lazyPart, prefetchPartWhenIdle } from './lazy-part';
import { contextFromPath } from '../assistant/screens';
import {
  AssistantIcon,
  BackIcon,
  ExternalIcon,
  MenuIcon,
  MoreIcon,
  NotesIcon,
  OrdersIcon,
  PatientsIcon,
  QueueIcon,
  ResultsIcon,
  SummaryIcon,
  TasksIcon,
  TodayIcon,
  VitalsIcon,
} from './icons.component';
import NavDrawer from './nav-drawer.component';
import { openFullSystem } from './desktop-links';
import { useUnreadCount } from '../messages/unread';
import { useShellPath } from './shell-path';
import { goUpTo, pagesBehind, useHistoryTrail } from '../hooks/useLeaveGuard';
import { applyTheme, useThemePreference } from './theme';
import styles from './shell.scss';
import { useShowButton } from './buttons';
import { useAppAccess, useEntryLabel } from './app-access';

export type TabKey = 'today' | 'patients' | 'queue' | 'tasks' | 'more';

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

/**
 * TASK-0038 #4: a screen that shows the patient banner registers it here; the app bar then drops its `crumb` (the
 * banner is the identity line: no second, cut-off copy of the name above the title). One rule for every chart screen.
 */
const BannerContext = createContext<(delta: number) => void>(() => undefined);
export function usePatientBannerPresent() {
  const register = useContext(BannerContext);
  useLayoutEffect(() => {
    register(1);
    return () => register(-1);
  }, [register]);
}

/** Large text (TASK-0038 #3): ResizeObserver when there is one (not in jsdom). */
function observe(els: Array<Element | null | undefined>, cb: () => void): () => void {
  if (typeof ResizeObserver === 'undefined') {
    return () => undefined;
  }
  const ro = new ResizeObserver(() => cb());
  els.forEach((el) => el && ro.observe(el));
  return () => ro.disconnect();
}

/**
 * BUG-0422: is there anything in the host's top nav container? On our route the stock header is not mounted, but the
 * container keeps its fixed height (and maybe an empty wrapper <div> of an app that left). Anything else counts as content.
 */
function navHasContent(nav: HTMLElement): boolean {
  const walk = document.createTreeWalker(nav, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const n = walk.currentNode;
    const holder = n.nodeType === Node.TEXT_NODE ? n.parentElement : (n as Element);
    if (holder?.closest('style, script, template')) {
      continue;
    }
    if (n.nodeType === Node.TEXT_NODE ? n.textContent?.trim() : (n as Element).tagName !== 'DIV') {
      return true;
    }
  }
  return false;
}

/** Keeps <html> marked while the shell is mounted, and the O3 nav height in a CSS var (0 on phones and without a nav). */
function useShellChrome() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-amrs-shell', '');
    root.setAttribute('data-amrs-auto-theme', ''); // lets the dark tokens apply on our screens only
    applyTheme();
    const measure = () => {
      const nav = document.getElementById('omrs-top-nav-app-container');
      // an empty container is taken out of the layout too (shell.scss): it pushed the page down by its own height
      root.toggleAttribute('data-amrs-no-top-nav', !nav || !navHasContent(nav));
      const h = nav && getComputedStyle(nav).display !== 'none' ? nav.getBoundingClientRect().height : 0;
      root.style.setProperty('--amrs-nav-h', `${Math.round(h)}px`);
    };
    measure();
    window.addEventListener('resize', measure);
    // a header that arrives (or leaves) while the screen is open
    const host = document.getElementById('omrs-top-nav-app-container');
    const mo = host && typeof MutationObserver !== 'undefined' ? new MutationObserver(measure) : null;
    mo?.observe(host!, { childList: true, subtree: true, characterData: true });
    return () => {
      window.removeEventListener('resize', measure);
      mo?.disconnect();
      root.removeAttribute('data-amrs-no-top-nav');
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
        unread ? t('openMenuUnread', 'Menu, {{count}} unread messages', { defaultValue_one: 'Menu, {{count}} unread message', count: unread }) : t('openMenu', 'Menu')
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

/**
 * Relay connection + unread badge on every screen (TASK-0021). Since episodes 1.8.2 the session carries no key
 * (SEC-1786), so the connector itself asks GET /agenticmrs/me/messaging-key once per user and starts only with a key.
 * Lazy: no crypto in the shell chunk (and the crypto part loads only for key holders).
 */
const MessagingConnector = React.lazy(() => import('../messages/connector.component'));
function Messaging() {
  const session = useSession();
  const config = useConfig<AgenticConfig>();
  return config?.messaging?.enabled !== false && session?.authenticated && session?.user?.uuid ? (
    <React.Suspense fallback={null}>
      <MessagingConnector />
    </React.Suspense>
  ) : null;
}

/**
 * TASK-0056: the assistant sheet's code (the sheet, local rules, chart context, its medicine and list helpers) was in
 * the chunk every phone screen downloads first (~1/3 of it). Now it comes when the assistant is first opened, or in
 * idle time ASSISTANT_PREFETCH_MS after the shell mounts (and with the chart screens' prefetch once a chart has loaded,
 * root.component.tsx), so a first tap rarely waits. While it downloads the sheet's frame shows, busy.
 */
export const assistantPart = lazyPart(() => import('../assistant/assistant-sheet.component'));
export const ASSISTANT_PREFETCH_MS = 15000;
function LazyAssistantSheet() {
  const { t } = useTranslation();
  const { assistantOpen } = useUiStore();
  // mounted from its first opening on (the sheet keeps its own state between openings, as before)
  const [wanted, setWanted] = useState(assistantOpen);
  if (assistantOpen && !wanted) {
    setWanted(true);
  }
  useEffect(() => prefetchPartWhenIdle(assistantPart, ASSISTANT_PREFETCH_MS), []);
  if (!wanted) {
    return null;
  }
  const frame = (failed?: React.ReactNode) =>
    assistantOpen ? (
      <SheetSkeleton
        onClose={() => uiStore.closeAssistant()}
        full
        // not the real sheet's name: "Assistant" (screen readers and tests) is the sheet that can be used
        title={t('assistOpening', 'Opening the assistant…')}
        label={t('assistLoading', 'Opening the assistant')}
        failed={failed}
      />
    ) : null;
  return (
    <assistantPart.Part
      props={{}}
      loading={frame()}
      failed={(retry) => frame(<SectionError message={t('assistLoadFailed', "The assistant didn't open. Check your connection and try again.")} onRetry={retry} />)}
    />
  );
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
  const access = useAppAccess();
  const updating = useUpdatingWord(); // BUG-0445: in the bar, so it is in view at every scroll position and moves nothing
  // BUG-0044: O3's desktop sends a session without user.person to its sign-in page (the role can't read People, so
  // the session leaves the person out). In limited mode that is a dead end: no "Full system", one plain line instead.
  const desktopBlocked = access.mode === 'limited' && Boolean(session?.authenticated) && !session?.user?.person;
  return (
    <header className={classNames(styles.appbar, styles.appbarLead)}>
      {back ? (
        <Button
          variant="ghost"
          iconOnly
          onClick={() => {
            if (back.onBack) {
              back.onBack();
            } else if (back.to === -1 && pagesBehind() > 0) {
              navigate(-1);
            } else if (back.to === -1) {
              navigate(back.fallback ?? '/today');
            } else {
              // BUG-0083: "Back to <parent>" steps back when the parent is the previous entry (no push)
              goUpTo(navigate, back.to);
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
        {updating || crumb ? (
          <span className={styles.crumb}>
            {updating ? (
              <span role="status" data-testid="updating-word">
                {updating}
              </span>
            ) : null}
            {updating && crumb ? ' · ' : null}
            {crumb}
          </span>
        ) : null}
        {/* TASK-0038 #3: the title wraps to 2 lines at large text instead of ending in "…" */}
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
              {desktopBlocked ? (
                <MenuNote>
                  {t(
                    'fullSystemNeedsProfile',
                    'Full system needs a staff profile on your account. Ask your clinic admin.',
                  )}
                </MenuNote>
              ) : (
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
              )}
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
  // BUG-0079: the nurse's and physician's worklist on the bar (thumb zone): Queue -> Call in = 2 taps, no top-left menu
  { key: 'queue', path: '/queue', Icon: QueueIcon },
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
 * app screens  Today · Patients · Queue · [Assistant] · Tasks · More (Queue: button queue.callIn, BUG-0079)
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
  const access = useAppAccess();
  const entryLabel = useEntryLabel();
  const limited = access.mode === 'limited' ? access.entry : undefined;
  // L-12: limited mode has no Assistant (its tools read patients the user cannot read), except a job entry whose persona
  // file shows assistant.open (BUG-0173, access.assistant)
  const withAssistant = (!limited || access.assistant === true) && config?.assistant?.enabled !== false && showButton('assistant.open');

  // BUG-0097: bottom-navigation labels are short single words that always show (Material 3 navigation bar, Apple HIG
  // tab bars). "Assistant" did not fit a 54-56 px slot in the six-item bars, so the visible word is "Ask"; the button's
  // accessible name starts with it ("Ask the assistant", WCAG 2.5.3 label in name). Owner review: DEFERRED.md.
  const assistant: BarItem = {
    key: 'assistant',
    label: t('tabAsk', 'Ask'),
    Icon: AssistantIcon,
    assistant: true,
  };
  let items: Array<BarItem>;
  let current: string | null;
  if (limited) {
    // L-12 limited mode (e.g. pharmacist): the entry screen + More, nothing that needs patient read access
    // BUG-0173: plus Queue when the persona shows its switches (access.screens); Messages stays in the menu, as in full mode
    items = [
      { key: limited.key, label: entryLabel(limited.key), path: limited.path, Icon: OrdersIcon },
      ...(access.screens?.includes('queue') ? [{ key: 'queue', label: t('queueTitle', 'Queue'), path: '/queue', Icon: QueueIcon }] : []),
      { key: 'more', label: t('tabMore', 'More'), path: '/more', Icon: MoreIcon },
    ];
    current = items.find((x) => pathname === x.path || pathname.startsWith(`${x.path}/`))?.key ?? null;
  } else if (patientUuid) {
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
      queue: t('queueTitle', 'Queue'),
      tasks: t('tabTasks', 'Tasks'),
      more: t('tabMore', 'More'),
    };
    items = TABS.filter(({ key }) => key !== 'queue' || showButton('queue.callIn')).map(({ key, path, Icon }) => ({
      key,
      label: labels[key],
      path,
      Icon,
    }));
    current = activeTab(pathname);
  }
  if (withAssistant) {
    const mid = Math.ceil(items.length / 2); // centre slot: 2 of 4 (app), 3 of 5 (patient)
    items = [...items.slice(0, mid), assistant, ...items.slice(mid)];
  }

  // TASK-0038 #3: when any label is wider than its slot (large text / text zoom), the bar shows icons only and keeps
  // the words as the links' accessible names (iOS/Android large-text tab bar pattern); the screen title says where you are.
  const [iconsOnly, setIconsOnly] = useState(false);
  useLayoutEffect(() => {
    const root = seg.current;
    if (!root) {
      return;
    }
    const measure = () => {
      const btns = Array.from(root.querySelectorAll<HTMLElement>('[data-seg-item]'));
      const over = btns.some((b) => {
        const label = b.querySelector<HTMLElement>('[data-seg-label]');
        return label ? label.scrollWidth > b.clientWidth - 2 : false;
      });
      setIconsOnly(over);
      const el = root.querySelector<HTMLElement>('[aria-current="page"]');
      setInd(el ? { x: el.offsetLeft, w: el.offsetWidth } : null);
    };
    measure();
    const stop = observe([root, ...Array.from(root.querySelectorAll('[data-seg-label]'))], measure);
    window.addEventListener('resize', measure);
    return () => {
      stop();
      window.removeEventListener('resize', measure);
    };
  }, [current, patientUuid, items.length]);

  const base = `${window.getOpenmrsSpaBase()}agenticmrs`;
  return (
    <nav
      className={classNames(styles.tabbar, { [styles.tabbarCompact]: items.length > 5 })}
      aria-label={
        patientUuid && !limited ? t('patientNavigation', 'Patient navigation') : t('mainNavigation', 'Main navigation')
      }
      data-variant={patientUuid && !limited ? 'patient' : limited ? 'limited' : 'app'}
      data-fit={iconsOnly ? 'icons' : undefined}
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
              aria-label={t('askAssistant', 'Ask the assistant')}
              aria-haspopup="dialog"
              aria-expanded={assistantOpen}
              onClick={() => uiStore.openAssistant()}
              data-seg-item=""
            >
              {/* TASK-0038 #9: accent icon only; the pill fills only while the assistant sheet is open */}
              <span className={styles.assistPill} aria-hidden="true">
                <Icon />
              </span>
              <span className={styles.segLabel} data-seg-label="">
                {label}
              </span>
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
              data-seg-item=""
            >
              <Icon />
              <span className={styles.segLabel} data-seg-label="">
                {label}
              </span>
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
  useHistoryTrail(useLocation().pathname);
  const online = useOnline();
  const main = useRef<HTMLElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const fabRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const [banners, setBanners] = useState(0);
  const registerBanner = useCallback((d: number) => setBanners((n) => Math.max(0, n + d)), []);
  // TASK-0038 #3: the content keeps clear of what is really there: app bar (title may wrap), bottom bar (may grow
  // at large text) and FAB (bigger at large text); measured, so nothing ends up under them at scroll end.
  useLayoutEffect(() => {
    const shell = shellRef.current;
    const m = main.current;
    if (!shell || !m) {
      return;
    }
    const bar = shell.querySelector<HTMLElement>('header');
    const bottom = shell.querySelector<HTMLElement>(':scope > nav, :scope > [data-testid="bottom-action-bar"]');
    const measure = () => {
      const base = parseFloat(getComputedStyle(shell).getPropertyValue('--appbar-h')) || 56;
      const h = bar ? Math.ceil(bar.getBoundingClientRect().height) : 0;
      if (h > base + 1) {
        m.style.setProperty('--appbar-h', `${h}px`);
      } else {
        m.style.removeProperty('--appbar-h');
      }
      const bh = bottom ? Math.ceil(bottom.getBoundingClientRect().height) : 0;
      if (bh) {
        shell.style.setProperty('--amrs-bottom-real', `${bh}px`);
      }
      const fh = fabRef.current ? Math.ceil(fabRef.current.getBoundingClientRect().height) : 0;
      if (fh) {
        shell.style.setProperty('--amrs-fab-space', `${Math.max(104, fh + 56)}px`);
      } else {
        shell.style.removeProperty('--amrs-fab-space');
      }
      // BUG-0079: a dock of action buttons can wrap to 2-3 lines at large text; the last row stays clear of it
      const dh = dockRef.current ? Math.ceil(dockRef.current.getBoundingClientRect().height) : 0;
      if (dh) {
        shell.style.setProperty('--amrs-dock-space', `${Math.max(120, dh + 40)}px`);
      } else {
        shell.style.removeProperty('--amrs-dock-space');
      }
    };
    measure();
    const stop = observe([bar, bottom, fabRef.current, dockRef.current], measure);
    return () => {
      stop();
      m.style.removeProperty('--appbar-h');
    };
  }, [Boolean(fab), Boolean(actionBar), Boolean(dock)]);
  // TASK-0038 #3: the extended FAB shrinks to its icon while scrolling down (Material extended-FAB pattern) and grows
  // back on scroll up or near the top; the words stay its accessible name.
  const [fabSmall, setFabSmall] = useState(false);
  useEffect(() => {
    if (!fab) {
      return;
    }
    let last = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      if (y < 48 || y < last - 4) {
        setFabSmall(false);
      } else if (y > last + 4) {
        setFabSmall(true);
      }
      last = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, [Boolean(fab)]);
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
      <BannerContext.Provider value={registerBanner}>
        <div className={styles.shell} data-amrs-shell-root="" data-amrs-chart={inChart ? '' : undefined} data-dock={dock && !fab ? (actionBar ? 'bar' : 'tabs') : undefined} ref={shellRef}>
          <AppBar title={title} crumb={banners > 0 ? undefined : crumb} back={back} />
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
            <LeftSaves />
            <UpdatingStrip />
            {children}
          </main>
          {fab ? (
            <div className={styles.fab} ref={fabRef} data-small={fabSmall ? '' : undefined}>
              {fab}
            </div>
          ) : null}
          {dock ? (
            <div className={styles.dock} ref={dockRef}>
              {dock}
            </div>
          ) : null}
          {actionBar ?? <TabBar />}
        </div>
      </BannerContext.Provider>
      <NavDrawer />
      <Messaging />
      <LazyAssistantSheet />
      <LateAllergyChecks />
      <ToastPlace />
    </>
  );
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useEffect, useRef } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import { ACTION_TOAST_MS, type ToastAction, showToast } from '../kit/overlays.component';
import { useTranslation } from '../utils/i18n';
import { httpStatus, isPermissionDenied, serverMessage } from '../utils/errors';
import { isSaveConflict } from '../utils/client-uuid';
import { isNotConfirmed } from '../utils/settle';
import { shownPatientName, useSession } from '../utils/server-text';

// BUG-0450: a save can finish after the user has gone on, maybe to the next patient. A finished save may move the screen
// only while its own form is still the open screen, for the same patient. Else the user stays where they are and is told
// what happened, with the patient's name. A save that failed after they left stays on screen (components/left-saves)
// with what was entered, until they close it: an unsaved form is never lost silently.
//
// `useSaveSpot(patientUuid)` gives `run(info, work)`. Around every save: `work` gets the spot, and uses `spot.leave` for
// each navigate after the save and `spot.toast` for each message about it.

export interface SpotInfo {
  /** What is being saved, as the user knows it: "Vitals", "New note". */
  what: string;
  patientUuid?: string;
  /** Not about a patient (a queue, a location, my supervising doctor): no patient is named. */
  noPatient?: boolean;
  /** Else the name this phone showed for `patientUuid` (server-text `shownPatientName`). */
  patientName?: string;
  /** In-app path of the form, to fill it in again. */
  form?: string;
  /** In-app path of the list the saved record is in. */
  record?: string;
  /** What was entered, in plain text: shown again if it is not saved. */
  typed?: string;
  /** The record being saved, when `what` and the patient do not name one record: "stop order 12". */
  item?: string;
  /** What the screen knows about its own errors: the words, and a state other than "not saved" / "not confirmed". */
  tell?: (e: unknown) => { state?: 'not-confirmed' | 'partly'; detail?: string } | undefined;
}

export interface SaveSpot {
  /** The form that started this save is still the open screen, for the same patient. */
  here: () => boolean;
  /** `showToast`; when the user has left, the message names the patient and offers the record. */
  toast: (text: string, level?: Parameters<typeof showToast>[1], ms?: number, action?: ToastAction) => number;
  /** Runs `go` (a navigate, closing a sheet) only while the user is still here. */
  leave: (go: () => void) => void;
}

export interface LeftSave {
  id: number;
  /** User who made the save: shown to nobody else. */
  by?: string;
  what: string;
  patientName?: string;
  /** `saving`: the user left and the server has not answered yet. `partly`: saved, one step is still to do. */
  state: 'saving' | 'not-saved' | 'not-confirmed' | 'partly';
  detail?: string;
  typed?: string;
  form?: string;
  record?: string;
}

// SEC[P2|PHI-ACCESS|SEC-1952]: what was entered in a save that failed after the user left stays in this phone's memory (patient name and entered text) until it is closed or the page reloads; it is shown only to the user who made the save, but not cleared when another user signs in in place: clear it with the other caches on a user change before production
let left: ReadonlyArray<LeftSave> = [];
let nextId = 1;
const unanswered = new Set<string>();
const listeners = new Set<() => void>();
const set = (next: ReadonlyArray<LeftSave>) => {
  left = next;
  listeners.forEach((l) => l());
};
export const leftSaves = {
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  get: () => left,
  close: (id: number) => {
    if (left.some((x) => x.id === id)) {
      set(left.filter((x) => x.id !== id));
    }
  },
  resetForTests: () => {
    unanswered.clear();
    set([]);
  },
};

/** The user left and the answer is still missing: said after this long, so a normal save shows nothing. */
export const STILL_SAVING_MS = 1500;

/** The open screen's navigate, for a message shown after the form itself is gone (set by the app shell). */
let go: NavigateFunction | undefined;
export const setSpotNavigate = (n: NavigateFunction | undefined) => {
  go = n;
};

const urlNow = () => window.location.pathname + window.location.search;

/** The sheet or dialog on top now, if any. A sheet that closes takes its element with it; opened again it is a new one. */
const topDialog = (): Element | undefined => Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).pop();

/**
 * BUG-0475: the same record, saved again (the sheet was closed and opened again) while the first try has no answer:
 * nothing is sent. The status keeps every screen's own words at "not saved": this second tap surely was not.
 */
export class StillSavingError extends Error {
  response = { status: 425 };
}

/**
 * BUG-0495: a save made from a sheet has been left as soon as that sheet is gone, also on the same page. This needs no
 * argument: the sheet that was on top at the tap is remembered here. `stillOpen` (third argument of `run`) replaces
 * that rule only where a screen knows better: one sheet that serves many rows, or a confirm sheet that closes at the tap.
 */
export function useSaveSpot(patientUuid?: string) {
  const { t } = useTranslation();
  const user = useSession()?.user?.uuid;
  const alive = useRef(false);
  const flying = useRef(new Set<() => void>());
  const patient = useRef(patientUuid);
  patient.current = patientUuid;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      flying.current.forEach((leftScreen) => leftScreen());
    };
  }, []);
  return useCallback(
    async <T>(info: SpotInfo, work: (spot: SaveSpot) => Promise<T>, stillOpen?: () => boolean): Promise<T> => {
      const url = urlNow();
      const who = patient.current;
      const uuid = info.noPatient ? undefined : info.patientUuid ?? who ?? /\/patient\/([^/?]+)/.exec(url)?.[1];
      // read when it is needed: the name can load after the tap
      const whose = () => info.patientName || shownPatientName(uuid) || (uuid ? t('leftNoName', 'Patient whose name did not load') : '');
      const sheet = topDialog();
      const onPage = () => alive.current && patient.current === who && urlNow() === url;
      const here = () => onPage() && (stillOpen ? stillOpen() : !sheet || sheet.isConnected);
      const key = `${uuid ?? info.patientName ?? ''}|${info.item ?? info.what}`;
      if (unanswered.has(key)) {
        showToast(
          t('leftStillSavingFirst', '{{what}}: the first try has no answer yet, so nothing was sent again. Wait for its result.', { what: info.what, interpolation: { escapeValue: false } }),
          'warning',
          ACTION_TOAST_MS,
        );
        throw new StillSavingError();
      }
      unanswered.add(key);
      let told = false;
      let moved = false; // this save itself moved the screen on
      const id = nextId++;
      const entry: Omit<LeftSave, 'state' | 'detail'> = { id, by: user, what: info.what, typed: info.typed?.trim() || undefined, form: info.form, record: info.record };
      let timer: ReturnType<typeof setTimeout> | undefined;
      const leftScreen = () => {
        if (told || moved) {
          return; // its result has been said: only a tidy step is still running
        }
        timer ??= setTimeout(() => set([...left, { ...entry, patientName: whose(), state: 'saving' }]), STILL_SAVING_MS);
      };
      flying.current.add(leftScreen);
      // a sheet closed on the same page tells nobody, so it is looked at
      const look = setInterval(() => (here() ? undefined : leftScreen()), 300);
      const answered = () => {
        unanswered.delete(key);
        clearInterval(look);
        flying.current.delete(leftScreen);
        clearTimeout(timer);
        leftSaves.close(id);
      };
      const named = (text: string) => {
        const name = whose();
        return name && !text.includes(name) ? t('leftNamed', '{{name}}: {{text}}', { name, text, interpolation: { escapeValue: false } }) : text;
      };
      const spot: SaveSpot = {
        here,
        leave: (f) => {
          if (here()) {
            moved = true;
            f();
          }
        },
        toast: (...args) => {
          told = true;
          if (here() || (moved && onPage())) {
            return showToast(...args);
          }
          const [text, level, ms, action] = args;
          const open = info.record && go && !urlNow().endsWith(info.record) ? { label: t('leftOpen', 'Open'), ariaLabel: t('leftOpenNamed', 'Open: {{what}}', { what: named(info.what), interpolation: { escapeValue: false } }), onAction: () => go?.(info.record!) } : undefined;
          return showToast(named(text), level, Math.max(ms ?? 0, ACTION_TOAST_MS), action ?? open);
        },
      };
      try {
        const res = await work(spot);
        answered();
        if (!told && !moved && !here()) {
          spot.toast(t('leftSaved', '{{what}} saved.', { what: info.what, interpolation: { escapeValue: false } }));
        }
        return res;
      } catch (e) {
        answered();
        if (!moved && !here()) {
          const own = info.tell?.(e);
          const state = own?.state ?? (isNotConfirmed(e) || isSaveConflict(e) ? 'not-confirmed' : 'not-saved');
          const detail = own?.detail ?? (isPermissionDenied(e) ? t('leftForbidden', "You don't have access to do this.") : httpStatus(e) ? serverMessage(e) : undefined);
          set([...left, { ...entry, patientName: whose(), state, detail }]);
          showToast(
            named(
              state === 'partly'
                ? t('leftPartlyToast', '{{what}} is saved, but one step is still to do. See the top of this page.', { what: info.what, interpolation: { escapeValue: false } })
                : state === 'not-confirmed'
                ? t('leftNotConfirmedToast', '{{what}} is not confirmed. See the top of this page.', { what: info.what, interpolation: { escapeValue: false } })
                : t('leftNotSavedToast', '{{what}} was not saved. See the top of this page.', { what: info.what, interpolation: { escapeValue: false } }),
            ),
            'critical',
            ACTION_TOAST_MS,
          );
        }
        throw e; // the form, if it is still there, says it as always
      }
    },
    [t, user],
  );
}

/** For a save this app does not run itself (the form engine): is the screen that started it still the open one? */
export function useStillHere(): () => boolean {
  const at = useRef({ alive: false, url: urlNow() });
  useEffect(() => {
    const now = at.current;
    now.alive = true;
    return () => {
      now.alive = false;
    };
  }, []);
  return useCallback(() => at.current.alive && urlNow() === at.current.url, []);
}

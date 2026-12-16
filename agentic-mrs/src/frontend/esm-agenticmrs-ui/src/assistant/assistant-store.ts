/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useSyncExternalStore } from 'react';
import type { PersonLite } from '../resources/today.resource';
import type { AnsweringEngine, AssistAction, AssistSource } from './contract';

/**
 * App-wide UI state for the two overlays every screen can open: the assistant sheet (from either bottom bar
 * or the menu) and the top-left menu. Each screen mounts its own AppShell, so the state lives here and
 * survives screen changes.
 */

export interface ChatMessage {
  id: number;
  role: 'user' | 'assistant' | 'app';
  text: string;
  source?: AssistSource;
  /** Engine that answered when source is llm (TASK-0019). */
  provider?: AnsweringEngine;
  actions?: Array<AssistAction>;
  /** open_patient with several matches */
  picks?: { query: string; patients: Array<PersonLite> };
  level?: 'info' | 'warning';
  /** Context the message was sent from, so old action cards don't act on a different patient. */
  patientUuid?: string;
  /** Answered by the on-phone rules because the gateway failed. */
  fallback?: boolean;
  /** TASK-0038 #6: read-only links under an app answer (open a list of this chart; no write). */
  links?: Array<{ label: string; to: string }>;
}

interface UiState {
  assistantOpen: boolean;
  drawerOpen: boolean;
  messages: Array<ChatMessage>;
  /** Text to put in the assistant input when it opens (e.g. "Add a note: "). */
  draftInput: string;
}

// SEC[P3|PHI-AT-REST|SEC-0131]: the assistant conversation (may contain patient names and clinical values) is kept in JS memory only for the session and cleared on sign-out; never persist it without encrypted per-user storage
let state: UiState = { assistantOpen: false, drawerOpen: false, messages: [], draftInput: '' };
let nextId = 1;
const listeners = new Set<() => void>();
const set = (patch: Partial<UiState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

export const uiStore = {
  get: () => state,
  openAssistant: (draftInput = '') => set({ assistantOpen: true, drawerOpen: false, draftInput }),
  closeAssistant: () => set({ assistantOpen: false }),
  openDrawer: () => set({ drawerOpen: true, assistantOpen: false }),
  closeDrawer: () => set({ drawerOpen: false }),
  addMessage: (m: Omit<ChatMessage, 'id'>): number => {
    const id = nextId++;
    set({ messages: [...state.messages, { ...m, id }] });
    return id;
  },
  clearConversation: () => set({ messages: [] }),
  /** Sign-out / tests. */
  reset: () => {
    state = { assistantOpen: false, drawerOpen: false, messages: [], draftInput: '' };
    listeners.forEach((l) => l());
  },
};

export function useUiStore(): UiState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}

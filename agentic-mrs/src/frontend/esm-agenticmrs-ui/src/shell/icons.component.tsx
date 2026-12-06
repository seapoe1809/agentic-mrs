/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';

// Thin-stroke line icons in the Smoother preview style (1.8 px stroke, round caps), drawn for AgenticMRS.
// Decorative: every icon sits next to a visible word.

const base = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  width: 22,
  height: 22,
  style: { fill: 'none' },
};

export const TodayIcon = () => (
  <svg {...base}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
  </svg>
);

export const PatientsIcon = () => (
  <svg {...base}>
    <circle cx="9" cy="8" r="3.2" />
    <path d="M3.5 19.5c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5" />
    <path d="M15.5 5.2a3 3 0 0 1 0 5.6M17.5 14.8c1.6.6 2.7 2.2 3 4.7" />
  </svg>
);

/** Queue: three people in a line (TASK-0015). */
export const QueueIcon = () => (
  <svg {...base}>
    <circle cx="5.5" cy="9" r="2" />
    <circle cx="12" cy="9" r="2" />
    <circle cx="18.5" cy="9" r="2" />
    <path d="M2.5 17c.4-2.2 1.5-3.5 3-3.5s2.6 1.3 3 3.5M9 17c.4-2.2 1.5-3.5 3-3.5s2.6 1.3 3 3.5M15.5 17c.4-2.2 1.5-3.5 3-3.5s2.6 1.3 3 3.5" />
  </svg>
);

export const TasksIcon = () => (
  <svg {...base}>
    <rect x="4" y="3.5" width="16" height="17" rx="4" />
    <path d="M8 9l1.6 1.6L12.5 7.7M8 15l1.6 1.6 2.9-2.9M15 9.5h1.5M15 15.5h1.5" />
  </svg>
);

export const MoreIcon = () => (
  <svg {...base}>
    <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="10" cy="17" r="2" />
  </svg>
);

export const BackIcon = () => (
  <svg {...base}>
    <path d="M15 5l-7 7 7 7" />
  </svg>
);

export const SearchIcon = () => (
  <svg {...base}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="M16 16l4.5 4.5" />
  </svg>
);

export const ScanIcon = () => (
  <svg {...base}>
    <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2M7 12h10" />
  </svg>
);

export const PlusIcon = () => (
  <svg {...base} strokeWidth={2.2}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);

/** List with a plus (TASK-0028: "Add to queue" on a patient row). */
export const QueueAddIcon = () => (
  <svg {...base}>
    <path d="M4 7h11M4 12h8M4 17h6M17.5 12.5v7M14 16h7" />
  </svg>
);

export const MenuIcon = () => (
  <svg {...base}>
    <path d="M4 7h16M4 12h16M4 17h10" />
  </svg>
);

/** Assistant: a small spark, not a robot face (calm, not cute). */
export const AssistantIcon = () => (
  <svg {...base}>
    <path d="M12 3.5l1.7 4.6 4.6 1.7-4.6 1.7L12 16.1l-1.7-4.6-4.6-1.7 4.6-1.7z" />
    <path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7zM5.5 15l.5 1.3 1.3.5-1.3.5-.5 1.3-.5-1.3-1.3-.5 1.3-.5z" />
  </svg>
);

export const SummaryIcon = () => (
  <svg {...base}>
    <rect x="5" y="3.5" width="14" height="17" rx="3.5" />
    <path d="M9 3.5v2h6v-2M8.5 11h7M8.5 15h4.5" />
  </svg>
);

export const VitalsIcon = () => (
  <svg {...base}>
    <path d="M12 20s-7.5-4.4-7.5-10A4.2 4.2 0 0 1 12 7.6 4.2 4.2 0 0 1 19.5 10c0 5.6-7.5 10-7.5 10z" />
    <path d="M7.5 12.5h2.2l1.3-2.3 2 4 1.3-1.7h2.2" />
  </svg>
);

export const NotesIcon = () => (
  <svg {...base}>
    <path d="M14 3.5H7a2.5 2.5 0 0 0-2.5 2.5v12A2.5 2.5 0 0 0 7 20.5h10a2.5 2.5 0 0 0 2.5-2.5V9z" />
    <path d="M14 3.5V9h5.5M8.5 13h7M8.5 16.5h4.5" />
  </svg>
);

export const BillIcon = () => (
  <svg {...base}>
    <path d="M6 3.5h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4z" />
    <path d="M9 8.5h6M9 12h6M9 15.5h3" />
  </svg>
);

/** Lab flask (patient bar: Results, TASK-0022). */
export const ResultsIcon = () => (
  <svg {...base}>
    <path d="M9.5 3.5h5M10.5 3.5v5.2L5.6 17.4A2.2 2.2 0 0 0 7.5 20.5h9a2.2 2.2 0 0 0 1.9-3.1l-4.9-8.7V3.5" />
    <path d="M7.6 14.5h8.8" />
  </svg>
);

/** Clipboard with check (patient bar: Orders, TASK-0022). */
export const OrdersIcon = () => (
  <svg {...base}>
    <rect x="5" y="4.5" width="14" height="16" rx="3" />
    <path d="M9 4.5v-1h6v1M8.8 12.5l2.2 2.2 4.3-4.4" />
  </svg>
);

export const ExternalIcon = () => (
  <svg {...base} width={18} height={18}>
    <path d="M13.5 4.5h6v6M19.5 4.5l-8 8M17 14v3.5a2 2 0 0 1-2 2H6.5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2H10" />
  </svg>
);

export const MicIcon = () => (
  <svg {...base}>
    <rect x="9" y="3.5" width="6" height="11" rx="3" />
    <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5" />
  </svg>
);

export const SendIcon = () => (
  <svg {...base}>
    <path d="M4.5 12h11M11 6.5l5.5 5.5-5.5 5.5" />
  </svg>
);

export const ChevronIcon = () => (
  <svg {...base} width={18} height={18}>
    <path d="M9 6l6 6-6 6" />
  </svg>
);

/** Settings (TASK-0019): three sliders. */
export const SettingsIcon = () => (
  <svg {...base}>
    <path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" />
    <circle cx="15" cy="6" r="2" />
    <circle cx="9" cy="12" r="2" />
    <circle cx="17" cy="18" r="2" />
  </svg>
);

// Messaging (TASK-0021)
export const MessagesIcon = () => (
  <svg {...base}>
    <path d="M4.5 5.5h15a1.5 1.5 0 0 1 1.5 1.5v8.5a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3.5V17h-1A1.5 1.5 0 0 1 3 15.5V7a1.5 1.5 0 0 1 1.5-1.5Z" />
    <path d="M7.5 10h9M7.5 13h6" />
  </svg>
);

export const MailIcon = () => (
  <svg {...base}>
    <rect x="3" y="5.5" width="18" height="13" rx="2" />
    <path d="m3.8 7 8.2 6 8.2-6" />
  </svg>
);

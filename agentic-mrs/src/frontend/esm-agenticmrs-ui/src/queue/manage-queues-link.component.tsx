/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from '../utils/i18n';
import { Button } from '../kit/primitives.component';
import { useShowButton } from '../shell/buttons';
import styles from './manage-queues.scss';

// TASK-0059: kept apart from manage-queues.component.tsx so the Queue screen (and the menu) do not load the manage
// screen's code; the route /queue/manage loads it on its own.

export interface ManageCan {
  create: boolean;
  edit: boolean;
  retire: boolean;
}

/** queue.create / queue.edit / queue.retire (persona matrix + Manage Queues). Any of them = "Manage queues" shows. */
export function useCanManageQueues(): ManageCan & { any: boolean } {
  const show = useShowButton();
  const can = { create: show('queue.create'), edit: show('queue.edit'), retire: show('queue.retire') };
  return { ...can, any: can.create || can.edit || can.retire };
}

export const MANAGE_QUEUES_PATH = '/queue/manage';

/** "Manage queues" on the Queue screen: under the list, or "Add a queue" as the next action when a location has none. */
export function ManageQueuesLink({ label, variant = 'ghost' }: { label?: string; variant?: 'ghost' | 'primary' }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const can = useCanManageQueues();
  if (!can.any) {
    return null;
  }
  return (
    <Button variant={variant} block={variant === 'ghost'} className={variant === 'ghost' ? styles.manage : undefined} onClick={() => navigate(MANAGE_QUEUES_PATH)}>
      {label ?? t('manageQueues', 'Manage queues')}
    </Button>
  );
}

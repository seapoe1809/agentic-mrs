/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import type { OrderingBlock } from '../resources/ordering-status.resource';

/**
 * H20: does a staff role place orders (sign them, or send them for cosign)? Read from the persona files the phone
 * already has (knowledgebase/ui/<persona>.json `order_policy.sign` -> make kb-sync -> config `buttons.personas`); the
 * server's staff persona key is that file's id. `unknown` = not in the config or no clear policy: the caller keeps the
 * general ordering line. Words only: who may order is decided by the server.
 */
export type RoleOrdering = 'orders' | 'none' | 'unknown';

export function roleOrdering(rawButtons: unknown, personaKey: string | undefined | null): RoleOrdering {
  const list = (rawButtons as { personas?: unknown } | null | undefined)?.personas;
  if (!personaKey || !Array.isArray(list)) {
    return 'unknown';
  }
  const p = list.find((x) => (x as { id?: unknown } | null)?.id === personaKey) as { order_policy?: { sign?: unknown } } | undefined;
  const sign = p?.order_policy?.sign;
  return sign === 'none' ? 'none' : sign === 'direct' || sign === 'cosign' ? 'orders' : 'unknown';
}

/**
 * BUG-0435: the reason the server itself writes when a staff member is added (CredentialingServiceImpl.NEW_STAFF_REASON).
 * Nobody marked this person: any other reason was chosen by someone and must keep showing.
 */
export const NEW_STAFF_REASON = 'New staff member: ordering stays off until credentialed';

/** Ordering is off only because the person is new, and their role places no orders: nothing is wrong or left to do. */
export function offOnlyBecauseNew(block: Pick<OrderingBlock, 'state' | 'reason'>, role: RoleOrdering): boolean {
  return role === 'none' && block.state === 'not_credentialed' && block.reason?.trim() === NEW_STAFF_REASON;
}

export function useRoleOrdering(personaKey: string | undefined | null): RoleOrdering {
  const config = useConfig<AgenticConfig>();
  return roleOrdering(config?.buttons, personaKey);
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { useShowButton } from '../shell/buttons';
import { usePersonaPolicy } from '../shell/persona-policy';
import type { Cosigner } from '../resources/pending-order-urls';
import { type MySupervisor, type SupervisorStatus, useMySupervisor } from '../resources/supervisor.resource';

// TASK-0071 (PERSONAS.md §6, ADR 0016): the supervising doctor of a mid-level, shell side. Light on purpose (no picker,
// no order code): the app root mounts SupervisorSync so every encounter save has the supervisor, whatever screen it is
// on. The picker, the sign-in step, the More section and the "Choose your supervising doctor first" gate are in
// components/supervisor-picker.component.tsx. Spec: docs/design/screens/supervisor.md.

export interface SupervisorFeature {
  path?: string;
  status: SupervisorStatus;
  /** The server answered and says this user is a mid-level (orders and notes need a supervising doctor). */
  active: boolean;
  supervisor: Cosigner | null;
  reason: MySupervisor['reason'];
  /** The "Supervising provider" encounter role exists on the server. */
  configured: boolean;
  /** Sign order / Save note stay off: a mid-level without a supervisor (or the server is not set up for it). */
  blocked: boolean;
  /** The picker may be offered (persona switch supervisor.select + Add Orders for the candidate search). */
  canChoose: boolean;
  /** Replace the cached answer after a POST /me/supervisor. */
  update: (next: MySupervisor) => void;
  /** Ask the server again (after a save it refused for the supervisor). */
  retry: () => void;
}

/**
 * The supervisor feature for the signed-in user. GET /me/supervisor is sent only for a persona that needs a supervisor
 * (order_policy.requires_supervisor, after the merge) with the supervisor.select switch on: never for a doctor, nurse
 * or the front desk. A 404 (module older than 1.5.0) or 403 = everything hidden, nothing gated (status `off`).
 * Display gating only: the server refuses a mid-level's order or note without an eligible supervisor (SupervisorGuard).
 */
export function useSupervisorFeature(): SupervisorFeature {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const show = useShowButton();
  const policy = usePersonaPolicy();
  const path = config?.criticalAck?.path;
  const who = session?.authenticated !== false ? session?.user?.uuid : undefined;
  const switchOn = show('supervisor.select');
  const enabled = policy.requiresSupervisor && switchOn;
  const res = useMySupervisor(path, enabled, who);
  const data = res.data;
  const active = res.status === 'ready' && Boolean(data?.required);
  const configured = Boolean(data?.encounterRoleUuid);
  return {
    path,
    status: res.status,
    active,
    supervisor: active ? (data?.supervisor ?? null) : null,
    reason: active ? (data?.reason ?? null) : null,
    configured,
    blocked: active && (!data?.supervisor || !configured),
    canChoose: active && switchOn,
    update: res.update,
    retry: res.retry,
  };
}

/** Mounted once at the app root: keeps the encounter-save copy of the supervisor current on every screen. */
export function SupervisorSync() {
  useSupervisorFeature();
  return null;
}

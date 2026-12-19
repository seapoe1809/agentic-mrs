/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from '../utils/i18n';
import AppShell from './app-shell.component';
import { Alert } from '../components/alert.component';
import { Button } from '../kit/primitives.component';
import { goUpTo } from '../hooks/useLeaveGuard';
import { type ButtonId, useCosignSubmitAvailability, useShowButton } from './buttons';
import { SkeletonList } from '../kit/collections.component';

/**
 * BUG-0170: route-level gate for screens whose every entry point is a persona switch (hidden-entry routes). A typed or
 * bookmarked link, an assistant link or Back history could open the screen even though the persona file (and, for
 * orders, `order_policy.sign = none`) hides every button that leads there; the screen then ended in a dead end that
 * blamed something else (New order: "no provider record"). Now such a link shows one plain "Not available for your
 * role." screen with the way back (copy guide 3.7, TASK-0057 pattern). The rule is the same `useShowButton` as the
 * buttons: persona `show` + the privilege map + the persona order policy, so nothing is hard-coded per persona.
 * Manage queues keeps its own in-screen line (TASK-0059).
 */
// SEC[P3|AUTHZ|SEC-1351]: route gates (New order, New note, Register, Edit patient, Fill form) are display only, from the cached session role names and privileges like the button matrix; the server must still reject order, note and patient writes the persona may not make (refs SEC-1330, SEC-0484)
export type GatedScreen = 'newOrder' | 'newNote' | 'register' | 'editPatient' | 'formFill';

/** The switches that open each screen. Any one of them shown = the screen opens (same ids as its entry buttons). */
export const SCREEN_SWITCHES: Record<GatedScreen, ReadonlyArray<ButtonId>> = {
  // New order: order.new (Orders, Results, Summary), medicine.add (Medicines; renew / change dose / order again follow
  // it), referral.save (?kind=referral). With sign = none all three are hidden (shell/persona-policy.ts).
  newOrder: ['order.new', 'medicine.add', 'referral.save'],
  newNote: ['note.write'],
  register: ['patient.register'],
  editPatient: ['patient.edit'],
  formFill: ['form.fill'],
};

export function screenAllowed(show: (id: ButtonId) => boolean, screen: GatedScreen): boolean {
  return SCREEN_SWITCHES[screen].some((id) => show(id));
}

/** "Not available for your role." in the app shell: title of the screen, one line, one way back (thumb zone). */
export function NotForRoleScreen({ screen }: { screen: GatedScreen }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { patientUuid } = useParams();
  const chart = `/patient/${encodeURIComponent(patientUuid ?? '')}`;
  const copy: Record<GatedScreen, { title: string; back: string; to: string }> = {
    newOrder: { title: t('newOrder', 'New order'), back: t('backToOrders', 'Back to orders'), to: `${chart}/orders` },
    newNote: { title: t('newNote', 'New note'), back: t('backToNotes', 'Back to notes'), to: `${chart}/notes` },
    register: { title: t('registerPatient', 'Register patient'), back: t('backToPatients', 'Back to patients'), to: '/patients' },
    editPatient: { title: t('editPatientDetails', 'Edit patient details'), back: t('backToSummary', 'Back to summary'), to: `${chart}/summary` },
    formFill: { title: t('clinicalForms', 'Clinical forms'), back: t('backToForms', 'Back to forms'), to: `${chart}/forms` },
  };
  const c = copy[screen];
  return (
    <AppShell title={c.title} back={{ label: c.back, to: c.to }}>
      <Alert
        level="neutral"
        role="status"
        title={t('notForYourRole', 'Not available for your role.')}
        actions={
          <Button variant="primary" size="lg" onClick={() => goUpTo(navigate, c.to)} data-testid="not-for-role-back">
            {c.back}
          </Button>
        }
      >
        {t('notForYourRoleNext', 'Ask your clinic admin if you need it.')}
      </Alert>
    </AppShell>
  );
}

/** Renders the screen when the persona may open it, else NotForRoleScreen. */
export default function RoleGate({ screen, children }: { screen: GatedScreen; children: React.ReactNode }) {
  const { t } = useTranslation();
  const show = useShowButton();
  // TASK-0070: a cosign sender's New order opens once the server says Send for cosign is there (no "not for your role"
  // flash on a cold deep link while that one read is on its way)
  const cosign = useCosignSubmitAvailability();
  if (screenAllowed(show, screen)) {
    return <>{children}</>;
  }
  if (screen === 'newOrder' && cosign === 'checking') {
    return (
      <AppShell title={t('newOrder', 'New order')}>
        <SkeletonList rows={3} label={t('loading', 'Loading…')} />
      </AppShell>
    );
  }
  return <NotForRoleScreen screen={screen} />;
}

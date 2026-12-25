/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { Button, kitStyles } from '../kit/primitives.component';
import { Sheet } from '../kit/overlays.component';
import { clearRecentPatients } from '../resources/patients.resource';
import { resetListScope } from '../resources/scope';
import { uiStore } from '../assistant/assistant-store';
import { setDesktopOptOut } from './phone-redirect';
import { clearSessionSupervisor } from '../resources/supervisor-session';
import { forgetAllUnlinkedAnswers, forgetConsultMissing } from '../resources/consult.resource';
import { forgetCredentialingData } from '../resources/credentialing.resource';

/** Sign out: wipe what this phone holds in memory (recent patients, assistant conversation), then O3 logout. */
export function signOut() {
  clearRecentPatients();
  resetListScope();
  uiStore.reset();
  setDesktopOptOut(false);
  clearSessionSupervisor(); // TASK-0071
  forgetConsultMissing(); // TASK-0072: the next sign-in asks the consult module again
  forgetAllUnlinkedAnswers();
  forgetCredentialingData(); // SEC-1610: cached staff documents / records (an open image preview goes with the page load)
  window.location.assign(`${window.getOpenmrsSpaBase()}logout`);
}

/** Confirmation sheet before signing out (More tab and the top-left menu). */
export function SignOutSheet({
  open,
  onClose,
  onSignOut = signOut,
}: {
  open: boolean;
  onClose: () => void;
  onSignOut?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('signOutQ', 'Sign out of AgenticMRS on this phone?')}
      footer={
        <>
          <Button onClick={onClose}>{t('stay', 'Stay signed in')}</Button>
          <Button variant="danger" onClick={onSignOut}>
            {t('signOut', 'Sign out')}
          </Button>
        </>
      }
    >
      <p className={kitStyles.small}>{t('signOutNote', 'Anything you have not saved on this phone will be lost.')}</p>
    </Sheet>
  );
}

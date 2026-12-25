/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import { useSession } from '../utils/server-text';
import BrandLogo from '../components/brand-logo.component';
import LocationPicker from '../components/location-picker.component';
import { SupervisorMoreSection } from '../components/supervisor-picker.component';
import { SupervisedMoreRow } from './supervised-list.component';
import { Button, Card, initials, kitStyles } from '../kit/primitives.component';
import { List, ListRow, Section, Segmented } from '../kit/collections.component';
import { showToast } from '../kit/overlays.component';
import AppShell from '../shell/app-shell.component';
import { ChevronIcon } from '../shell/icons.component';
import { SignOutSheet, signOut } from '../shell/sign-out.component';
import { type ThemePreference, useThemePreference } from '../shell/theme';
import {
  type LoginLocation,
  chooseLocation,
  saveDefaultLocation,
  useLoginLocations,
} from '../resources/session.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import styles from './screens.scss';

export interface MoreViewProps {
  userName: string;
  userDetail?: string;
  locationName?: string;
  /** Current session location uuid (ticked in the list). */
  locationUuid?: string;
  locations: TrackedResult<Array<LoginLocation>>;
  onPickLocation: (l: LoginLocation) => Promise<void>;
  onSignOut: () => void;
  /** TASK-0071: More > Supervising doctor (a mid-level only; the screen passes SupervisorMoreSection). */
  supervisorSection?: React.ReactNode;
  /** TASK-0083: extra More tools rows above Settings (the screen passes SupervisedMoreRow: doctor / admin only). */
  moreTools?: React.ReactNode;
}

/**
 * More (TASK-0011 screen 7): who is signed in, work location (TASK-0028 dropdown; the choice is also the default for
 * the next sign-in), theme, sign out. No desktop link here (TASK-0028): the only way is the top-right "Full system".
 */
export function MoreView({ userName, userDetail, locationName, locationUuid, locations, onPickLocation, onSignOut, supervisorSection, moreTools }: MoreViewProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [theme, setTheme] = useThemePreference();
  const [confirmOut, setConfirmOut] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // Remount (closes the dropdown) after a change.
  const [pickerKey, setPickerKey] = useState(0);

  return (
    <AppShell title={t('tabMore', 'More')} crumb={locationName}>
      <Card>
        <div className={styles.profile}>
          <span className={styles.profileAvatar} aria-hidden="true">
            {initials(userName || '?')}
          </span>
          <div>
            <p className={kitStyles.title}>{userName}</p>
            {userDetail ? <p className={kitStyles.small}>{userDetail}</p> : null}
          </div>
        </div>
      </Card>

      <Section title={t('workLocation', 'Work location')}>
        <Card>
          <LocationPicker
            key={pickerKey}
            label={t('changeLocationLabel', 'Location')}
            value={locationUuid}
            placeholder={locationName ?? t('noLocation', 'No location chosen')}
            locations={locations}
            busyUuid={busy}
            onPick={async (l) => {
              if (busy || l.uuid === locationUuid) {
                setPickerKey((k) => k + 1);
                return;
              }
              setBusy(l.uuid);
              try {
                await onPickLocation(l);
                setPickerKey((k) => k + 1);
                showToast(t('locationChanged', 'Location changed to {{name}}.', { name: l.name }));
              } catch {
                showToast(t('locationFailed', "Location didn't change. Try again."), 'warning');
              } finally {
                setBusy(null);
              }
            }}
            hint={t('locationHintDefault', 'New visits and vitals are saved here. Also your default at the next sign-in.')}
          />
        </Card>
      </Section>

      {supervisorSection}

      <Section title={t('appearance', 'Appearance')}>
        <Card>
          <Segmented<ThemePreference>
            label={t('theme', 'Theme')}
            value={theme}
            onChange={setTheme}
            options={[
              { key: 'system', label: t('themeSystem', 'System') },
              { key: 'light', label: t('themeLight', 'Light') },
              { key: 'dark', label: t('themeDark', 'Dark') },
            ]}
          />
          <p className={kitStyles.small} style={{ marginTop: 10 }}>
            {t('themeNote', 'Applies to AgenticMRS screens on this phone. The full desktop view stays light.')}
          </p>
        </Card>
      </Section>

      <Section title={t('moreTools', 'More tools')}>
        <List>
          {moreTools}
          <ListRow
            title={t('settings', 'Settings')}
            subtitle={t('settingsHint', 'Assistant engine: MedGemma or Claude Code.')}
            end={<ChevronIcon />}
            onClick={() => navigate('/settings')}
          />
        </List>
      </Section>

      <Button variant="ghost" block onClick={() => setConfirmOut(true)} style={{ color: 'var(--danger)' }}>
        {t('signOut', 'Sign out')}
      </Button>
      <p className={styles.about}>
        <BrandLogo height={24} />
        {t('about', 'AgenticMRS · built on OpenMRS')}
      </p>

      <SignOutSheet open={confirmOut} onClose={() => setConfirmOut(false)} onSignOut={onSignOut} />
    </AppShell>
  );
}

export default function MoreScreen() {
  const session = useSession();
  const locations = useLoginLocations();
  const user = session?.user;
  return (
    <MoreView
      userName={user?.person?.display ?? user?.display ?? ''}
      userDetail={[user?.username || user?.systemId, user?.roles?.map((r) => r.display).join(', ')].filter(Boolean).join(' · ')}
      locationName={session?.sessionLocation?.display}
      locationUuid={session?.sessionLocation?.uuid}
      locations={locations}
      onPickLocation={async (l) => {
        await chooseLocation(l.uuid);
        // TASK-0028 (H5): the new place is also the default for the next sign-in; not blocking if that fails.
        await saveDefaultLocation(l.uuid).catch(() => undefined);
      }}
      onSignOut={signOut}
      supervisorSection={<SupervisorMoreSection />}
      moreTools={<SupervisedMoreRow />}
    />
  );
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { useParams } from 'react-router-dom';
import { Alert, AlertBadge } from '../components/alert.component';
import { Button, Delta, GlowCard, Tile, kitStyles } from '../kit/primitives.component';
import { ColumnBars, ProgressBar, Sparkline } from '../kit/charts.component';
import { ChipFilter, Field, List, ListRow, Section, Segmented, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { Avatar } from '../kit/primitives.component';
import AppShell from '../shell/app-shell.component';
import { PlusIcon } from '../shell/icons.component';
import { TodayView } from '../screens/today.component';
import { failed, fixtureToday, loading, ok } from './fixtures';
import { galleryScreens } from './gallery-screens';

const statusNames = { waiting: ['Waiting'], consult: ['In Service'] };

/**
 * Design review routes (TASK-0011 "UI first"): ${openmrsSpaBase}agenticmrs/design/<screen>[-state].
 * Every screen rendered from SYNTHETIC fixtures, no backend calls, for screenshots and ui-tester.
 */
export default function DesignScreens() {
  const { screen = 'kit' } = useParams();
  const fx = fixtureToday();
  switch (screen) {
    case 'kit':
      return <KitGallery />;
    case 'today':
      return <TodayView visits={ok(fx.visits)} queue={ok(fx.queue)} history={ok(fx.history)} bills={ok(fx.bills)} critical={ok(fx.critical)} statusNames={statusNames} locationName="OPD Block A" />;
    case 'today-loading':
      return <TodayView visits={loading()} queue={loading()} history={loading()} bills={loading()} critical={loading()} statusNames={statusNames} locationName="OPD Block A" />;
    case 'today-empty':
      return <TodayView visits={ok([])} queue={ok([])} history={ok(fx.history.map((d) => ({ ...d, count: 0 })))} bills={ok([])} critical={ok([])} statusNames={statusNames} locationName="OPD Block A" />;
    case 'today-error':
      return <TodayView visits={failed()} queue={failed(404)} history={ok(fx.history)} bills={failed()} critical={failed()} statusNames={statusNames} locationName="OPD Block A" />;
    default: {
      const render = galleryScreens[screen];
      return render ? render() : <KitGallery />;
    }
  }
}

function KitGallery() {
  const [chip, setChip] = useState<'all' | 'a' | 'b'>('all');
  const [seg, setSeg] = useState<'system' | 'light' | 'dark'>('system');
  const [sheet, setSheet] = useState(false);
  return (
    <AppShell
      title="Kit"
      crumb="Design · synthetic data"
      fab={
        <Button variant="primary" size="lg" onClick={() => showToast('Saved. This is a sample toast.')}>
          <PlusIcon />
          Sample action
        </Button>
      }
    >
      <GlowCard label="Hero glow card" value={12} meta="3 waiting · 4 finished" badge="+2 vs yesterday">
        <ColumnBars values={[9, 6, 11, 14, 8, 12, 7]} labels={['F', 'S', 'S', 'M', 'T', 'W', 'T']} label="Sample bars" />
      </GlowCard>
      <div className={kitStyles.grid2}>
        <Tile label="Pulse" value={88} unit="bpm" aside={<Delta direction="up">+6</Delta>} tone="var(--moss)">
          <Sparkline values={[72, 75, 80, 78, 84, 88]} />
        </Tile>
        <Tile label="SpO₂" value={91} unit="%" critical aside={<AlertBadge level="critical">Critical low</AlertBadge>} tone="var(--danger)">
          <Sparkline values={[97, 96, 95, 93, 92, 91]} />
        </Tile>
        <Tile label="Waiting" value={3} aside={<span className={kitStyles.small}>max 25 min</span>} tone="var(--ochre)">
          <ProgressBar value={0.4} />
        </Tile>
        <Tile label="To bill" value={2} aside={<span className={kitStyles.small}>pending</span>}>
          <ProgressBar value={0.25} />
        </Tile>
      </div>
      <ChipFilter<'all' | 'a' | 'b'>
        label="Sample filter"
        value={chip}
        onChange={setChip}
        options={[
          { key: 'all', label: 'All', count: 7 },
          { key: 'a', label: 'Waiting', count: 3, tone: 'var(--ochre)' },
          { key: 'b', label: 'In consult', count: 1, tone: 'var(--moss-tone)' },
        ]}
      />
      <Section title="Dense list" meta="3 rows">
        <List>
          <ListRow lead={<Avatar name="Asha Example" />} title="Asha Example" subtitle="F · 35 y · TEST-000123" end="08:05" endSub="Waiting 25 min" onClick={() => setSheet(true)} />
          <ListRow lead={<Avatar name="Ravi Sample" />} title="Ravi Sample" subtitle="M · 62 y · TEST-000187" end="08:40" endSub="In consult" extra={<AlertBadge level="critical">Allergies</AlertBadge>} onClick={() => setSheet(true)} />
          <ListRow lead={<Avatar name="Meera Testcase" />} title="Meera Testcase" subtitle="F · 8 y · TEST-000201" end="09:10" endSub="In visit" onClick={() => setSheet(true)} />
        </List>
      </Section>
      <Section title="Fields and controls">
        <div className={kitStyles.card} style={{ display: 'grid', gap: 12 }}>
          <Field label="Pulse" unit="bpm" inputMode="decimal" placeholder="—" labelAside="Last: 84 · 2 d ago" />
          <Field label="Temperature" unit="°C" inputMode="decimal" defaultValue="44" error="44 °C can't be right. Check the reading and enter it again." />
          <Segmented<'system' | 'light' | 'dark'> label="Theme" value={seg} onChange={setSeg} options={[{ key: 'system', label: 'System' }, { key: 'light', label: 'Light' }, { key: 'dark', label: 'Dark' }]} />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button variant="primary">Save</Button>
            <Button>Edit</Button>
            <Button variant="moss">Try again</Button>
            <Button variant="ghost">Skip</Button>
            <Button variant="primary" disabled>
              Disabled
            </Button>
          </div>
        </div>
      </Section>
      <Section title="Alerts">
        <div className={kitStyles.stack}>
          <Alert level="critical" title="Allergies (2)">Penicillin · Hives · Severe</Alert>
          <Alert level="info" title="Offline. You can read what is already on screen." />
        </div>
      </Section>
      <Section title="Loading">
        <SkeletonList rows={2} label="Loading sample" />
      </Section>
      <Sheet
        open={sheet}
        onClose={() => setSheet(false)}
        kicker="Sample sheet"
        title="Asha Example"
        lead={<Avatar name="Asha Example" size="lg" />}
        footer={
          <>
            <Button onClick={() => setSheet(false)}>Close</Button>
            <Button variant="primary" onClick={() => setSheet(false)}>
              Open chart
            </Button>
          </>
        }
      >
        <div className={kitStyles.grid3}>
          <Tile label="BP" value="128/84" />
          <Tile label="HR" value={88} />
          <Tile label="SpO₂" value={97} unit="%" />
        </div>
      </Sheet>
    </AppShell>
  );
}

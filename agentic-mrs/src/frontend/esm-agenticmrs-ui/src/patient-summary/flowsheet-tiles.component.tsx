/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useMemo } from 'react';
import { useTranslation } from '../utils/i18n';
import { useParams } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { AlertBadge } from '../components/alert.component';
import { Tile, kitStyles } from '../kit/primitives.component';
import type { AgenticConfig } from '../config-schema';
import { type FlowsheetTile, normalizeFlowsheet, useFlowsheetLatest } from '../resources/flowsheet.resource';
import { formatValueUnit } from '../utils/format';

/** Presentational: Vitals+ values (glucose, I/O balance, GCS / CIWA-Ar totals with their configured band). */
export function FlowsheetTilesView({
  tiles,
  unitLabels,
}: {
  tiles: Array<FlowsheetTile>;
  unitLabels: Record<string, string>;
}) {
  const { t } = useTranslation();
  if (!tiles.length) {
    return null;
  }
  return (
    <div className={kitStyles.gridTiles} style={{ marginTop: 10 }} data-testid="flowsheet-tiles">
      {tiles.map((x) => {
        const unit = x.unit ? (unitLabels[x.unit] ?? x.unit) : undefined;
        const label = x.windowHours ? t('ioTileLabel', 'I/O {{hours}} h', { hours: x.windowHours }) : x.label;
        const tone =
          x.band?.level === 'critical' ? 'var(--danger)' : x.band?.level === 'warning' ? 'var(--warning)' : undefined;
        return (
          <Tile
            key={x.key}
            label={label}
            value={x.value}
            unit={unit}
            critical={x.band?.level === 'critical'}
            tone={tone}
            ariaLabel={[label, formatValueUnit(x.value, unit), x.detail, x.band?.label].filter(Boolean).join(', ')}
            aside={x.band ? <AlertBadge level={x.band.level}>{x.band.label}</AlertBadge> : undefined}
          >
            {x.detail ? <span className={kitStyles.small}>{x.detail}</span> : <span style={{ height: 28 }} />}
          </Tile>
        );
      })}
    </div>
  );
}

/** Self-loading tiles for the summary vitals section; renders nothing without a knowledgebase flowsheet. */
export default function FlowsheetTiles({
  patientUuid,
  unitLabels,
}: {
  patientUuid?: string;
  unitLabels: Record<string, string>;
}) {
  const params = useParams();
  const config = useConfig<AgenticConfig>();
  const flowsheet = useMemo(() => normalizeFlowsheet(config?.flowsheet), [config?.flowsheet]);
  const result = useFlowsheetLatest(patientUuid ?? params.patientUuid, flowsheet);
  return result.data ? <FlowsheetTilesView tiles={result.data} unitLabels={unitLabels} /> : null;
}

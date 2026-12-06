/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { type FlagLevel, flagLevel } from '../components/clinical-value.component';
import type { ResultItem } from './chart-lists.resource';
import { inWindow } from './lab-flags';

// Lab review (TASK-0020, docs/design/screens/orders-results.md "Lab review"): results grouped by test. Grouping and
// sorting are presentation only. Flags are the backend's interpretation codes; normal and critical ranges are the
// backend's FHIR referenceRange (concept reference ranges generated from the knowledgebase). Nothing is computed here
// that could change a clinical meaning.

export interface LabGroup {
  key: string;
  name: string;
  latest: ResultItem;
  /** Newest first. */
  history: Array<ResultItem>;
  /** Numeric values, oldest -> newest, at most `trendCount` (for the sparkline). */
  trend: Array<number>;
  level: FlagLevel;
  /** Earlier results (not the latest) that the lab flagged. */
  earlierFlagged: number;
  /**
   * An earlier result (not the latest) is CRITICAL. BUG-0005: such a test is listed under "Flagged only" too, so
   * the Results screen never hides a critical value that the summary's safety strip still alerts on.
   */
  earlierCritical: boolean;
  /** The newest earlier critical result inside the window (shown as context: value and time). */
  earlierCriticalItem?: ResultItem;
}

const RANK: Record<FlagLevel, number> = {
  'critical-high': 0,
  'critical-low': 0,
  critical: 0,
  high: 1,
  low: 1,
  abnormal: 1,
  normal: 2,
  none: 2,
};

export const isFlagged = (level: FlagLevel) => RANK[level] < 2;

/** Belongs under "Flagged only": the latest result is flagged, or an earlier one was critical (BUG-0005). */
export const isFlaggedGroup = (g: Pick<LabGroup, 'level' | 'earlierCritical'>) => isFlagged(g.level) || g.earlierCritical;

/** Sort rank: latest critical, then earlier critical, then abnormal, then the rest. */
const groupRank = (g: Pick<LabGroup, 'level' | 'earlierCritical'>) => (RANK[g.level] === 0 ? 0 : g.earlierCritical ? 0.5 : RANK[g.level]);

/**
 * Group newest-first results by test (concept uuid, else name). Flagged tests first (critical, then abnormal), then A–Z.
 * BUG-0005 / TASK-0027 (one rule with Summary and Today): an earlier critical counts only inside the rolling window
 * `windowHours` (config lab.criticalWindowHours); a later normal result does not close it.
 */
export function groupLabResults(
  items: Array<ResultItem>,
  criticalCodes: Array<string>,
  trendCount = 6,
  opts: { windowHours?: number; now?: Date } = {},
): Array<LabGroup> {
  const map = new Map<string, Array<ResultItem>>();
  for (const r of items) {
    const key = r.conceptUuid || r.name;
    map.set(key, [...(map.get(key) ?? []), r]);
  }
  const groups: Array<LabGroup> = [];
  for (const [key, rows] of map) {
    const history = [...rows].sort((a, b) => (b.effective ?? '').localeCompare(a.effective ?? ''));
    const latest = history[0];
    const earlierCriticalItem = history
      .slice(1)
      .find((r) => RANK[flagLevel(r.interpretationCode, criticalCodes)] === 0 && (opts.windowHours === undefined || inWindow(r.effective, opts.windowHours, opts.now)));
    const trend = history
      .map((r) => r.numeric)
      .filter((n): n is number => typeof n === 'number')
      .slice(0, Math.max(0, trendCount))
      .reverse();
    groups.push({
      key,
      name: latest.name,
      latest,
      history,
      trend,
      level: flagLevel(latest.interpretationCode, criticalCodes),
      earlierFlagged: history.slice(1).filter((r) => isFlagged(flagLevel(r.interpretationCode, criticalCodes))).length,
      earlierCritical: Boolean(earlierCriticalItem),
      ...(earlierCriticalItem ? { earlierCriticalItem } : {}),
    });
  }
  return groups.sort((a, b) => groupRank(a) - groupRank(b) || a.name.localeCompare(b.name));
}

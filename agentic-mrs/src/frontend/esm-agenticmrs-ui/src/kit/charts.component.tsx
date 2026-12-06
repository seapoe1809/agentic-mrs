/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import classNames from 'classnames';
import styles from './kit.scss';

/** Path for a sparkline in a 100 × 28 box (Smoother `spark()`), exported for tests. */
export function sparkPath(values: Array<number>): string {
  if (values.length < 2) {
    return '';
  }
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  return values
    .map((v, i) => `${i ? 'L' : 'M'}${((i / (values.length - 1)) * 100).toFixed(1)} ${(26 - ((v - lo) / span) * 22).toFixed(1)}`)
    .join(' ');
}

/** Trend line. Decorative (aria-hidden): the number it belongs to is always written as text. */
export function Sparkline({ values, tone, className }: { values: Array<number>; tone?: string; className?: string }) {
  const line = sparkPath(values);
  if (!line) {
    return null;
  }
  return (
    <svg
      className={classNames(styles.spark, className)}
      viewBox="0 0 100 28"
      preserveAspectRatio="none"
      aria-hidden="true"
      style={tone ? ({ '--tone': tone } as React.CSSProperties) : undefined}
      data-testid="sparkline"
    >
      <path className={styles.sparkArea} d={`${line} L100 28 L0 28 Z`} />
      <path className={styles.sparkLine} vectorEffect="non-scaling-stroke" d={line} />
    </svg>
  );
}

/** Thin progress bar (Smoother .bar). `value` 0..1. */
export function ProgressBar({ value, tone, label }: { value: number; tone?: string; label?: string }) {
  const v = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return (
    <div
      className={styles.bar}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      style={tone ? ({ '--tone': tone } as React.CSSProperties) : undefined}
    >
      <i style={{ '--v': v.toFixed(3) } as React.CSSProperties} />
    </div>
  );
}

/** Column bars with day labels (hero card). `label` is the accessible summary of all values. */
export function ColumnBars({
  values,
  labels,
  highlight = values.length - 1,
  label,
  tone,
}: {
  values: Array<number>;
  labels: Array<string>;
  highlight?: number;
  label: string;
  tone?: string;
}) {
  const hi = Math.max(1, ...values);
  return (
    <div>
      <div className={styles.cols} role="img" aria-label={label} style={tone ? ({ '--tone': tone } as React.CSSProperties) : undefined}>
        {values.map((v, i) => (
          <i key={i} className={i === highlight ? styles.now : undefined} style={{ '--v': (v / hi).toFixed(3) } as React.CSSProperties} />
        ))}
      </div>
      <div className={styles.days} aria-hidden="true">
        {labels.map((l, i) => (
          <span key={i}>{l}</span>
        ))}
      </div>
    </div>
  );
}

// ---------------- time-scaled trend (TASK-0027) ----------------

export interface TimePoint {
  /** ms since epoch */
  at: number;
  value: number;
  /** Out of range: marked individually (bigger point, ring for critical), never left to the band alone. */
  mark?: 'critical' | 'abnormal';
}

const W = 320;
const H = 140;
const PAD = { l: 8, r: 8, t: 10, b: 10 };

/** Geometry for TimeChart, exported for tests: x by timestamp (not evenly spaced), y by value; band clipped to the box. */
export function timeChartGeometry(points: Array<TimePoint>, band?: { low?: number; high?: number }) {
  const sorted = [...points].sort((a, b) => a.at - b.at);
  const vals = sorted.map((p) => p.value);
  const bandVals = [band?.low, band?.high].filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  let lo = Math.min(...vals, ...bandVals);
  let hi = Math.max(...vals, ...bandVals);
  if (hi === lo) {
    lo -= 1;
    hi += 1;
  }
  const padY = (hi - lo) * 0.08;
  lo -= padY;
  hi += padY;
  const t0 = sorted[0]?.at ?? 0;
  const t1 = sorted[sorted.length - 1]?.at ?? 0;
  const x = (at: number) => (t1 === t0 ? W / 2 : PAD.l + ((at - t0) / (t1 - t0)) * (W - PAD.l - PAD.r));
  const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
  const dots = sorted.map((p) => ({ ...p, x: Number(x(p.at).toFixed(1)), y: Number(y(p.value).toFixed(1)) }));
  const line = dots.map((d, i) => `${i ? 'L' : 'M'}${d.x} ${d.y}`).join(' ');
  const shade =
    bandVals.length > 0
      ? {
          y1: Number(y(Math.min(hi, band?.high ?? hi)).toFixed(1)),
          y2: Number(y(Math.max(lo, band?.low ?? lo)).toFixed(1)),
        }
      : undefined;
  return { dots, line, shade, lo, hi, width: W, height: H };
}

/**
 * Trend chart for one test (research §2): line with points, x = actual time, shaded normal band only when a range is
 * given, every out-of-range point marked. Decorative for screen readers: the result list under it is the accessible
 * version, so the SVG is aria-hidden.
 */
export function TimeChart({ points, band }: { points: Array<TimePoint>; band?: { low?: number; high?: number } }) {
  if (points.length < 2) {
    return null;
  }
  const g = timeChartGeometry(points, band);
  return (
    <svg className={styles.timeChart} viewBox={`0 0 ${g.width} ${g.height}`} aria-hidden="true" data-testid="time-chart">
      {g.shade ? (
        <rect className={styles.timeBand} x={0} width={g.width} y={g.shade.y1} height={Math.max(0, g.shade.y2 - g.shade.y1)} data-testid="normal-band" />
      ) : null}
      <path className={styles.timeLine} d={g.line} vectorEffect="non-scaling-stroke" />
      {g.dots.map((d, i) =>
        d.mark ? (
          <g key={i} data-testid={`mark-${d.mark}`}>
            {d.mark === 'critical' ? <circle className={styles.timeRing} cx={d.x} cy={d.y} r={7} /> : null}
            <circle className={d.mark === 'critical' ? styles.timeCritical : styles.timeAbnormal} cx={d.x} cy={d.y} r={4.5} />
          </g>
        ) : (
          <circle key={i} className={styles.timeDot} cx={d.x} cy={d.y} r={3} />
        ),
      )}
    </svg>
  );
}

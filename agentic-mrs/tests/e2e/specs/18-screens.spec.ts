/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * Phone screen polish pass (handoff item 2, TASK-0026). Opens every phone screen and checks what a phone user feels:
 * - no sideways scroll on the page (layout fits 360 px),
 * - every visible control is at least 48 x 48 px (ADR 0004 / humanizer: 44 pt minimum, project target 48 px),
 * - axe colour-contrast passes (light and dark).
 * Read only: nothing is written (asserted).
 *
 * Screenshots: set SCREENS_DIR (e.g. docs/design/screens/2026-12-17) to save one PNG per screen per project, and an
 * audit JSON (every finding, also ellipsis-truncated text) next to them. Synthea data only.
 */
import * as fs from 'fs';
import * as path from 'path';
import { AxeBuilder, REST, expect, isChartWrite, test, type Page } from '../fixtures';
import { patientsWithActiveVisit } from '../data';

const MIN = 48;
// SEC[P3|PHI-AT-REST|SEC-0491]: SCREENS_DIR writes full-page screenshots of every chart screen into the repo (docs/); safe only on the Synthea dev stack: add a guard that refuses non-synthetic servers before this runs anywhere else
const OUT = process.env.SCREENS_DIR ? path.resolve(__dirname, '..', '..', '..', process.env.SCREENS_DIR) : null;

interface Finding {
  kind: 'target' | 'overflow' | 'clipped' | 'ellipsis' | 'contrast';
  what: string;
  size?: string;
}

/** In-page audit: small targets, page overflow, clipped text. Runs in the browser. */
async function audit(page: Page): Promise<Array<Finding>> {
  return page.evaluate((min) => {
    const out: Array<{ kind: string; what: string; size?: string }> = [];
    const label = (el: Element) => {
      const a = el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('title') || el.getAttribute('name') || '';
      const cls = typeof el.className === 'string' ? el.className.split(' ').filter(Boolean).slice(0, 2).join('.') : '';
      return `${el.tagName.toLowerCase()}${cls ? '.' + cls : ''} "${a.replace(/\s+/g, ' ').trim().slice(0, 40)}"`;
    };
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0;
    };
    if (document.documentElement.scrollWidth > window.innerWidth + 1) {
      out.push({ kind: 'overflow', what: 'page scrolls sideways', size: `${document.documentElement.scrollWidth}>${window.innerWidth}` });
    }
    const sel = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=radio], [role=checkbox], [role=switch], [role=link], [role=menuitem], [role=option]';
    const seen = new Set<Element>();
    document.querySelectorAll(sel).forEach((el) => {
      if (!visible(el) || el.closest('[aria-hidden="true"], [inert]')) {
        return;
      }
      // A native input inside a larger label/tile, or a visually hidden input with its own label (Carbon radios and
      // checkboxes, e.g. in the O3 form engine): the label is the target.
      const hiddenChoice = el.tagName === 'INPUT' && ['radio', 'checkbox'].includes((el as HTMLInputElement).type) && el.id;
      const forLabel = hiddenChoice ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
      const host = (el.tagName === 'INPUT' && (el.closest('label') || forLabel)) || el;
      if (seen.has(host)) {
        return;
      }
      seen.add(host);
      const r = host.getBoundingClientRect();
      // Hit area = the box plus an absolutely positioned ::after/::before that extends it (kit .sm, .chip, .segOption).
      let w = r.width;
      let h = r.height;
      for (const pseudo of ['::after', '::before']) {
        const ps = getComputedStyle(host, pseudo);
        if (ps.content === 'none' || ps.position !== 'absolute') {
          continue;
        }
        const px = (v: string) => (v.endsWith('px') ? parseFloat(v) : 0);
        w = Math.max(w, r.width - px(ps.left) - px(ps.right));
        h = Math.max(h, r.height - px(ps.top) - px(ps.bottom));
      }
      if (w < min - 0.5 || h < min - 0.5) {
        out.push({ kind: 'target', what: label(el), size: `${Math.round(w)}x${Math.round(h)}` });
      }
      // Items in a horizontal scroller (chip rows) may start off-screen by design.
      let scroller: Element | null = host.parentElement;
      while (scroller && !['auto', 'scroll'].includes(getComputedStyle(scroller).overflowX)) {
        scroller = scroller.parentElement;
      }
      if (!scroller && (r.right > window.innerWidth + 1 || r.left < -1)) {
        out.push({ kind: 'overflow', what: `off-screen ${label(el)}`, size: `${Math.round(r.left)}..${Math.round(r.right)}` });
      }
    });
    document.querySelectorAll('body *').forEach((el) => {
      const h = el as HTMLElement;
      // Visually hidden (screen-reader only) text is 1 px by design.
      if (!visible(h) || !h.childNodes.length || h.closest('[aria-hidden="true"]') || h.getBoundingClientRect().width <= 1) {
        return;
      }
      const hasText = Array.from(h.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? '').trim().length > 0);
      if (!hasText) {
        return;
      }
      const s = getComputedStyle(h);
      const clipsX = h.scrollWidth > h.clientWidth + 1 && s.overflowX !== 'visible';
      const clipsY = h.scrollHeight > h.clientHeight + 2 && s.overflowY === 'hidden' && s.webkitLineClamp === 'none';
      if (clipsX || clipsY) {
        out.push({ kind: s.textOverflow === 'ellipsis' || s.webkitLineClamp !== 'none' ? 'ellipsis' : 'clipped', what: label(h), size: `${h.scrollWidth}/${h.clientWidth}x${h.scrollHeight}/${h.clientHeight}` });
      }
    });
    return out as Array<Finding>;
  }, MIN);
}

async function contrast(page: Page): Promise<Array<Finding>> {
  const r = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
  return r.violations.flatMap((v) => v.nodes.map((n) => ({ kind: 'contrast' as const, what: `${n.target.join(' ')} ${(n.any[0]?.message ?? '').slice(0, 120)}` })));
}

interface Shot {
  name: string;
  path: (p: string) => string;
  /** Optional step after load (open a sheet etc.). */
  then?: (page: Page) => Promise<void>;
  persona?: 'anonymous';
}

const SCREENS: Array<Shot> = [
  { name: '01-today', path: () => '/today' },
  { name: '02-patients', path: () => '/patients' },
  { name: '03-tasks', path: () => '/tasks' },
  { name: '04-queue', path: () => '/queue' },
  { name: '05-more', path: () => '/more' },
  // TASK-0028: location dropdown (open, long list with search) and the admin "Add location" sheet; Full system menu
  {
    name: '05b-more-location',
    path: () => '/more',
    then: async (page) => {
      await page.getByRole('button', { name: /^Location / }).click();
      await expect(page.getByRole('searchbox', { name: 'Find a location' })).toBeVisible();
    },
  },
  {
    name: '05c-add-location',
    path: () => '/more',
    then: async (page) => {
      await page.getByRole('button', { name: /^Location / }).click();
      await page.getByRole('button', { name: 'Add location' }).click();
      await expect(page.getByRole('dialog', { name: 'Add location' }).getByRole('button', { name: 'Login Location' })).toBeVisible();
    },
  },
  {
    name: '01b-account-menu',
    path: () => '/today',
    then: async (page) => {
      await page.getByRole('button', { name: /^Account menu/ }).click();
      await expect(page.getByRole('menuitem', { name: /Full system/ })).toBeVisible();
    },
  },
  {
    name: '02b-patients-queue',
    path: () => '/patients',
    then: async (page) => {
      // The queue button sits on search results only (no recent list in a fresh browser): search the scenario patients.
      await page.getByRole('searchbox', { name: 'Search name or ID' }).fill('Scenario');
      await page.getByRole('button', { name: /^Add .+ to queue$/ }).first().click();
      await expect(page.getByRole('dialog', { name: 'Add to queue' })).toBeVisible();
    },
  },
  { name: '06-settings', path: () => '/settings' },
  { name: '07-messages', path: () => '/messages' },
  { name: '08-register', path: () => '/register' },
  { name: '09-lab', path: () => '/lab' },
  { name: '10-summary', path: (p) => `/patient/${p}/summary` },
  {
    name: '11-summary-menu',
    path: (p) => `/patient/${p}/summary`,
    then: async (page) => {
      await page.getByTestId('menu-button').click();
      await expect(page.getByRole('navigation', { name: 'Menu' })).toBeVisible();
    },
  },
  // TASK-0028: the chart-scoped assistant (scope line; nothing is sent)
  {
    name: '11b-chart-assistant',
    path: (p) => `/patient/${p}/summary`,
    then: async (page) => {
      await page.getByRole('navigation', { name: 'Patient navigation' }).getByRole('button', { name: 'Assistant' }).click();
      await expect(page.getByTestId('assistant-scope')).toBeVisible();
    },
  },
  { name: '12-vitals', path: (p) => `/patient/${p}/vitals` },
  { name: '13-results', path: (p) => `/patient/${p}/results` },
  { name: '14-orders', path: (p) => `/patient/${p}/orders` },
  { name: '15-orders-new', path: (p) => `/patient/${p}/orders/new` },
  { name: '16-notes', path: (p) => `/patient/${p}/notes` },
  { name: '17-notes-new', path: (p) => `/patient/${p}/notes/new` },
  { name: '18-appointments', path: (p) => `/patient/${p}/appointments` },
  { name: '19-visits', path: (p) => `/patient/${p}/visits` },
  { name: '20-programs', path: (p) => `/patient/${p}/programs` },
  { name: '21-allergies', path: (p) => `/patient/${p}/allergies` },
  { name: '22-problems', path: (p) => `/patient/${p}/problems` },
  { name: '23-medicines', path: (p) => `/patient/${p}/medicines` },
  { name: '24-edit-patient', path: (p) => `/patient/${p}/edit` },
  { name: '25-checkout', path: (p) => `/patient/${p}/checkout` },
  {
    name: '26-vitals-history',
    path: (p) => `/patient/${p}/vitals/history`,
  },
  // TASK-0026 P6: forms list and the server's form engine hosted on the phone (a radio/date/number/textarea form)
  { name: '28-forms', path: (p) => `/patient/${p}/forms` },
  {
    name: '29-form-fill',
    path: (p) => `/patient/${p}/forms/${auditForm ?? 'none'}`,
    then: async (page) => {
      await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible({ timeout: 30_000 });
    },
  },
  // TASK-0026 P7: pharmacy worklist and the dispense form (quantity, substitution switch)
  { name: '30-dispensing', path: () => '/dispensing' },
  {
    name: '31-dispense-sheet',
    path: () => '/dispensing',
    then: async (page) => {
      await page.getByRole('list', { name: 'To dispense' }).getByRole('button').first().click();
      const sheet = page.getByRole('dialog');
      await sheet.getByRole('button', { name: 'Dispense', exact: true }).click();
      await expect(sheet.getByLabel('Quantity to dispense')).toBeVisible();
    },
  },
  // TASK-0026 P8: wards list and one ward (patients / requests / beds)
  { name: '32-wards', path: () => '/ward' },
  {
    name: '33-ward',
    path: () => `/ward/${auditWard ?? 'none'}`,
    then: async (page) => {
      await expect(page.getByRole('group', { name: 'Ward view' })).toBeVisible();
    },
  },
  {
    name: '27-assistant',
    path: () => '/today',
    then: async (page) => {
      await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Assistant' }).click();
      // The shell's Assistant button shares the name "Ask the assistant" (WCAG 2.5.3): target the textbox.
      await expect(page.getByRole('textbox', { name: 'Ask the assistant' })).toBeVisible();
    },
  },
  // TASK-0029: chart header photo/details sheet, episode of care, care plan Add, family link (no writes: sheets only)
  {
    name: 't29-identity-sheet',
    path: (p) => `/patient/${p}/summary`,
    then: async (page) => {
      await page.getByRole('button', { name: /^Photo and details of / }).click();
      await expect(page.getByRole('dialog', { name: 'Photo and details' })).toBeVisible();
    },
  },
  {
    name: 't29-episode-sheet',
    path: (p) => `/patient/${p}/summary`,
    then: async (page) => {
      await page.locator('#amrs-episodes').getByRole('button', { name: /^(Start|Manage) episode( of care)?$/ }) /* TASK-0036: in the Episodes section */.click();
      await expect(page.getByRole('dialog', { name: 'Episode of care' })).toBeVisible();
    },
  },
  {
    name: 't29-care-plan-add',
    path: (p) => `/patient/${p}/summary`,
    then: async (page) => {
      await page.getByRole('button', { name: 'Add care plan' }).click();
      await expect(page.getByRole('dialog', { name: 'Add care plan' }).getByRole('radio').first()).toBeVisible();
    },
  },
  {
    name: 't29-family-link',
    path: (p) => `/patient/${p}/summary`,
    then: async (page) => {
      await page.getByRole('region', { name: /^Family/ }).getByRole('button', { name: 'Link family member' }).click();
      await expect(page.getByRole('dialog', { name: 'Link family member' })).toBeVisible();
    },
  },
  // TASK-0030: vitals sections opened (incl. Custom), results add sheets, new order tabs + basket (no writes)
  {
    name: 't30-vitals-open',
    path: (p) => `/patient/${p}/vitals`,
    then: async (page) => {
      const toggles = page.getByRole('main').locator('button[aria-expanded="false"]');
      while ((await toggles.count()) > 0) {
        await toggles.first().click();
      }
      await expect(page.getByTestId('latest-vitals').or(page.getByText('No vitals recorded yet. Add them below.'))).toBeVisible();
    },
  },
  {
    name: 't30-custom-metric-sheet',
    path: (p) => `/patient/${p}/vitals`,
    then: async (page) => {
      await page.getByRole('button', { name: /^Custom/ }).click();
      await page.getByRole('button', { name: 'New metric' }).click();
      await expect(page.getByRole('dialog', { name: 'New custom metric' })).toBeVisible();
    },
  },
  {
    name: 't30-results-add',
    path: (p) => `/patient/${p}/results`,
    then: async (page) => {
      await page.getByRole('button', { name: /^Add (a )?result$/ }).first().click();
      await expect(page.getByRole('dialog', { name: 'Add a result' })).toBeVisible();
    },
  },
  {
    name: 't30-results-photo',
    path: (p) => `/patient/${p}/results`,
    then: async (page) => {
      await page.getByRole('button', { name: /^Add (a )?result$/ }).first().click();
      await page.getByRole('dialog', { name: 'Add a result' }).getByRole('radio', { name: /Take a photo/ }).click();
      await expect(page.getByRole('dialog', { name: 'Photo of a result' })).toBeVisible();
    },
  },
  {
    name: 't30-order-set-basket',
    path: (p) => `/patient/${p}/orders/new`,
    then: async (page) => {
      await page.getByRole('radio', { name: 'Sets' }).click();
      await page.getByRole('radiogroup', { name: 'Order sets' }).getByRole('radio').first().click();
      await page.getByRole('button', { name: /^Add \d+ to basket$/ }).click();
      await expect(page.getByRole('heading', { name: /^Basket \(\d+\)$/ })).toBeVisible();
    },
  },
  {
    name: 't30-order-other',
    path: (p) => `/patient/${p}/orders/new`,
    then: async (page) => {
      await page.getByRole('radio', { name: 'Other' }).click();
      await expect(page.getByLabel('Describe the order')).toBeVisible();
    },
  },
];

/** Form for 29-form-fill: the reference distro's PHQ form (radios, date, number, text area). */
let auditForm: string | undefined;
/** Ward for 33-ward: the first admission location (bedmanagement). */
let auditWard: string | undefined;

test.describe('phone screens @screens', () => {
  let patient: string | undefined;
  test.beforeAll(async ({ api }) => {
    patient = (await patientsWithActiveVisit(api))[0]?.uuid;
    const forms = (await (await api.get(`${REST}/form?q=Mental%20Health%20Assessment&v=custom:(uuid,published,retired)`)).json()).results ?? [];
    auditForm = forms.find((f: { published: boolean; retired: boolean }) => f.published && !f.retired)?.uuid;
    auditWard = ((await (await api.get(`${REST}/admissionLocation?v=custom:(ward:(uuid))`)).json()).results ?? [])[0]?.ward?.uuid;
  });

  // Read only for real: any chart write a screen fires is aborted in the browser (still counted by app.writes).
  test.beforeEach(async ({ page }) => {
    await page.route('**/ws/**', (route) => (isChartWrite(route.request()) ? route.abort('failed') : route.continue()));
  });

  for (const s of SCREENS) {
    test(`${s.name}: fits, 48 px targets, contrast`, async ({ app, page }, info) => {
      const needsPatient = s.path('X').includes('/patient/');
      test.skip(needsPatient && !patient, 'no seeded visit today: make seed-workflow');
      test.skip(s.name === '29-form-fill' && !auditForm, 'no published Mental Health Assessment form on this server');
      await app.goto(s.path(patient ?? ''));
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => undefined);
      await app.settle();
      if (s.then) {
        await s.then(page);
      }
      await page.waitForTimeout(400); // sheet / roller transitions
      const findings = [...(await audit(page)), ...(await contrast(page))];
      if (OUT) {
        const dir = path.join(OUT, info.project.name);
        fs.mkdirSync(dir, { recursive: true });
        await page.screenshot({ path: path.join(dir, `${s.name}.png`), fullPage: !s.then });
        fs.writeFileSync(path.join(dir, `${s.name}.audit.json`), JSON.stringify(findings, null, 1) + '\n');
      }
      const blocking = findings.filter((f) => f.kind !== 'ellipsis');
      expect.soft(blocking, `${s.name} ${info.project.name}`).toEqual([]);
      expect(app.writes).toHaveLength(0);
    });
  }
});

test.describe('sign-in screen @screens', () => {
  test.use({ persona: 'anonymous' });
  test('00-login: fits, 48 px targets, contrast', async ({ page }, info) => {
    await page.goto(`${(process.env.AGENTICMRS_URL ?? 'http://localhost/openmrs').replace(/\/$/, '')}/spa/agenticmrs/login`);
    await expect(page.getByRole('button', { name: /sign in/i }).first()).toBeVisible({ timeout: 30_000 });
    const findings = [...(await audit(page)), ...(await contrast(page))];
    if (OUT) {
      const dir = path.join(OUT, info.project.name);
      fs.mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: path.join(dir, '00-login.png'), fullPage: true });
      fs.writeFileSync(path.join(dir, '00-login.audit.json'), JSON.stringify(findings, null, 1) + '\n');
    }
    expect.soft(findings.filter((f) => f.kind !== 'ellipsis'), `00-login ${info.project.name}`).toEqual([]);
  });
});

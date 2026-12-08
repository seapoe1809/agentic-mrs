/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import useSWRImmutable from 'swr/immutable';
import type { DesktopLinkConfig } from '../config-schema';
import { setDesktopOptOut } from './phone-redirect';
import { resolveSpaTemplate } from '../utils/paths';

/**
 * Links from the phone menu to the stock O3 apps of the running distro (TASK-0013). The list is the config
 * (navigation.desktopLinks) filtered to modules that are actually installed, plus any home-page dashboards
 * the registry has that the config does not name. Source: the shell's own routes.registry.json (a static file
 * the O3 app shell already loads), so a distro with more or fewer apps gets the right menu.
 */

export interface DesktopLink {
  id: string;
  label: string;
  /** Absolute SPA path, e.g. /openmrs/spa/home/appointments */
  href: string;
  group: 'clinic' | 'system';
  implementerTools?: boolean;
}

interface RegistryExtension {
  name?: string;
  slot?: string;
  meta?: { name?: string; title?: string; path?: string };
}
export interface RoutesRegistry {
  routes?: Record<string, { pages?: Array<unknown>; extensions?: Array<RegistryExtension> }>;
}

const spa = () => window.getOpenmrsSpaBase();

export function resolveSpaPath(path: string): string {
  return resolveSpaTemplate(path, spa());
}

const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function buildDesktopLinks(
  configured: Array<DesktopLinkConfig>,
  registry: RoutesRegistry | null | undefined,
): Array<DesktopLink> {
  const installed = registry?.routes ? new Set(Object.keys(registry.routes)) : null;
  const out: Array<DesktopLink> = [];
  const seen = new Set<string>();
  for (const c of configured ?? []) {
    if (!c?.path || !c.label) {
      continue;
    }
    if (installed && c.module && !installed.has(c.module)) {
      continue; // not in this distro
    }
    const href = resolveSpaPath(c.path);
    const implementerTools = c.id === 'implementer-tools';
    if (!implementerTools) {
      seen.add(href.replace(/\/+$/, ''));
    }
    out.push({ id: c.id, label: c.label, href, group: c.group === 'system' ? 'system' : 'clinic', implementerTools });
  }
  // Home-page dashboards (homepage-dashboard-slot) that the config doesn't list yet.
  for (const app of Object.values(registry?.routes ?? {})) {
    for (const ext of app.extensions ?? []) {
      const name = ext.meta?.name;
      if (ext.slot !== 'homepage-dashboard-slot' || !name || !/^[a-z0-9-]+$/i.test(name)) {
        continue;
      }
      const href = `${spa()}home/${name}`;
      if (seen.has(href)) {
        continue;
      }
      seen.add(href);
      out.push({ id: `home-${name}`, label: titleCase((ext.meta?.title ?? name).trim()), href, group: 'clinic' });
    }
  }
  return out;
}

function registryUrl(): string {
  const tag =
    typeof document !== 'undefined'
      ? document.querySelector<HTMLScriptElement>('script[type="openmrs-routes"][src]')
      : null;
  return tag?.src || `${spa()}routes.registry.json`;
}

/** The running distro's routes registry (static file, cached for the session). null = could not load. */
export function useRoutesRegistry(): RoutesRegistry | null | undefined {
  const { data, error } = useSWRImmutable<RoutesRegistry>('agenticmrs:routes-registry', async () => {
    const res = await fetch(registryUrl(), { credentials: 'same-origin' });
    if (!res.ok) {
      throw new Error(`routes registry ${res.status}`);
    }
    return res.json();
  });
  return error ? null : data;
}

/**
 * Leave the phone app for a stock O3 page. Sets the "full desktop view" flag for this tab so the phone
 * redirect (docker/frontend/agenticmrs-phone-redirect.js) does not bounce the user back.
 */
export function openDesktop(link: Pick<DesktopLink, 'href' | 'implementerTools'>) {
  setDesktopOptOut(true);
  if (link.implementerTools) {
    // The implementer tools panel opens on the next O3 page when this flag is set (esm-implementer-tools-app).
    // The panel itself still checks the O3 privilege; this only opens it.
    try {
      window.localStorage.setItem('openmrs:openmrsImplementerToolsAreOpen', 'true');
    } catch {
      // storage blocked: the user can open it from the desktop top bar
    }
  }
  window.location.assign(link.href);
}

/**
 * TASK-0028 (phone first): the ONE way from the phone to the desktop, the top-right menu item "Full system"
 * (account menu on app screens, the menu on patient screens). Opens the stock O3 home in the full desktop view.
 */
export function openFullSystem() {
  openDesktop({ href: `${spa()}home` });
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 *
 * Phone landing (TASK-0011, owner-approved): on screens narrower than 672 px the stock O3 home and login
 * pages are replaced by the AgenticMRS phone app. Tablets and desktops keep stock O3.
 *   /spa/home, /spa/home/<sub-app> -> /spa/agenticmrs/today   (BUG-0029: the stock home jumps to
 *                         home/service-queues, and phones restore that URL; a deliberate trip to a stock
 *                         app goes through "Full system"/openDesktop, which sets the opt-out below)
 *   /spa/login(/location) -> /spa/agenticmrs/login   (keeps ?returnToUrl= only if it points into the app)
 * "Full system" sets sessionStorage agenticmrs.desktopView=1 for this tab: no redirect.
 * Phone = viewport <= 671 px, or a touch screen whose short side is <= 671 px (catches Chrome "Desktop site"
 * mode, which reports a 980 px viewport). On a phone showing a stock O3 page, a "Phone app" pill is shown
 * (bottom-left) that clears the opt-out and returns to the phone app (BUG-0029: there was no way back).
 * Navigation only. Linked into index.html by agenticmrs-startup.sh so it runs before the O3 shell boots
 * (O3 loads module code lazily, so a module's startupApp does not run on the login page) and also on
 * every single-spa route change. Unit-tested from src/frontend/esm-agenticmrs-ui/src/shell/shell.test.tsx.
 */
(function (root) {
  var PHONE_MAX_WIDTH = 671;
  var OPT_OUT_KEY = 'agenticmrs.desktopView';

  function phoneTarget(pathname, search, spaBase) {
    if (pathname.indexOf(spaBase) !== 0) {
      return null;
    }
    var rest = pathname.slice(spaBase.length).replace(/\/+$/, '');
    if (rest === 'home' || rest === '' || rest.indexOf('home/') === 0) {
      return spaBase + 'agenticmrs/today';
    }
    if (rest === 'login' || rest === 'login/location') {
      var back = new URLSearchParams(search).get('returnToUrl');
      var keep = back && back.indexOf(spaBase + 'agenticmrs/') === 0 ? '?returnToUrl=' + encodeURIComponent(back) : '';
      return spaBase + 'agenticmrs/login' + keep;
    }
    return null;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { phoneTarget: phoneTarget, PHONE_MAX_WIDTH: PHONE_MAX_WIDTH };
    return;
  }

  function optedOut() {
    try {
      return root.sessionStorage.getItem(OPT_OUT_KEY) === '1';
    } catch (e) {
      return false;
    }
  }

  function isPhone() {
    if (root.innerWidth <= PHONE_MAX_WIDTH) {
      return true;
    }
    try {
      var s = root.screen;
      return !!(s && Math.min(s.width, s.height) <= PHONE_MAX_WIDTH && root.matchMedia('(pointer: coarse)').matches);
    } catch (e) {
      return false;
    }
  }

  var PILL_ID = 'agenticmrs-phone-app-pill';
  function updatePill(spaBase) {
    var doc = root.document;
    if (!doc || !doc.body) {
      return;
    }
    var inApp = root.location.pathname.indexOf(spaBase + 'agenticmrs/') === 0;
    var onLogin = /\/spa\/login/.test(root.location.pathname);
    var pill = doc.getElementById(PILL_ID);
    var want = isPhone() && !inApp && !onLogin;
    if (!want) {
      if (pill) {
        pill.remove();
      }
      return;
    }
    if (pill) {
      return;
    }
    pill = doc.createElement('button');
    pill.id = PILL_ID;
    pill.type = 'button';
    pill.textContent = 'Phone app';
    pill.setAttribute('aria-label', 'Back to the phone app');
    pill.style.cssText =
      'position:fixed;left:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));z-index:9500;' +
      'min-height:48px;min-width:48px;padding:0 18px;border:0;border-radius:999px;' +
      'background:#a8461f;color:#fff;font:600 15px/1 system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.25);cursor:pointer';
    pill.addEventListener('click', function () {
      try {
        root.sessionStorage.removeItem(OPT_OUT_KEY);
      } catch (e) {
        /* storage blocked: the redirect is already on */
      }
      root.location.assign(spaBase + 'agenticmrs/today');
    });
    doc.body.appendChild(pill);
  }

  function check() {
    var spaBaseForPill = (root.getOpenmrsSpaBase && root.getOpenmrsSpaBase()) || '/openmrs/spa/';
    if (root.document && root.document.body) {
      updatePill(spaBaseForPill);
    } else if (root.document) {
      root.document.addEventListener('DOMContentLoaded', function () {
        updatePill(spaBaseForPill);
      });
    }
    if (!isPhone() || optedOut()) {
      return;
    }
    var spaBase = (root.getOpenmrsSpaBase && root.getOpenmrsSpaBase()) || '/openmrs/spa/';
    var target = phoneTarget(root.location.pathname, root.location.search, spaBase);
    if (target && target !== root.location.pathname + root.location.search) {
      root.history.replaceState(null, '', target);
      root.dispatchEvent(new PopStateEvent('popstate'));
      updatePill(spaBase);
    }
  }

  check();
  root.addEventListener('single-spa:before-routing-event', check);
  root.addEventListener('popstate', check);
})(typeof window !== 'undefined' ? window : this);

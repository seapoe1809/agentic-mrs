/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 *
 * Phone landing (TASK-0011, owner-approved): on screens narrower than 672 px the stock O3 home and login
 * pages are replaced by the AgenticMRS phone app. Tablets and desktops keep stock O3.
 *   /spa/home            -> /spa/agenticmrs/today   (bare home only; /home/<sub-app> is left alone)
 *   /spa/login(/location) -> /spa/agenticmrs/login   (keeps ?returnToUrl= only if it points into the app)
 * "Open full desktop view" (More tab) sets sessionStorage agenticmrs.desktopView=1 for this tab: no redirect.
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
    if (rest === 'home' || rest === '') {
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

  function check() {
    if (root.innerWidth > PHONE_MAX_WIDTH || optedOut()) {
      return;
    }
    var spaBase = (root.getOpenmrsSpaBase && root.getOpenmrsSpaBase()) || '/openmrs/spa/';
    var target = phoneTarget(root.location.pathname, root.location.search, spaBase);
    if (target && target !== root.location.pathname + root.location.search) {
      root.history.replaceState(null, '', target);
      root.dispatchEvent(new PopStateEvent('popstate'));
    }
  }

  check();
  root.addEventListener('single-spa:before-routing-event', check);
  root.addEventListener('popstate', check);
})(typeof window !== 'undefined' ? window : this);

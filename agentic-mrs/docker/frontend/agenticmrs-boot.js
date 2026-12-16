/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 *
 * Boot loader controller (TASK-0055). Inlined into index.html <head> by agenticmrs-startup.sh, together with
 * agenticmrs-boot.css and the #amrs-boot markup at the top of <body>, so a cold start on a slow line shows
 * "Opening…" as soon as the HTML has arrived instead of a blank page for 20+ seconds.
 * - The page stylesheets are loaded with media="print" + onload="this.media='all'" (no longer render-blocking,
 *   same place in the cascade). The loader covers the page until they have loaded AND an app has drawn something
 *   in #omrs-apps-container (or the O3 error card is shown), so nothing unstyled is ever visible.
 * - Dark loader only where the phone app would be dark (its own screens, agenticmrs.theme or the OS setting;
 *   stock O3 screens stay light, tokens.css).
 * - Failure (BUG-0102): if the app shell cannot start, the loader says so and offers "Try again" (a reload) instead
 *   of "Opening…" forever. Failed = a shell script (openmrs.<hash>.js or one of its root-level chunks) fails to load
 *   or initializeSpa is missing (both = the shell can never start); or any other app script / page stylesheet
 *   failed and nothing has arrived for ERROR_QUIET_MS; or nothing at all has arrived for STALL_MS (a dropped request
 *   with no error event). "Arrived" = a resource finished loading (PerformanceObserver), so a slow line that is still
 *   delivering files keeps the "Opening…" / slow-line message. If the app draws after all, the screen goes as usual.
 * - Removal: one fixed overlay, faded out (no fade with reduced motion) and then removed; it never takes part in the
 *   page layout, so removing it cannot move the app.
 * Plain ES5, no dependencies: it runs before the app shell. No inline handlers (SEC-1260): addEventListener only.
 */
(function () {
  var d = document;
  var root = d.documentElement;
  var phone = location.pathname.indexOf('/openmrs/spa/agenticmrs/') === 0;
  var dark = false;
  if (phone) {
    var pref = null;
    try {
      pref = window.localStorage.getItem('agenticmrs.theme');
    } catch (e) {
      /* storage blocked: follow the OS */
    }
    dark = pref === 'dark' || (pref !== 'light' && !!window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  }
  if (dark) {
    root.className += ' amrs-boot-dark';
  }
  if (phone) {
    root.className += ' amrs-boot-phone'; // stock top nav hidden from the start (agenticmrs-boot.css), no jump later
  }

  function cssReady() {
    var links = d.querySelectorAll('link[data-amrs-css]');
    for (var i = 0; i < links.length; i++) {
      if (links[i].media !== 'all') {
        return false;
      }
    }
    return true;
  }

  function appDrawn() {
    if (d.querySelector('.omrs-app-error')) {
      return true;
    }
    var c = d.getElementById('omrs-apps-container');
    if (!c) {
      return false;
    }
    var all = c.getElementsByTagName('*');
    for (var i = 0; i < all.length && i < 400; i++) {
      var r = all[i].getBoundingClientRect();
      if (r.height > 0 && r.width > 0) {
        return true;
      }
    }
    return false;
  }

  // Watchdog limits. Slow 3G (2 s RTT, 400 kbit/s) never goes more than ~6 s without a finished file on a healthy
  // cold start (TASK-0055 waterfalls: max gap 5.5 s), so these leave a wide margin for slower lines.
  var STALL_MS = 40000;
  var ERROR_QUIET_MS = 8000;
  var SPA = '/openmrs/spa/';
  var lastProgress = Date.now();
  var softError = false;
  var failed = false;
  var watching = false; // stall watchdog only where finished downloads can be seen

  function progress() {
    lastProgress = Date.now();
  }
  if (window.PerformanceObserver) {
    try {
      new PerformanceObserver(progress).observe({ type: 'resource', buffered: false });
      watching = true;
    } catch (e) {
      /* older engines: error events only */
    }
  }

  function sameOriginSpa(url) {
    var a = d.createElement('a');
    a.href = url;
    return a.host === location.host && a.pathname.indexOf(SPA) === 0 ? a.pathname.substring(SPA.length) : null;
  }
  // A load error on an element (capture phase: resource errors do not bubble).
  function onResourceError(ev) {
    var el = ev.target;
    if (!el || el === window || !el.tagName) {
      return;
    }
    var tag = el.tagName.toLowerCase();
    if (tag === 'script' && el.src) {
      var p = sameOriginSpa(el.src);
      if (p === null) {
        return;
      }
      // the shell entry and its root-level chunks: without them initializeSpa never runs
      if (/^(openmrs\.)?[0-9a-f]{16}\.js$/.test(p)) {
        fail();
      } else {
        softError = true;
      }
    } else if (tag === 'link' && /(^|\s)stylesheet(\s|$)/i.test(el.rel || '') && el.hasAttribute('data-amrs-css')) {
      softError = true; // the app can still draw unstyled-but-usable; only fail if nothing else comes
    }
    // <link rel="preload"> errors are ignored: the real <script> request retries and reports for itself
  }
  function onScriptError(ev) {
    if (ev && ev.target && ev.target !== window) {
      onResourceError(ev);
      return;
    }
    var msg = String((ev && ev.message) || '');
    if (/initializeSpa/.test(msg)) {
      fail();
    } else if (/ChunkLoadError|Loading (CSS )?chunk/i.test(msg)) {
      softError = true;
    }
  }
  window.addEventListener('error', onScriptError, true);
  window.addEventListener('unhandledrejection', function (ev) {
    var r = ev && ev.reason;
    if (r && (r.name === 'ChunkLoadError' || /Loading (CSS )?chunk|Unable to load|Failed to fetch dynamically/i.test(String(r.message || r)))) {
      softError = true;
    }
  });

  function fail() {
    var el = d.getElementById('amrs-boot');
    if (failed || !el) {
      return;
    }
    failed = true;
    // Replace the body of the loader; the outer polite region stays, the message itself is an alert.
    var keep = el.querySelector('.amrs-boot-name');
    while (el.lastChild) {
      el.removeChild(el.lastChild);
    }
    if (keep) {
      el.appendChild(keep);
    }
    el.className = 'amrs-boot-failed';
    var box = d.createElement('div');
    box.setAttribute('role', 'alert');
    box.className = 'amrs-boot-alert';
    var msg = d.createElement('p');
    msg.className = 'amrs-boot-msg';
    msg.textContent = 'Couldn’t open.';
    var hint = d.createElement('p');
    hint.className = 'amrs-boot-hint';
    hint.textContent = 'Check your connection.';
    box.appendChild(msg);
    box.appendChild(hint);
    el.appendChild(box);
    var btn = d.createElement('button');
    btn.type = 'button';
    btn.className = 'amrs-boot-retry';
    btn.textContent = 'Try again';
    btn.addEventListener('click', function () {
      btn.disabled = true;
      btn.textContent = 'Opening…';
      location.reload();
    });
    el.appendChild(btn);
  }

  var mo = null;
  var iv = null;
  var leaving = false;
  function stop() {
    if (mo) {
      mo.disconnect();
    }
    if (iv) {
      clearInterval(iv);
    }
    window.removeEventListener('error', onScriptError, true);
  }
  // Hand the top-nav hiding over to the app shell (data-amrs-shell on <html>) without a frame in between where the
  // stock nav shows; if the shell never sets it (a stock screen), give the nav back after a few seconds.
  function releasePhone() {
    if (root.className.indexOf('amrs-boot-phone') < 0) {
      return;
    }
    var waited = 0;
    var t = setInterval(function () {
      waited += 100;
      if (root.hasAttribute('data-amrs-shell') || waited >= 5000) {
        clearInterval(t);
        root.className = root.className.replace(/\s*amrs-boot-phone/g, '');
      }
    }, 100);
  }
  function leave(el) {
    leaving = true;
    stop();
    releasePhone();
    function done() {
      if (el.parentNode) {
        el.parentNode.removeChild(el);
      }
      root.className = root.className.replace(/\s*amrs-boot-dark/g, '');
    }
    var still = !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (still || !('ontransitionend' in window)) {
      done();
      return;
    }
    // Fade the overlay (opacity only: no layout), then remove it. Clicks go through to the app at once.
    el.className += ' amrs-boot-leave';
    el.addEventListener('transitionend', done);
    setTimeout(done, 400);
  }
  function check() {
    if (leaving) {
      return;
    }
    var el = d.getElementById('amrs-boot');
    if (!el) {
      if (d.readyState !== 'loading') {
        stop();
      }
      return;
    }
    if (cssReady() && appDrawn()) {
      leave(el);
      return;
    }
    if (!failed) {
      var quiet = Date.now() - lastProgress;
      if ((watching && quiet >= STALL_MS) || (softError && quiet >= ERROR_QUIET_MS)) {
        fail();
      }
    }
  }

  if (window.MutationObserver) {
    mo = new MutationObserver(check);
    mo.observe(d, { childList: true, subtree: true, attributes: true, attributeFilter: ['media'] });
  }
  iv = setInterval(check, 500);
})();

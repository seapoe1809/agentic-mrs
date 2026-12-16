/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 * Derived from openmrs-esm-template-app (MPL 2.0), Copyright (C) OpenMRS Inc.
 */
/** At present, this entire mock is boilerplate. */
const React = require('react');
const reactI18next = require('react-i18next');

const hasChildren = (node) => node && (node.children || (node.props && node.props.children));

const getChildren = (node) => (node && node.children ? node.children : node.props && node.props.children);

const renderNodes = (reactNodes) => {
  if (typeof reactNodes === 'string') {
    return reactNodes;
  }

  return Object.keys(reactNodes).map((key, i) => {
    const child = reactNodes[key];
    const isElement = React.isValidElement(child);

    if (typeof child === 'string') {
      return child;
    }
    if (hasChildren(child)) {
      const inner = renderNodes(getChildren(child));
      return React.cloneElement(child, { ...child.props, key: i }, inner);
    }
    if (typeof child === 'object' && !isElement) {
      return Object.keys(child).reduce((str, childKey) => `${str}${child[childKey]}`, '');
    }

    return child;
  });
};

const useMock = [(k) => k, {}];
// AgenticMRS: interpolate {{vars}} so tests assert the real copy-guide strings.
// Values are escaped like real i18next (escapeValue defaults to true) unless the call passes
// interpolation: { escapeValue: false } — so double escaping (BUG-0022) shows up in tests.
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '/': '&#x2F;' };
const esc = (v, vars) => (vars && vars.interpolation && vars.interpolation.escapeValue === false ? String(v) : String(v).replace(/[&<>"'/]/g, (c) => ESC[c]));
const interpolate = (str, vars) => (vars ? str.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, n) => (n in vars ? esc(vars[n], vars) : m)) : str);
// BUG-0084: i18next plurals. With `count`, real i18next picks `<key>_one` / `<key>_other` from en.json and, for a
// missing key, `defaultValue_one` / `defaultValue_other` from the options; the mock picks from the defaults the same way.
const PLURAL = new Intl.PluralRules('en');
const pluralDefault = (dflt, vars) => {
  if (!vars || vars.count === undefined) return dflt;
  const n = Number(vars.count);
  const form = Number.isFinite(n) ? PLURAL.select(n) : 'other';
  return vars[`defaultValue_${form}`] || dflt;
};
useMock.t = (k, o, v) => {
  if (typeof o === 'string') return interpolate(pluralDefault(o, v), v);
  return interpolate(pluralDefault((o && o.defaultValue) || k, o), o);
};
useMock.i18n = {};

module.exports = {
  // this mock makes sure any components using the translate HoC receive the t function as a prop
  Trans: ({ children }) => renderNodes(children),
  Translation: ({ children }) => children((k) => k, { i18n: {} }),
  useTranslation: () => useMock,

  // mock if needed
  I18nextProvider: reactI18next.I18nextProvider,
  initReactI18next: reactI18next.initReactI18next,
  setDefaults: reactI18next.setDefaults,
  getDefaults: reactI18next.getDefaults,
  setI18n: reactI18next.setI18n,
  getI18n: reactI18next.getI18n,
};

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 * Derived from openmrs-esm-template-app (MPL 2.0), Copyright (C) OpenMRS Inc.
 */
const config = require('openmrs/default-rspack-config');

// Self-hosted Smoother fonts (src/styles/smoother/fonts, SIL OFL 1.1) are emitted as files, never inlined.
config.assetRuleConfig.test = /\.(png|jpe?g|gif|woff2)$/i;

module.exports = config;

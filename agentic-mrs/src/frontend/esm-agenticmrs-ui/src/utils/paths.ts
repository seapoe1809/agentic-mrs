/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** Fill ${patientUuid}; ${openmrsSpaBase} is left for navigate()/ConfigurableLink to interpolate. */
export function patientPath(template: string, patientUuid: string, suffix = ''): string {
  return template.split('${patientUuid}').join(encodeURIComponent(patientUuid)) + suffix;
}

/**
 * In-app phone route for a patient screen (TASK-0029: chart links stay on the phone, never the desktop chart).
 * The framework interpolates `${openmrsSpaBase}` WITHOUT its trailing slash ("/openmrs/spa"), so the slash after it is
 * needed (TASK-0036 follow-up: without it the link went to "/openmrs/spaagenticmrs/…", a blank desktop page).
 */
export function phonePatientPath(patientUuid: string, screen: string): string {
  return '${openmrsSpaBase}/agenticmrs/patient/' + encodeURIComponent(patientUuid) + '/' + screen;
}

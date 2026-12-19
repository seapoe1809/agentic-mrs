/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */

interface FhirName {
  given?: Array<string>;
  family?: string;
  text?: string;
  use?: string;
}
interface FhirIdentifier {
  value?: string;
  use?: string;
  type?: { text?: string };
}
export interface BannerPatient {
  name?: Array<FhirName>;
  gender?: string;
  birthDate?: string;
  identifier?: Array<FhirIdentifier>;
  deceasedBoolean?: boolean;
  deceasedDateTime?: string;
}

export function displayName(p: BannerPatient | undefined): string {
  const n = p?.name?.find((x) => x.use === 'official') ?? p?.name?.[0];
  if (!n) {
    return '';
  }
  // India: single names are common; never print "Unknown" for a missing family name (copy guide 6).
  return n.text || [...(n.given ?? []), n.family].filter(Boolean).join(' ');
}

/** National IDs are never shown in full (copy guide 6): Aadhaar shows the last 4 only. */
export function displayIdentifier(id: FhirIdentifier | undefined): string {
  if (!id?.value) {
    return '';
  }
  if (/aadhaar/i.test(id.type?.text ?? '')) {
    return `XXXX XXXX ${id.value.replace(/\s/g, '').slice(-4)}`;
  }
  return id.value;
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** Plain label of an extraction field name (REST contract names, `extraction.notKept`, history `field`). */
export function extractionFieldLabel(field: string, t: (k: string, d: string) => string): string {
  const labels: Record<string, [string, string]> = {
    type: ['credType', 'Type'],
    number: ['credNumber', 'Number'],
    issuingAuthority: ['credAuthority', 'Issued by'],
    jurisdiction: ['credJurisdiction', 'State or country'],
    issuedOn: ['credIssuedOn', 'Issued on'],
    expiresOn: ['credExpiresOn', 'Expires on'],
    deaSchedules: ['credSchedules', 'Schedules'],
    holderName: ['credHolderName', 'Name on the document'],
    status: ['credStatus', 'Status'],
    verifiedOn: ['credVerifiedOn', 'Verified on'],
    verificationMethod: ['credVerifiedHow', 'Verified how'],
    verifiedBy: ['credVerifiedBy', 'Verified by'],
    notes: ['credNotes', 'Notes'],
    extraction: ['credAiReading', 'AI reading'],
    kind: ['credAppKind', 'Kind'],
    organisation: ['credOrganisation', 'Organisation'],
    submittedOn: ['credSubmitted', 'Submitted on'],
    nextDueOn: ['credNextDue', 'Next due'],
    refereeName: ['credRefereeName', 'Referee'],
    refereeEmail: ['credRefereeEmail', 'Referee email'],
    refereeOrg: ['credRefereeOrg', 'Referee organisation'],
    sentOn: ['credSentOn', 'Requested on'],
    receivedOn: ['credReceivedOn', 'Received on'],
    title: ['credDocTitle', 'Title'],
    voided: ['credHistRemoved', 'Removed'],
    voidReason: ['credVoidReason', 'Reason'],
    // BUG-0384: every field the 1.8.2 history snapshots can send (CredentialingServiceImpl.snap) has a label
    decisionOn: ['credDecisionOn', 'Decision on'],
    refereeRole: ['credRefereeRole', 'Referee role'],
    refereePhone: ['credRefereePhone', 'Referee phone'],
    relationship: ['credRelationship', 'Relationship'],
    requestedOn: ['credSentOn', 'Requested on'],
    fileName: ['credFileName', 'File name'],
    mimeType: ['credFileType', 'File type'],
    sizeBytes: ['credFileSize', 'Size'],
    owner: ['credDocFor', 'Filed under'],
    // TASK-0085: history of kind provider (episodes 1.9.1)
    orderingPrivileges: ['credOrderingField', 'Ordering'],
    active: ['credActiveField', 'Active'],
    reason: ['credVoidReason', 'Reason'],
  };
  const hit = labels[field];
  return hit ? t(hit[0], hit[1]) : readableName(field);
}

/** Short ids that are acronyms when shown (dea -> DEA), for ids the config does not name. */
const ACRONYMS = new Set(['dea', 'npi', 'bls', 'acls', 'pals', 'caqh', 'nmc', 'csr', 'cds', 'rn', 'aprn', 'pdf', 'jpg', 'png']);

/**
 * BUG-0384: a stored id or field name in readable words when no label is known, never blank and never the raw
 * snake_case / camelCase: "hospital_privileges" -> "Hospital privileges", "state_csr" -> "State CSR", "dea" -> "DEA",
 * "decisionOn" -> "Decision on".
 */
export function readableName(id: string): string {
  const words = id
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[\s_\-.]+/)
    .filter(Boolean)
    .map((w) => (ACRONYMS.has(w.toLowerCase()) ? w.toUpperCase() : w.toLowerCase()));
  if (!words.length) {
    return id;
  }
  const first = words[0];
  words[0] = first === first.toUpperCase() ? first : first.charAt(0).toUpperCase() + first.slice(1);
  return words.join(' ');
}

/** The label of an id from a config list ({ id, label }), else its readable form. */
export function idLabel(id: string, list: Array<{ id: string; label?: string }> | undefined): string {
  const hit = list?.find((x) => x.id === id);
  return hit?.label || readableName(id);
}

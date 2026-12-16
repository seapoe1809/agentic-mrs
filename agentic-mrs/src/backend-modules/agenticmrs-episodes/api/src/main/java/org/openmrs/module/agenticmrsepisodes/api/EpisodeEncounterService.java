/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api;

import java.util.List;

import org.openmrs.Encounter;
import org.openmrs.Patient;
import org.openmrs.PatientProgram;
import org.openmrs.annotation.Authorized;
import org.openmrs.api.OpenmrsService;
import org.openmrs.module.agenticmrsepisodes.EpisodeEncounter;
import org.springframework.transaction.annotation.Transactional;

/** Episode of care to encounter links (ADR 0009). Uses existing core privileges only (no new privileges). */
@Transactional
public interface EpisodeEncounterService extends OpenmrsService {

	@Transactional(readOnly = true)
	@Authorized({ "Get Encounters", "Get Patient Programs" })
	EpisodeEncounter getByUuid(String uuid);

	@Transactional(readOnly = true)
	@Authorized({ "Get Encounters", "Get Patient Programs" })
	List<EpisodeEncounter> getByPatient(Patient patient);

	@Transactional(readOnly = true)
	@Authorized({ "Get Encounters", "Get Patient Programs" })
	List<EpisodeEncounter> getByEpisode(PatientProgram episode);

	@Transactional(readOnly = true)
	@Authorized({ "Get Encounters", "Get Patient Programs" })
	List<EpisodeEncounter> getByEncounter(Encounter encounter);

	/**
	 * Item 16 (TASK-0038, REST {@code includeAll=true}): includeVoided=true also returns voided links (move history)
	 * with voidedBy / dateVoided / voidReason. Same privileges as the default search.
	 */
	@Transactional(readOnly = true)
	@Authorized({ "Get Encounters", "Get Patient Programs" })
	List<EpisodeEncounter> getByPatient(Patient patient, boolean includeVoided);

	@Transactional(readOnly = true)
	@Authorized({ "Get Encounters", "Get Patient Programs" })
	List<EpisodeEncounter> getByEpisode(PatientProgram episode, boolean includeVoided);

	@Transactional(readOnly = true)
	@Authorized({ "Get Encounters", "Get Patient Programs" })
	List<EpisodeEncounter> getByEncounter(Encounter encounter, boolean includeVoided);

	/**
	 * Saves a link. Idempotent: if the episode/encounter pair is already linked, the existing row is returned
	 * (and un-voided if it was voided). Episode and encounter must belong to the same patient.
	 */
	// SEC[P3|PHI-ACCESS|SEC-0761]: link/unlink is authorised by the existing "Edit Encounters" privilege only; no patient-level scope (any user with the privilege can link any patient's encounters) — decide a dedicated privilege with roles/privileges (owner)
	@Authorized({ "Edit Encounters" })
	EpisodeEncounter saveEpisodeEncounter(EpisodeEncounter link);

	@Authorized({ "Edit Encounters" })
	EpisodeEncounter voidEpisodeEncounter(EpisodeEncounter link, String reason);
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api;

import java.util.List;

import org.openmrs.Location;
import org.openmrs.Obs;
import org.openmrs.Patient;
import org.openmrs.annotation.Authorized;
import org.openmrs.api.OpenmrsService;
import org.openmrs.module.agenticmrsepisodes.CriticalResult;
import org.openmrs.module.agenticmrsepisodes.CriticalResultAck;
import org.springframework.transaction.annotation.Transactional;

/**
 * Critical-result acknowledgement (close the loop; TASK-0039 item 5, ADR 0009 amendment 2026-12-09). Critical = core
 * obs interpretation CRITICALLY_HIGH / CRITICALLY_LOW / CRITICALLY_ABNORMAL. Every method needs "Get Observations"
 * (the privilege that lets a user view results); no new privilege.
 */
// SEC[P2|AUTHZ|SEC-0962]: acknowledging (a write to the record) is gated by "Get Observations" only, same as viewing results (task requirement), so any role that can read obs (here also Registration Clerk / front desk) can acknowledge; no patient-level scope and no dedicated "Acknowledge Critical Results" privilege — decide with roles/privileges (owner)
@Transactional
public interface CriticalResultAckService extends OpenmrsService {

	String GP_WINDOW_HOURS = "agenticmrsepisodes.criticalWindowHours";

	int DEFAULT_WINDOW_HOURS = 72;

	@Transactional(readOnly = true)
	@Authorized({ "Get Observations" })
	CriticalResultAck getAckByUuid(String uuid);

	@Transactional(readOnly = true)
	@Authorized({ "Get Observations" })
	List<CriticalResultAck> getAcksByObs(Obs obs, boolean includeVoided);

	@Transactional(readOnly = true)
	@Authorized({ "Get Observations" })
	List<CriticalResultAck> getAcksByPatient(Patient patient, boolean includeVoided);

	/**
	 * Acknowledges a critical obs as the logged-in user, now. Idempotent per (obs, user): an active ack is returned
	 * unchanged; a voided (undone) one is re-activated with the new time, action and note.
	 *
	 * @param action one of {@link CriticalResultAck#ACTIONS}; null/blank = REVIEWED
	 * @param note optional free text, at most {@link CriticalResultAck#NOTE_MAX} characters
	 */
	@Authorized({ "Get Observations" })
	CriticalResultAck acknowledge(Obs obs, String action, String note);

	/** Saves an edited action/note; only the user who acknowledged may edit. */
	@Authorized({ "Get Observations" })
	CriticalResultAck updateAck(CriticalResultAck ack);

	/** Undo: voids the ack; only the user who acknowledged may undo. Already voided = no-op. */
	@Authorized({ "Get Observations" })
	CriticalResultAck voidAck(CriticalResultAck ack, String reason);

	/**
	 * Critical results of a patient, newest first, each with its active acks and the newest later result of the same
	 * concept (context only, it never closes the critical).
	 *
	 * @param windowHours only obs from the last N hours; null = global property {@link #GP_WINDOW_HOURS} (72); 0 = no
	 *            age limit
	 * @param status "unacknowledged" (null = this), "acknowledged" or "all"
	 */
	@Transactional(readOnly = true)
	@Authorized({ "Get Observations" })
	List<CriticalResult> getCriticalResults(Patient patient, Integer windowHours, String status);

	/**
	 * As {@link #getCriticalResults(Patient, Integer, String)} with a category (TASK-0043).
	 *
	 * @param category null / "all" = every critical obs; "laboratory" = lab results only (concept class Test or LabSet,
	 *            or the result of a Test Order): vital signs and BMI are left out
	 */
	@Transactional(readOnly = true)
	@Authorized({ "Get Observations" })
	List<CriticalResult> getCriticalResults(Patient patient, Integer windowHours, String status, String category);

	/**
	 * Critical results across patients (TASK-0040, Today tile), newest first, one page. Same rows as the per-patient
	 * list plus the patient; filters run in the database.
	 *
	 * @param location only obs whose own location or encounter location is this location or one of its descendants;
	 *            null = every location
	 * @param windowHours as in {@link #getCriticalResults(Patient, Integer, String)}
	 * @param status as in {@link #getCriticalResults(Patient, Integer, String)}
	 * @param startIndex 0-based first row
	 * @param limit page size (positive)
	 */
	// SEC[P2|AUTHZ|SEC-0981]: lists critical results (PHI: patient name + value) across ALL patients to anyone with "Get Observations" (incl. front desk, SEC-0962); no care-team / location scoping of the caller — restrict to clinicians and the user's locations when roles are decided (owner)
	@Transactional(readOnly = true)
	@Authorized({ "Get Observations" })
	List<CriticalResult> getCriticalResultsAcrossPatients(Location location, Integer windowHours, String status,
	        int startIndex, int limit);

	/** As above with a category: null / "all" or "laboratory" (TASK-0043, filtered in the database). */
	@Transactional(readOnly = true)
	@Authorized({ "Get Observations" })
	List<CriticalResult> getCriticalResultsAcrossPatients(Location location, Integer windowHours, String status,
	        String category, int startIndex, int limit);

	/** Row count for {@link #getCriticalResultsAcrossPatients} (same filters). */
	@Transactional(readOnly = true)
	@Authorized({ "Get Observations" })
	long countCriticalResultsAcrossPatients(Location location, Integer windowHours, String status);

	/** Row count with a category (same filters as the list with a category). */
	@Transactional(readOnly = true)
	@Authorized({ "Get Observations" })
	long countCriticalResultsAcrossPatients(Location location, Integer windowHours, String status, String category);

	/** One critical obs (any age) with its acks; null when the obs is voided or not critical. */
	@Transactional(readOnly = true)
	@Authorized({ "Get Observations" })
	CriticalResult getCriticalResult(Obs obs);
}

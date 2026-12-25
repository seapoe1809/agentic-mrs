/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api;

import java.util.Date;
import java.util.List;

import org.openmrs.Encounter;
import org.openmrs.Location;
import org.openmrs.Patient;
import org.openmrs.api.OpenmrsService;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConfig;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarDue;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Medication administration record (TASK-0074, TASK-0075, ADR 0018). A dose is one core encounter of type
 * "Medication administration" with one obs group whose obs carry {@code Obs.order} = the drug order. The rules (R1-R15
 * of docs/design/proposals/mar.md §5, as approved by the owner 2026-12-19) run in {@link #checkSave}, called by the
 * module's EncounterService advice (MarGuard) for every caller (REST, fhir2 via EncounterService, O3 apps). Rule
 * content comes from the knowledgebase via the global property {@value MarConfig#GP}.
 * <p>
 * 1.7.3 (SEC-1580/1581, TASK-0074 rollback): the advice runs OUTSIDE core's service transaction (config.xml advice
 * wraps the service proxy), on the request's Hibernate session, which holds the REST-converted (dirty) objects in
 * FlushMode MANUAL. A read-write transaction begun there switches the session to AUTO and flushes those objects at its
 * commit, before core's save has run (core evicts an edited obs first; a refused edit must never reach the DB). So the
 * guard-path methods ({@link #classifyEncounterSave}, {@link #isDoseRecord}, {@link #checkObsOutsideDose},
 * {@link #checkVoid}, {@link #refuse}) are {@code SUPPORTS + readOnly}: no transaction of their own, no flush, and the
 * stored state is read on a separate connection. Only a NEW dose ({@link #enforceNewDose}) runs in a read-write
 * transaction, which also contains core's save (locks + nonce + save commit together).
 */
@Transactional
public interface MarService extends OpenmrsService {

	/** Comma-separated encounter types whose location places a patient on a ward (admission, transfers, bed). */
	String GP_ADT_TYPES = "agenticmrsepisodes.mar.adtEncounterTypeUuids";

	/** Comma-separated encounter types that take a patient off the ward (discharge). */
	String GP_DISCHARGE_TYPES = "agenticmrsepisodes.mar.dischargeEncounterTypeUuids";

	int MAX_WARD_PATIENTS = 200;

	/** Longest due-list period (hours). */
	int MAX_PERIOD_HOURS = 72;

	/** Look-ahead of the due list when the request has no {@code to} (hours). */
	int DEFAULT_AHEAD_HOURS = 12;

	/** Look-back of the due list when the request has no {@code from} and no rules are loaded (hours). */
	int DEFAULT_BACK_HOURS = 12;

	/**
	 * BUG-0352 (1.7.6): earlier orders of a revision chain ({@code Order.previousOrder}: Renew, Change dose = REVISE /
	 * RENEW) are followed this many steps at most, and only while they stopped within {@link #MAX_PERIOD_HOURS} of now.
	 * DRAFT, awaiting the owner's clinical sign-off (harness/board/DEFERRED.md 2026-12-23).
	 * BUG-0360 (1.7.7): the earlier orders' past slots with no record (within late_entry_max_hours, before each order
	 * ended) are listed on the renewed item ({@code earlierOrder}); a dose for one is stored on that earlier order, also
	 * when the client names the renewed order. DRAFT (DEFERRED 2026-12-23 BUG-0360).
	 * BUG-0361 (1.7.8): every slot carries the dose, dose units, route and order number of the order it belongs to (the
	 * earlier order's for a carried slot); a Given on a carried slot is checked against that dose. BUG-0362 (1.7.8): no
	 * earlier slot is carried onto, or recorded through, an as-needed order (400 orderNotActive). DRAFT (DEFERRED
	 * 2026-12-23 BUG-0361 / BUG-0362).
	 * BUG-0364 (1.7.9): an earlier order's slot still in its window at the renewal / change is the active (scheduled)
	 * order's own slot ({@code earlierOrder: false}, the active order's dose); a Given / Not given / Held for it, at a
	 * dose time while the active order is active, is stored on the active order (warning {@code SLOT_OPEN_AT_RENEWAL})
	 * and checked against its dose; covered by the active order's own slot within half its interval = not listed.
	 * Slots whose window had closed stay carried (1.7.7 / 1.7.8). DRAFT (DEFERRED 2026-12-23 BUG-0364).
	 */
	int CHAIN_MAX_DEPTH = 10;

	/**
	 * BUG-0356 (1.7.6): the look-back (ms) of the due list when the request has no {@code from}: at least
	 * {@code late_entry_max_hours} of the knowledgebase rules (a dose can still be recorded that late, so an empty slot
	 * stays on the list as Overdue / Not recorded, proposal §5.3), never less than {@link #DEFAULT_BACK_HOURS}, and
	 * capped so that the default period (+ {@link #DEFAULT_AHEAD_HOURS}) stays within {@link #MAX_PERIOD_HOURS}. The
	 * patient list, the ward list and the Tasks counts all use this default.
	 */
	static long defaultLookbackMillis(MarConfig c) {
		int hours = DEFAULT_BACK_HOURS;
		if (c != null && c.lateEntryMaxHours > hours) {
			hours = c.lateEntryMaxHours;
		}
		hours = Math.min(hours, MAX_PERIOD_HOURS - DEFAULT_AHEAD_HOURS);
		return hours * 3600000L;
	}

	// error codes (REST error.globalErrors[0].code on POST /encounter and DELETE /encounter; the phone maps them)
	String CODE_NOT_CONFIGURED = "agenticmrs.mar.notConfigured";

	String CODE_INVALID = "agenticmrs.mar.invalid";

	String CODE_ALREADY_SAVED = "agenticmrs.mar.alreadySaved";

	String CODE_ORDER_NOT_ACTIVE = "agenticmrs.mar.orderNotActive";

	String CODE_DUPLICATE = "agenticmrs.mar.duplicate";

	String CODE_TOO_SOON = "agenticmrs.mar.tooSoon";

	String CODE_PRN_LIMIT = "agenticmrs.mar.prnLimit";

	String CODE_TIMING_REASON = "agenticmrs.mar.timingReasonRequired";

	String CODE_NOT_DUE = "agenticmrs.mar.notDue";

	String CODE_ALLERGY = "agenticmrs.mar.allergyReasonRequired";

	String CODE_PAED_WEIGHT = "agenticmrs.mar.paediatricWeight";

	String CODE_DOSE = "agenticmrs.mar.doseMismatch";

	String CODE_ROUTE = "agenticmrs.mar.routeChange";

	String CODE_TIME = "agenticmrs.mar.timeOutOfBounds";

	String CODE_WHO = "agenticmrs.mar.administeredBy";

	String CODE_SECOND_CHECK = "agenticmrs.mar.secondCheck";

	String CODE_LABEL_REQUIRED = "agenticmrs.mar.labelCheckRequired";

	String CODE_LABEL_MISMATCH = "agenticmrs.mar.labelMismatch";

	String CODE_LABEL_UNREADABLE = "agenticmrs.mar.labelUnreadable";

	String CODE_NO_EDIT = "agenticmrs.mar.noEdit";

	String CODE_REASON = "agenticmrs.mar.reasonRequired";

	/** The parsed knowledgebase rules, or null when the setting is missing or invalid. */
	@Transactional(readOnly = true)
	MarConfig getConfig();

	/**
	 * Enforces R1-R15 on a save of a Medication administration encounter (no-op for other types, voided encounters
	 * and daemon saves); completes the server-written members (timing, warnings, weight used, label check result).
	 * MANDATORY: it locks the order row and uses the label nonce, so it only runs inside the dose save's transaction
	 * ({@link #enforceNewDose}); called without one it fails instead of committing on its own.
	 *
	 * @throws org.openmrs.api.ValidationException (REST 400) with a code above
	 * @throws org.openmrs.api.APIAuthenticationException (REST 403) without AgenticMRS: Administer Medications
	 */
	@Transactional(propagation = Propagation.MANDATORY)
	void checkSave(Encounter encounter);

	/** {@link #classifyEncounterSave}: not a dose record (other rules passed); core saves it as usual. */
	int SAVE_OTHER = 0;

	/** {@link #classifyEncounterSave}: an existing dose record saved without any change (core's re-save). */
	int SAVE_DOSE = 1;

	/** {@link #classifyEncounterSave}: a new dose record: the guard calls {@link #enforceNewDose}. */
	int SAVE_NEW_DOSE = 2;

	/**
	 * The MarGuard entry for EVERY {@code EncounterService.saveEncounter} (SEC-1551, SEC-1552, SEC-1580, SEC-1581),
	 * BEFORE any write: the incoming object is compared with the stored row, read on a separate connection (never by
	 * flushing the caller's session). Refused (400 {@code noEdit}): retyping a stored dose out of, or a stored record
	 * into, Medication administration; any change of patient, visit, dose time, location, form, voided state, obs or
	 * providers of a stored dose. Any other encounter may not carry the dose concepts or an obs pinned to another
	 * patient's order (400 {@code invalid}). No transaction of its own (SUPPORTS, read-only).
	 *
	 * @return {@link #SAVE_OTHER}, {@link #SAVE_DOSE} or {@link #SAVE_NEW_DOSE}
	 */
	@Transactional(propagation = Propagation.SUPPORTS, readOnly = true)
	int classifyEncounterSave(Encounter encounter);

	/** Core's save of a new dose, run by {@link #enforceNewDose} inside its transaction. */
	interface DoseSave {

		Object proceed() throws Throwable;
	}

	/**
	 * A NEW dose record: {@link #checkSave} (R1-R15: order row lock, dose records read FOR UPDATE, label nonce) and then
	 * core's save ({@code save}), in ONE read-write transaction, so the locks hold until the dose is committed (R2) and
	 * a refused or failed save writes nothing, the nonce included. Not named save* (core's RequiredDataAdvice would
	 * handle the encounter a second time).
	 */
	@Transactional(rollbackFor = Throwable.class)
	Object enforceNewDose(Encounter encounter, DoseSave save) throws Throwable;

	/** True when the encounter is, or is stored as, a Medication administration record (stored type read separately). */
	@Transactional(propagation = Propagation.SUPPORTS, readOnly = true)
	boolean isDoseRecord(Encounter encounter);

	/**
	 * SEC-1551, for {@code ObsService.saveObs} on an obs NOT in a dose record (and its group members): refuses the dose
	 * group / member concepts, and an {@code obs.order} that belongs to another patient than the obs person. In memory
	 * only; no transaction of its own (a POST /obs/{uuid} edit reaches core's saveObs unflushed, as without the module).
	 */
	@Transactional(propagation = Propagation.SUPPORTS, readOnly = true)
	void checkObsOutsideDose(org.openmrs.Obs obs);

	/** R15: entered in error / undo = void with a reason; others' (or own after 24 h) need Correct privilege. */
	@Transactional(propagation = Propagation.SUPPORTS, readOnly = true)
	void checkVoid(Encounter encounter, String reason);

	/** R15: a dose record is never unvoided, purged or changed at obs level; refuses (no-op for daemon). */
	@Transactional(propagation = Propagation.SUPPORTS, readOnly = true)
	void refuse(String operation);

	/** The due list of one patient (privileges: Get Orders, Get Observations). */
	@Transactional(readOnly = true)
	MarDue.PatientList getDueForPatient(Patient patient, Date from, Date to);

	/** The due lists of the patients on a ward (location and its children; adds Get Patients). */
	@Transactional(readOnly = true)
	List<MarDue.PatientList> getDueForLocation(Location location, Date from, Date to);
}

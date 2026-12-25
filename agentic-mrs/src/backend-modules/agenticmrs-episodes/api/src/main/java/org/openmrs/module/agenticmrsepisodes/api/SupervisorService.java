/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api;

import java.util.Collections;
import java.util.Date;
import java.util.List;

import org.openmrs.Encounter;
import org.openmrs.EncounterProvider;
import org.openmrs.EncounterRole;
import org.openmrs.Order;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.annotation.Authorized;
import org.openmrs.api.OpenmrsService;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Supervising doctor for mid-level providers (TASK-0071, PERSONAS.md §6, ADR 0016). The supervisor is RECORDED on the
 * encounter (encounter role "Supervising provider"); nobody is asked to approve anything (no cosign).
 * <ul>
 * <li><b>Mid-level</b> = the authenticated user holds role {@value #ROLE_MIDLEVEL} directly or through an inherited role
 * (role closure). Super-user status does not make anyone a mid-level.</li>
 * <li><b>Eligible supervisor</b> = a non-retired provider whose person has a non-retired user who holds
 * {@link PendingOrderService#PRIV_COSIGN} and {@link PendingOrderService#PRIV_ADD_ORDERS} (the cosigner rule) and is
 * NOT a mid-level; never the mid-level themself.</li>
 * <li><b>Enforced saves</b> ({@link #checkEncounterSave}, {@link #checkNewOrder}, called by the module's
 * EncounterService / OrderService advice): a mid-level's encounter that adds orders, or a new or changed note encounter
 * (types in GP {@value #GP_NOTE_TYPES}), must carry a non-voided encounter provider in the supervisor encounter role
 * whose provider is eligible. Vitals and other obs-only encounters are not enforced. Daemon / system saves and
 * non-mid-level users are never affected.</li>
 * </ul>
 */
@Transactional
public interface SupervisorService extends OpenmrsService {

	String ROLE_MIDLEVEL = "Organizational: Mid-level Provider";

	/** User property: provider uuid of the mid-level's current (and default next-time) supervising doctor. */
	String USER_PROPERTY = "agenticmrs.defaultSupervisor";

	/** Encounter role uuid of "Supervising provider"; blank or unknown = the role named {@value #ROLE_NAME}. */
	String GP_ENCOUNTER_ROLE = "agenticmrsepisodes.supervisor.encounterRoleUuid";

	/** Comma-separated encounter type uuids that count as notes (enforced even without orders). */
	String GP_NOTE_TYPES = "agenticmrsepisodes.supervisor.noteEncounterTypeUuids";

	/** The uuid the Initializer encounter role should use (GP default). */
	String DEFAULT_ENCOUNTER_ROLE_UUID = "5c0a1f57-0071-4a10-9a05-000000000001";

	String ROLE_NAME = "Supervising provider";

	/** Visit Note (O3 notes app) and Hand-over (SBAR) (Initializer, TASK-0043). */
	String DEFAULT_NOTE_TYPES = "d7151f82-c1f3-4152-a605-2f9ea7414a79,4592c604-55b6-4bf0-b90b-edb176d3261b";

	/** Error codes (REST globalErrors[].code on /encounter and /order; the phone maps them). */
	String CODE_REQUIRED = "agenticmrs.supervisor.required";

	String CODE_INELIGIBLE = "agenticmrs.supervisor.ineligible";

	String CODE_NOT_CONFIGURED = "agenticmrs.supervisor.notConfigured";

	/** The current supervisor (GET /me/supervisor): the provider, or null with the reason. */
	class MySupervisor {

		/** No user property. */
		public static final String NOT_SET = "notSet";

		/** The stored provider is unknown, retired or no longer eligible. */
		public static final String NOT_ELIGIBLE = "notEligible";

		private final Provider provider;

		private final String reason;

		private final boolean required;

		public MySupervisor(Provider provider, String reason, boolean required) {
			this.provider = provider;
			this.reason = reason;
			this.required = required;
		}

		public Provider getProvider() {
			return provider;
		}

		public String getReason() {
			return reason;
		}

		/** True when the signed-in user is a mid-level (their orders and notes need a supervisor). */
		public boolean isRequired() {
			return required;
		}
	}

	/** TASK-0083: GET /supervisor/signed needs this privilege (the doctor reads encounters of their own supervision). */
	String PRIV_SIGNED_LIST = "Get Encounters";

	/** TASK-0083: default look-back of the "Signed under my supervision" list. */
	int SIGNED_DEFAULT_DAYS = 7;

	/** TASK-0083: oldest {@code since} honoured; an older value is clamped to this (the response echoes it). */
	int SIGNED_MAX_DAYS = 90;

	/** TASK-0083: page size (default) and its cap. */
	int SIGNED_PAGE = 25;

	int SIGNED_MAX_PAGE = 50;

	/** TASK-0083: one encounter the caller supervised, with who signed it and whether it is a note. */
	class SupervisedEncounter {

		private final Encounter encounter;

		private final List<EncounterProvider> signedBy;

		private final boolean note;

		public SupervisedEncounter(Encounter encounter, List<EncounterProvider> signedBy, boolean note) {
			this.encounter = encounter;
			this.signedBy = signedBy == null ? Collections.<EncounterProvider> emptyList() : signedBy;
			this.note = note;
		}

		public Encounter getEncounter() {
			return encounter;
		}

		/** The other (non-supervisor, non-voided) encounter providers: the mid-level who signed. */
		public List<EncounterProvider> getSignedBy() {
			return signedBy;
		}

		/** The encounter type is one of the note types (GP {@value SupervisorService#GP_NOTE_TYPES}). */
		public boolean isNote() {
			return note;
		}
	}

	/** TASK-0083: one page of {@link #getSignedUnderMySupervision}. */
	class SupervisedPage {

		private final List<SupervisedEncounter> results;

		private final long totalCount;

		private final Date since;

		private final int startIndex;

		private final int limit;

		private final boolean configured;

		public SupervisedPage(List<SupervisedEncounter> results, long totalCount, Date since, int startIndex, int limit,
		    boolean configured) {
			this.results = results;
			this.totalCount = totalCount;
			this.since = since;
			this.startIndex = startIndex;
			this.limit = limit;
			this.configured = configured;
		}

		public List<SupervisedEncounter> getResults() {
			return results;
		}

		public long getTotalCount() {
			return totalCount;
		}

		/** The effective lower bound (default / clamped). */
		public Date getSince() {
			return since;
		}

		public int getStartIndex() {
			return startIndex;
		}

		public int getLimit() {
			return limit;
		}

		/** False when the "Supervising provider" encounter role is not set up (the list is then empty). */
		public boolean isConfigured() {
			return configured;
		}
	}

	/**
	 * TASK-0083 "Signed under my supervision": non-voided encounters (of non-voided patients) on which one of the
	 * signed-in user's own (non-retired) provider records is a non-voided encounter provider in the supervisor encounter
	 * role, with encounter date-time at or after {@code since}; newest first. Only the caller's own supervision: there is
	 * no supervisor parameter. {@code since} null = {@value #SIGNED_DEFAULT_DAYS} days ago; older than
	 * {@value #SIGNED_MAX_DAYS} days is clamped. {@code limit} &lt;= 0 = {@value #SIGNED_PAGE}, capped at
	 * {@value #SIGNED_MAX_PAGE}. Read-only (no flush, no write). 401 not signed in, 403 without {@value #PRIV_SIGNED_LIST}.
	 */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_SIGNED_LIST })
	SupervisedPage getSignedUnderMySupervision(Date since, int startIndex, int limit);

	/** Eligible supervisors by family name prefix, then given name prefix (min 2 letters), max 20, never yourself. */
	@Transactional(readOnly = true)
	@Authorized({ PendingOrderService.PRIV_ADD_ORDERS })
	List<Provider> searchCandidates(String query, int limit);

	@Transactional(readOnly = true)
	@Authorized
	boolean isEligibleSupervisor(Provider provider);

	/** "Doctor" (preferred) or the user's other organizational role, for the picker row. */
	@Transactional(readOnly = true)
	@Authorized
	String roleLabel(Provider provider);

	@Transactional(readOnly = true)
	@Authorized
	MySupervisor getMySupervisor();

	/**
	 * Stores the signed-in user's supervisor (user property {@value #USER_PROPERTY}). Null / blank clears it. 400 when
	 * the provider is unknown, yourself or not eligible.
	 */
	@Authorized
	MySupervisor setMySupervisor(String providerUuid);

	/** Role closure, super-user status ignored. */
	@Transactional(readOnly = true)
	@Authorized
	boolean isMidLevel(User user);

	/** The "Supervising provider" encounter role, or null when it is not set up. */
	@Transactional(readOnly = true)
	@Authorized
	EncounterRole getSupervisorEncounterRole();

	/**
	 * Throws a 400 ValidationException (global error {@link #CODE_REQUIRED} / {@link #CODE_INELIGIBLE} /
	 * {@link #CODE_NOT_CONFIGURED}) when the signed-in mid-level saves an enforced encounter without an eligible
	 * supervisor. No privilege needed: it runs inside every encounter save (also for daemon saves, where it is a no-op).
	 * 1.7.3 (SEC-1580/1581): SupervisorGuard calls it BEFORE core's transaction, on the request's session holding the
	 * REST-converted (unflushed) encounter; a read-write transaction here committed (flushed) that change before any
	 * check ran (an encounter retype / re-time was stored even when refused later). SUPPORTS + read-only: no
	 * transaction of its own, nothing flushed or committed.
	 */
	@Transactional(propagation = Propagation.SUPPORTS, readOnly = true)
	void checkEncounterSave(Encounter encounter);

	/**
	 * Same rule for a NEW order saved outside an encounter save (POST /order, discontinueOrder): the encounter it goes
	 * into ({@code encounter}, else the order's) must carry an eligible supervisor. Existing orders (re-saves) pass.
	 * SUPPORTS + read-only, as {@link #checkEncounterSave}.
	 */
	@Transactional(propagation = Propagation.SUPPORTS, readOnly = true)
	void checkNewOrder(Order order, Encounter encounter);

	/**
	 * For the cosign path: the provider uuid a mid-level cosigner's encounter gets as supervising provider (their
	 * stored supervisor), or null when the user is not a mid-level. 400 when a mid-level has none or it is not eligible.
	 */
	@Transactional(readOnly = true)
	@Authorized
	Provider requireSupervisorFor(User user);
}

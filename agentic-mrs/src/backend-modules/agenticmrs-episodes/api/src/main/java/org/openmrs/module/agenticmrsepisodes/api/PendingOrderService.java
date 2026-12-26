/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api;

import java.util.List;
import java.util.Map;

import org.openmrs.Encounter;
import org.openmrs.Order;
import org.openmrs.Patient;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.annotation.Authorized;
import org.openmrs.api.OpenmrsService;
import org.openmrs.module.agenticmrsepisodes.PendingOrder;
import org.openmrs.module.agenticmrsepisodes.PendingOrderEvent;
import org.springframework.transaction.annotation.Transactional;

/**
 * Pending orders and cosign (TASK-0070, PERSONAS.md §5, mode hold_until_cosigned). The implementation re-checks every
 * privilege itself (defence in depth behind the AOP {@link Authorized} check).
 * <ul>
 * <li>Submit / withdraw: {@link #PRIV_SUBMIT} and a provider record. Withdraw = the submitter only.</li>
 * <li>Cosign / return: {@link #PRIV_COSIGN} + Add Orders + a provider record, and the caller is the NAMED cosigner or
 * holds {@link #PRIV_COSIGN_ANY} (admin). Nobody cosigns or returns their own submission.</li>
 * <li>Reads: Get Orders and ({@link #PRIV_SUBMIT} or {@link #PRIV_COSIGN}).</li>
 * <li>Eligible cosigner = a non-retired provider whose person has a non-retired user holding {@link #PRIV_COSIGN} and
 * Add Orders (through any role or inherited role; super users hold every privilege).</li>
 * </ul>
 */
@Transactional
public interface PendingOrderService extends OpenmrsService {

	String PRIV_SUBMIT = "AgenticMRS: Submit Orders For Cosign";

	String PRIV_COSIGN = "AgenticMRS: Cosign Orders";

	/** Admin override: cosign or return a pending order named to someone else. */
	String PRIV_COSIGN_ANY = "AgenticMRS: Cosign Any Order";

	String PRIV_ADD_ORDERS = "Add Orders";

	String PRIV_GET_ORDERS = "Get Orders";

	/** User property: provider uuid of the last cosigner the user sent to (default cosigner fallback). */
	String LAST_COSIGNER_PROPERTY = "agenticmrs.lastCosigner";

	/** Encounter role uuid the submitter gets on the cosigned encounter; blank / unknown = core "Unknown" role. */
	String GP_SUBMITTER_ROLE = "agenticmrsepisodes.cosign.submitterEncounterRoleUuid";

	int MAX_PAGE = 200;

	int MAX_COSIGNERS = 20;

	int MIN_QUERY = 2;

	/** Converts an encounter payload (the REST /encounter shape) to an unsaved Encounter with its orders. */
	interface EncounterBuilder {

		Encounter build(Map<String, Object> encounterPayload);
	}

	/** The result of a cosign: the row, the encounter created (or found, if already cosigned) and its orders. */
	class CosignResult {

		private final PendingOrder pendingOrder;

		private final Encounter encounter;

		private final List<Order> orders;

		private final boolean alreadyCosigned;

		public CosignResult(PendingOrder pendingOrder, Encounter encounter, List<Order> orders, boolean alreadyCosigned) {
			this.pendingOrder = pendingOrder;
			this.encounter = encounter;
			this.orders = orders;
			this.alreadyCosigned = alreadyCosigned;
		}

		public PendingOrder getPendingOrder() {
			return pendingOrder;
		}

		public Encounter getEncounter() {
			return encounter;
		}

		public List<Order> getOrders() {
			return orders;
		}

		public boolean isAlreadyCosigned() {
			return alreadyCosigned;
		}
	}

	/** Default cosigner and where it came from: "visit" (a cosigner on the visit) or "lastUsed" (user property). */
	class DefaultCosigner {

		private final Provider provider;

		private final String source;

		public DefaultCosigner(Provider provider, String source) {
			this.provider = provider;
			this.source = source;
		}

		public Provider getProvider() {
			return provider;
		}

		public String getSource() {
			return source;
		}
	}

	// ── reads ──────────────────────────────────────────────────────────────────────────────────────────────────

	@Transactional(readOnly = true)
	@Authorized({ PRIV_SUBMIT, PRIV_COSIGN })
	PendingOrder getByUuid(String uuid);

	@Transactional(readOnly = true)
	@Authorized({ PRIV_SUBMIT, PRIV_COSIGN })
	List<PendingOrderEvent> getEvents(PendingOrder pendingOrder);

	/** The signed-in user's cosign inbox (named to any of their providers), oldest first. */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_SUBMIT, PRIV_COSIGN })
	List<PendingOrder> getForMeAsCosigner(List<String> statuses, int startIndex, int limit);

	@Transactional(readOnly = true)
	@Authorized({ PRIV_SUBMIT, PRIV_COSIGN })
	long countForMeAsCosigner(List<String> statuses);

	/** What the signed-in user sent (sent / returned / cosigned), newest first. */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_SUBMIT, PRIV_COSIGN })
	List<PendingOrder> getForMeAsSubmitter(List<String> statuses, int startIndex, int limit);

	@Transactional(readOnly = true)
	@Authorized({ PRIV_SUBMIT, PRIV_COSIGN })
	long countForMeAsSubmitter(List<String> statuses);

	@Transactional(readOnly = true)
	@Authorized({ PRIV_SUBMIT, PRIV_COSIGN })
	List<PendingOrder> getForPatient(Patient patient, List<String> statuses, int startIndex, int limit);

	@Transactional(readOnly = true)
	@Authorized({ PRIV_SUBMIT, PRIV_COSIGN })
	long countForPatient(Patient patient, List<String> statuses);

	/** Readable lines of a basket, names from the dictionary (never from the client): {type, action, name, detail}. */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_SUBMIT, PRIV_COSIGN })
	List<Map<String, Object>> describeBasket(Map<String, Object> basket);

	/** Eligible cosigners by family name prefix, then given name prefix (case-insensitive, min 2 chars), max 20. */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_SUBMIT, PRIV_COSIGN })
	List<Provider> searchCosigners(String query, int limit);

	/** The visit's cosigner (newest encounter first), else the user's last cosigner; null if neither is eligible. */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_SUBMIT, PRIV_COSIGN })
	DefaultCosigner getDefaultCosigner(String visitUuid);

	@Transactional(readOnly = true)
	@Authorized({ PRIV_SUBMIT, PRIV_COSIGN })
	boolean isEligibleCosigner(Provider provider);

	/** "Doctor", "Mid-level Provider" ...: the cosigner user's organizational role, for the picker row. */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_SUBMIT, PRIV_COSIGN })
	String roleLabel(Provider provider);

	// ── writes ─────────────────────────────────────────────────────────────────────────────────────────────────

	/**
	 * Stores a pending order as the signed-in user. Duplicate-safe (ADR 0014): a row with {@code clientUuid} that the
	 * same user submitted for the same patient is returned unchanged; any other use of the uuid = 400.
	 *
	 * @param patientUuid optional; must match basket.patient
	 * @param cosignerUuid provider uuid of the named cosigner (eligible, not the submitter)
	 * @param basket the encounter payload (see {@link org.openmrs.module.agenticmrsepisodes.api.impl.BasketJson})
	 * @param previousUuid optional: the RETURNED pending order this resubmits (same submitter and patient)
	 */
	@Authorized({ PRIV_SUBMIT })
	PendingOrder submit(String clientUuid, String patientUuid, String cosignerUuid, Map<String, Object> basket,
	        String note, String previousUuid);

	/**
	 * Cosigns: in this one transaction creates the order encounter (orderer = the cosigning provider, the submitter as
	 * a second encounter provider) from the edited basket if given, else the submitted one, and marks the row
	 * COSIGNED. Already COSIGNED = returned unchanged (idempotent, nothing created). RETURNED / WITHDRAWN = 400.
	 */
	@Authorized(value = { PRIV_COSIGN, PRIV_ADD_ORDERS }, requireAll = true)
	CosignResult cosign(PendingOrder pendingOrder, Map<String, Object> editedBasket, EncounterBuilder builder);

	/** Returns it to the submitter with a reason (required). Already RETURNED = unchanged. */
	@Authorized(value = { PRIV_COSIGN, PRIV_ADD_ORDERS }, requireAll = true)
	PendingOrder returnToSubmitter(PendingOrder pendingOrder, String reason);

	/**
	 * The submitter takes it back while PENDING, or drops it after a return (BUG-0419: RETURNED and not sent again).
	 * COSIGNED or already sent again = 400. Already WITHDRAWN = unchanged. Never touches a real order.
	 */
	@Authorized({ PRIV_SUBMIT })
	PendingOrder withdraw(PendingOrder pendingOrder, String reason);

	/** For tests and the REST layer: the signed-in user. */
	@Transactional(readOnly = true)
	User currentUserOrFail();
}

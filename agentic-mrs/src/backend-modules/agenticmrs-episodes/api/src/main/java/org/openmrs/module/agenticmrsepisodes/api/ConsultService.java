/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api;

import java.util.List;

import org.openmrs.Concept;
import org.openmrs.Patient;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.annotation.Authorized;
import org.openmrs.api.OpenmrsService;
import org.openmrs.module.agenticmrsepisodes.Consult;
import org.openmrs.module.agenticmrsepisodes.ConsultEvent;
import org.springframework.transaction.annotation.Transactional;

/**
 * Internal consults (TASK-0072, PERSONAS.md §9, ADR 0017). The implementation re-checks every privilege itself
 * (defence in depth behind the AOP {@link Authorized} check).
 * <ul>
 * <li>Request / withdraw: {@link #PRIV_REQUEST} and a provider record. Withdraw = the requester only.</li>
 * <li>Accept / decline / answer: {@link #PRIV_RESPOND} and a provider record, and the caller is the ASSIGNEE (the named
 * consultant, or the service member who accepted it) or, while a service consult is unassigned, a MEMBER of that
 * service. Never the requester.</li>
 * <li>Close: an ANSWERED consult, by the assignee ({@link #PRIV_RESPOND}) or the requester ({@link #PRIV_REQUEST}).</li>
 * <li>Reads: {@link #PRIV_REQUEST} or {@link #PRIV_RESPOND}.</li>
 * <li>Eligible consultant = a non-retired provider whose person has a non-retired user holding {@link #PRIV_RESPOND}
 * (any role or inherited role; super users hold every privilege).</li>
 * <li>Service member = a provider with a provider attribute of type {@link #GP_SERVICE_ATTRIBUTE} whose value is the
 * service concept uuid (and, to act, an eligible consultant).</li>
 * </ul>
 */
@Transactional
public interface ConsultService extends OpenmrsService {

	String PRIV_REQUEST = "AgenticMRS: Request Consults";

	String PRIV_RESPOND = "AgenticMRS: Respond To Consults";

	/** Concept set whose members are the consult services (knowledgebase clinical/consult-services.json). */
	String GP_SERVICE_SET = "agenticmrsepisodes.consult.serviceConceptSetUuid";

	/** Provider attribute type: one value per service the provider answers for (value = service concept uuid). */
	String GP_SERVICE_ATTRIBUTE = "agenticmrsepisodes.consult.serviceAttributeTypeUuid";

	/** Encounter types an answer may be (comma-separated uuids); blank = any type. */
	String GP_NOTE_TYPES = "agenticmrsepisodes.consult.noteEncounterTypeUuids";

	int MAX_PAGE = 200;

	int MAX_CONSULTANTS = 20;

	// ── reads ──────────────────────────────────────────────────────────────────────────────────────────────────

	@Transactional(readOnly = true)
	@Authorized({ PRIV_REQUEST, PRIV_RESPOND })
	Consult getByUuid(String uuid);

	@Transactional(readOnly = true)
	@Authorized({ PRIV_REQUEST, PRIV_RESPOND })
	List<ConsultEvent> getEvents(Consult consult);

	/** "Consults for me": named to one of my providers, or unassigned in a service I belong to; oldest first. */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_REQUEST, PRIV_RESPOND })
	List<Consult> getForMeAsAssignee(List<String> statuses, int startIndex, int limit);

	@Transactional(readOnly = true)
	@Authorized({ PRIV_REQUEST, PRIV_RESPOND })
	long countForMeAsAssignee(List<String> statuses);

	/** "My consult requests", newest first. */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_REQUEST, PRIV_RESPOND })
	List<Consult> getForMeAsRequester(List<String> statuses, int startIndex, int limit);

	@Transactional(readOnly = true)
	@Authorized({ PRIV_REQUEST, PRIV_RESPOND })
	long countForMeAsRequester(List<String> statuses);

	/** The chart's "Consults" section, newest first. */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_REQUEST, PRIV_RESPOND })
	List<Consult> getForPatient(Patient patient, List<String> statuses, int startIndex, int limit);

	@Transactional(readOnly = true)
	@Authorized({ PRIV_REQUEST, PRIV_RESPOND })
	long countForPatient(Patient patient, List<String> statuses);

	/** The consult services: non-retired members of the {@link #GP_SERVICE_SET} set; empty if it is not configured. */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_REQUEST, PRIV_RESPOND })
	List<Concept> getServices();

	/** Service concept uuids the signed-in user's providers belong to. */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_REQUEST, PRIV_RESPOND })
	List<String> getMyServiceUuids();

	/** Eligible consultants by family name prefix, then given name prefix (min 2 letters), never the caller; max 20. */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_REQUEST, PRIV_RESPOND })
	List<Provider> searchConsultants(String query, int limit);

	@Transactional(readOnly = true)
	@Authorized({ PRIV_REQUEST, PRIV_RESPOND })
	boolean isEligibleConsultant(Provider provider);

	/** "Doctor", "Pharmacist" ...: the consultant user's organizational role, for the picker row. */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_REQUEST, PRIV_RESPOND })
	String roleLabel(Provider provider);

	/** What the signed-in user may do with this consult now: accept, decline, answer, close, withdraw. */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_REQUEST, PRIV_RESPOND })
	List<String> allowedActions(Consult consult);

	// ── writes ─────────────────────────────────────────────────────────────────────────────────────────────────

	/**
	 * Requests a consult as the signed-in user. Exactly one of {@code serviceUuid} / {@code consultantUuid}.
	 * Duplicate-safe (ADR 0014): a row with {@code clientUuid} that the same user requested for the same patient is
	 * returned unchanged; any other use of the uuid = 400. All references are uuid strings.
	 *
	 * @param urgency ROUTINE (default when blank) | URGENT | EMERGENCY
	 */
	@Authorized({ PRIV_REQUEST })
	Consult request(String clientUuid, String patientUuid, String visitUuid, String serviceUuid, String consultantUuid,
	        String question, String urgency, String contextNote);

	/** REQUESTED to ACCEPTED (a service consult is then assigned to the caller). Already accepted by the caller = unchanged. */
	@Authorized({ PRIV_RESPOND })
	Consult accept(Consult consult);

	/** REQUESTED / ACCEPTED to DECLINED, reason required. Already DECLINED = unchanged. */
	@Authorized({ PRIV_RESPOND })
	Consult decline(Consult consult, String reason);

	/**
	 * REQUESTED (accepts it first) / ACCEPTED to ANSWERED, linking the consult note: an encounter of this patient that
	 * the caller saved (creator or encounter provider) after the request, of a {@link #GP_NOTE_TYPES} type, not
	 * already answering another consult. {@code close} = also CLOSED. Same encounter again = unchanged.
	 */
	@Authorized({ PRIV_RESPOND })
	Consult answer(Consult consult, String encounterUuid, boolean close);

	/** ANSWERED to CLOSED, by the assignee or the requester. Already CLOSED = unchanged. */
	@Authorized({ PRIV_REQUEST, PRIV_RESPOND })
	Consult close(Consult consult);

	/** REQUESTED / ACCEPTED to WITHDRAWN, by the requester. Already WITHDRAWN = unchanged. */
	@Authorized({ PRIV_REQUEST })
	Consult withdraw(Consult consult, String reason);

	@Transactional(readOnly = true)
	User currentUserOrFail();
}

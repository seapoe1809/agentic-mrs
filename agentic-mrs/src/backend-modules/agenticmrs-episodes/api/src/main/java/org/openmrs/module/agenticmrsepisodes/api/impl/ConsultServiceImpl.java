/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

import org.openmrs.Concept;
import org.openmrs.Encounter;
import org.openmrs.Patient;
import org.openmrs.Provider;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.Visit;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.impl.BaseOpenmrsService;
import org.openmrs.module.agenticmrsepisodes.Consult;
import org.openmrs.module.agenticmrsepisodes.ConsultEvent;
import org.openmrs.module.agenticmrsepisodes.api.ConsultService;
import org.openmrs.module.agenticmrsepisodes.api.db.ConsultDao;
import org.openmrs.module.agenticmrsepisodes.api.db.ConsultDao.Party;
import org.openmrs.module.agenticmrsepisodes.api.db.PendingOrderDao;

/**
 * TASK-0072 / ADR 0017. Shares the cosign module's patterns: client uuid (ADR 0014), SELECT ... FOR UPDATE per
 * transition, append-only events, eligibility by privilege through the role closure, uuid-only references, and the
 * look-ups of {@link PendingOrderDao}. No encounter is built here: the answer is a note the consultant saved through
 * POST /encounter (SupervisorGuard applies there), linked by uuid.
 */
public class ConsultServiceImpl extends BaseOpenmrsService implements ConsultService {

	public static final String ACTION_ACCEPT = "accept";

	public static final String ACTION_DECLINE = "decline";

	public static final String ACTION_ANSWER = "answer";

	public static final String ACTION_CLOSE = "close";

	public static final String ACTION_WITHDRAW = "withdraw";

	private ConsultDao dao;

	private PendingOrderDao lookups;

	public void setDao(ConsultDao dao) {
		this.dao = dao;
	}

	/** The shared look-ups (find by uuid, providers / users of a person, roles, name search). */
	public void setLookups(PendingOrderDao lookups) {
		this.lookups = lookups;
	}

	// ── protected seams so unit tests run without a Context ────────────────────────────────────────────────────

	protected User currentUser() {
		return Context.getAuthenticatedUser();
	}

	protected Date now() {
		return new Date();
	}

	protected boolean hasPrivilege(String privilege) {
		return Context.hasPrivilege(privilege);
	}

	/** Core semantics: any role or inherited role; a super user holds every privilege. */
	protected boolean userHasPrivilege(User user, String privilege) {
		return user.hasPrivilege(privilege);
	}

	protected boolean roleHasPrivilege(Role role, String privilege) {
		return role.hasPrivilege(privilege);
	}

	protected String globalProperty(String name) {
		try {
			Context.addProxyPrivilege("Get Global Properties");
			return Context.getAdministrationService().getGlobalProperty(name);
		}
		finally {
			Context.removeProxyPrivilege("Get Global Properties");
		}
	}

	// ── checks ─────────────────────────────────────────────────────────────────────────────────────────────────

	protected void requireAll(String... privileges) {
		for (String p : privileges) {
			if (!hasPrivilege(p)) {
				throw new APIAuthenticationException("Privilege required: " + p);
			}
		}
	}

	protected void requireRead() {
		if (!hasPrivilege(PRIV_REQUEST) && !hasPrivilege(PRIV_RESPOND)) {
			throw new APIAuthenticationException("Privilege required: " + PRIV_REQUEST + " or " + PRIV_RESPOND);
		}
	}

	@Override
	public User currentUserOrFail() {
		User u = currentUser();
		if (u == null) {
			throw new APIAuthenticationException("not logged in");
		}
		return u;
	}

	static String trim(String s) {
		return PendingOrderServiceImpl.trim(s);
	}

	static String limitText(String s, String what, int max) {
		String t = trim(s);
		if (t != null && t.length() > max) {
			throw new ValidationException(what + " is longer than " + max + " characters");
		}
		return t;
	}

	static List<String> normaliseStatuses(List<String> statuses) {
		List<String> out = new ArrayList<String>();
		if (statuses != null) {
			for (String s : statuses) {
				String t = trim(s);
				if (t == null) {
					continue;
				}
				t = t.toUpperCase();
				if (!Consult.STATUSES.contains(t)) {
					throw new ValidationException("status must be one of " + Consult.STATUSES);
				}
				if (!out.contains(t)) {
					out.add(t);
				}
			}
		}
		return out;
	}

	static String normaliseUrgency(String urgency) {
		String u = trim(urgency);
		if (u == null) {
			return Consult.ROUTINE;
		}
		u = u.toUpperCase();
		if (!Consult.URGENCIES.contains(u)) {
			throw new ValidationException("urgency must be one of " + Consult.URGENCIES);
		}
		return u;
	}

	static int pageSize(int limit) {
		return limit <= 0 ? 50 : Math.min(limit, MAX_PAGE);
	}

	List<Provider> providersOf(User user) {
		return user == null || user.getPerson() == null ? Collections.<Provider> emptyList()
		        : lookups.getProvidersOf(user.getPerson());
	}

	boolean mine(Provider p, User me) {
		return p != null && me != null && PendingOrderServiceImpl.samePerson(p.getPerson(), me.getPerson());
	}

	/** The consultant rule: Respond To Consults on a non-retired user of the provider's (non-retired) person. */
	boolean eligible(Provider p) {
		if (p == null || Boolean.TRUE.equals(p.getRetired()) || p.getPerson() == null) {
			return false;
		}
		for (User u : lookups.getUsersOf(p.getPerson())) {
			if (userHasPrivilege(u, PRIV_RESPOND)) {
				return true;
			}
		}
		return false;
	}

	String serviceAttributeType() {
		return trim(globalProperty(GP_SERVICE_ATTRIBUTE));
	}

	/** Service concept uuids of one provider. */
	List<String> servicesOf(Provider p) {
		String t = serviceAttributeType();
		return t == null || p == null ? Collections.<String> emptyList()
		        : dao.getServiceMemberships(Collections.singletonList(p), t);
	}

	List<String> servicesOf(Collection<Provider> providers) {
		String t = serviceAttributeType();
		if (t == null || providers.isEmpty()) {
			return Collections.emptyList();
		}
		Set<String> out = new LinkedHashSet<String>();
		for (String s : dao.getServiceMemberships(providers, t)) {
			String v = trim(s);
			if (v != null) {
				out.add(v);
			}
		}
		return new ArrayList<String>(out);
	}

	List<Concept> configuredServices() {
		String setUuid = trim(globalProperty(GP_SERVICE_SET));
		Concept set = setUuid == null ? null : lookups.find(Concept.class, setUuid);
		if (set == null || set.getSetMembers() == null) {
			return Collections.emptyList();
		}
		List<Concept> out = new ArrayList<Concept>();
		for (Concept c : set.getSetMembers()) {
			if (c != null && !Boolean.TRUE.equals(c.getRetired()) && !out.contains(c)) {
				out.add(c);
			}
		}
		return out;
	}

	/**
	 * The provider the signed-in user acts as when responding, or null if they may not respond to this consult: never
	 * the requester; the assignee's own provider; for an unassigned service consult, the first of the caller's providers
	 * that belongs to the service.
	 */
	Provider responderProvider(Consult c, User me) {
		if (me == null || PendingOrderServiceImpl.sameUser(c.getRequestedBy(), me)) {
			return null;
		}
		List<Provider> mineList = providersOf(me);
		if (c.getAssignee() != null) {
			for (Provider p : mineList) {
				if (PendingOrderServiceImpl.sameProvider(p, c.getAssignee())) {
					return p;
				}
			}
			return null;
		}
		if (c.getServiceConcept() == null) {
			return null;
		}
		for (Provider p : mineList) {
			if (servicesOf(p).contains(c.getServiceConcept().getUuid())) {
				return p;
			}
		}
		return null;
	}

	/** As {@link #responderProvider} but 403 / 400 with a reason; checks Respond To Consults first. */
	Provider requireResponder(Consult c, User me) {
		requireAll(PRIV_RESPOND);
		if (PendingOrderServiceImpl.sameUser(c.getRequestedBy(), me)) {
			throw new APIAuthenticationException("you cannot respond to your own consult request");
		}
		List<Provider> mineList = providersOf(me);
		if (mineList.isEmpty()) {
			throw new APIAuthenticationException("a provider record is required to respond to consults");
		}
		Provider p = responderProvider(c, me);
		if (p != null) {
			return p;
		}
		if (c.getAssignee() != null && c.getServiceConcept() != null && c.getConsultant() == null
		        && !servicesOf(mineList).isEmpty() && servicesOf(mineList).contains(c.getServiceConcept().getUuid())) {
			throw new ValidationException(
			        "this consult was already accepted by " + display(c.getAssignee()));
		}
		throw new APIAuthenticationException(c.getServiceConcept() != null && c.getAssignee() == null
		        ? "only a member of the requested service can respond to this consult"
		        : "only the consultant this consult is assigned to can respond to it");
	}

	static String display(Provider p) {
		if (p == null) {
			return "another member";
		}
		if (p.getPerson() != null && p.getPerson().getPersonName() != null) {
			return p.getPerson().getPersonName().getFullName();
		}
		return p.getName() != null ? p.getName() : "another member";
	}

	void requireRequester(Consult c, User me, String what) {
		requireAll(PRIV_REQUEST);
		if (!PendingOrderServiceImpl.sameUser(c.getRequestedBy(), me)) {
			throw new APIAuthenticationException("only the requester can " + what + " this consult");
		}
	}

	// SEC[P2|AUDIT|SEC-1502]: request / accept / decline / answer / close / withdraw are recorded in agenticmrs_consult_event, but reads of consults (inbox, request list, chart list, GET /{uuid}) are not access-logged and the event table has no tamper protection (plain rows, no hash chain); add with W-20 (audit log) before production (owner: schema + security)
	ConsultEvent event(Consult c, String action, User user, Provider provider, String detail) {
		ConsultEvent e = new ConsultEvent();
		e.setConsult(c);
		e.setAction(action);
		e.setUser(user);
		e.setProvider(provider);
		e.setDateOccurred(now());
		e.setDetail(detail);
		return dao.saveEvent(e);
	}

	Set<String> noteTypes() {
		Set<String> out = new LinkedHashSet<String>();
		String gp = globalProperty(GP_NOTE_TYPES);
		if (gp != null) {
			for (String s : gp.split(",")) {
				String t = trim(s);
				if (t != null) {
					out.add(t);
				}
			}
		}
		return out;
	}

	// ── reads ──────────────────────────────────────────────────────────────────────────────────────────────────

	// SEC[P3|PHI-ACCESS|SEC-1500]: any holder of Request or Respond To Consults reads any patient's consult (GET /{uuid}, ?patient=): question, context note, decline reason; not scoped to the requester / assignee / service members or the care team. Same reader set as the chart (doctor, mid-level, pharmacist, admin in roles v9), no cross-patient listing (inbox / requests are the caller's own, ?patient= needs the uuid). Follow the chart scoping when B3 lands (TASK-0069) (owner: schema + security)
	@Override
	public Consult getByUuid(String uuid) {
		requireRead();
		return trim(uuid) == null ? null : dao.getByUuid(uuid.trim());
	}

	@Override
	public List<ConsultEvent> getEvents(Consult consult) {
		requireRead();
		return consult == null ? Collections.<ConsultEvent> emptyList() : dao.getEvents(consult);
	}

	@Override
	public List<Consult> getForMeAsAssignee(List<String> statuses, int startIndex, int limit) {
		requireRead();
		User me = currentUserOrFail();
		List<Provider> mineList = providersOf(me);
		List<String> svc = servicesOf(mineList);
		if (mineList.isEmpty()) {
			return Collections.emptyList();
		}
		return dao.list(Party.ASSIGNEE, me, mineList, svc, null, normaliseStatuses(statuses), startIndex, pageSize(limit));
	}

	@Override
	public long countForMeAsAssignee(List<String> statuses) {
		requireRead();
		User me = currentUserOrFail();
		List<Provider> mineList = providersOf(me);
		if (mineList.isEmpty()) {
			return 0L;
		}
		return dao.count(Party.ASSIGNEE, me, mineList, servicesOf(mineList), null, normaliseStatuses(statuses));
	}

	@Override
	public List<Consult> getForMeAsRequester(List<String> statuses, int startIndex, int limit) {
		requireRead();
		return dao.list(Party.REQUESTER, currentUserOrFail(), null, null, null, normaliseStatuses(statuses), startIndex,
		    pageSize(limit));
	}

	@Override
	public long countForMeAsRequester(List<String> statuses) {
		requireRead();
		return dao.count(Party.REQUESTER, currentUserOrFail(), null, null, null, normaliseStatuses(statuses));
	}

	@Override
	public List<Consult> getForPatient(Patient patient, List<String> statuses, int startIndex, int limit) {
		requireRead();
		return patient == null ? Collections.<Consult> emptyList()
		        : dao.list(Party.PATIENT, null, null, null, patient, normaliseStatuses(statuses), startIndex, pageSize(limit));
	}

	@Override
	public long countForPatient(Patient patient, List<String> statuses) {
		requireRead();
		return patient == null ? 0L : dao.count(Party.PATIENT, null, null, null, patient, normaliseStatuses(statuses));
	}

	@Override
	public List<Concept> getServices() {
		requireRead();
		return configuredServices();
	}

	@Override
	public List<String> getMyServiceUuids() {
		requireRead();
		return servicesOf(providersOf(currentUserOrFail()));
	}

	@Override
	public List<Provider> searchConsultants(String query, int limit) {
		requireRead();
		String q = PendingOrderServiceImpl.normaliseQuery(query);
		User me = currentUserOrFail();
		int max = limit <= 0 ? MAX_CONSULTANTS : Math.min(limit, MAX_CONSULTANTS);
		Collection<String> respond = PendingOrderServiceImpl.rolesGranting(lookups.getAllRoles(), this::roleHasPrivilege,
		    PRIV_RESPOND);
		if (respond != null && respond.isEmpty()) {
			return Collections.emptyList();
		}
		Map<String, Provider> out = new LinkedHashMap<String, Provider>();
		for (boolean byFamily : new boolean[] { true, false }) {
			for (Provider p : lookups.searchCosignerCandidates(q, byFamily, respond, null, max * 3 + 10)) {
				if (out.size() >= max) {
					break;
				}
				String key = p.getUuid() != null ? p.getUuid() : String.valueOf(p.getProviderId());
				if (out.containsKey(key) || mine(p, me) || !eligible(p)) {
					continue;
				}
				out.put(key, p);
			}
		}
		return new ArrayList<Provider>(out.values());
	}

	@Override
	public boolean isEligibleConsultant(Provider provider) {
		requireRead();
		return eligible(provider);
	}

	@Override
	public String roleLabel(Provider provider) {
		requireRead();
		if (provider == null || provider.getPerson() == null) {
			return null;
		}
		return PendingOrderServiceImpl.roleLabel(lookups.getUsersOf(provider.getPerson()));
	}

	@Override
	public List<String> allowedActions(Consult c) {
		requireRead();
		List<String> out = new ArrayList<String>();
		User me = currentUser();
		if (c == null || me == null || Boolean.TRUE.equals(c.getVoided()) || patientVoided(c)) {
			return out;
		}
		String s = c.getStatus();
		boolean open = Consult.REQUESTED.equals(s) || Consult.ACCEPTED.equals(s);
		boolean responder = hasPrivilege(PRIV_RESPOND) && responderProvider(c, me) != null;
		boolean requester = hasPrivilege(PRIV_REQUEST) && PendingOrderServiceImpl.sameUser(c.getRequestedBy(), me);
		if (responder && Consult.REQUESTED.equals(s)) {
			out.add(ACTION_ACCEPT);
		}
		if (responder && open) {
			out.add(ACTION_DECLINE);
			out.add(ACTION_ANSWER);
		}
		if (Consult.ANSWERED.equals(s) && (responder || requester)) {
			out.add(ACTION_CLOSE);
		}
		if (requester && open) {
			out.add(ACTION_WITHDRAW);
		}
		return out;
	}

	// ── writes ─────────────────────────────────────────────────────────────────────────────────────────────────

	// SEC[P2|PHI-AT-REST|SEC-1501]: question, context_note and decline_reason are free-text clinical content in plain columns (and in the event detail), with no field-level encryption and no retention rule (consult rows and events stay forever); echoed in REST responses. Add retention (TASK-0003) and review redaction before production (owner: schema + security)
	@Override
	public Consult request(String clientUuid, String patientUuid, String visitUuid, String serviceUuid,
	        String consultantUuid, String question, String urgency, String contextNote) {
		requireAll(PRIV_REQUEST);
		User me = currentUserOrFail();
		String pUuid = trim(patientUuid);
		if (pUuid == null) {
			throw new ValidationException("patient is required");
		}
		String uuid = trim(clientUuid);
		if (uuid != null && !isUuid(uuid)) {
			throw new ValidationException("uuid must be a UUID (8-4-4-4-12 hex digits)"); // SEC-1504 (b)
		}
		if (uuid != null) {
			Consult byUuid = dao.getByUuid(uuid);
			if (byUuid != null) {
				if (PendingOrderServiceImpl.sameUser(byUuid.getRequestedBy(), me) && byUuid.getPatient() != null
				        && pUuid.equals(byUuid.getPatient().getUuid())) {
					return byUuid; // ADR 0014: a retry of the same tap returns the same row, nothing written
				}
				throw new ValidationException("uuid " + uuid + " is already used by another record");
			}
		}
		String q = limitText(question, "question", Consult.QUESTION_MAX);
		if (q == null) {
			throw new ValidationException("question is required");
		}
		String ctx = limitText(contextNote, "context", Consult.QUESTION_MAX);
		String u = normaliseUrgency(urgency);
		Patient patient = lookups.find(Patient.class, pUuid);
		if (patient == null || Boolean.TRUE.equals(patient.getVoided())) {
			throw new ValidationException("unknown patient " + pUuid);
		}
		Visit visit = null;
		String vUuid = trim(visitUuid);
		if (vUuid != null) {
			visit = lookups.find(Visit.class, vUuid);
			if (visit == null || Boolean.TRUE.equals(visit.getVoided())) {
				throw new ValidationException("unknown visit " + vUuid);
			}
			if (!PendingOrderServiceImpl.samePerson(visit.getPatient(), patient)) {
				throw new ValidationException("the visit is not this patient's");
			}
		}
		List<Provider> mineList = providersOf(me);
		if (mineList.isEmpty()) {
			throw new APIAuthenticationException("a provider record is required to request consults");
		}
		String sUuid = trim(serviceUuid);
		String cUuid = trim(consultantUuid);
		if ((sUuid == null) == (cUuid == null)) {
			throw new ValidationException("give exactly one of service or consultant");
		}
		Concept service = null;
		Provider consultant = null;
		if (sUuid != null) {
			List<Concept> services = configuredServices();
			if (services.isEmpty()) {
				throw new ValidationException("no consult services are configured; ask a colleague by name instead");
			}
			for (Concept c : services) {
				if (sUuid.equals(c.getUuid())) {
					service = c;
				}
			}
			if (service == null) {
				throw new ValidationException("unknown consult service " + sUuid);
			}
		} else {
			consultant = lookups.find(Provider.class, cUuid);
			if (consultant == null) {
				throw new ValidationException("unknown consultant " + cUuid);
			}
			if (mine(consultant, me)) {
				throw new ValidationException("you cannot ask yourself for a consult");
			}
			if (!eligible(consultant)) {
				throw new ValidationException("the chosen colleague cannot answer consults (needs " + PRIV_RESPOND + ")");
			}
		}
		Consult c = new Consult();
		if (uuid != null) {
			c.setUuid(uuid);
		}
		c.setPatient(patient);
		c.setVisit(visit);
		c.setRequestedBy(me);
		c.setRequesterProvider(mineList.get(0));
		c.setServiceConcept(service);
		c.setConsultant(consultant);
		c.setAssignee(consultant);
		c.setQuestion(q);
		c.setUrgency(u);
		c.setContextNote(ctx);
		c.setStatus(Consult.REQUESTED);
		c.setDateRequested(now());
		dao.save(c);
		event(c, Consult.REQUESTED, me, c.getRequesterProvider(), null);
		return c;
	}

	/** A client-minted uuid (ADR 0014): 36 characters, 8-4-4-4-12 hex digits (SEC-1504 b). */
	static final Pattern CLIENT_UUID = Pattern
	        .compile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$");

	public static boolean isUuid(String s) {
		return s != null && CLIENT_UUID.matcher(s).matches();
	}

	/** SEC-1504 (d): a voided patient's consults are hidden from the lists and take no transitions. */
	static boolean patientVoided(Consult c) {
		return c.getPatient() == null || Boolean.TRUE.equals(c.getPatient().getVoided());
	}

	Consult locked(Consult consult) {
		if (consult == null) {
			throw new ValidationException("consult is required");
		}
		Consult c = dao.lock(consult);
		if (patientVoided(c)) {
			throw new ValidationException("this consult's patient record is voided; the consult cannot be changed");
		}
		return c;
	}

	static ValidationException wrongStatus(Consult c, String what) {
		return new ValidationException("this consult is " + c.getStatus().toLowerCase() + " and cannot be " + what);
	}

	void markAccepted(Consult c, User me, Provider acting) {
		c.setStatus(Consult.ACCEPTED);
		c.setAssignee(acting);
		c.setAcceptedBy(me);
		c.setDateAccepted(now());
		event(c, Consult.ACCEPTED, me, acting, null);
	}

	@Override
	public Consult accept(Consult consult) {
		requireAll(PRIV_RESPOND);
		User me = currentUserOrFail();
		Consult c = locked(consult);
		Provider acting = requireResponder(c, me);
		if (Consult.ACCEPTED.equals(c.getStatus())) {
			return c; // the caller is the assignee (requireResponder): a repeat of the same tap
		}
		if (!Consult.REQUESTED.equals(c.getStatus())) {
			throw wrongStatus(c, "accepted");
		}
		markAccepted(c, me, acting);
		dao.save(c);
		return c;
	}

	@Override
	public Consult decline(Consult consult, String reason) {
		requireAll(PRIV_RESPOND);
		User me = currentUserOrFail();
		Consult c = locked(consult);
		if (Consult.DECLINED.equals(c.getStatus())) {
			requireResponder(c, me);
			return c;
		}
		Provider acting = requireResponder(c, me);
		String r = limitText(reason, "reason", Consult.REASON_MAX);
		if (r == null) {
			throw new ValidationException("a reason is required to decline a consult");
		}
		if (!Consult.REQUESTED.equals(c.getStatus()) && !Consult.ACCEPTED.equals(c.getStatus())) {
			throw wrongStatus(c, "declined");
		}
		c.setStatus(Consult.DECLINED);
		c.setDeclineReason(r);
		if (c.getAssignee() == null) {
			c.setAssignee(acting); // who declined for the service
		}
		c.setDateClosed(now());
		c.setClosedBy(me);
		dao.save(c);
		event(c, Consult.DECLINED, me, acting, r);
		return c;
	}

	/** The consult note: this patient's, the caller's own, after the request, an allowed type, answering nothing else. */
	Encounter checkResponseEncounter(Consult c, String encounterUuid, User me) {
		String eUuid = trim(encounterUuid);
		if (eUuid == null) {
			throw new ValidationException("encounter is required (save the consult note first, then link it)");
		}
		Encounter e = lookups.find(Encounter.class, eUuid);
		if (e == null || Boolean.TRUE.equals(e.getVoided())) {
			throw new ValidationException("unknown encounter " + eUuid);
		}
		if (!PendingOrderServiceImpl.samePerson(e.getPatient(), c.getPatient())) {
			throw new ValidationException("the encounter is another patient's");
		}
		Set<String> types = noteTypes();
		if (!types.isEmpty() && (e.getEncounterType() == null || !types.contains(e.getEncounterType().getUuid()))) {
			throw new ValidationException("the encounter is not a consult note type (" + GP_NOTE_TYPES + ")");
		}
		// SEC-1503 (fixed in 1.6.1): authorship = the encounter's creator (set by the server, not client-settable) is the
		// caller. Encounter providers do not count: they can be added afterwards (POST /encounter/{uuid}/encounterprovider).
		if (!PendingOrderServiceImpl.sameUser(e.getCreator(), me)) {
			throw new ValidationException("the consult note must be one you wrote (you created it)");
		}
		if (e.getDateCreated() == null || (c.getDateRequested() != null && e.getDateCreated().before(c.getDateRequested()))) {
			throw new ValidationException("the consult note must be written after the consult was requested");
		}
		// SEC[P4|INPUT|SEC-1504]: consult hygiene, still open ((a) unique key, (b) UUID-shape client uuid and (d) voided patients fixed in 1.6.1): (c) requester = same USER, not same person (a second account of the requester's person can respond to their own service consult); (e) encounterDatetime is not checked (a backdated note passes) and a note voided after linking stays linked; (f) GP noteEncounterTypeUuids empty = any type (admin-only fail-open); (g) ?assignee=me shows the service queue to a Request-only holder with the attribute (cannot act) (owner: schema)
		Consult other = dao.getByResponseEncounter(e);
		if (other != null && other != c && (other.getId() == null || !other.getId().equals(c.getId()))) {
			throw new ValidationException(NOTE_TAKEN);
		}
		return e;
	}

	static final String NOTE_TAKEN = "this note already answers another consult";

	/**
	 * SEC-1504 (a): the check above reads without a lock, so two parallel answers of two consults with one note can both
	 * pass it; the unique index {@link ConsultDao#RESPONSE_UNIQUE} then refuses the second at flush, reported as 400.
	 */
	void saveAnswer(Consult c) {
		try {
			dao.saveAndFlush(c);
		}
		catch (RuntimeException ex) {
			if (ConsultDao.isDuplicateResponse(ex)) {
				throw new ValidationException(NOTE_TAKEN);
			}
			throw ex;
		}
	}

	@Override
	public Consult answer(Consult consult, String encounterUuid, boolean close) {
		requireAll(PRIV_RESPOND);
		User me = currentUserOrFail();
		Consult c = locked(consult);
		Provider acting = requireResponder(c, me);
		String s = c.getStatus();
		if (Consult.ANSWERED.equals(s) || Consult.CLOSED.equals(s)) {
			String eUuid = trim(encounterUuid);
			Encounter linked = c.getResponseEncounter();
			if (linked == null || eUuid == null || !eUuid.equals(linked.getUuid())) {
				throw new ValidationException("this consult was already answered with another note");
			}
			if (close && Consult.ANSWERED.equals(s)) {
				markClosed(c, me, acting);
				dao.save(c);
			}
			return c; // a retry with the same note
		}
		if (!Consult.REQUESTED.equals(s) && !Consult.ACCEPTED.equals(s)) {
			throw wrongStatus(c, "answered");
		}
		Encounter e = checkResponseEncounter(c, encounterUuid, me);
		if (Consult.REQUESTED.equals(s)) {
			markAccepted(c, me, acting); // answering accepts it (one step for the consultant)
		}
		c.setStatus(Consult.ANSWERED);
		c.setResponseEncounter(e);
		c.setAnsweredBy(me);
		c.setDateAnswered(now());
		event(c, Consult.ANSWERED, me, acting, e.getUuid());
		if (close) {
			markClosed(c, me, acting);
		}
		saveAnswer(c);
		return c;
	}

	void markClosed(Consult c, User me, Provider acting) {
		c.setStatus(Consult.CLOSED);
		c.setDateClosed(now());
		c.setClosedBy(me);
		event(c, Consult.CLOSED, me, acting, null);
	}

	@Override
	public Consult close(Consult consult) {
		requireRead();
		User me = currentUserOrFail();
		Consult c = locked(consult);
		Provider acting;
		if (PendingOrderServiceImpl.sameUser(c.getRequestedBy(), me)) {
			requireAll(PRIV_REQUEST);
			acting = c.getRequesterProvider();
		} else {
			acting = requireResponder(c, me);
		}
		if (Consult.CLOSED.equals(c.getStatus())) {
			return c;
		}
		if (!Consult.ANSWERED.equals(c.getStatus())) {
			throw new ValidationException("only an answered consult can be closed"
			        + (Consult.REQUESTED.equals(c.getStatus()) || Consult.ACCEPTED.equals(c.getStatus())
			                ? " (the requester can withdraw it, the consultant can decline it)"
			                : ""));
		}
		markClosed(c, me, acting);
		dao.save(c);
		return c;
	}

	@Override
	public Consult withdraw(Consult consult, String reason) {
		requireAll(PRIV_REQUEST);
		User me = currentUserOrFail();
		Consult c = locked(consult);
		requireRequester(c, me, "withdraw");
		String r = limitText(reason, "reason", Consult.REASON_MAX);
		if (Consult.WITHDRAWN.equals(c.getStatus())) {
			return c;
		}
		if (!Consult.REQUESTED.equals(c.getStatus()) && !Consult.ACCEPTED.equals(c.getStatus())) {
			throw wrongStatus(c, "withdrawn");
		}
		c.setStatus(Consult.WITHDRAWN);
		c.setDateClosed(now());
		c.setClosedBy(me);
		dao.save(c);
		event(c, Consult.WITHDRAWN, me, c.getRequesterProvider(), r);
		return c;
	}
}

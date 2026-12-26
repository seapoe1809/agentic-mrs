/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.BiPredicate;

import org.openmrs.Concept;
import org.openmrs.DrugOrder;
import org.openmrs.Drug;
import org.openmrs.Encounter;
import org.openmrs.EncounterProvider;
import org.openmrs.EncounterRole;
import org.openmrs.Location;
import org.openmrs.Obs;
import org.openmrs.Order;
import org.openmrs.OrderFrequency;
import org.openmrs.OrderType;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.Provider;
import org.openmrs.Role;
import org.openmrs.TestOrder;
import org.openmrs.User;
import org.openmrs.Visit;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.impl.BaseOpenmrsService;
import org.openmrs.module.agenticmrsepisodes.PendingOrder;
import org.openmrs.module.agenticmrsepisodes.PendingOrderEvent;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.guard.OrderingPrivilegeGuard;
import org.openmrs.module.agenticmrsepisodes.api.db.PendingOrderDao;
import org.openmrs.module.agenticmrsepisodes.api.db.PendingOrderDao.Party;
import org.openmrs.util.RoleConstants;

public class PendingOrderServiceImpl extends BaseOpenmrsService implements PendingOrderService {

	static final String ORGANIZATIONAL = "Organizational: ";

	private PendingOrderDao dao;

	private SupervisorService supervisorService;

	public void setDao(PendingOrderDao dao) {
		this.dao = dao;
	}

	/** Optional (tests); otherwise the registered SupervisorService is looked up when a cosign needs it. */
	public void setSupervisorService(SupervisorService supervisorService) {
		this.supervisorService = supervisorService;
	}

	protected SupervisorService supervisors() {
		return supervisorService != null ? supervisorService : Context.getService(SupervisorService.class);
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

	/** BUG-0311: from the database, not from the session's sign-in copy of the user (stale across sessions). */
	protected String userProperty(User user, String key) {
		return dao.getUserPropertyValue(user, key);
	}

	/** BUG-0311: written on a freshly loaded user, not on the session's sign-in copy (see PendingOrderDao#getFreshUser). */
	protected void rememberCosigner(User user, String providerUuid) {
		writeUserProperty(dao.getFreshUser(user), LAST_COSIGNER_PROPERTY, providerUuid);
	}

	/** Core only lets a user change their own properties without Edit Users (see MySettingsController). */
	protected void writeUserProperty(User user, String key, String value) {
		Context.getUserService().setUserProperty(user, key, value);
	}

	/** Core save (Add Encounters + Add Orders of the signed-in cosigner; saves the new orders with the encounter). */
	protected Encounter saveEncounter(Encounter encounter) {
		return Context.getEncounterService().saveEncounter(encounter);
	}

	protected String conceptName(Concept c) {
		if (c == null) {
			return null;
		}
		return c.getName() != null ? c.getName().getName() : c.getDisplayString();
	}

	// ── checks ─────────────────────────────────────────────────────────────────────────────────────────────────

	protected void requireAll(String... privileges) {
		for (String p : privileges) {
			if (!hasPrivilege(p)) {
				throw new APIAuthenticationException("Privilege required: " + p);
			}
		}
	}

	/** Submit or Cosign (picker, default cosigner). */
	protected void requireLookup() {
		if (!hasPrivilege(PRIV_SUBMIT) && !hasPrivilege(PRIV_COSIGN)) {
			throw new APIAuthenticationException("Privilege required: " + PRIV_SUBMIT + " or " + PRIV_COSIGN);
		}
	}

	/** Reads of pending orders (PHI): Get Orders and (Submit or Cosign). */
	protected void requireRead() {
		requireAll(PRIV_GET_ORDERS);
		requireLookup();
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
		return s == null || s.trim().isEmpty() ? null : s.trim();
	}

	static String limitText(String s, String what) {
		String t = trim(s);
		if (t != null && t.length() > PendingOrder.TEXT_MAX) {
			throw new ValidationException(what + " is longer than " + PendingOrder.TEXT_MAX + " characters");
		}
		return t;
	}

	static boolean same(Object a, Object b, Integer idA, Integer idB, String uuidA, String uuidB) {
		if (a == null || b == null) {
			return false;
		}
		if (a == b) {
			return true;
		}
		if (idA != null && idB != null) {
			return idA.equals(idB);
		}
		return uuidA != null && uuidA.equals(uuidB);
	}

	static boolean sameUser(User a, User b) {
		return a != null && b != null && same(a, b, a.getUserId(), b.getUserId(), a.getUuid(), b.getUuid());
	}

	static boolean samePerson(Person a, Person b) {
		return a != null && b != null && same(a, b, a.getPersonId(), b.getPersonId(), a.getUuid(), b.getUuid());
	}

	static boolean sameProvider(Provider a, Provider b) {
		return a != null && b != null && same(a, b, a.getProviderId(), b.getProviderId(), a.getUuid(), b.getUuid());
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
				if (!PendingOrder.STATUSES.contains(t)) {
					throw new ValidationException("status must be one of " + PendingOrder.STATUSES);
				}
				if (!out.contains(t)) {
					out.add(t);
				}
			}
		}
		return out;
	}

	static int pageSize(int limit) {
		return limit <= 0 ? 50 : Math.min(limit, MAX_PAGE);
	}

	List<Provider> providersOf(User user) {
		return user == null || user.getPerson() == null ? Collections.<Provider> emptyList()
		        : dao.getProvidersOf(user.getPerson());
	}

	/**
	 * TASK-0085: every provider of the user's person, retired (deactivated) ones too; read only when the user has no
	 * active provider, so a deactivated clinician gets the plain "deactivated by an administrator" refusal (and can
	 * still Return) instead of "a provider record is required". Seam (core lookup with Get Providers lent).
	 */
	protected List<Provider> allProvidersOf(User user) {
		if (user == null || user.getPerson() == null) {
			return Collections.<Provider> emptyList();
		}
		Context.addProxyPrivilege(org.openmrs.util.PrivilegeConstants.GET_PROVIDERS);
		try {
			return new ArrayList<Provider>(Context.getProviderService().getProvidersByPerson(user.getPerson(), true));
		}
		finally {
			Context.removeProxyPrivilege(org.openmrs.util.PrivilegeConstants.GET_PROVIDERS);
		}
	}

	/** TASK-0085: true when every line of the basket is a DISCONTINUE (a stop never needs ordering privileges). */
	static boolean onlyStops(Map<String, Object> basket) {
		if (basket == null || !(basket.get("orders") instanceof List) || ((List<?>) basket.get("orders")).isEmpty()) {
			return false;
		}
		for (Object row : (List<?>) basket.get("orders")) {
			if (!(row instanceof Map) || !"DISCONTINUE".equalsIgnoreCase(String.valueOf(((Map<?, ?>) row).get("action")))) {
				return false;
			}
		}
		return true;
	}

	boolean mine(Provider p, User me) {
		return p != null && me != null && samePerson(p.getPerson(), me.getPerson());
	}

	/**
	 * The cosign rule: Cosign Orders + Add Orders on a non-retired user of the provider's person. TASK-0085: and the
	 * provider can order (not deactivated, not marked not credentialed by an admin), so /cosigners and
	 * /cosigners/default leave blocked providers out. Licence expiry plays no part.
	 */
	boolean eligible(Provider p) {
		if (p == null || Boolean.TRUE.equals(p.getRetired()) || p.getPerson() == null || !CredentialChecks.canOrder(p)) {
			return false;
		}
		for (User u : dao.getUsersOf(p.getPerson())) {
			if (userHasPrivilege(u, PRIV_COSIGN) && userHasPrivilege(u, PRIV_ADD_ORDERS)) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Who may decide (cosign / return) and as which provider: never the submitter; the named cosigner acts as the
	 * named provider; a holder of Cosign Any Order (admin) acts as their own first provider. 403 otherwise.
	 */
	// SEC[P2|AUTHZ|SEC-1461]: the named-cosigner rule is enforced here, but "AgenticMRS: Cosign Any Order" lets an admin cosign any patient's pending order with no reason or second check, and eligibility is re-checked only for the named cosigner at submit time (a cosigner who loses the privilege later is caught by the caller's own privilege check, not by the row); require a reason for admin overrides and alert the named cosigner before production (owner: schema + security)
	Provider actingProvider(PendingOrder p, User me) {
		if (sameUser(p.getSubmittedBy(), me)) {
			throw new APIAuthenticationException("you cannot cosign or return your own order");
		}
		List<Provider> mineList = providersOf(me);
		if (mineList.isEmpty()) {
			mineList = allProvidersOf(me); // TASK-0085: a deactivated cosigner may still Return; cosign then says why not
		}
		if (mineList.isEmpty()) {
			throw new APIAuthenticationException("a provider record is required to cosign or return orders");
		}
		for (Provider mp : mineList) {
			if (sameProvider(mp, p.getCosigner())) {
				return mp;
			}
		}
		if (hasPrivilege(PRIV_COSIGN_ANY)) {
			return mineList.get(0);
		}
		throw new APIAuthenticationException(
		        "only the named cosigner or a user with " + PRIV_COSIGN_ANY + " can cosign or return this order");
	}

	PendingOrderEvent event(PendingOrder p, String action, User user, Provider provider, String detail) {
		PendingOrderEvent e = new PendingOrderEvent();
		e.setPendingOrder(p);
		e.setAction(action);
		e.setUser(user);
		e.setProvider(provider);
		e.setDateOccurred(now());
		e.setDetail(detail);
		return dao.saveEvent(e);
	}

	String submitterRoleUuid() {
		String gp = trim(globalProperty(GP_SUBMITTER_ROLE));
		if (gp != null && dao.find(EncounterRole.class, gp) != null) {
			return gp;
		}
		return EncounterRole.UNKNOWN_ENCOUNTER_ROLE_UUID;
	}

	/**
	 * SEC-1474 / SEC-1473: checks a validated basket against the database, at submit and again at cosign (time has
	 * passed: the previous order may have been stopped). Core's REVISE matches orderable, order type, care setting and
	 * class, but never the patient, so this server must:
	 * <ul>
	 * <li>REVISE: previousOrder = an existing, active (not voided, not stopped / expired, not a DISCONTINUE) order of THIS
	 * patient, of the same class (drug / test) and the same orderable (drug, else concept).</li>
	 * <li>orderType (the phone's "Other" test order): an existing, non-retired order type whose java class is
	 * org.openmrs.TestOrder.</li>
	 * <li>DISCONTINUE (TASK-0078): previousOrder = an existing, active order of THIS patient, of the line's class, not
	 * itself a DISCONTINUE; a careSetting, if given, is the previous order's. Not active (any more) = 400
	 * {@link BasketJson#CODE_STOP_NOT_ACTIVE}: at cosign the pending order stays pending, so the cosigner can Return it.</li>
	 * </ul>
	 */
	void checkOrdersAgainstDb(Map<String, Object> basket, Patient patient) {
		int i = 0;
		for (Map<String, Object> o : BasketJson.orders(basket)) {
			String type = BasketJson.text(o.get("type"));
			String prevUuid = BasketJson.text(o.get("previousOrder"));
			if (BasketJson.DISCONTINUE.equals(BasketJson.text(o.get("action")))) {
				checkStopAgainstDb(o, i, type, prevUuid, patient);
				i++;
				continue;
			}
			if (prevUuid != null) {
				Order prev = dao.find(Order.class, prevUuid);
				if (prev == null) {
					throw new ValidationException("orders[" + i + "].previousOrder " + prevUuid + " is not a known order");
				}
				if (!samePerson(prev.getPatient(), patient)) {
					throw new ValidationException("orders[" + i + "].previousOrder is another patient's order");
				}
				if (!prev.isActive(now()) || prev.getAction() == Order.Action.DISCONTINUE) {
					throw new ValidationException("orders[" + i + "].previousOrder is not active any more (stopped, expired "
					        + "or voided); start a new order instead");
				}
				boolean drug = "drugorder".equals(type);
				if (drug != (prev instanceof DrugOrder) || (!drug && !(prev instanceof TestOrder))) {
					throw new ValidationException("orders[" + i + "].previousOrder is a different kind of order");
				}
				if (!sameOrderable(o, prev)) {
					throw new ValidationException("orders[" + i + "].previousOrder is for a different "
					        + (drug ? "medicine" : "test") + "; a change of medicine or test is a new order");
				}
			}
			String ot = BasketJson.text(o.get("orderType"));
			if (ot != null) {
				OrderType t = dao.find(OrderType.class, ot);
				if (t == null || Boolean.TRUE.equals(t.getRetired()) || !TestOrder.class.getName().equals(t.getJavaClassName())) {
					throw new ValidationException("orders[" + i + "].orderType must be a test order type");
				}
			}
			i++;
		}
	}

	/** TASK-0078: the previous order of a DISCONTINUE line (see {@link #checkOrdersAgainstDb}). */
	void checkStopAgainstDb(Map<String, Object> o, int i, String type, String prevUuid, Patient patient) {
		Order prev = prevUuid == null ? null : dao.find(Order.class, prevUuid);
		if (prev == null) {
			throw BasketJson.failure(BasketJson.CODE_INVALID, "orders[" + i + "].previousOrder " + prevUuid
			        + " is not a known order");
		}
		if (!samePerson(prev.getPatient(), patient)) {
			throw BasketJson.failure(BasketJson.CODE_INVALID, "orders[" + i + "].previousOrder is another patient's order");
		}
		boolean drug = "drugorder".equals(type);
		if (drug != (prev instanceof DrugOrder) || (!drug && !(prev instanceof TestOrder))) {
			throw BasketJson.failure(BasketJson.CODE_INVALID, "orders[" + i + "].previousOrder is a different kind of order");
		}
		if (!prev.isActive(now()) || prev.getAction() == Order.Action.DISCONTINUE) {
			throw BasketJson.failure(BasketJson.CODE_STOP_NOT_ACTIVE, describeOrder(prev)
			        + " is not active any more (stopped, expired or voided), so there is nothing to stop");
		}
		String cs = BasketJson.text(o.get("careSetting"));
		if (cs != null && (prev.getCareSetting() == null || !cs.equals(prev.getCareSetting().getUuid()))) {
			throw BasketJson.failure(BasketJson.CODE_INVALID, "orders[" + i + "].careSetting is not the care setting of the"
			        + " order to stop");
		}
	}

	/**
	 * TASK-0078: one pending stop per order. Another PENDING pending order of this patient that already asks to stop
	 * the same order = 400 {@link BasketJson#CODE_DUPLICATE_STOP} (no double stop at cosign).
	 */
	// SEC[P4|INPUT|SEC-1800]: the one-pending-stop check reads the patient's PENDING rows and parses their basket JSON; two stop requests submitted at the same instant can both pass it (no row lock / unique key on the stopped order). Harmless for the chart (the second cosign is refused because the order is already stopped) but it leaves a second request in the cosigner's inbox; add a lock or an indexed stop column if it shows up (owner: schema)
	void checkNoPendingStop(Map<String, Object> basket, Patient patient) {
		List<String> stops = BasketJson.stoppedOrders(basket);
		if (stops.isEmpty()) {
			return;
		}
		for (PendingOrder other : dao.list(Party.PATIENT, patient, Collections.singletonList(PendingOrder.PENDING), 0, 0)) {
			List<String> theirs = BasketJson.stoppedOrders(BasketJson.parse(other.getBasketJson()));
			for (String prev : stops) {
				if (theirs.contains(prev)) {
					Order o = dao.find(Order.class, prev);
					throw BasketJson.failure(BasketJson.CODE_DUPLICATE_STOP, "A stop request for "
					        + (o == null ? "this order" : describeOrder(o)) + " is already waiting for cosign");
				}
			}
		}
	}

	/**
	 * TASK-0078: a DISCONTINUE line of the cosign payload gets what core needs to stop the previous order, copied from
	 * that order (never from the client): concept, drug (drug orders), care setting, order type (test orders: the
	 * "Other" order's own type). Core then sets the previous order's date stopped when it saves the encounter.
	 */
	void fillStopLines(Map<String, Object> payload) {
		for (Map<String, Object> o : BasketJson.orders(payload)) {
			if (!BasketJson.DISCONTINUE.equals(BasketJson.text(o.get("action")))) {
				continue;
			}
			Order prev = dao.find(Order.class, BasketJson.text(o.get("previousOrder")));
			if (prev == null) {
				throw BasketJson.failure(BasketJson.CODE_INVALID, "the order to stop was not found");
			}
			if (prev.getConcept() != null) {
				o.put("concept", prev.getConcept().getUuid());
			}
			if (prev instanceof DrugOrder && ((DrugOrder) prev).getDrug() != null) {
				o.put("drug", ((DrugOrder) prev).getDrug().getUuid());
			}
			if (prev.getCareSetting() != null) {
				o.put("careSetting", prev.getCareSetting().getUuid());
			}
			if (prev instanceof TestOrder && prev.getOrderType() != null) {
				o.put("orderType", prev.getOrderType().getUuid());
			}
		}
	}

	static boolean sameOrderable(Map<String, Object> o, Order prev) {
		String drugUuid = BasketJson.text(o.get("drug"));
		if (prev instanceof DrugOrder && drugUuid != null) {
			Drug d = ((DrugOrder) prev).getDrug();
			return d != null && drugUuid.equals(d.getUuid());
		}
		String conceptUuid = BasketJson.text(o.get("concept"));
		if (conceptUuid == null && prev instanceof DrugOrder && ((DrugOrder) prev).getDrug() != null) {
			return false; // the previous order names a drug, the line names neither
		}
		return conceptUuid != null && prev.getConcept() != null && conceptUuid.equals(prev.getConcept().getUuid());
	}

	// ── reads ──────────────────────────────────────────────────────────────────────────────────────────────────

	// SEC[P3|PHI-ACCESS|SEC-1460]: any holder of Get Orders + (Submit or Cosign) can read any patient's pending orders (GET /{uuid}, ?patient=), including the basket JSON (drugs, doses, free-text instructions, note, return reason); not scoped to the submitter / named cosigner / care team or location. Re-rated P2 -> P3 by security 2026-12-19 (SEC-REVIEW-2026-12-19b): live v8, the readers are nurse / doctor / mid-level / admin only (pharmacist, lab tech, clerk, therapist = 403), who already read every patient's real orders and chart through core; there is no cross-patient listing (the inbox / sent lists are the caller's own, ?patient= needs the uuid). Pending orders must follow the chart scoping when B3 lands (TASK-0069) (owner: schema + security)
	@Override
	public PendingOrder getByUuid(String uuid) {
		requireRead();
		return trim(uuid) == null ? null : dao.getByUuid(uuid.trim());
	}

	@Override
	public List<PendingOrderEvent> getEvents(PendingOrder pendingOrder) {
		requireRead();
		return pendingOrder == null ? Collections.<PendingOrderEvent> emptyList() : dao.getEvents(pendingOrder);
	}

	@Override
	public List<PendingOrder> getForMeAsCosigner(List<String> statuses, int startIndex, int limit) {
		requireRead();
		List<Provider> mineList = providersOf(currentUserOrFail());
		if (mineList.isEmpty()) {
			return Collections.emptyList();
		}
		return dao.list(Party.COSIGNER, mineList, normaliseStatuses(statuses), startIndex, pageSize(limit));
	}

	@Override
	public long countForMeAsCosigner(List<String> statuses) {
		requireRead();
		List<Provider> mineList = providersOf(currentUserOrFail());
		return mineList.isEmpty() ? 0L : dao.count(Party.COSIGNER, mineList, normaliseStatuses(statuses));
	}

	@Override
	public List<PendingOrder> getForMeAsSubmitter(List<String> statuses, int startIndex, int limit) {
		requireRead();
		return dao.list(Party.SUBMITTER, currentUserOrFail(), normaliseStatuses(statuses), startIndex, pageSize(limit));
	}

	@Override
	public long countForMeAsSubmitter(List<String> statuses) {
		requireRead();
		return dao.count(Party.SUBMITTER, currentUserOrFail(), normaliseStatuses(statuses));
	}

	@Override
	public List<PendingOrder> getForPatient(Patient patient, List<String> statuses, int startIndex, int limit) {
		requireRead();
		return patient == null ? Collections.<PendingOrder> emptyList()
		        : dao.list(Party.PATIENT, patient, normaliseStatuses(statuses), startIndex, pageSize(limit));
	}

	@Override
	public long countForPatient(Patient patient, List<String> statuses) {
		requireRead();
		return patient == null ? 0L : dao.count(Party.PATIENT, patient, normaliseStatuses(statuses));
	}

	static String num(Object o) {
		if (o == null) {
			return null;
		}
		try {
			return new BigDecimal(o.toString().trim()).stripTrailingZeros().toPlainString();
		}
		catch (NumberFormatException e) {
			return o.toString().trim();
		}
	}

	String conceptNameByUuid(Object uuid) {
		String u = BasketJson.text(uuid);
		return u == null ? null : conceptName(dao.find(Concept.class, u));
	}

	/**
	 * Readable lines, names from the dictionary (never from the client). SEC-1473: every allow-listed clinical field is
	 * shown, so the cosigner sees exactly what they sign: drug name (else concept), dose + units, route, frequency,
	 * duration + units, "as needed" (+ condition), quantity + units, refills, STAT, instructions, the allergy override
	 * reason (commentToFulfiller); tests: "Order type: <name>" (the "Other" order, SEC-1485, also in {@code orderType}), STAT / Routine, instructions. SEC-1474: a REVISE line ends with
	 * "replaces <the previous order, described from the database>" and carries it in {@code replaces} too.
	 */
	@Override
	public List<Map<String, Object>> describeBasket(Map<String, Object> basket) {
		requireRead();
		List<Map<String, Object>> out = new ArrayList<Map<String, Object>>();
		if (basket == null) {
			return out;
		}
		for (Map<String, Object> o : BasketJson.orders(basket)) {
			String type = BasketJson.text(o.get("type"));
			Map<String, Object> line = new LinkedHashMap<String, Object>();
			line.put("type", type);
			line.put("action", BasketJson.text(o.get("action")));
			if (BasketJson.DISCONTINUE.equals(BasketJson.text(o.get("action")))) {
				out.add(describeStop(o, line));
				continue;
			}
			List<String> parts = new ArrayList<String>();
			String name;
			if ("drugorder".equals(type)) {
				Drug d = dao.find(Drug.class, BasketJson.text(o.get("drug")));
				name = d != null ? d.getName() : conceptNameByUuid(o.get("concept"));
				addAmount(parts, num(o.get("dose")), conceptNameByUuid(o.get("doseUnits")));
				addIfPresent(parts, conceptNameByUuid(o.get("route")));
				String f = BasketJson.text(o.get("frequency"));
				OrderFrequency freq = f == null ? null : dao.find(OrderFrequency.class, f);
				addIfPresent(parts, freq == null ? null : conceptName(freq.getConcept()));
				addAmount(parts, num(o.get("duration")), conceptNameByUuid(o.get("durationUnits")));
				// 1.5.1: validate() accepts JSON booleans only; the string form is kept for rows stored before it
				if (Boolean.TRUE.equals(o.get("asNeeded")) || "true".equalsIgnoreCase(String.valueOf(o.get("asNeeded")))) {
					String cond = BasketJson.text(o.get("asNeededCondition"));
					parts.add(cond == null ? "as needed" : "as needed for " + cond);
				}
				String qty = num(o.get("quantity"));
				if (qty != null) {
					String units = conceptNameByUuid(o.get("quantityUnits"));
					parts.add("Qty " + (units == null ? qty : qty + " " + units));
				}
				String refills = num(o.get("numRefills"));
				if (refills != null && !"0".equals(refills)) {
					parts.add(refills + ("1".equals(refills) ? " refill" : " refills"));
				}
				if ("STAT".equalsIgnoreCase(BasketJson.text(o.get("urgency")))) {
					parts.add("STAT");
				}
			} else {
				name = conceptNameByUuid(o.get("concept"));
				// SEC-1485: the phone's "Other" order names its order type (the fulfiller queue): show it, from the db
				String ot = BasketJson.text(o.get("orderType"));
				if (ot != null) {
					OrderType t = dao.find(OrderType.class, ot);
					String otName = t == null ? "not found" : t.getName() != null ? t.getName() : t.getUuid();
					line.put("orderType", otName);
					parts.add("Order type: " + otName);
				}
				parts.add("STAT".equalsIgnoreCase(BasketJson.text(o.get("urgency"))) ? "STAT" : "Routine");
			}
			addIfPresent(parts, BasketJson.text(o.get("instructions")));
			String override = BasketJson.text(o.get("commentToFulfiller"));
			if (override != null) {
				parts.add("Allergy override: " + override);
			}
			String prevUuid = BasketJson.text(o.get("previousOrder"));
			if (prevUuid != null) {
				Order prev = dao.find(Order.class, prevUuid);
				String replaces = prev == null ? "an order that was not found" : describeOrder(prev);
				line.put("replaces", replaces);
				parts.add("replaces " + replaces);
			}
			line.put("name", name);
			line.put("detail", join(parts));
			out.add(line);
		}
		return out;
	}

	/**
	 * TASK-0078: a stop line, from the database: name = the order to stop (drug, else concept), detail = "Reason: ... ·
	 * stops <the order>", plus {@code previousOrder}, {@code reason} and {@code stops} for the phone ("Stop {name}").
	 */
	Map<String, Object> describeStop(Map<String, Object> o, Map<String, Object> line) {
		String prevUuid = BasketJson.text(o.get("previousOrder"));
		Order prev = prevUuid == null ? null : dao.find(Order.class, prevUuid);
		String name = null;
		if (prev instanceof DrugOrder && ((DrugOrder) prev).getDrug() != null) {
			name = ((DrugOrder) prev).getDrug().getName();
		} else if (prev != null) {
			name = conceptName(prev.getConcept());
		}
		String reason = BasketJson.text(o.get("orderReasonNonCoded"));
		String stops = prev == null ? "an order that was not found" : describeOrder(prev);
		List<String> parts = new ArrayList<String>();
		if (reason != null) {
			parts.add("Reason: " + reason);
		}
		parts.add("stops " + stops);
		line.put("name", name);
		line.put("detail", join(parts));
		line.put("previousOrder", prevUuid);
		line.put("reason", reason);
		line.put("stops", stops);
		return line;
	}

	/** The previous order as one line: "Paracetamol 500 mg tablet (1 Tablet · Oral · Twice daily · 5 Days)". */
	String describeOrder(Order prev) {
		String name;
		List<String> parts = new ArrayList<String>();
		if (prev instanceof DrugOrder) {
			DrugOrder d = (DrugOrder) prev;
			name = d.getDrug() != null ? d.getDrug().getName() : conceptName(d.getConcept());
			addAmount(parts, num(d.getDose()), conceptName(d.getDoseUnits()));
			addIfPresent(parts, conceptName(d.getRoute()));
			addIfPresent(parts, d.getFrequency() == null ? null : conceptName(d.getFrequency().getConcept()));
			addAmount(parts, num(d.getDuration()), conceptName(d.getDurationUnits()));
			if (Boolean.TRUE.equals(d.getAsNeeded())) {
				parts.add("as needed");
			}
		} else {
			name = conceptName(prev.getConcept());
		}
		String n = name == null ? "order" : name;
		if (prev.getOrderNumber() != null) {
			n = n + " " + prev.getOrderNumber();
		}
		return parts.isEmpty() ? n : n + " (" + join(parts) + ")";
	}

	private static void addAmount(List<String> parts, String amount, String units) {
		if (amount != null) {
			parts.add(units == null ? amount : amount + " " + units);
		}
	}

	private static void addIfPresent(List<String> parts, String s) {
		if (s != null && !s.trim().isEmpty()) {
			parts.add(s.trim());
		}
	}

	private static String join(List<String> parts) {
		StringBuilder sb = new StringBuilder();
		for (String p : parts) {
			if (sb.length() > 0) {
				sb.append(" · ");
			}
			sb.append(p);
		}
		return sb.toString();
	}

	/** Role names whose closure (the role and its inherited roles) grants the privilege; null = everyone has it. */
	Collection<String> rolesGranting(String privilege) {
		return rolesGranting(dao.getAllRoles(), this::roleHasPrivilege, privilege);
	}

	/** Shared with the supervisor search (TASK-0071). */
	static Collection<String> rolesGranting(Collection<Role> roles, BiPredicate<Role, String> roleHas, String privilege) {
		Set<String> out = new TreeSet<String>();
		for (Role r : roles) {
			boolean grants = roleHas.test(r, privilege);
			if (!grants && r.getAllParentRoles() != null) {
				for (Role parent : r.getAllParentRoles()) {
					if (roleHas.test(parent, privilege)) {
						grants = true;
						break;
					}
				}
			}
			if (grants) {
				if (RoleConstants.AUTHENTICATED.equals(r.getRole())) {
					return null;
				}
				out.add(r.getRole());
			}
		}
		return out;
	}

	/** Lower-cased, LIKE wildcards and escapes removed; 400 if shorter than {@link #MIN_QUERY} letters. */
	static String normaliseQuery(String query) {
		String q = query == null ? "" : query.replace("%", "").replace("_", "").replace("\\", "").trim().toLowerCase();
		if (q.length() < MIN_QUERY) {
			throw new ValidationException("type at least " + MIN_QUERY + " letters of the name");
		}
		return q.length() > 50 ? q.substring(0, 50) : q;
	}

	@Override
	public List<Provider> searchCosigners(String query, int limit) {
		requireLookup();
		String q = normaliseQuery(query);
		User me = currentUserOrFail();
		int max = limit <= 0 ? MAX_COSIGNERS : Math.min(limit, MAX_COSIGNERS);
		Collection<String> cos = rolesGranting(PRIV_COSIGN);
		Collection<String> add = rolesGranting(PRIV_ADD_ORDERS);
		if ((cos != null && cos.isEmpty()) || (add != null && add.isEmpty())) {
			return Collections.emptyList();
		}
		Map<String, Provider> out = new LinkedHashMap<String, Provider>();
		for (boolean byFamily : new boolean[] { true, false }) {
			for (Provider p : dao.searchCosignerCandidates(q, byFamily, cos, add, max * 3 + 10)) {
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
	public DefaultCosigner getDefaultCosigner(String visitUuid) {
		requireLookup();
		User me = currentUserOrFail();
		String v = trim(visitUuid);
		if (v != null) {
			Visit visit = dao.find(Visit.class, v);
			if (visit != null) {
				for (Provider p : dao.getVisitProviders(visit)) {
					if (!mine(p, me) && eligible(p)) {
						return new DefaultCosigner(p, "visit");
					}
				}
			}
		}
		String last = trim(userProperty(me, LAST_COSIGNER_PROPERTY));
		Provider p = last == null ? null : dao.find(Provider.class, last);
		if (p != null && !mine(p, me) && eligible(p)) {
			return new DefaultCosigner(p, "lastUsed");
		}
		return null;
	}

	@Override
	public boolean isEligibleCosigner(Provider provider) {
		requireLookup();
		return eligible(provider);
	}

	@Override
	public String roleLabel(Provider provider) {
		requireLookup();
		if (provider == null || provider.getPerson() == null) {
			return null;
		}
		return roleLabel(dao.getUsersOf(provider.getPerson()));
	}

	/** "Doctor" if any user of the person is one, else the first other organizational role (sorted), else null. */
	static String roleLabel(Collection<User> users) {
		Set<String> labels = new TreeSet<String>();
		for (User u : users) {
			if (u.getRoles() == null) {
				continue;
			}
			for (Role r : u.getRoles()) {
				String n = r.getRole();
				if (n != null && n.startsWith(ORGANIZATIONAL)) {
					labels.add(n.substring(ORGANIZATIONAL.length()).trim());
				}
			}
		}
		if (labels.contains("Doctor")) {
			return "Doctor";
		}
		return labels.isEmpty() ? null : labels.iterator().next();
	}

	// ── writes ─────────────────────────────────────────────────────────────────────────────────────────────────

	// SEC[P2|PHI-AT-REST|SEC-1462]: basket_json / cosigned_basket_json / changes_json hold the full clinical basket (drugs, doses, free-text instructions) plus free-text note and return reason in plain columns, outside the order tables' own controls; no field-level encryption, no retention rule (pending rows stay forever), and the JSON is echoed in REST responses and error messages are built from it. Add retention (TASK-0003) and review redaction before production (owner: schema + security)
	@Override
	public PendingOrder submit(String clientUuid, String patientUuid, String cosignerUuid, Map<String, Object> basket,
	        String note, String previousUuid) {
		requireAll(PRIV_SUBMIT);
		User me = currentUserOrFail();
		if (basket == null) {
			throw new ValidationException("basket is required");
		}
		String n = limitText(note, "note");
		String pUuid = trim(patientUuid) != null ? trim(patientUuid) : BasketJson.patientOf(basket);
		if (pUuid == null) {
			throw new ValidationException("patient is required");
		}
		String uuid = trim(clientUuid);
		if (uuid != null) {
			PendingOrder byUuid = dao.getByUuid(uuid);
			if (byUuid != null) {
				if (sameUser(byUuid.getSubmittedBy(), me) && byUuid.getPatient() != null
				        && pUuid.equals(byUuid.getPatient().getUuid())) {
					return byUuid; // ADR 0014: a retry of the same tap returns the same row, nothing written
				}
				throw new ValidationException("uuid " + uuid + " is already used by another record");
			}
		}
		Patient patient = dao.find(Patient.class, pUuid);
		if (patient == null || Boolean.TRUE.equals(patient.getVoided())) {
			throw new ValidationException("unknown patient " + pUuid);
		}
		String vUuid = BasketJson.visitOf(basket);
		Visit visit = null;
		if (vUuid != null) {
			visit = dao.find(Visit.class, vUuid);
			if (visit == null || Boolean.TRUE.equals(visit.getVoided())) {
				throw new ValidationException("unknown visit " + vUuid);
			}
			if (visit.getPatient() == null || !samePerson(visit.getPatient(), patient)) {
				throw new ValidationException("the visit is not this patient's");
			}
		}
		Map<String, Object> b = BasketJson.validate(basket, pUuid, vUuid);
		checkOrdersAgainstDb(b, patient);
		checkNoPendingStop(b, patient);
		String lUuid = BasketJson.locationOf(b);
		Location location = lUuid == null ? null : dao.find(Location.class, lUuid);
		if (lUuid != null && location == null) {
			throw new ValidationException("unknown location " + lUuid);
		}
		List<Provider> mineList = providersOf(me);
		if (mineList.isEmpty()) {
			mineList = allProvidersOf(me); // TASK-0085: deactivated = 400 submitterNotPrivileged below, not 403
		}
		if (mineList.isEmpty()) {
			throw new APIAuthenticationException("a provider record is required to send orders for cosign");
		}
		// TASK-0085: a blocked submitter (deactivated / not credentialed by an admin) cannot send orders; a basket of
		// stop requests only is still accepted (stopping never adds risk). Licence / DEA expiry never blocks.
		Provider submitter = CredentialingServiceImpl.orderingProvider(mineList);
		if (!CredentialChecks.canOrder(submitter) && !onlyStops(b)) {
			String state = CredentialChecks.orderingState(submitter);
			throw OrderingPrivilegeGuard.refuse(OrderingPrivilegeGuard.CODE_SUBMITTER, submitter,
			    "You can't send orders for cosign: " + OrderingPrivilegeGuard.because(state).replace("this provider record",
			        "your provider record").replace("marked them", "marked you")
			            + ". Request stop still works. Nothing was sent.");
		}
		String cUuid = trim(cosignerUuid);
		if (cUuid == null) {
			throw new ValidationException("cosigner is required");
		}
		Provider cosigner = dao.find(Provider.class, cUuid);
		if (cosigner == null) {
			throw new ValidationException("unknown cosigner " + cUuid);
		}
		if (mine(cosigner, me)) {
			throw new ValidationException("you cannot be the cosigner of your own order");
		}
		if (!CredentialChecks.canOrder(cosigner)) {
			throw OrderingPrivilegeGuard.refuse(OrderingPrivilegeGuard.CODE_COSIGNER, cosigner,
			    OrderingPrivilegeGuard.name(cosigner) + " can't cosign orders now: "
			            + OrderingPrivilegeGuard.because(CredentialChecks.orderingState(cosigner))
			            + ". Choose another cosigner. Nothing was sent.");
		}
		if (!eligible(cosigner)) {
			throw new ValidationException("the chosen cosigner cannot cosign orders (needs " + PRIV_COSIGN + " and "
			        + PRIV_ADD_ORDERS + ")");
		}
		PendingOrder previous = null;
		String prevUuid = trim(previousUuid);
		if (prevUuid != null) {
			previous = dao.getByUuid(prevUuid);
			if (previous == null) {
				throw new ValidationException("unknown previousPendingOrder " + prevUuid);
			}
			if (!sameUser(previous.getSubmittedBy(), me)) {
				throw new APIAuthenticationException("only the submitter can resend a returned order");
			}
			previous = dao.lock(previous); // BUG-0419: resend and withdraw of the same request, one after the other
			if (!PendingOrder.RETURNED.equals(previous.getStatus())) {
				throw new ValidationException("only a returned order can be resent");
			}
			if (!samePerson(previous.getPatient(), patient)) {
				throw new ValidationException("previousPendingOrder is another patient's");
			}
		}
		PendingOrder p = new PendingOrder();
		if (uuid != null) {
			p.setUuid(uuid);
		}
		p.setPatient(patient);
		p.setVisit(visit);
		p.setLocation(location);
		p.setSubmittedBy(me);
		p.setSubmitterProvider(submitter);
		p.setCosigner(cosigner);
		p.setStatus(PendingOrder.PENDING);
		p.setBasketJson(BasketJson.toJson(b));
		p.setNote(n);
		p.setDateSubmitted(now());
		p.setPreviousPendingOrder(previous);
		dao.save(p);
		event(p, PendingOrderEvent.SUBMITTED, me, p.getSubmitterProvider(), n);
		rememberCosigner(me, cosigner.getUuid());
		return p;
	}

	// SEC[P2|AUDIT|SEC-1463]: submit / edit / cosign / return / withdraw are recorded in agenticmrs_pending_order_event, but reads of pending orders (inbox, patient list, GET /{uuid}) are not access-logged, the event table has no tamper protection (plain rows, no hash chain), and an admin override is not flagged as such in the event; add with W-20 (audit log) before production
	@Override
	public CosignResult cosign(PendingOrder pendingOrder, Map<String, Object> editedBasket, EncounterBuilder builder) {
		requireAll(PRIV_COSIGN, PRIV_ADD_ORDERS);
		if (pendingOrder == null) {
			throw new ValidationException("pending order is required");
		}
		User me = currentUserOrFail();
		PendingOrder p = dao.lock(pendingOrder);
		Provider acting = actingProvider(p, me);
		if (PendingOrder.COSIGNED.equals(p.getStatus())) {
			Encounter e = p.getCosignedEncounter();
			List<Order> orders = e == null || e.getOrders() == null ? Collections.<Order> emptyList()
			        : new ArrayList<Order>(e.getOrders());
			return new CosignResult(p, e, orders, true);
		}
		if (!PendingOrder.PENDING.equals(p.getStatus())) {
			throw new ValidationException("this order was " + p.getStatus().toLowerCase() + " and cannot be cosigned");
		}
		// TASK-0071: a mid-level cosigner signs under their supervising doctor (user property, eligible), recorded as a
		// third encounter provider; 400 "Choose your supervising doctor first" before anything is built. The encounter
		// save advice (SupervisorGuard) checks the same rule again on the saved encounter.
		Map<String, Object> submitted = BasketJson.parse(p.getBasketJson());
		// TASK-0085: a blocked cosigner (deactivated / not credentialed by an admin) cannot cosign new orders; the
		// pending order stays pending and Return still works. A stop-only request may still be cosigned.
		if (!CredentialChecks.canOrder(acting) && !onlyStops(submitted)) {
			throw OrderingPrivilegeGuard.refuse(OrderingPrivilegeGuard.CODE_COSIGNER, acting,
			    OrderingPrivilegeGuard.name(acting) + " can't cosign orders now: "
			            + OrderingPrivilegeGuard.because(CredentialChecks.orderingState(acting))
			            + ". The order is still waiting for cosign; you can return it.");
		}
		SupervisorService sup = supervisors();
		Provider supervisor = sup.requireSupervisorFor(me);
		if (supervisor != null && !CredentialChecks.canOrder(supervisor) && !onlyStops(submitted)) {
			throw OrderingPrivilegeGuard.refuse(OrderingPrivilegeGuard.CODE_SUPERVISOR, supervisor,
			    "Your supervising doctor " + OrderingPrivilegeGuard.name(supervisor) + " can't sign orders now: "
			            + OrderingPrivilegeGuard.because(CredentialChecks.orderingState(supervisor))
			            + ". Choose another supervising doctor; the order is still waiting for cosign.");
		}
		String patientUuid = p.getPatient().getUuid();
		String visitUuid = p.getVisit() == null ? null : p.getVisit().getUuid();
		Map<String, Object> basket = submitted;
		Map<String, Object> diff = null;
		if (editedBasket != null) {
			Map<String, Object> edited = BasketJson.validate(editedBasket, patientUuid, visitUuid);
			Map<String, Object> d = BasketJson.diff(submitted, edited);
			if (!BasketJson.isEmptyDiff(d) && (BasketJson.hasStop(submitted) || BasketJson.hasStop(edited))) {
				// TASK-0078 (DEFERRED 2026-12-24): stop lines are cosigned as sent or returned, never edited
				throw BasketJson.failure(BasketJson.CODE_INVALID,
				    "a stop request cannot be edited; cosign it as sent or return it with a reason");
			}
			if (!BasketJson.isEmptyDiff(d)) {
				basket = edited;
				diff = d;
			}
		}
		// SEC-1473 / SEC-1474: the basket actually ordered is checked again now (rows stored before 1.5.0 were not
		// allow-listed; a previous order may have been stopped since submit). 400 = the cosigner can Return it.
		// SEC-1483: an object reference stored before 1.5.1 is refused here, before the REST conversion sees it.
		// The normalised copy (urgency upper-cased, SEC-1485) is what gets built.
		basket = BasketJson.validate(basket, patientUuid, visitUuid);
		checkOrdersAgainstDb(basket, p.getPatient());
		Map<String, Object> payload = BasketJson.forCosign(basket, patientUuid, visitUuid, acting.getUuid(),
		    p.getSubmitterProvider().getUuid(), submitterRoleUuid(), EncounterRole.UNKNOWN_ENCOUNTER_ROLE_UUID);
		fillStopLines(payload);
		if (supervisor != null) {
			BasketJson.addEncounterProvider(payload, supervisor.getUuid(), sup.getSupervisorEncounterRole().getUuid());
		}
		if (builder == null) {
			throw new ValidationException("no encounter builder");
		}
		Encounter enc = builder.build(payload);
		if (enc == null || enc.getOrders() == null || enc.getOrders().isEmpty()) {
			throw new ValidationException("the basket produced no orders");
		}
		if (enc.getEncounterDatetime() == null) {
			enc.setEncounterDatetime(now());
		}
		for (Order o : enc.getOrders()) {
			// defence in depth: the builder must have taken orderer and patient from the rewritten payload
			if (!sameProvider(o.getOrderer(), acting) || !samePerson(o.getPatient(), p.getPatient())) {
				throw new ValidationException("order orderer / patient do not match the cosign");
			}
		}
		linkToEncounter(enc);
		Encounter saved = saveEncounter(enc);
		List<Order> orders = new ArrayList<Order>(saved.getOrders());
		List<String> uuids = new ArrayList<String>();
		for (Order o : orders) {
			uuids.add(o.getUuid());
		}
		p.setStatus(PendingOrder.COSIGNED);
		p.setDateDecided(now());
		p.setDecidedBy(me);
		p.setDecidedProvider(acting);
		p.setCosignedEncounter(saved);
		p.setCreatedOrders(BasketJson.toJson(uuids));
		if (diff != null) {
			p.setCosignedBasketJson(BasketJson.toJson(basket));
			p.setChangesJson(BasketJson.toJson(diff));
			event(p, PendingOrderEvent.EDITED, me, acting, p.getChangesJson());
		}
		dao.save(p);
		event(p, PendingOrderEvent.COSIGNED, me, acting, saved.getUuid());
		return new CosignResult(p, saved, orders, false);
	}

	/**
	 * The pre-save steps POST /encounter runs and core {@code EncounterService.saveEncounter} does not (TASK-0070
	 * defect 2): the REST conversion adds encounter providers to the set without a back-link, and
	 * {@code EncounterResource1_9.save()} (webservices.rest 3.6.0) then sets {@code ep.setEncounter(e)} on every one
	 * before saving; without it {@code encounter_provider.encounter_id} is null and every cosign is a 500. Orders and
	 * obs are linked by {@code Encounter.addOrder / addObs} during conversion; they are re-linked here only if a
	 * builder left them unlinked (defence in depth). No other pre-save step exists on that path (bytecode checked:
	 * {@code DelegatingCrudResource.create} = convert + save; {@code EncounterResource1_8.save} = core save).
	 */
	static void linkToEncounter(Encounter e) {
		if (e.getEncounterProviders() != null) {
			for (EncounterProvider ep : e.getEncounterProviders()) {
				ep.setEncounter(e);
			}
		}
		if (e.getOrders() != null) {
			for (Order o : e.getOrders()) {
				if (o.getEncounter() == null) {
					o.setEncounter(e);
				}
			}
		}
		for (Obs o : e.getAllObs(true)) {
			if (o.getEncounter() == null) {
				o.setEncounter(e);
			}
		}
	}

	@Override
	public PendingOrder returnToSubmitter(PendingOrder pendingOrder, String reason) {
		requireAll(PRIV_COSIGN, PRIV_ADD_ORDERS);
		if (pendingOrder == null) {
			throw new ValidationException("pending order is required");
		}
		User me = currentUserOrFail();
		PendingOrder p = dao.lock(pendingOrder);
		Provider acting = actingProvider(p, me);
		String r = limitText(reason, "reason");
		if (r == null) {
			throw new ValidationException("a reason is required to return an order");
		}
		if (PendingOrder.RETURNED.equals(p.getStatus())) {
			return p;
		}
		if (!PendingOrder.PENDING.equals(p.getStatus())) {
			throw new ValidationException("this order was " + p.getStatus().toLowerCase() + " and cannot be returned");
		}
		p.setStatus(PendingOrder.RETURNED);
		p.setReturnReason(r);
		p.setDateDecided(now());
		p.setDecidedBy(me);
		p.setDecidedProvider(acting);
		dao.save(p);
		event(p, PendingOrderEvent.RETURNED, me, acting, r);
		return p;
	}

	@Override
	public PendingOrder withdraw(PendingOrder pendingOrder, String reason) {
		requireAll(PRIV_SUBMIT);
		if (pendingOrder == null) {
			throw new ValidationException("pending order is required");
		}
		User me = currentUserOrFail();
		PendingOrder p = dao.lock(pendingOrder);
		if (!sameUser(p.getSubmittedBy(), me)) {
			throw new APIAuthenticationException("only the submitter can withdraw this order");
		}
		String r = limitText(reason, "reason");
		if (PendingOrder.WITHDRAWN.equals(p.getStatus())) {
			return p;
		}
		if (PendingOrder.RETURNED.equals(p.getStatus())) {
			// BUG-0419: "seen, I drop it". The return (who, when, why) stays in the events; return_reason stays on the row
			if (dao.hasResend(p)) {
				throw new ValidationException("this order was already sent again and cannot be withdrawn; open the new request");
			}
		} else if (!PendingOrder.PENDING.equals(p.getStatus())) {
			throw new ValidationException("this order was " + p.getStatus().toLowerCase() + " and cannot be withdrawn");
		}
		p.setStatus(PendingOrder.WITHDRAWN);
		p.setDateDecided(now());
		p.setDecidedBy(me);
		p.setDecidedProvider(p.getSubmitterProvider());
		dao.save(p);
		event(p, PendingOrderEvent.WITHDRAWN, me, p.getSubmitterProvider(), r);
		return p;
	}
}

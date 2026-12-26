/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import org.openmrs.Allergies;
import org.openmrs.Allergy;
import org.openmrs.Concept;
import org.openmrs.ConceptName;
import org.openmrs.Drug;
import org.openmrs.DrugIngredient;
import org.openmrs.DrugOrder;
import org.openmrs.Encounter;
import org.openmrs.EncounterProvider;
import org.openmrs.FreeTextDosingInstructions;
import org.openmrs.Location;
import org.openmrs.Obs;
import org.openmrs.Order;
import org.openmrs.Patient;
import org.openmrs.PatientIdentifier;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.Daemon;
import org.openmrs.api.impl.BaseOpenmrsService;
import org.openmrs.module.agenticmrsepisodes.api.MarService;
import org.openmrs.module.agenticmrsepisodes.api.db.MarDao;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConcepts;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConfig;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarDue;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarLabelCheck;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarLabelToken;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarSchedule;
import org.openmrs.module.agenticmrsepisodes.api.mar.Words;

/**
 * The MAR rules (see {@link MarService}; proposal docs/design/proposals/mar.md §5; owner decisions in
 * harness/board/TASK-0074.md). Hard stop = 400, nothing saved. Soft stop = 400 until the matching reason is in the
 * record; the reason and a machine code in "Warnings" are then saved with the dose.
 */
public class MarServiceImpl extends BaseOpenmrsService implements MarService {

	/** Words in an allergen text that never identify a drug. */
	static final Set<String> ALLERGY_STOP = new HashSet<String>(java.util.Arrays.asList("allergy", "allergic", "drug",
	    "drugs", "medicine", "medicines", "medication", "reaction", "intolerance", "to", "and", "of", "the", "with",
	    "oral", "tablet", "tablets", "injection", "other"));

	private MarDao dao;

	public void setDao(MarDao dao) {
		this.dao = dao;
	}

	// ── seams (overridden in tests) ────────────────────────────────────────────────────────────────────────────

	protected User currentUser() {
		return Context.getAuthenticatedUser();
	}

	protected boolean isSystem(User user) {
		return Daemon.isDaemonThread() || Daemon.isDaemonUser(user);
	}

	protected boolean hasPrivilege(String privilege) {
		return Context.hasPrivilege(privilege);
	}

	protected boolean userHasPrivilege(User user, String privilege) {
		return user.hasPrivilege(privilege);
	}

	protected Date now() {
		return new Date();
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

	/** Fresh read of the patient's allergy list (the bedside check must not use a stale copy). */
	protected Allergies allergies(Patient patient) {
		try {
			Context.addProxyPrivilege("Get Allergies");
			return Context.getPatientService().getAllergies(patient);
		}
		finally {
			Context.removeProxyPrivilege("Get Allergies");
		}
	}

	protected Concept concept(String uuid) {
		return dao.find(Concept.class, uuid);
	}

	// ── config ─────────────────────────────────────────────────────────────────────────────────────────────────

	private String cachedJson;

	private MarConfig cached;

	@Override
	public synchronized MarConfig getConfig() {
		String json = globalProperty(MarConfig.GP);
		if (json == null || json.trim().isEmpty()) {
			return null;
		}
		if (json.equals(cachedJson)) {
			return cached;
		}
		MarConfig c;
		try {
			c = MarConfig.parse(json);
		}
		catch (IllegalArgumentException e) {
			c = null;
		}
		cachedJson = json;
		cached = c;
		return c;
	}

	MarConfig configOrFail() {
		MarConfig c = getConfig();
		if (c == null) {
			throw fail(CODE_NOT_CONFIGURED, "Recording medicine doses is not set up (global property " + MarConfig.GP
			        + " is missing or invalid; run make kb-sync). Nothing was saved.");
		}
		return c;
	}

	static ValidationException fail(String code, String message) {
		return SupervisorServiceImpl.failure(code, message);
	}

	public static boolean isMarType(Encounter e) {
		return e != null && e.getEncounterType() != null
		        && MarConcepts.ENCOUNTER_TYPE.equals(e.getEncounterType().getUuid());
	}

	// ── the parsed dose ────────────────────────────────────────────────────────────────────────────────────────

	static class Dose {

		Encounter encounter;

		Obs group;

		final Map<String, Obs> members = new LinkedHashMap<String, Obs>();

		DrugOrder order;

		/**
		 * BUG-0360: the active order of the chain when the dose fills a past slot of an earlier order ({@link #order} is
		 * then that earlier order, the one active at the dose time, and the dose is stored on it); else null.
		 */
		DrugOrder head;

		/**
		 * BUG-0364: the earlier order whose slot was still in its window at the renewal / change and is taken over by
		 * the active order ({@link #order} is then the active order: the dose is stored on it and checked against its
		 * dose); else null. DRAFT (ADR 0018 amendment 2026-12-23 d).
		 */
		DrugOrder openSlotFrom;

		/** The order the client named (obs.order), kept for the label token binding (SEC-1563). */
		String namedOrderUuid;

		Patient patient;

		Date actual;

		String outcome;

		Obs m(String uuid) {
			return members.get(uuid);
		}

		String text(String uuid) {
			Obs o = members.get(uuid);
			String t = o == null ? null : o.getValueText();
			return t == null || t.trim().isEmpty() ? null : t.trim();
		}

		String coded(String uuid) {
			Obs o = members.get(uuid);
			return o == null || o.getValueCoded() == null ? null : o.getValueCoded().getUuid();
		}
	}

	/** Every obs of the encounter, group members and voided ones included. */
	public static List<Obs> allObs(Encounter e) {
		List<Obs> out = new ArrayList<Obs>();
		java.util.ArrayDeque<Obs> todo = new java.util.ArrayDeque<Obs>();
		if (e.getAllObs(true) != null) {
			todo.addAll(e.getAllObs(true));
		}
		Set<Obs> seen = Collections.newSetFromMap(new java.util.IdentityHashMap<Obs, Boolean>());
		while (!todo.isEmpty()) {
			Obs o = todo.removeFirst();
			if (!seen.add(o)) {
				continue;
			}
			out.add(o);
			if (o.getGroupMembers(true) != null) {
				todo.addAll(o.getGroupMembers(true));
			}
		}
		return out;
	}

	Dose parse(Encounter e) {
		Dose d = new Dose();
		d.encounter = e;
		if (e.getOrders() != null) {
			for (Order o : e.getOrders()) {
				if (o != null && !Boolean.TRUE.equals(o.getVoided())) {
					throw fail(CODE_INVALID, "A dose record cannot contain orders. Nothing was saved.");
				}
			}
		}
		if (hasLive(e.getDiagnoses()) || hasLive(e.getConditions())) {
			throw fail(CODE_INVALID, "A dose record cannot contain diagnoses or conditions. Nothing was saved.");
		}
		for (Obs o : allObs(e)) {
			if (Boolean.TRUE.equals(o.getVoided())) {
				continue;
			}
			String cu = o.getConcept() == null ? null : o.getConcept().getUuid();
			if (o.getObsGroup() == null || !o.getObsGroup().getConcept().getUuid().equals(MarConcepts.GROUP)) {
				if (MarConcepts.GROUP.equals(cu) && o.getObsGroup() == null) {
					if (d.group != null) {
						throw fail(CODE_INVALID, "One dose per record: the record has two 'Medication administration' "
						        + "groups. Nothing was saved.");
					}
					d.group = o;
					continue;
				}
				throw fail(CODE_INVALID, "A dose record holds only the 'Medication administration' group (found another "
				        + "observation). Nothing was saved.");
			}
			if (!MarConcepts.MEMBERS.contains(cu)) {
				throw fail(CODE_INVALID, "Unknown field in the dose record (concept " + cu + "). Nothing was saved.");
			}
			if (d.members.containsKey(cu)) {
				throw fail(CODE_INVALID, "A field appears twice in the dose record (concept " + cu + "). Nothing was saved.");
			}
			d.members.put(cu, o);
		}
		if (d.group == null) {
			throw fail(CODE_INVALID, "The dose record has no 'Medication administration' group. Nothing was saved.");
		}
		String orderUuid = null;
		for (Obs o : withGroup(d)) {
			if (o.getOrder() != null) {
				if (orderUuid != null && !orderUuid.equals(o.getOrder().getUuid())) {
					throw fail(CODE_INVALID, "All fields of a dose must point at the same order. Nothing was saved.");
				}
				orderUuid = o.getOrder().getUuid();
			}
		}
		if (orderUuid == null) {
			throw fail(CODE_INVALID, "The dose record does not name its order (obs.order). Nothing was saved.");
		}
		d.order = dao.lockDrugOrder(orderUuid);
		d.namedOrderUuid = orderUuid;
		if (d.order == null) {
			throw fail(CODE_ORDER_NOT_ACTIVE, "Not recorded. Doses can only be recorded against a medicine (drug) order.");
		}
		d.outcome = d.coded(MarConcepts.OUTCOME);
		if (d.outcome == null || !(MarConcepts.GIVEN.equals(d.outcome) || MarConcepts.NOT_GIVEN.equals(d.outcome)
		        || MarConcepts.HELD.equals(d.outcome))) {
			throw fail(CODE_INVALID, "Choose Given, Not given or Held. Nothing was saved.");
		}
		return d;
	}

	static List<Obs> withGroup(Dose d) {
		List<Obs> all = new ArrayList<Obs>();
		all.add(d.group);
		all.addAll(d.members.values());
		return all;
	}

	// ── save ───────────────────────────────────────────────────────────────────────────────────────────────────

	@Override
	public void checkSave(Encounter e) {
		if (e == null || Boolean.TRUE.equals(e.getVoided()) || !isMarType(e)) {
			return;
		}
		User me = currentUser();
		if (me == null) {
			throw new APIAuthenticationException("not logged in");
		}
		if (isSystem(me)) {
			return;
		}
		if (e.getEncounterId() != null) {
			MarDao.SavedEncounter saved = saved(e, true);
			if (saved != null) {
				if (!MarConcepts.ENCOUNTER_TYPE.equals(saved.typeUuid)) {
					throw fail(CODE_NO_EDIT, "A record cannot be turned into a medicine dose record. Record the dose as "
					        + "a new record.");
				}
				checkExistingEdit(e, saved);
				return;
			}
		}
		if (!hasPrivilege(MarConcepts.PRIV_ADMINISTER)) {
			throw new APIAuthenticationException("Privilege required: " + MarConcepts.PRIV_ADMINISTER);
		}
		MarConfig c = configOrFail();
		// ADR 0014: a retry of a save that already went through carries the same client uuid
		if (e.getUuid() != null && dao.encounterUuidExists(e.getUuid())) {
			throw fail(CODE_ALREADY_SAVED, "This dose was already recorded (same record " + e.getUuid()
			        + "). Nothing new was saved; refresh the list.");
		}
		for (String u : MarConcepts.ALL) {
			if (concept(u) == null) {
				throw fail(CODE_NOT_CONFIGURED, "The medicine dose concepts are not loaded (Initializer "
				        + "agenticmrs-mar.csv). Nothing was saved.");
			}
		}
		Dose d = parse(e);
		d.patient = e.getPatient();
		for (String u : MarConcepts.SERVER_WRITTEN) {
			drop(d, u); // never trusted from the client: recomputed below
		}
		Date now = now();
		d.actual = e.getEncounterDatetime();
		// BUG-0360: a past, unrecorded slot of an earlier order of the chain (renewed / dose changed) is recorded on
		// that earlier order; the active order of the chain must still be active now
		d.head = earlierSlotHead(d, c, now);
		if (d.head == null) {
			checkOrderAndPatient(d, c, now);
		} else {
			checkEarlierSlot(d, c, now);
		}
		checkTime(d, c, now);
		Provider giver = checkProviders(d, me);
		Set<String> warnings = new LinkedHashSet<String>();
		if (now.getTime() - d.actual.getTime() > c.recordedLateMinutes * 60000L) {
			warnings.add("RECORDED_LATE");
		}
		MarSchedule.Plan plan = plan(c, d.order);
		// BUG-0352: the doses of the earlier orders of the same revision chain (Renew, Change dose) count as this
		// order's: duplicate slot, minimum interval, as-needed interval and 24 h count (locking read, as for the order)
		List<DrugOrder> lineage = lineage(d.head != null ? d.head : d.order, now);
		// SEC[P3|INPUT|SEC-1590]: only the newest order row is locked (lockDrugOrder): a dose saved on the old order in the same instant as the renewal commits (the old order is still active for that save) is not seen by a concurrent save on the new order, so two Givens can pass in a sub-second race. Lock every order of the chain (oldest first) or serialise on the patient before production (owner: schema + security)
		List<MarSchedule.Record> records = chainRecords(lineage, records(lineage, true));
		Facts f = facts(c, d.order);
		if (f.highAlert) {
			warnings.add("HIGH_ALERT");
		}
		if (d.head != null) {
			warnings.add(WARNING_RENEWED_SLOT); // audit: stored on the earlier order, not on the order the client named
		}
		if (d.openSlotFrom != null) {
			warnings.add(WARNING_OPEN_SLOT); // audit: a slot of the earlier order, taken over by the active order
		}
		String timing = null;
		if (MarConcepts.GIVEN.equals(d.outcome)) {
			checkDose(d, c, warnings);
			checkRoute(d, c, warnings);
			timing = checkGivenSchedule(d, c, plan, records, warnings);
			checkAllergy(d, c, f, warnings);
			checkPaediatric(d, c, f, warnings);
			checkSecondChecker(d, c, f, me, giver);
			sameDrugWarning(d, now, ids(lineage), warnings);
		} else {
			checkNotGiven(d, c, plan, records);
		}
		labelCheck(d, c, f, warnings);
		complete(d, c, timing, warnings);
	}

	void checkOrderAndPatient(Dose d, MarConfig c, Date now) {
		DrugOrder o = d.order;
		checkPatientAndVisit(d, o);
		if (Boolean.TRUE.equals(o.getVoided()) || o.getAction() == Order.Action.DISCONTINUE || !o.isActive(now)) {
			throw fail(CODE_ORDER_NOT_ACTIVE, "Not recorded. This order is no longer active"
			        + (o.getDateStopped() != null ? " (stopped at " + fmt(o.getDateStopped(), c.zone) + ")" : "")
			        + ". Check the current orders.");
		}
		if (!o.isActive(d.actual)) {
			throw fail(CODE_ORDER_NOT_ACTIVE, "Not recorded. The order was not active at the dose time "
			        + fmt(d.actual, c.zone) + " (it starts " + fmt(o.getEffectiveStartDate(), c.zone) + ").");
		}
	}

	void checkPatientAndVisit(Dose d, DrugOrder o) {
		if (d.patient == null || o.getPatient() == null || !samePatient(d.patient, o.getPatient())) {
			throw fail(CODE_ORDER_NOT_ACTIVE, "Not recorded. This order belongs to another patient.");
		}
		if (d.encounter.getVisit() == null) {
			throw fail(CODE_INVALID, "Start a visit to record medicines. Nothing was saved.");
		}
		if (d.encounter.getVisit().getPatient() != null && !samePatient(d.patient, d.encounter.getVisit().getPatient())) {
			throw fail(CODE_INVALID, "The visit belongs to another patient. Nothing was saved.");
		}
		if (d.actual == null) {
			throw fail(CODE_INVALID, "The dose time (encounterDatetime) is required. Nothing was saved.");
		}
	}

	static boolean samePatient(Person a, Person b) {
		if (a == b) {
			return true;
		}
		if (a.getPersonId() != null && b.getPersonId() != null) {
			return a.getPersonId().equals(b.getPersonId());
		}
		return a.getUuid() != null && a.getUuid().equals(b.getUuid());
	}

	/** R11: not in the future, not more than late_entry_max_hours back. */
	void checkTime(Dose d, MarConfig c, Date now) {
		if (d.actual.getTime() > now.getTime() + c.futureSkewMinutes * 60000L) {
			throw fail(CODE_TIME, "The dose time is in the future. Record a dose after giving it. Nothing was saved.");
		}
		if (d.actual.getTime() < now.getTime() - c.lateEntryMaxHours * 3600000L) {
			throw fail(CODE_TIME, "The dose time is more than " + c.lateEntryMaxHours + " hours ago. Ask the prescriber "
			        + "and record it in a note instead. Nothing was saved.");
		}
	}

	/** R12: Administered by = the signed-in provider (added when missing); Second checker = someone else. */
	Provider checkProviders(Dose d, User me) {
		Provider giver = null;
		List<Provider> mine = me.getPerson() == null ? Collections.<Provider> emptyList() : dao.getProvidersOf(me.getPerson());
		if (mine.isEmpty()) {
			throw fail(CODE_WHO, "Your account has no provider record, so it cannot record doses. Ask your clinic admin. "
			        + "Nothing was saved.");
		}
		int checkers = 0;
		for (EncounterProvider ep : providers(d.encounter)) {
			String role = ep.getEncounterRole() == null ? null : ep.getEncounterRole().getUuid();
			if (MarConcepts.ROLE_ADMINISTERED_BY.equals(role)) {
				if (giver != null || ep.getProvider() == null || me.getPerson() == null
				        || !samePatient(ep.getProvider().getPerson(), me.getPerson())) {
					throw fail(CODE_WHO, "'Administered by' must be you, the signed-in user (never someone else). "
					        + "Nothing was saved.");
				}
				giver = ep.getProvider();
			} else if (MarConcepts.ROLE_SECOND_CHECKER.equals(role)) {
				checkers++;
			} else {
				throw fail(CODE_WHO, "A dose record has only 'Administered by' and 'Second checker'. Nothing was saved.");
			}
		}
		if (checkers > 1) {
			throw fail(CODE_SECOND_CHECK, "Only one second checker per dose. Nothing was saved.");
		}
		if (giver == null) {
			giver = mine.get(0);
			EncounterProvider ep = new EncounterProvider();
			ep.setEncounter(d.encounter);
			ep.setProvider(giver);
			ep.setEncounterRole(dao.find(org.openmrs.EncounterRole.class, MarConcepts.ROLE_ADMINISTERED_BY));
			if (ep.getEncounterRole() == null) {
				throw fail(CODE_NOT_CONFIGURED, "The encounter role 'Administered by' is not loaded. Nothing was saved.");
			}
			d.encounter.getEncounterProviders().add(ep);
		}
		return giver;
	}

	static List<EncounterProvider> providers(Encounter e) {
		List<EncounterProvider> out = new ArrayList<EncounterProvider>();
		if (e.getEncounterProviders() != null) {
			for (EncounterProvider ep : e.getEncounterProviders()) {
				if (ep != null && !Boolean.TRUE.equals(ep.getVoided())) {
					out.add(ep);
				}
			}
		}
		return out;
	}

	/** R9: the ordered dose (unit locked to the order's unit). Free-text dosing: any dose above 0, flagged. */
	void checkDose(Dose d, MarConfig c, Set<String> warnings) {
		Obs dose = d.m(MarConcepts.DOSE_GIVEN);
		if (dose == null || dose.getValueNumeric() == null || dose.getValueNumeric() <= 0) {
			throw fail(CODE_DOSE, "Enter the dose given. Nothing was saved.");
		}
		Double ordered = d.order.getDose();
		boolean freeText = FreeTextDosingInstructions.class.equals(d.order.getDosingType()) || ordered == null;
		if (freeText) {
			warnings.add("FREE_TEXT_DOSE");
			return;
		}
		double g = dose.getValueNumeric();
		if (Math.abs(g - ordered) > 1e-9 * Math.max(1d, Math.abs(ordered))) {
			if (d.head != null) {
				// BUG-0361: a carried slot is checked against the earlier order's dose; say which dose that was
				Date sched = scheduled(d);
				throw fail(CODE_DOSE, "Not recorded. The dose given (" + num(g) + ") is not the dose of the earlier order"
				        + label(d.order) + " (" + doseText(d.order) + ")"
				        + (sched != null ? " for the " + fmt(sched, c.zone) + " dose" : "")
				        + ". This dose was due before the order was changed: record the earlier order's dose, or ask "
				        + "the prescriber.");
			}
			throw fail(CODE_DOSE, "Not recorded. The dose given (" + num(g) + ") is not the ordered dose ("
			        + num(ordered) + "). A different dose needs a new order from the prescriber.");
		}
	}

	/** R10: route defaults to the order's; a change needs a reason; IV and non-IV never swap. */
	void checkRoute(Dose d, MarConfig c, Set<String> warnings) {
		Obs r = d.m(MarConcepts.ROUTE_GIVEN);
		Concept ordered = d.order.getRoute();
		if (r == null || r.getValueCoded() == null) {
			if (ordered == null) {
				throw fail(CODE_ROUTE, "Choose the route given. Nothing was saved.");
			}
			r = newMember(d, MarConcepts.ROUTE_GIVEN);
			r.setValueCoded(ordered);
			return;
		}
		if (ordered == null) {
			warnings.add("ROUTE_NOT_ON_ORDER");
			return;
		}
		String given = r.getValueCoded().getUuid();
		if (given.equals(ordered.getUuid())) {
			return;
		}
		if (c.routeIn("intravenous", given) != c.routeIn("intravenous", ordered.getUuid())) {
			throw fail(CODE_ROUTE, "Not recorded. Changing between intravenous and another route needs a new order from "
			        + "the prescriber.");
		}
		warnings.add("ROUTE_CHANGED");
		if (d.text(MarConcepts.OVERRIDE_REASON) == null) {
			throw fail(CODE_ROUTE, "The route differs from the order. Add the reason for the change.");
		}
	}

	/** R2, R3, R5 for a Given; returns the timing answer uuid (scheduled doses) or null. */
	String checkGivenSchedule(Dose d, MarConfig c, MarSchedule.Plan p, List<MarSchedule.Record> records,
	        Set<String> warnings) {
		Date sched = scheduled(d);
		DrugOrder o = d.order;
		if (p.kind == MarSchedule.Kind.PRN) {
			if (sched != null) {
				throw fail(CODE_INVALID, "As-needed doses have no scheduled time. Nothing was saved.");
			}
			if (d.text(MarConcepts.GIVEN_FOR) == null) {
				throw fail(CODE_REASON, "Choose what the as-needed dose is for. Nothing was saved.");
			}
			for (MarSchedule.Record r : records) {
				if (MarSchedule.GIVEN.equals(r.outcome) && p.intervalHours > 0 && r.actual != null
				        && Math.abs(d.actual.getTime() - r.actual.getTime()) < (long) (p.intervalHours * 3600000L)) {
					throw fail(CODE_TOO_SOON, "Not recorded. Too soon: last given at " + fmt(r.actual, c.zone)
					        + who(r) + ". Next allowed from "
					        + fmt(new Date(r.actual.getTime() + (long) (p.intervalHours * 3600000L)), c.zone) + ".");
				}
			}
			if (p.maxPer24h > 0) {
				int n = 0;
				boolean earlier = false;
				for (MarSchedule.Record r : records) {
					if (MarSchedule.GIVEN.equals(r.outcome) && r.actual != null
					        && Math.abs(d.actual.getTime() - r.actual.getTime()) < 86400000L) {
						n++;
						earlier |= r.earlierOrder;
					}
				}
				if (n + 1 > p.maxPer24h) {
					throw fail(CODE_PRN_LIMIT, "Not recorded. " + n + " doses in 24 hours already"
					        + (earlier ? " (counting the earlier order, before it was renewed or changed)" : "")
					        + "; the order allows " + p.maxPer24h + ".");
				}
			}
			return null;
		}
		if (p.kind == MarSchedule.Kind.ONE_TIME) {
			for (MarSchedule.Record r : records) {
				if (MarSchedule.GIVEN.equals(r.outcome)) {
					throw fail(CODE_DUPLICATE, "Not recorded. This one-time dose was already given at "
					        + fmt(r.actual, c.zone) + who(r) + ". Check with them before giving anything.");
				}
			}
			if (sched != null && Math.abs(sched.getTime() - o.getEffectiveStartDate().getTime()) > 60000L) {
				throw fail(CODE_INVALID, "A one-time dose is due at the order's start. Nothing was saved.");
			}
			return null;
		}
		if (p.kind == MarSchedule.Kind.UNSCHEDULED) {
			warnings.add("NO_SET_TIMES");
			if (p.intervalHours > 0) {
				minInterval(d, c, p, records);
			}
			return null;
		}
		// scheduled
		if (sched == null) {
			throw fail(CODE_INVALID, "Choose which dose time this is (scheduled time). Nothing was saved.");
		}
		if (d.openSlotFrom == null
		        && !MarSchedule.isSlot(c, p, o.getEffectiveStartDate(), o.getEffectiveStopDate(), sched)) {
			throw fail(CODE_INVALID, "Not recorded. " + fmt(sched, c.zone) + " is not a dose time of this order. "
			        + "Refresh the list.");
		}
		for (MarSchedule.Record r : records) {
			if (MarSchedule.GIVEN.equals(r.outcome) && r.scheduled != null
			        && Math.abs(r.scheduled.getTime() - sched.getTime()) < 60000L) {
				throw fail(CODE_DUPLICATE, "Not recorded. This dose was already given at " + fmt(r.actual, c.zone)
				        + who(r) + ". Check with them before giving anything.");
			}
		}
		long half = (long) (p.intervalHours * 3600000L / 2);
		if (d.actual.getTime() < sched.getTime() - half) {
			throw fail(CODE_NOT_DUE, "Not recorded. The " + fmt(sched, c.zone) + " dose is not due yet.");
		}
		minInterval(d, c, p, records);
		// BUG-0364: a slot taken over at the renewal keeps the window it was due in (the earlier order's)
		int windowMinutes = d.openSlotFrom != null ? plan(c, d.openSlotFrom).windowMinutes : p.windowMinutes;
		long w = windowMinutes * 60000L;
		String timing = MarConcepts.ON_TIME;
		if (d.actual.getTime() < sched.getTime() - w) {
			timing = MarConcepts.EARLY;
			warnings.add("EARLY");
		} else if (d.actual.getTime() > sched.getTime() + w) {
			timing = MarConcepts.LATE;
			warnings.add("LATE");
			Date next = MarSchedule.nextSlot(c, p, o.getEffectiveStartDate(), o.getEffectiveStopDate(), sched);
			if (next != null && d.actual.getTime() > next.getTime() - half) {
				warnings.add("NEXT_DOSE_SOON");
			}
		}
		if (!MarConcepts.ON_TIME.equals(timing) && d.text(MarConcepts.TIMING_REASON) == null) {
			throw fail(CODE_TIMING_REASON, (MarConcepts.EARLY.equals(timing) ? "Early" : "Late") + ": due "
			        + fmt(sched, c.zone) + ", window " + windowMinutes + " min. Add the reason.");
		}
		return timing;
	}

	/** R3: no Given within half the dosing interval of another Given of the same order. */
	void minInterval(Dose d, MarConfig c, MarSchedule.Plan p, List<MarSchedule.Record> records) {
		long half = (long) (p.intervalHours * 3600000L / 2);
		for (MarSchedule.Record r : records) {
			if (MarSchedule.GIVEN.equals(r.outcome) && r.actual != null
			        && Math.abs(d.actual.getTime() - r.actual.getTime()) < half) {
				throw fail(CODE_TOO_SOON, "Not recorded. Too soon after the dose given at " + fmt(r.actual, c.zone)
				        + who(r) + ".");
			}
		}
	}

	Date scheduled(Dose d) {
		Obs s = d.m(MarConcepts.SCHEDULED_TIME);
		return s == null ? null : s.getValueDatetime();
	}

	void checkNotGiven(Dose d, MarConfig c, MarSchedule.Plan p, List<MarSchedule.Record> records) {
		String reason = d.coded(MarConcepts.REASON_NOT_GIVEN);
		boolean held = MarConcepts.HELD.equals(d.outcome);
		Set<String> allowed = held ? MarConcepts.HELD_REASONS : MarConcepts.NOT_GIVEN_REASONS;
		if (reason == null || !allowed.contains(reason)) {
			throw fail(CODE_REASON, "Choose why the dose was " + (held ? "held" : "not given") + ". Nothing was saved.");
		}
		if ((MarConcepts.NG_OTHER.equals(reason) || MarConcepts.HELD_OTHER.equals(reason))
		        && d.text(MarConcepts.NOTE) == null) {
			throw fail(CODE_REASON, "Add a note for 'Other'. Nothing was saved.");
		}
		if (d.m(MarConcepts.DOSE_GIVEN) != null || d.m(MarConcepts.ROUTE_GIVEN) != null) {
			throw fail(CODE_INVALID, "A dose that was not given has no dose or route. Nothing was saved.");
		}
		Date sched = scheduled(d);
		if (p.kind == MarSchedule.Kind.SCHEDULED && d.openSlotFrom == null) {
			if (sched == null || !MarSchedule.isSlot(c, p, d.order.getEffectiveStartDate(),
			    d.order.getEffectiveStopDate(), sched)) {
				throw fail(CODE_INVALID, "Choose which dose time was " + (held ? "held" : "not given")
				        + ". Nothing was saved.");
			}
		}
		for (MarSchedule.Record r : records) {
			boolean same = p.kind == MarSchedule.Kind.ONE_TIME || (sched != null && r.scheduled != null
			        && Math.abs(r.scheduled.getTime() - sched.getTime()) < 60000L);
			if (same && MarSchedule.GIVEN.equals(r.outcome)) {
				throw fail(CODE_DUPLICATE, "Not recorded. This dose was already given at " + fmt(r.actual, c.zone)
				        + who(r) + ". Mark that record in error first if it is wrong.");
			}
		}
	}

	// ── allergy, children, high alert, second check, label ────────────────────────────────────────────────────

	/** Drug facts used by several rules. */
	static class Facts {

		List<String> drugTokens = new ArrayList<String>();

		Set<String> conceptUuids = new LinkedHashSet<String>();

		Set<String> routeGroups = new LinkedHashSet<String>();

		boolean highAlert, timeCritical;

		List<String> highAlertClasses = new ArrayList<String>();

		List<String> names = new ArrayList<String>();

		/** Label compare (SEC-1554 b): the product's own names (drug, order concept, drug concept). */
		List<String> productNames = new ArrayList<String>();

		/** Label compare: each ingredient's names (a combination product has 2+). */
		List<List<String>> ingredientNames = new ArrayList<List<String>>();
	}

	Facts facts(MarConfig c, DrugOrder o) {
		Facts f = new Facts();
		Drug drug = o.getDrug();
		if (drug != null && drug.getName() != null) {
			f.names.add(drug.getName());
		}
		addConcept(f, o.getConcept());
		if (drug != null) {
			addConcept(f, drug.getConcept());
		}
		f.productNames.addAll(f.names);
		if (drug != null && drug.getIngredients() != null) {
			for (DrugIngredient i : drug.getIngredients()) {
				if (i != null && i.getIngredient() != null) {
					addConcept(f, i.getIngredient());
					f.ingredientNames.add(names(i.getIngredient()));
				}
			}
		}
		for (String n : f.names) {
			f.drugTokens.addAll(Words.tokens(n));
			f.drugTokens.add("|"); // phrase boundary between names
		}
		if (o.getRoute() != null) {
			for (Map.Entry<String, Set<String>> e : c.routes.entrySet()) {
				if (e.getValue().contains(o.getRoute().getUuid())) {
					f.routeGroups.add(e.getKey());
				}
			}
		}
		for (String u : f.conceptUuids) {
			if (c.highAlertDrugConcepts.contains(u)) {
				f.highAlert = true;
				f.highAlertClasses.add("listed medicine");
			}
			if (c.timeCriticalDrugConcepts.contains(u)) {
				f.timeCritical = true;
			}
		}
		for (MarConfig.WordClass w : c.highAlertClasses) {
			if (classMatches(w, f)) {
				f.highAlert = true;
				f.highAlertClasses.add(w.name);
			}
		}
		for (MarConfig.WordClass w : c.timeCriticalClasses) {
			if (classMatches(w, f)) {
				f.timeCritical = true;
			}
		}
		return f;
	}

	static boolean classMatches(MarConfig.WordClass w, Facts f) {
		if (!Words.containsAny(f.drugTokens, w.phrases)) {
			return false;
		}
		if (w.routes.isEmpty()) {
			return true;
		}
		for (String g : w.routes) {
			if (f.routeGroups.contains(g)) {
				return true;
			}
		}
		return false;
	}

	static void addConcept(Facts f, Concept c) {
		if (c == null) {
			return;
		}
		if (c.getUuid() != null) {
			f.conceptUuids.add(c.getUuid());
		}
		f.names.addAll(names(c));
	}

	static List<String> names(Concept c) {
		List<String> out = new ArrayList<String>();
		if (c != null && c.getNames() != null) {
			for (ConceptName n : c.getNames()) {
				if (n != null && !Boolean.TRUE.equals(n.getVoided()) && n.getName() != null) {
					out.add(n.getName());
				}
			}
		}
		return out;
	}

	MarSchedule.Plan plan(MarConfig c, DrugOrder o) {
		String fname = null;
		Double fpd = null;
		if (o.getFrequency() != null) {
			fpd = o.getFrequency().getFrequencyPerDay();
			List<String> n = names(o.getFrequency().getConcept());
			for (String x : n) {
				if (c.frequencyMap.containsKey(x.trim().toLowerCase(Locale.ROOT))) {
					fname = x;
					break;
				}
			}
			if (fname == null && !n.isEmpty()) {
				fname = n.get(0);
			}
		}
		boolean freeText = FreeTextDosingInstructions.class.equals(o.getDosingType());
		if (freeText && !Boolean.TRUE.equals(o.getAsNeeded()) && o.getUrgency() != Order.Urgency.STAT) {
			MarSchedule.Plan p = MarSchedule.plan(c, null, null, false, false, false);
			return p; // UNSCHEDULED: free-text dosing has no set times
		}
		return MarSchedule.plan(c, fname, fpd, Boolean.TRUE.equals(o.getAsNeeded()), o.getUrgency() == Order.Urgency.STAT,
		    facts(c, o).timeCritical);
	}

	/** R6 (owner: soft stop, one of three reasons; Other needs text). */
	void checkAllergy(Dose d, MarConfig c, Facts f, Set<String> warnings) {
		Allergies list = allergies(d.patient);
		if (list == null || Allergies.UNKNOWN.equals(list.getAllergyStatus())) {
			warnings.add("ALLERGIES_NOT_RECORDED");
			return;
		}
		String hit = allergyMatch(list, f, c);
		if (hit == null) {
			return;
		}
		warnings.add("ALLERGY_MATCH");
		String reason = d.coded(MarConcepts.ALLERGY_OVERRIDE);
		if (reason == null || !MarConcepts.ALLERGY_REASONS.contains(reason)) {
			throw fail(CODE_ALLERGY, "Allergy recorded: " + hit + ". To give it, choose one: Received before without "
			        + "reaction, Will monitor, or Other (enter text).");
		}
		if (MarConcepts.ALLERGY_OTHER.equals(reason) && d.text(MarConcepts.ALLERGY_OVERRIDE_NOTE) == null) {
			throw fail(CODE_ALLERGY, "Allergy recorded: " + hit + ". Enter the reason for 'Other'.");
		}
	}

	/** The first matching allergen's text, or null. Coded = same concept; text = same word or same class. */
	static String allergyMatch(Collection<Allergy> allergies, Facts f, MarConfig c) {
		for (Allergy a : allergies) {
			if (a == null || Boolean.TRUE.equals(a.getVoided()) || a.getAllergen() == null) {
				continue;
			}
			Concept coded = a.getAllergen().getCodedAllergen();
			String text = a.getAllergen().getNonCodedAllergen();
			List<String> atext = new ArrayList<String>();
			if (text != null) {
				atext.add(text);
			}
			if (coded != null) {
				if (coded.getUuid() != null && f.conceptUuids.contains(coded.getUuid())) {
					return label(coded, text);
				}
				atext.addAll(names(coded));
			}
			List<String> aTokens = new ArrayList<String>();
			for (String t : atext) {
				aTokens.addAll(Words.tokens(t));
				aTokens.add("|");
			}
			for (String t : aTokens) {
				if (t.length() >= 4 && !ALLERGY_STOP.contains(t) && f.drugTokens.contains(t)) {
					return label(coded, text);
				}
			}
			for (MarConfig.AllergyClass k : c.allergyClasses) {
				boolean allergenInClass = Words.containsAny(aTokens, k.aliases) || Words.containsAny(aTokens, k.members);
				boolean drugInClass = Words.containsAny(f.drugTokens, k.members) || Words.containsAny(f.drugTokens, k.aliases);
				if (allergenInClass && drugInClass) {
					return label(coded, text) + " (" + k.name + ")";
				}
			}
		}
		return null;
	}

	static String label(Concept coded, String text) {
		if (text != null && !text.trim().isEmpty()) {
			return text.trim();
		}
		List<String> n = names(coded);
		return n.isEmpty() ? "an allergen" : n.get(0);
	}

	/** R8: a child's dose needs a recent weight; missing / old = soft (reason), hard for high-alert drugs. */
	void checkPaediatric(Dose d, MarConfig c, Facts f, Set<String> warnings) {
		if (d.patient.getBirthdate() == null) {
			return;
		}
		Integer age = d.patient.getAge(d.actual);
		if (age == null || age >= c.paedAgeYearsBelow) {
			return;
		}
		Obs w = dao.latestObs(d.patient, c.weightConcept, d.actual);
		int maxDays = age < 1 ? c.paedWeightDaysUnder1 : c.paedWeightDaysDefault;
		String problem = null;
		if (w == null || w.getValueNumeric() == null) {
			problem = "PAED_WEIGHT_MISSING";
		} else if (d.actual.getTime() - w.getObsDatetime().getTime() > maxDays * 86400000L) {
			problem = "PAED_WEIGHT_OLD";
		}
		if (w != null && w.getValueNumeric() != null) {
			member(d, MarConcepts.WEIGHT_USED).setValueNumeric(w.getValueNumeric());
		}
		if (problem == null) {
			return;
		}
		warnings.add(problem);
		String what = "PAED_WEIGHT_MISSING".equals(problem) ? "No weight recorded" : "The last weight is older than "
		        + maxDays + " days";
		if (f.highAlert) {
			throw fail(CODE_PAED_WEIGHT, "Not recorded. " + what + ". Weigh the child before giving a high-alert medicine.");
		}
		if (d.text(MarConcepts.OVERRIDE_REASON) == null) {
			throw fail(CODE_PAED_WEIGHT, what + ". Weigh the child first, or add the reason to give it now.");
		}
	}

	/** Owner decision: no mandatory second nurse; only when second_check.mode = required_for_high_alert. */
	void checkSecondChecker(Dose d, MarConfig c, Facts f, User me, Provider giver) {
		Provider checker = null;
		for (EncounterProvider ep : providers(d.encounter)) {
			if (ep.getEncounterRole() != null && MarConcepts.ROLE_SECOND_CHECKER.equals(ep.getEncounterRole().getUuid())) {
				checker = ep.getProvider();
			}
		}
		if (checker != null) {
			// SEC[P2|AUTHN|SEC-1530]: the second checker is NAMED by the recorder, never authenticated: no credential / PIN check, no one-use token bound to this dose (proposal §5.4), no notice to the named clinician. Default second_check.mode is ai_label, so this is only reached in optional / required_for_high_alert. Build the checker sign-in + token (AUTHN, human approval) before any hospital sets required_for_high_alert in production (owner: schema + security)
			if (checker.getPerson() == null || Boolean.TRUE.equals(checker.getRetired())
			        || samePatient(checker.getPerson(), me.getPerson())
			        || (giver.getPerson() != null && samePatient(checker.getPerson(), giver.getPerson()))) {
				throw fail(CODE_SECOND_CHECK, "The second checker must be another clinician. Nothing was saved.");
			}
			boolean may = false;
			for (User u : dao.getUsersOf(checker.getPerson())) {
				if (userHasPrivilege(u, MarConcepts.PRIV_ADMINISTER)) {
					may = true;
				}
			}
			if (!may) {
				throw fail(CODE_SECOND_CHECK, "The second checker must be a clinician who may record doses. Nothing was "
				        + "saved.");
			}
			return;
		}
		if (MarConfig.MODE_REQUIRED_FOR_HIGH_ALERT.equals(c.secondCheckMode) && f.highAlert) {
			throw fail(CODE_SECOND_CHECK, "High-alert medicine (" + String.join(", ", f.highAlertClasses) + "). A second "
			        + "nurse or doctor must check it before you record it as given.");
		}
	}

	/**
	 * R4 (soft): another order for the same drug concept, outside this order's revision chain: one that has not ended,
	 * or (BUG-0352, stop + order again: DISCONTINUE then NEW, no previousOrder link) one that ended with a Given dose
	 * within {@link #DOSE_COUNT_WINDOW_MS} of this dose. A warning stored with the dose, never a refusal (DRAFT rule,
	 * DEFERRED 2026-12-23).
	 */
	void sameDrugWarning(Dose d, Date now, Set<Integer> lineage, Set<String> warnings) {
		Concept mine = d.order.getConcept();
		if (mine == null || mine.getUuid() == null) {
			return;
		}
		List<DrugOrder> ended = new ArrayList<DrugOrder>();
		for (DrugOrder o : dao.getDrugOrdersSince(d.patient, new Date(d.actual.getTime() - DOSE_COUNT_WINDOW_MS), now)) {
			if (o.getOrderId() == null || lineage.contains(o.getOrderId()) || !sameOrderable(o, d.order)) {
				continue;
			}
			if (!hasEnded(o, now)) {
				warnings.add("SAME_DRUG_OTHER_ORDER");
				return;
			}
			ended.add(o);
		}
		if (!ended.isEmpty() && givenNear(merged(ended, records(ended, false)), d.actual)) {
			warnings.add("SAME_DRUG_OTHER_ORDER");
		}
	}

	/** A Given within {@link #DOSE_COUNT_WINDOW_MS} of {@code at}. */
	static boolean givenNear(List<MarSchedule.Record> records, Date at) {
		for (MarSchedule.Record r : records) {
			if (MarSchedule.GIVEN.equals(r.outcome) && r.actual != null
			        && Math.abs(r.actual.getTime() - at.getTime()) < DOSE_COUNT_WINDOW_MS) {
				return true;
			}
		}
		return false;
	}

	// ── BUG-0352: revision chains ──────────────────────────────────────────────────────────────────────────────

	/** The R3 dose-count window (24 h); also how far back a stopped order of the same drug is looked at. */
	static final long DOSE_COUNT_WINDOW_MS = 86400000L;

	/**
	 * The order followed by the earlier orders of its revision chain ({@code Order.previousOrder}, newest first: a
	 * phone Renew or Change dose is a new order, action REVISE / RENEW, that stops the old one). Bounded: at most
	 * {@link MarService#CHAIN_MAX_DEPTH} steps, and only orders that ended within {@link MarService#MAX_PERIOD_HOURS}
	 * of now (their doses cannot affect a save, at most late_entry_max_hours back, or a due list, at most 72 h). The walk
	 * stops at another patient, another drug concept, a loop, a non-drug order, or (BUG-0365) a child whose action is not
	 * REVISE or RENEW (a NEW order naming a previousOrder starts its own chain). A voided earlier order still counts
	 * (its dose records stay valid until they are voided themselves). Read only: queries are FlushMode MANUAL.
	 */
	List<DrugOrder> lineage(DrugOrder o, Date now) {
		List<DrugOrder> out = new ArrayList<DrugOrder>();
		out.add(o);
		Date since = new Date(now.getTime() - MAX_PERIOD_HOURS * 3600000L);
		Set<Integer> seen = new HashSet<Integer>();
		seen.add(o.getOrderId());
		DrugOrder child = o;
		// BUG-0365 (SEC-1592): a link is followed only when the newer order is a REVISE or RENEW of the earlier one (the phone
		// sends REVISE for Renew and Change dose; the stock O3 order basket sends RENEW / REVISE). A NEW order that names a
		// previousOrder (stock POST /order allows it) starts its own chain. Tested before the read, so it costs no query.
		// SEC[P4|INPUT|SEC-1592]: narrowed by BUG-0365 (1.7.10): only REVISE / RENEW links are followed, and an earlier order already loaded in the session costs no query. Left: a link whose earlier order is an unloaded proxy still costs one read per step (ward list, shape (b) save: up to CHAIN_MAX_DEPTH per renewed active order); read the chain in one query (owner: schema)
		for (int i = 0; i < CHAIN_MAX_DEPTH && child.getPreviousOrder() != null && isRevision(child); i++) {
			DrugOrder prev = dao.previousDrugOrder(child);
			if (prev == null || prev.getOrderId() == null || !seen.add(prev.getOrderId()) || prev.getPatient() == null
			        || o.getPatient() == null || !samePatient(prev.getPatient(), o.getPatient()) || !sameOrderable(prev, o)) {
				break;
			}
			Date ended = endOf(prev, child);
			if (ended != null && ended.before(since)) {
				break;
			}
			out.add(prev);
			child = prev;
		}
		return out;
	}

	/** BUG-0365: the order revises or renews its previousOrder (action REVISE or RENEW); NEW, DISCONTINUE or none = not. */
	static boolean isRevision(Order child) {
		Order.Action a = child == null ? null : child.getAction();
		return a == Order.Action.REVISE || a == Order.Action.RENEW;
	}

	/** When an earlier order ended: stopped / auto-expired (the earlier of the two), else when its successor began. */
	static Date endOf(DrugOrder prev, DrugOrder child) {
		Date e = prev.getDateStopped();
		if (prev.getAutoExpireDate() != null && (e == null || prev.getAutoExpireDate().before(e))) {
			e = prev.getAutoExpireDate();
		}
		return e != null ? e : child.getDateActivated();
	}

	/** Stopped or auto-expired at or before {@code now} (the HQL "active" test, in memory). */
	static boolean hasEnded(DrugOrder o, Date now) {
		return (o.getDateStopped() != null && !o.getDateStopped().after(now))
		        || (o.getAutoExpireDate() != null && !o.getAutoExpireDate().after(now));
	}

	/** Same drug concept (REVISE / RENEW keep the concept; a different concept is not the same medicine). */
	static boolean sameOrderable(DrugOrder a, DrugOrder b) {
		Concept x = a.getConcept(), y = b.getConcept();
		return x != null && y != null && x.getUuid() != null && x.getUuid().equals(y.getUuid());
	}

	/**
	 * The records of an order and of the earlier orders of its chain ({@link #lineage}: the order first); records of
	 * the earlier orders are marked {@link MarSchedule.Record#earlierOrder} (REST {@code earlierOrder: true}).
	 */
	static List<MarSchedule.Record> chainRecords(List<DrugOrder> lineage, Map<Integer, List<MarSchedule.Record>> byOrder) {
		List<MarSchedule.Record> out = merged(lineage, byOrder);
		Integer self = lineage.get(0).getOrderId();
		List<MarSchedule.Record> own = byOrder.get(self);
		for (MarSchedule.Record r : out) {
			r.earlierOrder = own == null || !own.contains(r);
		}
		return out;
	}

	static Set<Integer> ids(List<DrugOrder> orders) {
		Set<Integer> out = new HashSet<Integer>();
		for (DrugOrder o : orders) {
			out.add(o.getOrderId());
		}
		return out;
	}

	/** The records of all the orders, as one list (own records first, then the earlier orders'). */
	static List<MarSchedule.Record> merged(List<DrugOrder> orders, Map<Integer, List<MarSchedule.Record>> byOrder) {
		List<MarSchedule.Record> out = new ArrayList<MarSchedule.Record>();
		for (DrugOrder o : orders) {
			List<MarSchedule.Record> r = byOrder.get(o.getOrderId());
			if (r != null) {
				out.addAll(r);
			}
		}
		return out;
	}

	// ── BUG-0360: past, unrecorded slots of the earlier orders of a chain ─────────────────────────────────────

	/** Stored dose warning: the dose fills a slot of an earlier order of the chain and is stored on that order. */
	static final String WARNING_RENEWED_SLOT = "SLOT_OF_RENEWED_ORDER";

	/** Not voided, not a DISCONTINUE row, active now (rule R1 for the order that decides). */
	static boolean activeNow(DrugOrder o, Date now) {
		return !Boolean.TRUE.equals(o.getVoided()) && o.getAction() != Order.Action.DISCONTINUE && o.isActive(now);
	}

	/**
	 * When an earlier order of the chain stops being the order that decides: {@link #endOf}, and never after now.
	 * Its slots at or after this time are not invented (the renewed order has its own).
	 */
	static Date endFor(DrugOrder prev, DrugOrder child, Date now) {
		Date e = endOf(prev, child);
		return e == null || e.after(now) ? now : e;
	}

	/**
	 * Is {@code sched} a past slot of the earlier order {@code prev} (successor {@code child}): a scheduled order, the
	 * slot before the order ended. DRAFT rule (DEFERRED 2026-12-23 BUG-0360).
	 */
	boolean isEarlierSlot(MarConfig c, DrugOrder prev, DrugOrder child, Date sched, Date now) {
		if (Boolean.TRUE.equals(prev.getVoided()) || prev.isActive(now)) {
			return false;
		}
		MarSchedule.Plan p = plan(c, prev);
		return p.kind == MarSchedule.Kind.SCHEDULED
		        && MarSchedule.isSlot(c, p, prev.getEffectiveStartDate(), endFor(prev, child, now), sched);
	}

	/**
	 * BUG-0360: resolves a dose for a past slot of an earlier order of a revision chain (Renew, Change dose). Two
	 * shapes are accepted: (a) the current phone: obs.order = the active (renewed) order + a scheduled time that is
	 * not one of its slots but is one of an earlier order's; (b) obs.order = the earlier order itself + one of its
	 * slots, while a later order of its chain is active. In both, {@code d.order} becomes the earlier order (the order
	 * active at that dose time; the dose is stored on it) and the active order is returned (row locked) as the
	 * chain's head. Null = not such a dose (the usual rules apply, R1 included). Read only: no flush, no commit.
	 */
	DrugOrder earlierSlotHead(Dose d, MarConfig c, Date now) {
		Date sched = scheduled(d);
		DrugOrder named = d.order;
		if (sched == null || d.patient == null || d.actual == null || named.getPatient() == null
		        || !samePatient(d.patient, named.getPatient())) {
			return null;
		}
		if (activeNow(named, now)) {
			if (MarSchedule.isSlot(c, plan(c, named), named.getEffectiveStartDate(), named.getEffectiveStopDate(), sched)) {
				return null; // a slot of the order itself
			}
			List<DrugOrder> l = lineage(named, now);
			for (int k = 1; k < l.size(); k++) {
				if (isEarlierSlot(c, l.get(k), l.get(k - 1), sched, now)) {
					refuseIfAsNeededHead(c, named, l.get(k), l.get(k - 1), sched, now);
					if (takeOverOpenSlot(d, c, l, k, sched, now, named)) {
						return null; // BUG-0364: the active order's slot now
					}
					d.order = l.get(k);
					return named;
				}
			}
			return null;
		}
		if (Boolean.TRUE.equals(named.getVoided()) || named.getOrderId() == null) {
			return null;
		}
		// SEC[P3|INPUT|SEC-1591]: shape (b) finds the active successor by walking each active same-drug order's chain back (at most CHAIN_MAX_DEPTH reads per order); the head row is locked only after the earlier order's row (parse), so a renewal committing in between is seen only through the head's own re-check. Look the successor up by previous_order_id with the head locked first before production (owner: schema + security)
		for (DrugOrder h : dao.getDrugOrdersSince(d.patient, new Date(now.getTime() - MAX_PERIOD_HOURS * 3600000L), now)) {
			if (h.getOrderId() == null || h.getOrderId().equals(named.getOrderId()) || !sameOrderable(h, named)
			        || !activeNow(h, now)) {
				continue;
			}
			List<DrugOrder> l = lineage(h, now);
			for (int k = 1; k < l.size(); k++) {
				if (named.getOrderId().equals(l.get(k).getOrderId())) {
					if (!isEarlierSlot(c, l.get(k), l.get(k - 1), sched, now)) {
						return null;
					}
					refuseIfAsNeededHead(c, h, l.get(k), l.get(k - 1), sched, now);
					DrugOrder head = dao.lockDrugOrder(h.getUuid());
					if (takeOverOpenSlot(d, c, l, k, sched, now, head != null ? head : h)) {
						return null; // BUG-0364: stored on the active order (the label token stays bound to the named one)
					}
					d.order = l.get(k);
					return head != null ? head : h;
				}
			}
		}
		return null;
	}

	/** Stored dose warning (audit): the dose fills a slot of an earlier order that was still in its window at the
	 * renewal / change, and is stored on the active order (BUG-0364). Does not name an earlier / previous order. */
	static final String WARNING_OPEN_SLOT = "SLOT_OPEN_AT_RENEWAL";

	/**
	 * BUG-0364 (industry practice: once an order is renewed or changed, the active order governs the administrations
	 * after it): the owner of the slot {@code sched} of the earlier order {@code l.get(k)} of the chain {@code l} (the
	 * active order first). Null = its window (the earlier order's) had closed before the active order took over: the
	 * slot stays carried on the earlier order (BUG-0360 / 0361 rules). {@code sched} itself = the window was still open
	 * at the renewal, so the slot is the active order's (its dose, route and checks; listed once, as its own). Another
	 * time = the active order already has its own slot within half its dosing interval of {@code sched}: that slot is
	 * the dose and {@code sched} is not listed (one slot, no duplicate). Only when the active order is scheduled; a
	 * frequency change whose times do not include {@code sched} still takes it over once. Pure: no flush, no write.
	 * DRAFT (ADR 0018 amendment 2026-12-23 d, DEFERRED 2026-12-23 BUG-0364).
	 */
	Date openSlotOwner(MarConfig c, List<DrugOrder> l, int k, Date sched, Date now) {
		if (k < 1 || l.size() < 2 || sched == null) {
			return null;
		}
		DrugOrder head = l.get(0);
		if (!activeNow(head, now)) {
			return null;
		}
		MarSchedule.Plan hp = plan(c, head);
		if (hp.kind != MarSchedule.Kind.SCHEDULED) {
			return null;
		}
		Date renewal = endFor(l.get(1), head, now);
		if (sched.getTime() + plan(c, l.get(k)).windowMinutes * 60000L < renewal.getTime()) {
			return null;
		}
		long half = (long) (hp.intervalHours * 3600000L / 2);
		if (half > 1) {
			for (Date x : MarSchedule.slots(c, hp, head.getEffectiveStartDate(), head.getEffectiveStopDate(),
			    new Date(sched.getTime() - half + 1), new Date(sched.getTime() + half - 1))) {
				return x;
			}
		}
		return sched;
	}

	/**
	 * BUG-0364, save side of {@link #openSlotOwner}: a dose for a slot taken over by the active order {@code head},
	 * given (or recorded) while {@code head} is active, is the active order's: {@code d.order} = {@code head},
	 * {@code d.openSlotFrom} = the earlier order, true. False = the 1.7.7 / 1.7.8 carried path (the window had closed
	 * at the renewal, or the dose time is before the renewal: the order in force then decides). Refused when the
	 * active order's own nearby slot is the dose. Read only.
	 */
	boolean takeOverOpenSlot(Dose d, MarConfig c, List<DrugOrder> l, int k, Date sched, Date now, DrugOrder head) {
		Date owner = openSlotOwner(c, l, k, sched, now);
		if (owner == null || d.actual == null || !head.isActive(d.actual)) {
			return false;
		}
		if (Math.abs(owner.getTime() - sched.getTime()) >= 60000L) {
			throw fail(CODE_ORDER_NOT_ACTIVE, "Not recorded. The order was renewed or changed at "
			        + fmt(endFor(l.get(1), l.get(0), now), c.zone) + ": the " + fmt(sched, c.zone) + " dose is now the "
			        + fmt(owner, c.zone) + " dose of order" + label(head) + ". Refresh the list and record it there.");
		}
		d.order = head;
		d.openSlotFrom = l.get(k);
		return true;
	}

	/**
	 * BUG-0362: the due list carries no earlier slot onto an as-needed item ({@code plan.kind != PRN} in {@link
	 * #due}), so the save refuses such a slot the same way (400 orderNotActive), whichever order the client names.
	 * Scope = DRAFT, pending the owner ("PRN-change scope", DEFERRED 2026-12-23 BUG-0360 / BUG-0362). Read only.
	 */
	void refuseIfAsNeededHead(MarConfig c, DrugOrder head, DrugOrder earlier, DrugOrder successor, Date sched,
	        Date now) {
		if (plan(c, head).kind != MarSchedule.Kind.PRN) {
			return;
		}
		throw fail(CODE_ORDER_NOT_ACTIVE, "Not recorded. The " + fmt(sched, c.zone) + " dose belongs to the earlier order"
		        + label(earlier) + ", which was changed to as needed at " + fmt(endFor(earlier, successor, now), c.zone)
		        + ". Missed doses of the earlier schedule are not carried to an as-needed order. Ask the prescriber and "
		        + "record it in a note.");
	}

	/**
	 * BUG-0360, instead of R1 for a dose of an earlier order's slot ({@code d.order} = the earlier order, {@code d.head}
	 * = the active order): same patient and visit checks; the head is active now; the earlier order is not voided;
	 * the slot is within late_entry_max_hours; a Given was given while the earlier order was active (a late entry of a
	 * dose given before the renewal); Not given / Held may be recorded now. DRAFT (DEFERRED 2026-12-23 BUG-0360).
	 */
	void checkEarlierSlot(Dose d, MarConfig c, Date now) {
		DrugOrder o = d.order, head = d.head;
		checkPatientAndVisit(d, head);
		checkPatientAndVisit(d, o);
		if (!activeNow(head, now)) {
			throw fail(CODE_ORDER_NOT_ACTIVE, "Not recorded. This order is no longer active. Check the current orders.");
		}
		if (Boolean.TRUE.equals(o.getVoided())) {
			throw fail(CODE_ORDER_NOT_ACTIVE, "Not recorded. The earlier order" + label(o) + " was entered in error.");
		}
		Date sched = scheduled(d);
		if (sched.getTime() < now.getTime() - c.lateEntryMaxHours * 3600000L) {
			throw fail(CODE_TIME, "The " + fmt(sched, c.zone) + " dose is more than " + c.lateEntryMaxHours
			        + " hours ago. Ask the prescriber and record it in a note instead. Nothing was saved.");
		}
		if (d.actual.before(o.getEffectiveStartDate())) {
			throw fail(CODE_ORDER_NOT_ACTIVE, "Not recorded. The order was not active at the dose time "
			        + fmt(d.actual, c.zone) + " (it starts " + fmt(o.getEffectiveStartDate(), c.zone) + ").");
		}
		if (MarConcepts.GIVEN.equals(d.outcome) && !o.isActive(d.actual)) {
			Date end = endFor(o, head, now);
			throw fail(CODE_ORDER_NOT_ACTIVE, "Not recorded. The " + fmt(sched, c.zone) + " dose belongs to the earlier "
			        + "order" + label(o) + ", which was renewed or changed at " + fmt(end, c.zone) + ". Record it as "
			        + "Given only if it was given before then (late entry); otherwise record it as Not given and ask the "
			        + "prescriber.");
		}
	}

	/** BUG-0361: "1 Tablet" / "1 Tablet, Oral" for a refusal: the order's dose, dose units and route in words. */
	static String doseText(DrugOrder o) {
		StringBuilder b = new StringBuilder(o.getDose() == null ? "no set dose" : num(o.getDose()));
		String u = conceptText(o.getDoseUnits()), r = conceptText(o.getRoute());
		if (u != null) {
			b.append(' ').append(u);
		}
		if (r != null) {
			b.append(", ").append(r);
		}
		return b.toString();
	}

	/** A concept's name for words (the locale's name; else any name; null when none). */
	static String conceptText(Concept x) {
		if (x == null) {
			return null;
		}
		try {
			if (x.getName() != null && x.getName().getName() != null) {
				return x.getName().getName();
			}
		}
		catch (RuntimeException e) {
			// no user context (tests): any name below
		}
		if (x.getNames() != null) {
			for (ConceptName n : x.getNames()) {
				if (n != null && n.getName() != null) {
					return n.getName();
				}
			}
		}
		return null;
	}

	static String label(DrugOrder o) {
		return o.getOrderNumber() != null ? " " + o.getOrderNumber() : "";
	}

	/**
	 * BUG-0360 (proposal §5.3: an empty slot stays on the list until someone records Given or Not given): the past
	 * slots of the chain's earlier orders, within the look-back ({@code from}, at most late_entry_max_hours back) and
	 * before each order ended, with no record on any order of the chain and not a slot of a later order. Marked
	 * {@code earlierOrder} with that order's uuid. Not recorded = the next dose time of the medicine (any order of the
	 * chain) has come. DRAFT (DEFERRED 2026-12-23 BUG-0360). BUG-0364: a slot still in its window at the renewal is
	 * listed as the item's own ({@link MarSchedule.Slot#openAtRenewal}, recorded or not), or not at all when the
	 * active order's own slot within half its interval covers it ({@link #openSlotOwner}).
	 */
	List<MarSchedule.Slot> earlierSlots(MarConfig c, List<DrugOrder> lineage, List<MarSchedule.Record> rs, Date from,
	        Date now) {
		List<MarSchedule.Slot> out = new ArrayList<MarSchedule.Slot>();
		Date lo = new Date(Math.max(from.getTime(), now.getTime() - c.lateEntryMaxHours * 3600000L));
		List<MarSchedule.Plan> plans = new ArrayList<MarSchedule.Plan>();
		List<Date> stops = new ArrayList<Date>();
		for (int k = 0; k < lineage.size(); k++) {
			plans.add(plan(c, lineage.get(k)));
			stops.add(k == 0 ? lineage.get(0).getEffectiveStopDate() : endFor(lineage.get(k), lineage.get(k - 1), now));
		}
		for (int k = 1; k < lineage.size(); k++) {
			DrugOrder e = lineage.get(k);
			MarSchedule.Plan p = plans.get(k);
			if (Boolean.TRUE.equals(e.getVoided()) || e.isActive(now) || p.kind != MarSchedule.Kind.SCHEDULED
			        || !stops.get(k).after(lo)) {
				continue;
			}
			for (MarSchedule.Slot s : MarSchedule.status(c, p, e.getEffectiveStartDate(), stops.get(k), lo, now, now, rs)) {
				if (laterOrderSlot(c, lineage, plans, stops, k, s.scheduled)) {
					continue;
				}
				// BUG-0364: a slot still in its window at the renewal is the active order's (listed once, as its own,
				// recorded or not); covered by the active order's own nearby slot = not listed
				Date owner = openSlotOwner(c, lineage, k, s.scheduled, now);
				boolean taken = owner != null && owner.getTime() == s.scheduled.getTime();
				if ((owner != null && !taken) || (!taken && s.record != null)) {
					continue;
				}
				if (MarSchedule.OVERDUE.equals(s.status)) {
					Date next = null;
					for (int j = k; j >= 0; j--) {
						Date x = MarSchedule.nextSlot(c, plans.get(j), lineage.get(j).getEffectiveStartDate(), stops.get(j),
						    s.scheduled);
						if (x != null && (next == null || x.before(next))) {
							next = x;
						}
					}
					s.notRecorded = next != null && !now.before(new Date(next.getTime() - p.windowMinutes * 60000L));
				}
				if (taken) {
					s.openAtRenewal = true; // own slot of the item: its order, dose, units and route (REST as any own slot)
					out.add(s);
					continue;
				}
				s.earlierOrder = true;
				s.orderUuid = e.getUuid();
				s.orderNumber = e.getOrderNumber();
				s.sourceOrder = e; // BUG-0361: the slot shows the earlier order's dose
				out.add(s);
			}
		}
		return out;
	}

	/** A slot of a later order of the chain at the same time (that order lists it itself). */
	static boolean laterOrderSlot(MarConfig c, List<DrugOrder> lineage, List<MarSchedule.Plan> plans, List<Date> stops,
	        int k, Date sched) {
		for (int j = 0; j < k; j++) {
			if (MarSchedule.isSlot(c, plans.get(j), lineage.get(j).getEffectiveStartDate(), stops.get(j), sched)) {
				return true;
			}
		}
		return false;
	}

	/** GP: path of the HMAC key shared with ai-gateway /v1/med-label (SEC-1553). */
	public static final String GP_LABEL_TOKEN_KEY_FILE = "agenticmrsepisodes.mar.labelTokenKeyFile";

	/** Used nonces are kept this long (a token is accepted for 5 minutes only). */
	static final long NONCE_KEEP_HOURS = 24;

	/** Seam: the label-token key (null = not configured: every label check is not_done). Never logged. */
	// SEC[P3|SECRETS|SEC-1562]: one static HMAC key shared by ai-gateway and the backend (file path from a global property, read on each labelled dose save): no key id in the token, so rotation is a hard cut-over (tokens of the old key fail = not_done for up to 5 min), and any admin who can change the global property can point it at another readable file. Add a key id + two-key overlap and pin the path in deployment config, not a GP, before production (owner: setup + schema)
	protected byte[] labelTokenKey() {
		String path = globalProperty(GP_LABEL_TOKEN_KEY_FILE);
		if (path == null || path.trim().isEmpty()) {
			return null;
		}
		try {
			return MarLabelToken.keyFrom(java.nio.file.Files.readAllBytes(java.nio.file.Paths.get(path.trim())));
		}
		catch (java.io.IOException | RuntimeException e) {
			return null;
		}
	}

	/** Seam: records the nonce as used; false = used before (replay). */
	protected boolean useNonce(MarLabelToken.Verified v, User me, Date now) {
		return dao.useNonce(v.nonce, me.getUserId(), new Date(v.iat * 1000L), now,
		    new Date(now.getTime() - NONCE_KEEP_HOURS * 3600000L));
	}

	/**
	 * TASK-0075 + SEC-1553: the label check of a dose. Obs 118 carries {@code {"token": "<signed extraction>"}} from
	 * ai-gateway {@code /v1/med-label}; any other key in it is ignored. The label, legible, engine and model are taken
	 * ONLY from the verified token (MAC, user = me, issued ≤ 5 min ago, nonce used once). No token, an invalid one or a
	 * replay = not_done (never match), with the reason in the label fields and warning LABEL_TOKEN_INVALID. SEC-1563
	 * (1.7.4): the token (v2) is bound to an order and a patient; a token taken for another order or patient (or with
	 * neither) = not_done with warning LABEL_TOKEN_CONTEXT, checked before the nonce is used. Obs 118 then stores the
	 * canonical signed label + nonce / iat / img (audit), or is dropped.
	 */
	void labelCheck(Dose d, MarConfig c, Facts f, Set<String> warnings) {
		Obs extracted = d.m(MarConcepts.LABEL_EXTRACTED);
		boolean given = MarConcepts.GIVEN.equals(d.outcome);
		String result = MarLabelCheck.NOT_DONE;
		String tokenProblem = null;
		boolean contextProblem = false;
		MarLabelCheck.Result r = null;
		MarLabelCheck.Label label = null;
		String storedText = null; // written only once every check below has passed (a refused save keeps the token)
		if (extracted != null && extracted.getValueText() != null && !extracted.getValueText().trim().isEmpty()) {
			String token = tokenOf(extracted.getValueText());
			if (token == null) {
				tokenProblem = "no signed token";
			} else {
				User me = currentUser();
				Date now = now();
				try {
					// BUG-0365 (SEC-1593): the token is checked against the order the client NAMED, while the dose may be stored on
					// another order of the same chain (same patient + drug concept). The stored label keeps the token's order
					// (takenForOrder, see stored()); the dose's own order is obs.order.
					MarLabelToken.Verified v = MarLabelToken.verify(token, labelTokenKey(), me == null ? null : me.getUuid(),
					    now.getTime() / 1000L, d.namedOrderUuid != null ? d.namedOrderUuid
					            : d.order == null ? null : d.order.getUuid(),
					    d.patient == null ? null : d.patient.getUuid());
					label = MarLabelCheck.parse(v.labelCheckJson(), c);
					if (!useNonce(v, me, now)) {
						throw new MarLabelToken.Invalid("token already used");
					}
					r = MarLabelCheck.compare(label, orderFacts(d, c, f), c);
					result = r.result;
					storedText = stored(label, v);
				}
				catch (MarLabelToken.Invalid e) {
					tokenProblem = e.getMessage();
					contextProblem = e instanceof MarLabelToken.ContextMismatch;
					label = null;
				}
				catch (IllegalArgumentException e) {
					tokenProblem = "signed label has a bad shape (" + e.getMessage() + ")";
					label = null;
				}
			}
		}
		if (tokenProblem != null) {
			warnings.add(contextProblem ? "LABEL_TOKEN_CONTEXT" : "LABEL_TOKEN_INVALID");
		}
		if (!given && MarLabelCheck.NOT_DONE.equals(result)) {
			finishExtracted(d, storedText);
			return;
		}
		member(d, MarConcepts.LABEL_RESULT).setValueCoded(concept(resultConcept(result)));
		if (r != null) {
			member(d, MarConcepts.LABEL_FIELDS).setValueText(r.fieldsText());
			String engine = (label.engine == null ? "unknown engine" : label.engine)
			        + (label.model == null ? "" : " / " + label.model);
			member(d, MarConcepts.LABEL_ENGINE).setValueText(engine);
			warnings.add("LABEL_" + result.toUpperCase(Locale.ROOT));
		} else if (tokenProblem != null) {
			member(d, MarConcepts.LABEL_FIELDS).setValueText("not compared: label check not verified (" + tokenProblem + ")");
		}
		if (!given) {
			finishExtracted(d, storedText);
			return;
		}
		if (MarLabelCheck.MISMATCH.equals(result)) {
			if (!MarConcepts.LABEL_OVERRIDE_CHECKED.equals(d.coded(MarConcepts.LABEL_OVERRIDE))
			        || d.text(MarConcepts.LABEL_OVERRIDE_NOTE) == null) {
				throw fail(CODE_LABEL_MISMATCH, "The label does not match the order (" + String.join(", ", r.mismatched)
				        + "). Retake the photo, don't give it, or choose \"I checked, it's correct\" and add the reason.");
			}
		} else if (MarLabelCheck.UNREADABLE.equals(result)) {
			if (d.text(MarConcepts.LABEL_OVERRIDE_NOTE) == null) {
				throw fail(CODE_LABEL_UNREADABLE, "The label could not be read (" + String.join(", ", r.unreadable)
				        + "). Retake the photo, or add the reason to give it without the label check.");
			}
		} else if (MarLabelCheck.NOT_DONE.equals(result) && f.highAlert
		        && MarConfig.MODE_AI_LABEL.equals(c.secondCheckMode) && d.text(MarConcepts.LABEL_OVERRIDE_NOTE) == null) {
			// proposal R7 (approved): the step must be done and recorded; skipping needs a reason (obs 121)
			throw fail(CODE_LABEL_REQUIRED, "High-alert medicine (" + String.join(", ", f.highAlertClasses) + "). Check "
			        + "the label with a photo"
			        + (tokenProblem == null ? "" : " (the last check could not be verified: " + tokenProblem + ")")
			        + ", or add the reason to skip the check.");
		}
		finishExtracted(d, storedText);
	}

	/**
	 * Only once the dose passes: obs 118 becomes the verified, canonical label (or is dropped: unverified label text is
	 * never stored). A refused save leaves the client's value as sent, so the corrected retry carries the same token.
	 */
	void finishExtracted(Dose d, String storedText) {
		Obs extracted = d.m(MarConcepts.LABEL_EXTRACTED);
		if (storedText != null && extracted != null) {
			extracted.setValueText(storedText);
		} else {
			drop(d, MarConcepts.LABEL_EXTRACTED);
		}
	}

	/** The "token" text of the obs 118 JSON object, or null (no token / not an object: never a 400). */
	@SuppressWarnings("unchecked")
	static String tokenOf(String json) {
		try {
			Object m = new com.fasterxml.jackson.databind.ObjectMapper().readValue(json, Map.class);
			Object t = m instanceof Map ? ((Map<String, Object>) m).get("token") : null;
			return t instanceof String && !((String) t).isEmpty() ? (String) t : null;
		}
		catch (java.io.IOException e) {
			return null;
		}
	}

	/** Stored obs 118 value: the canonical signed label + nonce, iat, img, takenForOrder (the token's order uuid; sorted keys). */
	@SuppressWarnings("unchecked")
	static String stored(MarLabelCheck.Label label, MarLabelToken.Verified v) {
		try {
			com.fasterxml.jackson.databind.ObjectMapper om = new com.fasterxml.jackson.databind.ObjectMapper();
			Map<String, Object> m = new java.util.TreeMap<String, Object>(om.readValue(label.canonicalJson, Map.class));
			m.put("nonce", v.nonce);
			m.put("iat", v.iat);
			m.put("img", v.img);
			if (v.order != null) {
				m.put("takenForOrder", v.order); // BUG-0365 (SEC-1593): the order the photo was taken for (signed in the token)
			}
			return om.writeValueAsString(m);
		}
		catch (java.io.IOException e) {
			return label.canonicalJson;
		}
	}

	static String resultConcept(String result) {
		if (MarLabelCheck.MATCH.equals(result)) {
			return MarConcepts.LABEL_MATCH;
		}
		if (MarLabelCheck.MISMATCH.equals(result)) {
			return MarConcepts.LABEL_MISMATCH;
		}
		if (MarLabelCheck.UNREADABLE.equals(result)) {
			return MarConcepts.LABEL_UNREADABLE;
		}
		return MarConcepts.LABEL_NOT_DONE;
	}

	MarLabelCheck.OrderFacts orderFacts(Dose d, MarConfig c, Facts f) {
		MarLabelCheck.OrderFacts o = new MarLabelCheck.OrderFacts();
		o.drugNames.addAll(f.productNames);
		if (f.ingredientNames.size() == 1) {
			o.drugNames.addAll(f.ingredientNames.get(0)); // a single-ingredient drug: its ingredient name is its name
		} else if (f.ingredientNames.size() > 1) {
			o.ingredients.addAll(f.ingredientNames); // a combination: one ingredient alone never matches (SEC-1554 b)
		}
		Drug drug = d.order.getDrug();
		if (drug != null) {
			o.strength = drug.getStrength();
			o.formNames.addAll(names(drug.getDosageForm()));
			if (f.ingredientNames.size() > 1 && drug.getIngredients() != null) {
				// 1.7.2: per-ingredient strengths, used when the drug's strength text cannot be read as a combination;
				// one unreadable ingredient strength = none (MarLabelCheck then says unreadable, never match)
				for (DrugIngredient i : drug.getIngredients()) {
					String s = i == null ? null : MarLabelCheck.ingredientStrength(i.getStrength(), names(i.getUnits()));
					if (s == null) {
						o.ingredientStrengths.clear();
						break;
					}
					o.ingredientStrengths.add(s);
				}
			}
		}
		o.routeNames.addAll(names(d.order.getRoute()));
		if (d.patient.getNames() != null) {
			for (PersonName n : d.patient.getNames()) {
				if (!Boolean.TRUE.equals(n.getVoided())) {
					o.patientNames.add(new String[] { n.getGivenName(), n.getMiddleName(), n.getFamilyName() });
				}
			}
		}
		if (d.patient.getIdentifiers() != null) {
			for (PatientIdentifier i : d.patient.getIdentifiers()) {
				if (!Boolean.TRUE.equals(i.getVoided()) && i.getIdentifier() != null) {
					o.patientIdentifiers.add(i.getIdentifier());
				}
			}
		}
		o.onDate = MarLabelCheck.dateIn(d.actual, c);
		return o;
	}

	// ── completing the record ──────────────────────────────────────────────────────────────────────────────────

	/** Server-written members + every member normalised to the order, the patient, the dose time and the location. */
	void complete(Dose d, MarConfig c, String timing, Set<String> warnings) {
		if (timing != null) {
			member(d, MarConcepts.TIMING).setValueCoded(concept(timing));
		}
		if (!warnings.isEmpty()) {
			member(d, MarConcepts.WARNINGS).setValueText(String.join(";", warnings));
		}
		for (Obs o : withGroup(d)) {
			o.setOrder(d.order);
			o.setPerson(d.patient);
			o.setObsDatetime(d.actual);
			o.setEncounter(d.encounter);
			if (d.encounter.getLocation() != null) {
				o.setLocation(d.encounter.getLocation());
			}
		}
	}

	/** The member for a server-written question (client copies were dropped first, so this is always new). */
	Obs member(Dose d, String uuid) {
		Obs o = d.m(uuid);
		return o != null ? o : newMember(d, uuid);
	}

	Obs newMember(Dose d, String uuid) {
		Obs o = new Obs();
		o.setConcept(concept(uuid));
		o.setPerson(d.patient);
		o.setObsDatetime(d.actual);
		o.setEncounter(d.encounter);
		o.setOrder(d.order);
		d.group.addGroupMember(o);
		d.members.put(uuid, o);
		return o;
	}

	void drop(Dose d, String uuid) {
		Obs o = d.members.remove(uuid);
		if (o != null) {
			d.group.removeGroupMember(o);
		}
	}

	// ── edits, voids ───────────────────────────────────────────────────────────────────────────────────────────

	/** Seam: the stored state of an encounter (null = not stored yet). */
	protected MarDao.SavedEncounter saved(Encounter e, boolean details) {
		return e == null || e.getEncounterId() == null ? null : dao.savedEncounter(e.getEncounterId(), details);
	}

	@Override
	public boolean isDoseRecord(Encounter e) {
		if (e == null) {
			return false;
		}
		if (isMarType(e)) {
			return true;
		}
		MarDao.SavedEncounter s = saved(e, false);
		return s != null && MarConcepts.ENCOUNTER_TYPE.equals(s.typeUuid);
	}

	@Override
	public int classifyEncounterSave(Encounter e) {
		if (e == null) {
			return SAVE_OTHER;
		}
		User me = currentUser();
		if (me != null && isSystem(me)) {
			return isMarType(e) ? SAVE_DOSE : SAVE_OTHER; // daemon saves pass; core's nested obs saves of a dose too
		}
		// SEC-1580/1581: the stored row, read on a separate connection, compared with the incoming (unflushed) object
		MarDao.SavedEncounter s = saved(e, true);
		boolean wasDose = s != null && MarConcepts.ENCOUNTER_TYPE.equals(s.typeUuid);
		boolean isDose = isMarType(e);
		if (wasDose || isDose) {
			if (s != null) {
				// SEC-1552 (2) and (3): never retyped out of or into the medicine dose record type
				if (wasDose != isDose) {
					throw fail(CODE_NO_EDIT, wasDose ? "A dose record cannot be changed to another kind of record. Mark "
					        + "it as entered in error and record the dose again." : "A record cannot be turned into a "
					        + "medicine dose record. Record the dose as a new record.");
				}
				checkExistingEdit(e, s);
				return SAVE_DOSE;
			}
			return SAVE_NEW_DOSE;
		}
		checkNotDose(e);
		return SAVE_OTHER;
	}

	@Override
	public Object enforceNewDose(Encounter e, DoseSave save) throws Throwable {
		checkSave(e);
		return save.proceed();
	}

	/**
	 * {@link #classifyEncounterSave} + {@link #checkSave} for a new dose, in one call (tests; the guard uses
	 * {@link #enforceNewDose} so the checks and core's save share one transaction).
	 *
	 * @return true when the encounter is a dose record
	 */
	public boolean checkEncounterSave(Encounter e) {
		int k = classifyEncounterSave(e);
		if (k == SAVE_NEW_DOSE) {
			checkSave(e);
		}
		return k != SAVE_OTHER;
	}

	/**
	 * SEC-1551: a record of another type never carries the dose fields, and no obs points at another patient's order
	 * (core's ObsValidator does not check obs.order against the person).
	 */
	void checkNotDose(Encounter e) {
		for (Obs o : allObs(e)) {
			if (!Boolean.TRUE.equals(o.getVoided())) {
				checkObsBinding(o, e.getPatient());
			}
		}
	}

	@Override
	public void checkObsOutsideDose(Obs o) {
		if (o == null) {
			return;
		}
		User me = currentUser();
		if (me != null && isSystem(me)) {
			return;
		}
		java.util.ArrayDeque<Obs> todo = new java.util.ArrayDeque<Obs>();
		todo.add(o);
		Set<Obs> seen = Collections.newSetFromMap(new java.util.IdentityHashMap<Obs, Boolean>());
		while (!todo.isEmpty()) {
			Obs x = todo.removeFirst();
			if (!seen.add(x)) {
				continue;
			}
			if (!Boolean.TRUE.equals(x.getVoided())) {
				checkObsBinding(x, null);
			}
			if (x.getGroupMembers(true) != null) {
				todo.addAll(x.getGroupMembers(true));
			}
		}
	}

	/** One obs outside a dose record: no dose concept; its order (if any) is its own person's (and the patient's). */
	void checkObsBinding(Obs o, Person patient) {
		String cu = o.getConcept() == null ? null : o.getConcept().getUuid();
		if (MarConcepts.GROUP.equals(cu) || MarConcepts.MEMBERS.contains(cu)) {
			throw fail(CODE_INVALID, "Medicine dose fields can only be saved in a 'Medication administration' record "
			        + "(record the dose from the medicines list). Nothing was saved.");
		}
		Order order = o.getOrder();
		if (order != null && order.getPatient() != null) {
			Person who = o.getPerson() != null ? o.getPerson() : patient;
			if ((who != null && !samePatient(who, order.getPatient()))
			        || (patient != null && !samePatient(patient, order.getPatient()))) {
				throw fail(CODE_INVALID, "This observation points at another patient's order. Nothing was saved.");
			}
		}
	}

	/**
	 * R15 + SEC-1552: an existing dose record is never edited. Compared with the stored row (not the incoming object):
	 * type (checked by the caller), patient, visit, dose time, location, form, voided state, the set of obs (none added,
	 * removed or changed: {@link Obs#isDirty()}) and the set of providers. No orders, diagnoses or conditions. The only
	 * change is a void with a reason (EncounterService.voidEncounter, {@link #checkVoid}).
	 */
	void checkExistingEdit(Encounter e, MarDao.SavedEncounter s) {
		String again = "A dose record cannot be changed. Mark it as entered in error and record the dose again.";
		if (s == null) {
			throw fail(CODE_NO_EDIT, again);
		}
		if (s.voided != Boolean.TRUE.equals(e.getVoided())) {
			throw fail(CODE_NO_EDIT, s.voided ? "A dose record cannot be restored (unvoided). Record the dose again."
			        : "Use 'entered in error' (with a reason) to remove a dose record.");
		}
		if (!equal(s.patientId, e.getPatient() == null ? null : e.getPatient().getPatientId())
		        || !equal(s.visitId, e.getVisit() == null ? null : e.getVisit().getVisitId())
		        || !equal(s.locationId, e.getLocation() == null ? null : e.getLocation().getLocationId())
		        || !equal(s.formId, e.getForm() == null ? null : e.getForm().getFormId())
		        || !sameInstant(s.datetime, e.getEncounterDatetime())) {
			throw fail(CODE_NO_EDIT, again);
		}
		if (hasLive(e.getOrders()) || hasLive(e.getDiagnoses()) || hasLive(e.getConditions())) {
			throw fail(CODE_NO_EDIT, "A dose record cannot hold orders, diagnoses or conditions. " + again);
		}
		Set<Integer> live = new HashSet<Integer>();
		for (Obs o : allObs(e)) {
			if (Boolean.TRUE.equals(o.getVoided())) {
				continue;
			}
			if (o.getObsId() == null || o.isDirty()) {
				throw fail(CODE_NO_EDIT, again);
			}
			live.add(o.getObsId());
		}
		if (!live.equals(s.obsIds)) {
			throw fail(CODE_NO_EDIT, again);
		}
		Set<String> eps = new HashSet<String>();
		for (EncounterProvider ep : providers(e)) {
			if (ep.getEncounterProviderId() == null) {
				throw fail(CODE_NO_EDIT, again);
			}
			eps.add(ep.getEncounterProviderId() + ":" + (ep.getProvider() == null ? null : ep.getProvider().getProviderId())
			        + ":" + (ep.getEncounterRole() == null ? null : ep.getEncounterRole().getEncounterRoleId()));
		}
		if (!eps.equals(s.providers)) {
			throw fail(CODE_NO_EDIT, again);
		}
	}

	static boolean equal(Object a, Object b) {
		return a == null ? b == null : a.equals(b);
	}

	/** Same second (the DB stores datetime without milliseconds). */
	static boolean sameInstant(Date a, Date b) {
		if (a == null || b == null) {
			return a == b;
		}
		return a.getTime() / 1000L == b.getTime() / 1000L;
	}

	/** Any non-voided element (orders, diagnoses, conditions all extend BaseOpenmrsData). */
	static boolean hasLive(Collection<? extends org.openmrs.BaseOpenmrsData> items) {
		if (items != null) {
			for (org.openmrs.BaseOpenmrsData x : items) {
				if (x != null && !Boolean.TRUE.equals(x.getVoided())) {
					return true;
				}
			}
		}
		return false;
	}

	@Override
	public void checkVoid(Encounter e, String reason) {
		if (e == null || !isMarType(e) || Boolean.TRUE.equals(e.getVoided())) {
			return;
		}
		User me = currentUser();
		if (me == null) {
			throw new APIAuthenticationException("not logged in");
		}
		if (isSystem(me)) {
			return;
		}
		if (reason == null || reason.trim().isEmpty()) {
			throw fail(CODE_REASON, "Give the reason the dose record is in error.");
		}
		MarConfig c = configOrFail();
		boolean own = false;
		for (EncounterProvider ep : providers(e)) {
			if (ep.getEncounterRole() != null && MarConcepts.ROLE_ADMINISTERED_BY.equals(ep.getEncounterRole().getUuid())
			        && ep.getProvider() != null && ep.getProvider().getPerson() != null && me.getPerson() != null
			        && samePatient(ep.getProvider().getPerson(), me.getPerson())) {
				own = true;
			}
		}
		Date created = e.getDateCreated();
		boolean recent = created != null && now().getTime() - created.getTime() <= c.ownCorrectionHours * 3600000L;
		if (own && recent) {
			if (!hasPrivilege(MarConcepts.PRIV_ADMINISTER)) {
				throw new APIAuthenticationException("Privilege required: " + MarConcepts.PRIV_ADMINISTER);
			}
			return;
		}
		if (!hasPrivilege(MarConcepts.PRIV_CORRECT)) {
			throw new APIAuthenticationException("Privilege required: " + MarConcepts.PRIV_CORRECT + " (someone else's "
			        + "dose record, or your own after " + c.ownCorrectionHours + " hours)");
		}
	}

	@Override
	public void refuse(String operation) {
		User me = currentUser();
		if (me != null && isSystem(me)) {
			return;
		}
		throw fail(CODE_NO_EDIT, "A dose record cannot be " + operation + ". Mark it as entered in error and record the "
		        + "dose again.");
	}

	// ── records + due list ─────────────────────────────────────────────────────────────────────────────────────

	/** Non-voided dose records per order id (locking read in the save path). */
	Map<Integer, List<MarSchedule.Record>> records(List<DrugOrder> orders, boolean lock) {
		Map<Integer, List<MarSchedule.Record>> out = new HashMap<Integer, List<MarSchedule.Record>>();
		List<Integer> ids = new ArrayList<Integer>();
		Map<Integer, DrugOrder> byId = new HashMap<Integer, DrugOrder>();
		for (DrugOrder o : orders) {
			ids.add(o.getOrderId());
			byId.put(o.getOrderId(), o);
			out.put(o.getOrderId(), new ArrayList<MarSchedule.Record>());
		}
		Concept group = concept(MarConcepts.GROUP), outcome = concept(MarConcepts.OUTCOME),
		        sched = concept(MarConcepts.SCHEDULED_TIME);
		if (group == null || outcome == null || sched == null) {
			return out;
		}
		Map<Integer, String> outcomes = new HashMap<Integer, String>();
		outcomes.put(id(MarConcepts.GIVEN), MarSchedule.GIVEN);
		outcomes.put(id(MarConcepts.NOT_GIVEN), MarSchedule.NOT_GIVEN);
		outcomes.put(id(MarConcepts.HELD), MarSchedule.HELD);
		org.openmrs.EncounterType marType = dao.find(org.openmrs.EncounterType.class, MarConcepts.ENCOUNTER_TYPE);
		if (marType == null || marType.getEncounterTypeId() == null) {
			return out;
		}
		// SEC-1551: records are read per patient, only from that patient's Medication administration encounters
		Map<Integer, List<Integer>> idsByPatient = new LinkedHashMap<Integer, List<Integer>>();
		for (DrugOrder o : orders) {
			Integer pid = o.getPatient() == null ? null : o.getPatient().getPersonId();
			if (pid == null) {
				continue;
			}
			if (!idsByPatient.containsKey(pid)) {
				idsByPatient.put(pid, new ArrayList<Integer>());
			}
			idsByPatient.get(pid).add(o.getOrderId());
		}
		List<MarDao.RecordRow> rows = new ArrayList<MarDao.RecordRow>();
		for (Map.Entry<Integer, List<Integer>> p : idsByPatient.entrySet()) {
			rows.addAll(dao.records(p.getValue(), group.getConceptId(),
			    java.util.Arrays.asList(outcome.getConceptId(), sched.getConceptId()), marType.getEncounterTypeId(),
			    p.getKey(), lock));
		}
		Map<Integer, Object[]> byGroup = new LinkedHashMap<Integer, Object[]>();
		for (MarDao.RecordRow r : rows) {
			Object[] g = byGroup.get(r.groupId);
			if (g == null) {
				g = new Object[] { r.orderId, r.encounterUuid, r.actual, r.creator, null, null };
				byGroup.put(r.groupId, g);
			}
			if (r.questionId != null && r.questionId.equals(outcome.getConceptId())) {
				g[4] = outcomes.get(r.coded);
			} else if (r.questionId != null && r.questionId.equals(sched.getConceptId())) {
				g[5] = r.datetime;
			}
		}
		Map<Integer, String> names = new HashMap<Integer, String>();
		for (Object[] g : byGroup.values()) {
			if (g[4] == null || !out.containsKey(g[0])) {
				continue;
			}
			Integer creator = (Integer) g[3];
			if (!names.containsKey(creator)) {
				names.put(creator, userName(creator));
			}
			MarSchedule.Record rec = new MarSchedule.Record((String) g[1], (String) g[4], (Date) g[2], (Date) g[5],
			        names.get(creator));
			DrugOrder on = byId.get(g[0]);
			if (on != null) {
				rec.orderUuid = on.getUuid();
				rec.orderNumber = on.getOrderNumber();
			}
			out.get(g[0]).add(rec);
		}
		return out;
	}

	Integer id(String uuid) {
		Concept c = concept(uuid);
		return c == null ? null : c.getConceptId();
	}

	String userName(Integer userId) {
		User u = dao.getUser(userId);
		if (u == null || u.getPerson() == null || u.getPerson().getPersonName() == null) {
			return null;
		}
		return u.getPerson().getPersonName().getFullName();
	}

	static String who(MarSchedule.Record r) {
		return (r.by == null ? "" : " by " + r.by) + (r.earlierOrder ? " on the earlier order"
		        + (r.orderNumber == null ? "" : " " + r.orderNumber) + " (before it was renewed or changed)" : "");
	}

	static String fmt(Date d, ZoneId zone) {
		return d == null ? "?" : DateTimeFormatter.ofPattern("d MMM HH:mm", Locale.ENGLISH).format(d.toInstant().atZone(zone));
	}

	void requireRead(boolean ward) {
		for (String p : ward ? new String[] { "Get Orders", "Get Observations", "Get Patients" }
		        : new String[] { "Get Orders", "Get Observations" }) {
			if (!hasPrivilege(p)) {
				throw new APIAuthenticationException("Privilege required: " + p);
			}
		}
	}

	@Override
	public MarDue.PatientList getDueForPatient(Patient patient, Date from, Date to) {
		requireRead(false);
		return due(patient, from, to, now());
	}

	MarDue.PatientList due(Patient patient, Date from, Date to, Date now) {
		MarDue.PatientList out = new MarDue.PatientList();
		out.patient = patient;
		out.from = from;
		out.to = to;
		out.now = now;
		MarConfig c = getConfig();
		out.configured = c != null;
		if (c == null) {
			return out;
		}
		out.secondCheckMode = c.secondCheckMode;
		List<DrugOrder> orders = new ArrayList<DrugOrder>();
		List<DrugOrder> ended = new ArrayList<DrugOrder>(); // BUG-0352: stopped in the last 24 h (stop + order again)
		for (DrugOrder o : dao.getDrugOrdersSince(patient, new Date(now.getTime() - DOSE_COUNT_WINDOW_MS), now)) {
			if (o.isActive(now)) {
				orders.add(o);
			} else if (hasEnded(o, now)) {
				ended.add(o);
			}
		}
		// BUG-0352: each order with the earlier orders of its revision chain; one records read for all of them
		Map<Integer, List<DrugOrder>> lineages = new HashMap<Integer, List<DrugOrder>>();
		Map<Integer, DrugOrder> toRead = new LinkedHashMap<Integer, DrugOrder>();
		for (DrugOrder o : orders) {
			List<DrugOrder> l = lineage(o, now);
			lineages.put(o.getOrderId(), l);
			for (DrugOrder x : l) {
				toRead.put(x.getOrderId(), x);
			}
		}
		for (DrugOrder x : ended) {
			toRead.put(x.getOrderId(), x);
		}
		Allergies allergies = allergies(patient);
		if (allergies == null || Allergies.UNKNOWN.equals(allergies.getAllergyStatus())) {
			out.warnings.add("ALLERGIES_NOT_RECORDED");
		}
		if (patient.getBirthdate() != null && patient.getAge(now) != null && patient.getAge(now) < c.paedAgeYearsBelow) {
			out.warnings.add("PAEDIATRIC");
		}
		Map<Integer, List<MarSchedule.Record>> recs = records(new ArrayList<DrugOrder>(toRead.values()), false);
		Map<String, Integer> perConcept = new HashMap<String, Integer>();
		for (DrugOrder o : orders) {
			if (o.getConcept() != null) {
				Integer n = perConcept.get(o.getConcept().getUuid());
				perConcept.put(o.getConcept().getUuid(), n == null ? 1 : n + 1);
			}
		}
		for (DrugOrder o : orders) {
			MarDue.Item i = new MarDue.Item();
			i.order = o;
			i.plan = plan(c, o);
			Facts f = facts(c, o);
			i.highAlert = f.highAlert;
			i.highAlertClasses.addAll(f.highAlertClasses);
			if (i.highAlert) {
				i.warnings.add("HIGH_ALERT");
			}
			if (allergies != null && !Allergies.UNKNOWN.equals(allergies.getAllergyStatus())
			        && allergyMatch(allergies, f, c) != null) {
				i.allergyMatch = true;
				i.warnings.add("ALLERGY_MATCH");
			}
			List<DrugOrder> lineage = lineages.get(o.getOrderId());
			if (o.getConcept() != null && (perConcept.get(o.getConcept().getUuid()) > 1
			        || endedSameDrugGiven(o, ids(lineage), ended, recs, now))) {
				i.warnings.add("SAME_DRUG_OTHER_ORDER");
			}
			List<MarSchedule.Record> rs = chainRecords(lineage, recs); // BUG-0352: slot state + PRN state carry on
			for (MarSchedule.Record r : rs) {
				if (r.actual != null && !r.actual.before(new Date(from.getTime() - 86400000L)) && !r.actual.after(to)) {
					i.records.add(r);
				}
			}
			if (i.plan.kind == MarSchedule.Kind.PRN) {
				i.prn = MarSchedule.prn(i.plan, rs, now);
			} else if (i.plan.kind == MarSchedule.Kind.UNSCHEDULED) {
				i.warnings.add("NO_SET_TIMES");
			} else {
				i.slots.addAll(MarSchedule.status(c, i.plan, o.getEffectiveStartDate(), o.getEffectiveStopDate(), from, to,
				    now, rs));
			}
			if (i.plan.kind != MarSchedule.Kind.PRN && lineage.size() > 1) {
				// BUG-0360: the earlier orders' missed slots stay on the list (Overdue / Not recorded) after a renewal
				List<MarSchedule.Slot> earlier = earlierSlots(c, lineage, rs, from, now);
				if (!earlier.isEmpty()) {
					earlier.addAll(i.slots);
					Collections.sort(earlier, (x, y) -> x.scheduled.compareTo(y.scheduled));
					i.slots.clear();
					i.slots.addAll(earlier);
				}
			}
			out.items.add(i);
		}
		return out;
	}

	/** BUG-0352: an ended order of the same drug, outside the chain, with a Given in the last 24 h. */
	static boolean endedSameDrugGiven(DrugOrder o, Set<Integer> lineage, List<DrugOrder> ended,
	        Map<Integer, List<MarSchedule.Record>> recs, Date now) {
		for (DrugOrder x : ended) {
			if (!lineage.contains(x.getOrderId()) && sameOrderable(x, o)
			        && givenNear(merged(Collections.singletonList(x), recs), now)) {
				return true;
			}
		}
		return false;
	}

	@Override
	public List<MarDue.PatientList> getDueForLocation(Location location, Date from, Date to) {
		requireRead(true);
		Date now = now();
		Set<Integer> here = new HashSet<Integer>();
		java.util.ArrayDeque<Location> todo = new java.util.ArrayDeque<Location>();
		todo.add(location);
		while (!todo.isEmpty()) { // the ward and every child location (beds, bays), retired ones included
			Location l = todo.removeFirst();
			if (here.add(l.getLocationId()) && l.getChildLocations() != null) {
				todo.addAll(l.getChildLocations());
			}
		}
		Set<String> adt = csv(globalProperty(GP_ADT_TYPES));
		Set<String> discharge = csv(globalProperty(GP_DISCHARGE_TYPES));
		Set<String> types = new LinkedHashSet<String>(adt);
		types.addAll(discharge);
		Set<Integer> seenVisits = new HashSet<Integer>();
		Map<Integer, Patient> patients = new LinkedHashMap<Integer, Patient>();
		for (Encounter e : dao.adtEncountersOfActiveVisits(types, 20000)) {
			if (e.getVisit() == null || !seenVisits.add(e.getVisit().getVisitId())) {
				continue; // the newest ADT encounter of each active visit decides where the patient is
			}
			if (discharge.contains(e.getEncounterType().getUuid()) || e.getLocation() == null
			        || !here.contains(e.getLocation().getLocationId()) || e.getPatient() == null) {
				continue;
			}
			patients.put(e.getPatient().getPatientId(), e.getPatient());
			if (patients.size() >= MAX_WARD_PATIENTS) {
				break;
			}
		}
		List<MarDue.PatientList> out = new ArrayList<MarDue.PatientList>();
		for (Patient p : patients.values()) {
			out.add(due(p, from, to, now));
		}
		return out;
	}

	static Set<String> csv(String v) {
		Set<String> out = new LinkedHashSet<String>();
		if (v != null) {
			for (String s : v.split(",")) {
				if (!s.trim().isEmpty()) {
					out.add(s.trim());
				}
			}
		}
		return out;
	}

	/** Number text without a trailing ".0". */
	static String num(double d) {
		return d == Math.rint(d) ? String.valueOf((long) d) : String.valueOf(d);
	}
}

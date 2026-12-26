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
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.openmrs.Encounter;
import org.openmrs.EncounterProvider;
import org.openmrs.EncounterRole;
import org.openmrs.Obs;
import org.openmrs.Order;
import org.openmrs.Provider;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.Daemon;
import org.openmrs.api.impl.BaseOpenmrsService;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks;
import org.openmrs.module.agenticmrsepisodes.api.db.PendingOrderDao;
import org.springframework.validation.Errors;
import org.springframework.validation.MapBindingResult;

/** See {@link SupervisorService} and ADR 0016 for the rules. Reuses the cosigner look-ups of TASK-0070. */
public class SupervisorServiceImpl extends BaseOpenmrsService implements SupervisorService {

	static final String MSG_REQUIRED = "Choose your supervising doctor first. As a mid-level provider, your orders and "
	        + "notes are saved with a supervising doctor (encounter role \"" + ROLE_NAME + "\"); nothing was saved.";

	static final String MSG_NOT_CONFIGURED = "The \"" + ROLE_NAME + "\" encounter role is not set up (global property "
	        + GP_ENCOUNTER_ROLE + "), so orders and notes from mid-level providers cannot be saved yet. Ask your "
	        + "system administrator; nothing was saved.";

	private PendingOrderDao dao;

	public void setDao(PendingOrderDao dao) {
		this.dao = dao;
	}

	// ── protected seams so unit tests run without a Context ────────────────────────────────────────────────────

	protected User currentUser() {
		return Context.getAuthenticatedUser();
	}

	/** Daemon / scheduler / system saves are never enforced. */
	protected boolean isSystem(User user) {
		return Daemon.isDaemonThread() || Daemon.isDaemonUser(user);
	}

	protected boolean hasPrivilege(String privilege) {
		return Context.hasPrivilege(privilege);
	}

	/** Core semantics: any role or inherited role; a super user holds every privilege. */
	protected boolean userHasPrivilege(User user, String privilege) {
		return user.hasPrivilege(privilege);
	}

	/** Role closure WITHOUT the super-user shortcut ({@code hasRole(r)} is true for every role of a super user). */
	protected boolean userHasRole(User user, String role) {
		return user.hasRole(role, true);
	}

	protected boolean roleHasPrivilege(Role role, String privilege) {
		return role.hasPrivilege(privilege);
	}

	/** TASK-0083: the clock of the "Signed under my supervision" window. */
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

	/**
	 * BUG-0311: read from the database, never from {@code user.getUserProperty} (the session's sign-in copy, which does
	 * not see a change or clear made in another session).
	 */
	protected String userProperty(User user, String key) {
		return dao.getUserPropertyValue(user, key);
	}

	/**
	 * BUG-0311: written on a freshly loaded user (see {@link PendingOrderDao#getFreshUser}), not on the session's
	 * sign-in copy, so other properties changed elsewhere are not overwritten from a stale snapshot.
	 */
	protected void storeUserProperty(User user, String value) {
		writeUserProperty(dao.getFreshUser(user), USER_PROPERTY, value);
	}

	/** Core lets a user change their own properties without Edit Users (same as rememberCosigner / MySettings). */
	protected void writeUserProperty(User user, String key, String value) {
		if (value == null) {
			Context.getUserService().removeUserProperty(user, key);
		} else {
			Context.getUserService().setUserProperty(user, key, value);
		}
	}

	// ── rules ──────────────────────────────────────────────────────────────────────────────────────────────────

	User me() {
		User u = currentUser();
		if (u == null) {
			throw new APIAuthenticationException("not logged in");
		}
		return u;
	}

	@Override
	public boolean isMidLevel(User user) {
		return user != null && userHasRole(user, ROLE_MIDLEVEL);
	}

	boolean mine(Provider p, User me) {
		return p != null && me != null && PendingOrderServiceImpl.samePerson(p.getPerson(), me.getPerson());
	}

	/** The cosigner rule (Cosign Orders + Add Orders on a non-retired user of the person), minus mid-levels. */
	boolean eligible(Provider p) {
		if (p == null || Boolean.TRUE.equals(p.getRetired()) || p.getPerson() == null) {
			return false;
		}
		for (User u : dao.getUsersOf(p.getPerson())) {
			if (userHasPrivilege(u, PendingOrderService.PRIV_COSIGN)
			        && userHasPrivilege(u, PendingOrderService.PRIV_ADD_ORDERS) && !isMidLevel(u)) {
				return true;
			}
		}
		return false;
	}

	@Override
	public boolean isEligibleSupervisor(Provider provider) {
		return eligible(provider);
	}

	@Override
	public String roleLabel(Provider provider) {
		return provider == null || provider.getPerson() == null ? null
		        : PendingOrderServiceImpl.roleLabel(dao.getUsersOf(provider.getPerson()));
	}

	@Override
	public EncounterRole getSupervisorEncounterRole() {
		String gp = PendingOrderServiceImpl.trim(globalProperty(GP_ENCOUNTER_ROLE));
		EncounterRole r = gp == null ? null : dao.find(EncounterRole.class, gp);
		if (r == null) {
			r = dao.getEncounterRoleByName(ROLE_NAME);
		}
		return r == null || Boolean.TRUE.equals(r.getRetired()) ? null : r;
	}

	Set<String> noteTypes() {
		String gp = globalProperty(GP_NOTE_TYPES);
		String v = gp == null ? DEFAULT_NOTE_TYPES : gp; // a GP row with an empty value = no note type is enforced
		Set<String> out = new HashSet<String>();
		for (String s : v.split(",")) {
			if (!s.trim().isEmpty()) {
				out.add(s.trim());
			}
		}
		return out;
	}

	// ── search / me ────────────────────────────────────────────────────────────────────────────────────────────

	// SEC[P4|AUTHZ|SEC-1482]: any Add Orders holder can list eligible doctors by 2-letter name prefixes (name, provider identifier, organizational role label); same exposure as the cosigner picker (staff directory, not PHI). Re-rated P3 -> P4 by security 2026-12-19 (SEC-REVIEW-2026-12-19c): every role that can call it (doctor, mid-level, pharmacist, admin) already holds Get Providers, so stock GET /provider?q= lists all providers; only the eligibility / role label is new. Rate-limit with the rest of the API before production (owner: schema)
	@Override
	public List<Provider> searchCandidates(String query, int limit) {
		if (!hasPrivilege(PendingOrderService.PRIV_ADD_ORDERS)) {
			throw new APIAuthenticationException("Privilege required: " + PendingOrderService.PRIV_ADD_ORDERS);
		}
		String q = PendingOrderServiceImpl.normaliseQuery(query);
		User me = me();
		int max = limit <= 0 ? PendingOrderService.MAX_COSIGNERS : Math.min(limit, PendingOrderService.MAX_COSIGNERS);
		List<Role> roles = dao.getAllRoles();
		Collection<String> cos = PendingOrderServiceImpl.rolesGranting(roles, this::roleHasPrivilege,
		    PendingOrderService.PRIV_COSIGN);
		Collection<String> add = PendingOrderServiceImpl.rolesGranting(roles, this::roleHasPrivilege,
		    PendingOrderService.PRIV_ADD_ORDERS);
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
				// TASK-0085: a provider an admin deactivated / marked not credentialed is not offered as supervisor
				if (out.containsKey(key) || mine(p, me) || !eligible(p) || !CredentialChecks.canOrder(p)) {
					continue;
				}
				out.put(key, p);
			}
		}
		return new ArrayList<Provider>(out.values());
	}

	@Override
	public MySupervisor getMySupervisor() {
		User me = me();
		boolean required = isMidLevel(me);
		String stored = PendingOrderServiceImpl.trim(userProperty(me, USER_PROPERTY));
		if (stored == null) {
			return new MySupervisor(null, MySupervisor.NOT_SET, required);
		}
		Provider p = dao.find(Provider.class, stored);
		if (p == null || mine(p, me) || !eligible(p)) {
			return new MySupervisor(null, MySupervisor.NOT_ELIGIBLE, required);
		}
		return new MySupervisor(p, null, required);
	}

	@Override
	public MySupervisor setMySupervisor(String providerUuid) {
		User me = me();
		String uuid = PendingOrderServiceImpl.trim(providerUuid);
		if (uuid == null) {
			storeUserProperty(me, null);
			return new MySupervisor(null, MySupervisor.NOT_SET, isMidLevel(me));
		}
		Provider p = dao.find(Provider.class, uuid);
		if (p == null) {
			throw new ValidationException("unknown provider " + uuid);
		}
		if (mine(p, me)) {
			throw new ValidationException("you cannot be your own supervising doctor");
		}
		if (!eligible(p)) {
			throw new ValidationException(ineligibleMessage(p));
		}
		storeUserProperty(me, p.getUuid());
		return new MySupervisor(p, null, isMidLevel(me));
	}

	static String ineligibleMessage(Provider p) {
		String name = PendingOrderServiceImpl.trim(p == null ? null : displayName(p));
		return (name == null ? "This provider" : name) + " cannot be a supervising doctor (needs a doctor who holds "
		        + PendingOrderService.PRIV_COSIGN + " and " + PendingOrderService.PRIV_ADD_ORDERS
		        + " and is not a mid-level provider).";
	}

	static String displayName(Provider p) {
		if (p.getPerson() != null && p.getPerson().getPersonName() != null) {
			return p.getPerson().getPersonName().getFullName();
		}
		return p.getName();
	}

	@Override
	public Provider requireSupervisorFor(User user) {
		if (user == null || !isMidLevel(user)) {
			return null;
		}
		if (getSupervisorEncounterRole() == null) {
			throw failure(CODE_NOT_CONFIGURED, MSG_NOT_CONFIGURED);
		}
		String stored = PendingOrderServiceImpl.trim(userProperty(user, USER_PROPERTY));
		Provider p = stored == null ? null : dao.find(Provider.class, stored);
		if (p == null) {
			throw failure(CODE_REQUIRED, MSG_REQUIRED);
		}
		if (mine(p, user) || !eligible(p)) {
			throw failure(CODE_INELIGIBLE, ineligibleMessage(p) + " Choose another supervising doctor; nothing was saved.");
		}
		return p;
	}

	// ── TASK-0083: signed under my supervision (read only) ─────────────────────────────────────────────────────

	static final long DAY_MS = 24L * 60 * 60 * 1000;

	// SEC[P3|PHI-ACCESS|SEC-1828]: GET /supervisor/signed lists patient names / identifiers and order names of every encounter on which the caller's provider is recorded as supervising provider, gated by Get Encounters only (no Get Patients / Get Orders re-check, no patient-level access rule, no read audit row). Scope is the caller's own supervision, and that supervisor entry is chosen by the mid-level (SEC-1480: never attested), so a mid-level can make a patient appear on any eligible doctor's list. Add read auditing and a care-relationship / location scope before production (owner: schema + security)
	@Override
	public SupervisedPage getSignedUnderMySupervision(Date since, int startIndex, int limit) {
		User me = me();
		if (!hasPrivilege(PRIV_SIGNED_LIST)) {
			throw new APIAuthenticationException("Privilege required: " + PRIV_SIGNED_LIST);
		}
		Date now = now();
		Date floor = new Date(now.getTime() - SIGNED_MAX_DAYS * DAY_MS);
		Date from = since == null ? new Date(now.getTime() - SIGNED_DEFAULT_DAYS * DAY_MS) : since;
		if (from.before(floor)) {
			from = floor;
		}
		int start = Math.max(0, startIndex);
		int size = limit <= 0 ? SIGNED_PAGE : Math.min(limit, SIGNED_MAX_PAGE);
		EncounterRole role = getSupervisorEncounterRole();
		if (role == null) {
			return new SupervisedPage(Collections.<SupervisedEncounter> emptyList(), 0L, from, start, size, false);
		}
		List<Provider> mine = me.getPerson() == null ? Collections.<Provider> emptyList()
		        : dao.getProvidersOf(me.getPerson());
		if (mine == null || mine.isEmpty()) {
			return new SupervisedPage(Collections.<SupervisedEncounter> emptyList(), 0L, from, start, size, true);
		}
		long total = dao.countSupervisedEncounters(mine, role, from);
		List<SupervisedEncounter> out = new ArrayList<SupervisedEncounter>();
		if (total > start) {
			Set<String> notes = noteTypes();
			for (Encounter e : dao.listSupervisedEncounters(mine, role, from, start, size)) {
				out.add(new SupervisedEncounter(e, signers(e, role),
				        e.getEncounterType() != null && notes.contains(e.getEncounterType().getUuid())));
			}
		}
		return new SupervisedPage(out, total, from, start, size, true);
	}

	/** Non-voided encounter providers that are not in the supervisor role (the mid-level who signed). */
	static List<EncounterProvider> signers(Encounter e, EncounterRole role) {
		List<EncounterProvider> out = new ArrayList<EncounterProvider>();
		if (e.getEncounterProviders() != null) {
			for (EncounterProvider ep : e.getEncounterProviders()) {
				if (ep == null || Boolean.TRUE.equals(ep.getVoided()) || ep.getProvider() == null
				        || (ep.getEncounterRole() != null && sameRole(ep.getEncounterRole(), role))) {
					continue;
				}
				out.add(ep);
			}
		}
		return out;
	}

	// ── save enforcement ───────────────────────────────────────────────────────────────────────────────────────

	/** The signed-in user if the rule applies to them (a mid-level, not a daemon / system save), else null. */
	User enforcedUser() {
		User u = currentUser();
		if (u == null || isSystem(u) || !isMidLevel(u)) {
			return null;
		}
		return u;
	}

	/**
	 * Does this save sign clinical content that needs a supervisor? New (unsaved, not voided) orders always; a note
	 * encounter (GP note types) when it is new or gains new obs (an edit). Voided encounters (void path) never; obs-only
	 * encounters of other types (vitals, results, uploads, immunizations) never.
	 */
	boolean needsSupervisor(Encounter e) {
		if (e == null || Boolean.TRUE.equals(e.getVoided())) {
			return false;
		}
		if (e.getOrders() != null) {
			for (Order o : e.getOrders()) {
				if (o != null && o.getOrderId() == null && !Boolean.TRUE.equals(o.getVoided())) {
					return true;
				}
			}
		}
		// TASK-0074 / ADR 0018: a dose record (Medication administration) carries out an order that is already signed;
		// it is neither a note nor an order, so it never needs a supervisor, even if the GP lists the type by mistake.
		if (MarServiceImpl.isMarType(e)) {
			return false;
		}
		if (e.getEncounterType() == null || !noteTypes().contains(e.getEncounterType().getUuid())) {
			return false;
		}
		if (e.getEncounterId() == null) {
			return true;
		}
		for (Obs o : e.getAllObs(false)) {
			if (o.getObsId() == null) {
				return true;
			}
		}
		return false;
	}

	@Override
	public void checkEncounterSave(Encounter encounter) {
		User me = enforcedUser();
		if (me == null || !needsSupervisor(encounter)) {
			return;
		}
		requireSupervisorOn(encounter, me);
	}

	@Override
	public void checkNewOrder(Order order, Encounter encounter) {
		User me = enforcedUser();
		if (me == null) {
			return;
		}
		if (order != null && (order.getOrderId() != null || Boolean.TRUE.equals(order.getVoided()))) {
			return; // a re-save of an existing order (e.g. core's own updates), not a new signature
		}
		Encounter e = encounter != null ? encounter : order == null ? null : order.getEncounter();
		if (e == null) {
			return; // core refuses an order without an encounter itself
		}
		requireSupervisorOn(e, me);
	}

	/** An eligible provider in the supervisor role on the encounter, else 400 (not configured / ineligible / none). */
	// SEC[P2|AUTHZ|SEC-1480]: the supervisor is recorded, never attested: a mid-level can name any eligible doctor (no team / location / on-duty check, no notice to the doctor, no "Signed under my supervision" review), and the user property is the only session state (a stolen session can pick anyone). Eligibility is privilege-based, so admin accounts with a provider record (System Administrator, superusers) count as "supervising doctors"; and a POST /order into an EXISTING encounter passes on whatever supervisor that encounter already records (another mid-level's, or months old). Restrict eligibility to the clinical doctor role, notify the supervisor and scope it to the location / team before production (owner: schema + security; clinical governance = human approval)
	void requireSupervisorOn(Encounter e, User me) {
		EncounterRole role = getSupervisorEncounterRole();
		if (role == null) {
			throw failure(CODE_NOT_CONFIGURED, MSG_NOT_CONFIGURED);
		}
		Provider ineligible = null;
		if (e.getEncounterProviders() != null) {
			for (EncounterProvider ep : e.getEncounterProviders()) {
				if (ep == null || Boolean.TRUE.equals(ep.getVoided()) || ep.getEncounterRole() == null
				        || !sameRole(ep.getEncounterRole(), role) || ep.getProvider() == null) {
					continue;
				}
				if (!mine(ep.getProvider(), me) && eligible(ep.getProvider())) {
					return;
				}
				ineligible = ep.getProvider();
			}
		}
		if (ineligible != null) {
			throw failure(CODE_INELIGIBLE, ineligibleMessage(ineligible) + " Choose another supervising doctor; nothing "
			        + "was saved.");
		}
		throw failure(CODE_REQUIRED, MSG_REQUIRED);
	}

	static boolean sameRole(EncounterRole a, EncounterRole b) {
		if (a == b) {
			return true;
		}
		if (a.getEncounterRoleId() != null && b.getEncounterRoleId() != null) {
			return a.getEncounterRoleId().equals(b.getEncounterRoleId());
		}
		return a.getUuid() != null && a.getUuid().equals(b.getUuid());
	}

	/**
	 * 400 on every REST path: core REST answers a ValidationException with 400 and puts the global error's message in
	 * {@code error.globalErrors[0].message} (the phone shows it, utils/errors.ts); the module controllers use
	 * {@code getMessage()}. Errors must not be null (RestUtil.wrapValidationErrorResponse dereferences them).
	 */
	public static ValidationException failure(String code, String message) {
		Map<String, Object> target = new HashMap<String, Object>();
		Errors errors = new MapBindingResult(target, "encounter");
		errors.reject(code, message);
		return new ValidationException(message, errors);
	}
}

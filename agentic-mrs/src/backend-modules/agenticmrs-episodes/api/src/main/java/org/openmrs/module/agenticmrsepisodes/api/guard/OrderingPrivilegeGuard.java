/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.guard;

import org.aopalliance.intercept.MethodInterceptor;
import org.aopalliance.intercept.MethodInvocation;
import org.openmrs.Encounter;
import org.openmrs.EncounterProvider;
import org.openmrs.EncounterRole;
import org.openmrs.Order;
import org.openmrs.OrderGroup;
import org.openmrs.Provider;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Daemon;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.impl.SupervisorServiceImpl;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * TASK-0085 (ADR 0022): ordering is blocked only by an administrator, never by licence / DEA expiry (owner decision
 * 2026-12-24: expiry alerts only). A provider can order unless their provider record is retired ("Deactivated") or
 * their Provider attribute "Ordering Privileges" is {@code not_credentialed} ({@link CredentialChecks#orderingState}).
 * <p>
 * Registered in config.xml as {@code <advice>} on {@code org.openmrs.api.OrderService} and
 * {@code org.openmrs.api.EncounterService} (before SupervisorGuard, so a blocked supervising provider gets this
 * guard's message). Refuses, with a 400 {@link ValidationException} whose global error code is one of the
 * {@code CODE_*} below, a NEW, REVISE or RENEW order whose orderer is blocked, and one whose encounter records a blocked
 * "Supervising provider" (mid-level orders). DISCONTINUE always passes (stopping an order never adds risk). Paths:
 * <ul>
 * <li>{@code EncounterService.saveEncounter(Encounter)}: the encounter's new orders (REST POST /encounter, cosign).</li>
 * <li>{@code OrderService.saveOrder / saveRetrospectiveOrder(Order, OrderContext)}: REST POST /order.</li>
 * <li>{@code OrderService.saveOrderGroup(OrderGroup[, OrderContext])}: the group's new orders.</li>
 * </ul>
 * Never begins a transaction and never runs a query: the state is read from the providers already loaded with the
 * order / encounter (their attribute collection), so the caller's unsaved session is never flushed (1.7.3 lesson).
 * Re-saves of existing orders, voided orders and daemon saves pass through.
 */
// SEC[P3|AUDIT|SEC-1822]: a refused order attempt is only logged at WARN (provider uuid + code), not stored in an audit table; who tried to order while blocked is lost when the log rotates. Store refusals with the W-20 audit log before production (owner: schema + security)
// SEC[P3|AUTHZ|SEC-1823]: same coverage as SupervisorGuard (SEC-1481): orders created through fhir2 MedicationRequest / ServiceRequest writes or a VisitService cascade would bypass these proxies; the supervising-provider role is matched by its default uuid or name (the GP agenticmrsepisodes.supervisor.encounterRoleUuid is not read here, to avoid a query on the guard path). Re-check the fhir2 write paths with security before production (owner: schema + security)
public class OrderingPrivilegeGuard implements MethodInterceptor {

	private static final Logger log = LoggerFactory.getLogger(OrderingPrivilegeGuard.class);

	/** The orderer's provider record was retired by an administrator. */
	public static final String CODE_DEACTIVATED = "agenticmrs.ordering.providerDeactivated";

	/** The orderer is marked "not credentialed" for ordering by an administrator. */
	public static final String CODE_NOT_CREDENTIALED = "agenticmrs.ordering.providerNotCredentialed";

	/** A mid-level's order names a supervising provider who is blocked. */
	public static final String CODE_SUPERVISOR = "agenticmrs.ordering.supervisorNotPrivileged";

	/** Pending orders: the submitter is blocked (submit), or became blocked after submit (cosign warning). */
	public static final String CODE_SUBMITTER = "agenticmrs.ordering.submitterNotPrivileged";

	/** Pending orders: the cosigner is blocked. */
	public static final String CODE_COSIGNER = "agenticmrs.ordering.cosignerNotPrivileged";

	/** Seam for tests: daemon / scheduler saves are never enforced. */
	protected boolean isSystem() {
		return Daemon.isDaemonThread();
	}

	@Override
	public Object invoke(MethodInvocation invocation) throws Throwable {
		if (!isSystem()) {
			String m = invocation.getMethod().getName();
			Object[] a = invocation.getArguments();
			if ("saveEncounter".equals(m) && a.length == 1 && a[0] instanceof Encounter) {
				checkEncounter((Encounter) a[0]);
			} else if (("saveOrder".equals(m) || "saveRetrospectiveOrder".equals(m)) && a.length >= 1
			        && a[0] instanceof Order) {
				Order o = (Order) a[0];
				checkOrder(o, o.getEncounter());
			} else if ("saveOrderGroup".equals(m) && a.length >= 1 && a[0] instanceof OrderGroup) {
				OrderGroup g = (OrderGroup) a[0];
				if (g.getOrders() != null) {
					for (Order o : g.getOrders()) {
						checkOrder(o, o.getEncounter() != null ? o.getEncounter() : g.getEncounter());
					}
				}
			}
		}
		return invocation.proceed();
	}

	/** A new (unsaved, not voided) order that signs something: NEW, REVISE or RENEW (null action = NEW). */
	public static boolean isNewSignature(Order o) {
		return o != null && o.getOrderId() == null && !Boolean.TRUE.equals(o.getVoided())
		        && o.getAction() != Order.Action.DISCONTINUE;
	}

	/** The encounter's new signing orders: each orderer, then the encounter's supervising provider(s). */
	public static void checkEncounter(Encounter e) {
		if (e == null || Boolean.TRUE.equals(e.getVoided()) || e.getOrders() == null) {
			return;
		}
		boolean any = false;
		for (Order o : e.getOrders()) {
			if (isNewSignature(o)) {
				checkOrderer(o.getOrderer());
				any = true;
			}
		}
		if (any) {
			checkSupervisors(e);
		}
	}

	public static void checkOrder(Order o, Encounter e) {
		if (!isNewSignature(o)) {
			return;
		}
		checkOrderer(o.getOrderer());
		if (e != null) {
			checkSupervisors(e);
		}
	}

	static void checkOrderer(Provider p) {
		String state = CredentialChecks.orderingState(p);
		if (CredentialChecks.STATE_ACTIVE.equals(state)) {
			return;
		}
		boolean off = CredentialChecks.STATE_DEACTIVATED.equals(state);
		throw refuse(off ? CODE_DEACTIVATED : CODE_NOT_CREDENTIALED, p, name(p) + " can't sign new orders: "
		        + because(state) + ". Stopping an order still works. Nothing was saved.");
	}

	static void checkSupervisors(Encounter e) {
		if (e.getEncounterProviders() == null) {
			return;
		}
		for (EncounterProvider ep : e.getEncounterProviders()) {
			if (ep == null || Boolean.TRUE.equals(ep.getVoided()) || ep.getProvider() == null
			        || !isSupervisorRole(ep.getEncounterRole())) {
				continue;
			}
			String state = CredentialChecks.orderingState(ep.getProvider());
			if (!CredentialChecks.STATE_ACTIVE.equals(state)) {
				throw refuse(CODE_SUPERVISOR, ep.getProvider(), "Your supervising doctor " + name(ep.getProvider())
				        + " can't sign orders now: " + because(state)
				        + ". Choose another supervising doctor. Nothing was saved.");
			}
		}
	}

	/** "Supervising provider" by its default uuid or name (no GP read: no query on the guard path). */
	static boolean isSupervisorRole(EncounterRole r) {
		return r != null && (SupervisorService.DEFAULT_ENCOUNTER_ROLE_UUID.equals(r.getUuid())
		        || SupervisorService.ROLE_NAME.equals(r.getName()));
	}

	/** The plain reason for a blocked state; says "your clinic": a clinic admin or a credentialer did it. */
	public static String because(String state) {
		return CredentialChecks.STATE_DEACTIVATED.equals(state) ? "your clinic deactivated this provider record"
		        : "your clinic marked them not credentialed for ordering";
	}

	public static String name(Provider p) {
		String n = p == null ? null : CredentialingServiceImpl.displayName(p);
		return n == null || n.trim().isEmpty() ? "This provider" : n.trim();
	}

	/** 400 with the code as {@code error.globalErrors[0].code}; logged at WARN without names (SEC-1822). */
	public static ValidationException refuse(String code, Provider p, String message) {
		log.warn("ordering refused: {} provider={}", code, p == null ? null : p.getUuid());
		return SupervisorServiceImpl.failure(code, message);
	}
}

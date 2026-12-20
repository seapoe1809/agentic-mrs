/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.guard;

import java.util.ArrayDeque;
import java.util.Deque;

import org.aopalliance.intercept.MethodInterceptor;
import org.aopalliance.intercept.MethodInvocation;
import org.openmrs.Encounter;
import org.openmrs.Order;
import org.openmrs.OrderGroup;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService;

/**
 * TASK-0071 (ADR 0016): server enforcement of the supervising doctor for mid-level providers. Registered in
 * config.xml as {@code <advice>} on {@code org.openmrs.api.EncounterService} and {@code org.openmrs.api.OrderService}
 * (core adds it to the service proxies, OUTSIDE core's service transaction: the checks are SUPPORTS + read-only and
 * never begin, flush or commit a transaction on the caller's session, 1.7.3 / SEC-1580), so every caller is covered: REST /encounter
 * and /order, fhir2, the O3 desktop apps, and this module's cosign path. The rule itself is
 * {@link SupervisorService#checkEncounterSave} / {@link SupervisorService#checkNewOrder}:
 * <ul>
 * <li>{@code EncounterService.saveEncounter(Encounter)}: checked before the save.</li>
 * <li>{@code OrderService.saveOrder / saveRetrospectiveOrder (Order, OrderContext)}: a new order's encounter.</li>
 * <li>{@code OrderService.discontinueOrder(..., Encounter)}: the encounter the discontinuation goes into.</li>
 * <li>{@code OrderService.saveOrderGroup(OrderGroup[, OrderContext])}: new orders in the group, the group's encounter.</li>
 * </ul>
 * Core saves an encounter's new orders through {@code OrderService.saveOrder} from inside {@code saveEncounter}; those
 * nested calls are skipped for the encounter already being checked on this thread (one check per save). Everything
 * else (void, unvoid, purge, reads, other services) passes through untouched. Daemon / system saves and non-mid-level
 * users are no-ops inside the service.
 */
// SEC[P3|AUTHZ|SEC-1481]: covers the EncounterService.saveEncounter and OrderService save / discontinue proxies only. Bypasses that remain for a mid-level NOTE (orders cannot be created these ways): (1) ObsService.saveObs (REST POST /obs with an encounter) into a note encounter; (2) fhir2 4.3.0 Encounter create / update / patch and Observation create write through BaseFhirDao.createOrUpdate = Hibernate session.saveOrUpdate, never through EncounterService / ObsService (bytecode checked), so ADR 0016 §3 "covers fhir2" is wrong; (3) VisitService.saveVisit cascades of nested encounters. Re-checked by security 2026-12-19 (SEC-REVIEW-2026-12-19c): P3 kept, a deliberate hand-made bypass is attributable and the supervisor is only recorded (SEC-1480). Add an ObsService advice plus a Hibernate-level check (or deny fhir2 Encounter / Observation writes to mid-levels) before production (owner: schema)
public class SupervisorGuard implements MethodInterceptor {

	/** Encounters whose save is in progress (already checked) on this thread. */
	private static final ThreadLocal<Deque<Encounter>> CHECKED = new ThreadLocal<Deque<Encounter>>();

	/** Seam for tests. */
	protected SupervisorService rules() {
		return Context.getService(SupervisorService.class);
	}

	@Override
	public Object invoke(MethodInvocation invocation) throws Throwable {
		String m = invocation.getMethod().getName();
		Object[] a = invocation.getArguments();
		if ("saveEncounter".equals(m) && a.length == 1 && a[0] instanceof Encounter) {
			Encounter e = (Encounter) a[0];
			if (!inProgress(e)) {
				rules().checkEncounterSave(e);
			}
			Deque<Encounter> stack = CHECKED.get();
			if (stack == null) {
				stack = new ArrayDeque<Encounter>();
				CHECKED.set(stack);
			}
			stack.push(e);
			try {
				return invocation.proceed();
			}
			finally {
				stack.pop();
				if (stack.isEmpty()) {
					CHECKED.remove();
				}
			}
		}
		if (("saveOrder".equals(m) || "saveRetrospectiveOrder".equals(m)) && a.length >= 1 && a[0] instanceof Order) {
			Order o = (Order) a[0];
			if (!inProgress(o.getEncounter())) {
				rules().checkNewOrder(o, null);
			}
		} else if ("discontinueOrder".equals(m) && a.length == 5 && a[4] instanceof Encounter) {
			if (!inProgress((Encounter) a[4])) {
				rules().checkNewOrder(null, (Encounter) a[4]);
			}
		} else if ("saveOrderGroup".equals(m) && a.length >= 1 && a[0] instanceof OrderGroup) {
			OrderGroup g = (OrderGroup) a[0];
			if (!inProgress(g.getEncounter()) && g.getOrders() != null) {
				for (Order o : g.getOrders()) {
					rules().checkNewOrder(o, g.getEncounter());
				}
			}
		}
		return invocation.proceed();
	}

	static boolean inProgress(Encounter e) {
		Deque<Encounter> stack = CHECKED.get();
		if (e == null || stack == null) {
			return false;
		}
		for (Encounter x : stack) {
			if (x == e) {
				return true;
			}
		}
		return false;
	}
}

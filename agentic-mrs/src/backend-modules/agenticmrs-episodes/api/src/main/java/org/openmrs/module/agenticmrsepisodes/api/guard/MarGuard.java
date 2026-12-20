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
import org.openmrs.Obs;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.api.MarService;
import org.openmrs.module.agenticmrsepisodes.api.impl.MarServiceImpl;

/**
 * TASK-0074 (ADR 0018): the save guard of the medication administration record, the same mechanism as
 * {@link SupervisorGuard} (config.xml {@code <advice>}, every caller). Registered on
 * {@code org.openmrs.api.EncounterService} and {@code org.openmrs.api.ObsService}. Only encounters of type
 * "Medication administration" (and their obs) are affected.
 * <p>
 * <b>Transactions (1.7.3, SEC-1580/1581):</b> a config.xml advice wraps the service proxy, so it runs BEFORE core's
 * transaction begins, on the request's session that holds the REST-converted, still unflushed objects (an edited obs,
 * a retyped or re-timed encounter). The checks therefore never begin, commit or flush a transaction on that session:
 * {@link MarService#classifyEncounterSave} and the obs / void checks are SUPPORTS + read-only and compare with the
 * stored row read on a separate connection; a refusal throws before anything is written. Only a NEW dose runs in a
 * read-write transaction ({@link MarService#enforceNewDose}), and core's save runs inside it.
 * <ul>
 * <li>{@code saveEncounter} (every encounter): {@link MarService#classifyEncounterSave} before the save: a stored dose
 * (stored or new type = Medication administration) cannot be retyped or changed (SEC-1552); any other encounter cannot
 * carry the dose concepts or an obs pinned to another patient's order (SEC-1551); a new dose runs R1-R15 and core's
 * save in {@link MarService#enforceNewDose}.</li>
 * <li>{@code voidEncounter(e, reason)}: {@link MarService#checkVoid} (entered in error / undo, R15).</li>
 * <li>{@code unvoidEncounter}, {@code purgeEncounter}, {@code transferEncounter}: refused (a record is never restored,
 * deleted or moved; record again).</li>
 * <li>ObsService {@code saveObs}, {@code voidObs}, {@code unvoidObs}, {@code purgeObs} on an obs of such an encounter:
 * refused, unless core is doing it for the encounter save / void this guard already checked on this thread. On any
 * other obs, {@code saveObs} runs {@link MarService#checkObsOutsideDose} (SEC-1551).</li>
 * </ul>
 * Daemon / system calls pass (the service returns early).
 */
// SEC[P2|AUTHZ|SEC-1531]: the guard is a service advice, so writes that never call EncounterService / ObsService skip it and core's encounter-type edit privilege: (1) fhir2 4.3.0 Encounter / Observation create / update (Hibernate session.saveOrUpdate, SEC-1481); (2) plain REST POST /visit with nested 'encounters' (VisitResource1_9 creatable, Visit.encounters cascade ALL, VisitServiceImpl.saveVisit straight to the DAO) for an Add Visits holder; (3) the SEC-1484 nested-reference write: any stock POST that references a dose encounter as an object (e.g. POST /order or /patientdiagnoses {"encounter":{"uuid":<dose>,"encounterDatetime"|"encounterType":..}}) changes the persistent dose encounter in memory and core's own read-write transaction flushes it, so 1.7.3's stored-row compare never runs (re-date, or retype out of the MAR = the slot reads unrecorded = double dose). 1.7.3 closed the direct EncounterService routes (SEC-1551/1552/1580/1581, live smoke_v12 2026-12-20). Still unverified live (SEC-REVIEW-2026-12-20c has the rollback-only test plan); re-rate to P1 if (2) or (3) persists a dose record or changes one. Fix: a Hibernate interceptor / flush-time check on Encounter + Obs of this type (covers fhir2, the visit cascade, nested references and any future path), or deny fhir2 Encounter / Observation writes, nested visit encounters and non-uuid keys in nested references (owner: schema)
// SEC[P4|INPUT|SEC-1555]: MAR hygiene (SEC-REVIEW-2026-12-20b): (a) fixed in 1.7.1 (transferEncounter of a dose is refused); (b) coded answers are not checked against their answer sets where no rule needs them (any concept as route given, override, or a reason-not-given on a Given), and member comment / status / interpretation / formFieldPath pass unchecked; (c) free-text members (site, notes, override reasons, 105-121) have no length limit below TEXT; (d) alreadySaved answers for ANY encounter uuid (existence oracle, as SEC-1504 b); (e) the due list reads allergies with a proxy privilege, so allergyMatch reaches a caller without Get Allergies; (f) the ward list loads up to 20000 ADT encounters hospital-wide per request (DoS on a large site; query by location instead); (g) the module accepts a knowledgebase config with status draft (clinical sign-off is not enforced); (h) obs 118 stores the wristband name / identifier read from the photo, store matched / not matched instead; (i) (SEC-REVIEW-2026-12-20c) the ObsService branch decides on the IN-MEMORY type (MarServiceImpl.isMarType) and checkVoid returns early on it, while classifyEncounterSave / isDoseRecord read the stored type: today a dose obs is still refused by concept (checkObsBinding), but use the stored type in both for one rule; (j) a concurrent replay of one label token can end in an InnoDB deadlock / rollback-only 500 instead of not_done (fails closed, nothing stored) (owner: schema)
public class MarGuard implements MethodInterceptor {

	/** Dose encounters whose save / void this guard has checked and that are in progress on this thread. */
	private static final ThreadLocal<Deque<Encounter>> IN_PROGRESS = new ThreadLocal<Deque<Encounter>>();

	/** Seam for tests. */
	protected MarService rules() {
		return Context.getService(MarService.class);
	}

	@Override
	public Object invoke(MethodInvocation invocation) throws Throwable {
		String m = invocation.getMethod().getName();
		Object[] a = invocation.getArguments();
		Object first = a.length > 0 ? a[0] : null;
		if (first instanceof Encounter) {
			Encounter e = (Encounter) first;
			if (inProgress(e)) {
				return invocation.proceed(); // core's nested call inside a save / void this guard already checked
			}
			if ("saveEncounter".equals(m)) {
				// every encounter: new dose = R1-R15; stored dose = no edit / no retype; others = no dose fields (SEC-1551/1552)
				MarService r = rules();
				int kind = r.classifyEncounterSave(e); // no transaction, no flush: refusals throw before any write
				if (kind == MarService.SAVE_NEW_DOSE) {
					return r.enforceNewDose(e, () -> proceedWith(e, invocation)); // checks + core's save, one transaction
				}
				return kind == MarService.SAVE_DOSE ? proceedWith(e, invocation) : invocation.proceed();
			}
			boolean writes = "voidEncounter".equals(m) || "unvoidEncounter".equals(m) || "purgeEncounter".equals(m)
			        || "transferEncounter".equals(m);
			// the STORED type counts too (an in-memory retype must not hide a dose record)
			if (!writes || !rules().isDoseRecord(e)) {
				return invocation.proceed();
			}
			if ("voidEncounter".equals(m)) {
				rules().checkVoid(e, a.length > 1 && a[1] instanceof String ? (String) a[1] : null);
				return proceedWith(e, invocation);
			}
			if ("unvoidEncounter".equals(m)) {
				rules().refuse("restored (unvoided)");
			} else if ("purgeEncounter".equals(m)) {
				rules().refuse("deleted (purged)");
			} else {
				rules().refuse("moved to another patient"); // transferEncounter (SEC-1555 a)
			}
			return invocation.proceed();
		}
		if (first instanceof Obs && ("saveObs".equals(m) || "voidObs".equals(m) || "unvoidObs".equals(m)
		        || "purgeObs".equals(m))) {
			Obs o = (Obs) first;
			Encounter e = o.getEncounter();
			if (e != null && inProgress(e)) {
				return invocation.proceed();
			}
			if (e != null && MarServiceImpl.isMarType(e)) {
				rules().refuse("changed one field at a time");
			} else if ("saveObs".equals(m)) {
				rules().checkObsOutsideDose(o); // SEC-1551: no dose fields / no other patient's order outside a dose
			}
		}
		return invocation.proceed();
	}

	private Object proceedWith(Encounter e, MethodInvocation invocation) throws Throwable {
		Deque<Encounter> stack = IN_PROGRESS.get();
		if (stack == null) {
			stack = new ArrayDeque<Encounter>();
			IN_PROGRESS.set(stack);
		}
		stack.push(e);
		try {
			return invocation.proceed();
		}
		finally {
			stack.pop();
			if (stack.isEmpty()) {
				IN_PROGRESS.remove();
			}
		}
	}

	static boolean inProgress(Encounter e) {
		Deque<Encounter> stack = IN_PROGRESS.get();
		if (e == null || stack == null) {
			return false;
		}
		for (Encounter x : stack) {
			if (x == e || (x.getUuid() != null && x.getUuid().equals(e.getUuid()))) {
				return true;
			}
		}
		return false;
	}
}

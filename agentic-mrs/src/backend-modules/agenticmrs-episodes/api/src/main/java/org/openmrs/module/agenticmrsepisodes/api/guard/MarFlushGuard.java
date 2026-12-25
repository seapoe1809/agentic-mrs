/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.guard;

import java.io.Serializable;
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.Date;
import java.util.Deque;
import java.util.IdentityHashMap;
import java.util.Set;

import org.hibernate.EmptyInterceptor;
import org.hibernate.type.Type;
import org.openmrs.Encounter;
import org.openmrs.EncounterProvider;
import org.openmrs.EncounterType;
import org.openmrs.Obs;
import org.openmrs.OpenmrsObject;
import org.openmrs.Order;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.Daemon;
import org.openmrs.module.agenticmrsepisodes.api.MarService;
import org.openmrs.module.agenticmrsepisodes.api.db.MarDao;
import org.openmrs.module.agenticmrsepisodes.api.impl.MarServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.impl.SupervisorServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConcepts;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * SEC-1531 (1.7.5): the second line of the medication administration record, at the point where Hibernate writes.
 * {@link MarGuard} is a service advice, so a write that never calls EncounterService / ObsService passes it: fhir2
 * Encounter / Observation (session.saveOrUpdate), and a nested reference in any stock REST body
 * ({@code POST /order {"encounter":{"uuid":<dose>,"encounterDatetime":..}}}), which changes the persistent encounter in
 * memory for the next flush to write. This interceptor (a bean; core adds every Interceptor bean to its chain) refuses,
 * for encounters of type Medication administration, their obs and their providers:
 * <ul>
 * <li>an insert that is not part of a new dose {@link MarGuard} has checked ({@link #allowNew});</li>
 * <li>a change of type (either way), dose time, patient, visit, location, form, or of who gave it;</li>
 * <li>an obs or provider moved out of a dose or into one;</li>
 * <li>an order saved onto a dose encounter, and any delete of a dose, its obs or its providers;</li>
 * <li>a void that {@link MarGuard} has not checked ({@link #allowVoid}), and any unvoid.</li>
 * </ul>
 * It only reads Hibernate's own loaded state: no query, flush or commit on the caller's session (SEC-1580/1581). Only
 * when Hibernate has no loaded state (a detached encounter) is the stored row read, by {@link MarDao#savedEncounter} on
 * its separate connection. Daemon / system writes pass, as in MarGuard.
 */
public class MarFlushGuard extends EmptyInterceptor {

	private static final long serialVersionUID = 1L;

	/** What MarGuard has checked: the objects of one new dose, or the void of one dose. */
	private static final class Allowed {

		final Set<Object> records = Collections.newSetFromMap(new IdentityHashMap<Object, Boolean>());

		String voidUuid;
	}

	private static final ThreadLocal<Deque<Allowed>> ALLOWED = new ThreadLocal<Deque<Allowed>>();

	/** Core's save or void. */
	interface Work {

		Object run() throws Throwable;
	}

	/** Runs core's save of a new dose that passed R1-R15: exactly these objects may be inserted. */
	static Object allowNew(Encounter e, Work save) throws Throwable {
		Allowed a = new Allowed();
		a.records.add(e);
		a.records.addAll(MarServiceImpl.allObs(e));
		if (e.getEncounterProviders() != null) {
			a.records.addAll(e.getEncounterProviders());
		}
		return allow(a, save);
	}

	/** Runs core's void of a dose that passed {@link MarService#checkVoid}. */
	static Object allowVoid(Encounter e, Work work) throws Throwable {
		Allowed a = new Allowed();
		a.voidUuid = e.getUuid();
		return allow(a, work);
	}

	/**
	 * The flush comes with the commit. When the caller already has a transaction (enforceNewDose; a patient or visit void
	 * that voids its encounters) that is after core's method has returned, so the permission lasts until it completes.
	 */
	private static Object allow(final Allowed a, Work work) throws Throwable {
		if (ALLOWED.get() == null) {
			ALLOWED.set(new ArrayDeque<Allowed>());
		}
		ALLOWED.get().push(a);
		boolean inTransaction = false;
		try {
			if (TransactionSynchronizationManager.isActualTransactionActive()
			        && TransactionSynchronizationManager.isSynchronizationActive()) {
				TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {

					@Override
					public void afterCompletion(int status) {
						forget(a);
					}
				});
				inTransaction = true;
			}
			return work.run();
		}
		finally {
			if (!inTransaction) {
				forget(a);
			}
		}
	}

	private static void forget(Allowed a) {
		Deque<Allowed> all = ALLOWED.get();
		if (all != null) {
			all.remove(a);
			if (all.isEmpty()) {
				ALLOWED.remove();
			}
		}
	}

	private static boolean allowedNew(Object record) {
		Deque<Allowed> all = ALLOWED.get();
		if (all != null) {
			for (Allowed a : all) {
				if (a.records.contains(record)) {
					return true;
				}
			}
		}
		return false;
	}

	private static boolean allowedVoid(Encounter e) {
		Deque<Allowed> all = ALLOWED.get();
		if (all != null) {
			for (Allowed a : all) {
				if (a.voidUuid != null && a.voidUuid.equals(e.getUuid())) {
					return true;
				}
			}
		}
		return false;
	}

	// ── Hibernate callbacks ────────────────────────────────────────────────────────────────────────────────────

	@Override
	public boolean onSave(Object entity, Serializable id, Object[] state, String[] names, Type[] types) {
		if (entity instanceof Order && isPartOfDose(entity)) {
			noOrder();
		}
		if (isPartOfDose(entity) && !allowedNew(entity)) {
			refuse(MarService.CODE_INVALID, "A dose record can only be made by recording the dose (medicines list). "
			        + "Nothing was saved.");
		}
		return false;
	}

	@Override
	public boolean onFlushDirty(Object entity, Serializable id, Object[] current, Object[] previous, String[] names,
	        Type[] types) {
		if (isMovedFromOrToDose(entity, current, previous, names)) {
			if (entity instanceof Order) {
				noOrder();
			}
			noEdit();
		}
		if (entity instanceof Encounter) {
			checkEncounter((Encounter) entity, id, current, previous, names);
		} else if (entity instanceof Obs && isPartOfDose(entity)) {
			// core's ImmutableObsInterceptor refuses every other change of an obs
			checkVoided(((Obs) entity).getEncounter(), previous == null ? null : value(previous, names, "voided"),
			    value(current, names, "voided"));
		} else if (entity instanceof EncounterProvider && isPartOfDose(entity)) {
			if (previous == null) {
				noEdit();
			}
			for (String p : new String[] { "provider", "encounterRole" }) {
				if (!same(value(previous, names, p), value(current, names, p))) {
					noEdit();
				}
			}
			// core 2.9 voids the providers with their encounter, 2.8 does not
			checkVoided(((EncounterProvider) entity).getEncounter(), value(previous, names, "voided"),
			    value(current, names, "voided"));
		}
		return false;
	}

	/** A dose record is never deleted (MarGuard refuses the purge too); decided on the stored state. */
	@Override
	public void onDelete(Object entity, Serializable id, Object[] state, String[] names, Type[] types) {
		boolean dose = entity instanceof Encounter ? isDoseType(value(state, names, "encounterType"))
		        : (entity instanceof Obs || entity instanceof EncounterProvider)
		                && MarServiceImpl.isMarType((Encounter) value(state, names, "encounter"));
		if (dose || (isPartOfDose(entity) && !(entity instanceof Order))) {
			noEdit();
		}
	}

	/**
	 * An obs, provider or order whose encounter changes, when the previous OR the current one is a dose
	 * (SEC-REVIEW-2026-12-22 M1). Core's ImmutableObsInterceptor lets a voided obs move.
	 */
	private static boolean isMovedFromOrToDose(Object entity, Object[] current, Object[] previous, String[] names) {
		if (previous == null || !(entity instanceof Obs || entity instanceof EncounterProvider || entity instanceof Order)) {
			return false;
		}
		Encounter from = (Encounter) value(previous, names, "encounter");
		Encounter to = (Encounter) value(current, names, "encounter");
		return !same(from, to) && (MarServiceImpl.isMarType(from) || MarServiceImpl.isMarType(to));
	}

	private static void checkEncounter(Encounter e, Serializable id, Object[] current, Object[] previous,
	        String[] names) {
		boolean isDose = isDoseType(value(current, names, "encounterType"));
		if (previous == null) { // detached: Hibernate does not know the stored state
			MarDao.SavedEncounter s = stored((Integer) id);
			boolean wasDose = s != null && MarConcepts.ENCOUNTER_TYPE.equals(s.typeUuid);
			if (!wasDose && !isDose) {
				return;
			}
			if (wasDose != isDose || !same(s.datetime, e.getEncounterDatetime())
			        || !same(s.patientId, e.getPatient() == null ? null : e.getPatient().getPatientId())
			        || !same(s.visitId, e.getVisit() == null ? null : e.getVisit().getVisitId())
			        || !same(s.locationId, e.getLocation() == null ? null : e.getLocation().getLocationId())
			        || !same(s.formId, e.getForm() == null ? null : e.getForm().getFormId())) {
				noEdit();
			}
			checkVoided(e, s.voided, value(current, names, "voided"));
			return;
		}
		boolean wasDose = isDoseType(value(previous, names, "encounterType"));
		if (!wasDose && !isDose) {
			return;
		}
		if (wasDose != isDose) {
			noEdit();
		}
		for (String p : new String[] { "encounterDatetime", "patient", "visit", "location", "form" }) {
			if (!same(value(previous, names, p), value(current, names, p))) {
				noEdit();
			}
		}
		checkVoided(e, value(previous, names, "voided"), value(current, names, "voided"));
	}

	/** Entered in error (checked by MarGuard) is the only change of a dose record; it is never undone. */
	private static void checkVoided(Encounter e, Object before, Object after) {
		boolean was = Boolean.TRUE.equals(before);
		boolean is = Boolean.TRUE.equals(after);
		if (was != is && !(is && allowedVoid(e))) {
			noEdit();
		}
	}

	/** Seam: the stored row, read on a separate connection. */
	private static MarDao.SavedEncounter stored(Integer id) {
		return Context.getRegisteredComponent("agenticmrsepisodes.MarDao", MarDao.class).savedEncounter(id, false);
	}

	private static boolean isPartOfDose(Object entity) {
		Encounter e = entity instanceof Encounter ? (Encounter) entity : entity instanceof Obs ? ((Obs) entity)
		        .getEncounter() : entity instanceof EncounterProvider ? ((EncounterProvider) entity).getEncounter()
		                : entity instanceof Order ? ((Order) entity).getEncounter() : null;
		return MarServiceImpl.isMarType(e);
	}

	private static boolean isDoseType(Object type) {
		return type instanceof EncounterType && MarConcepts.ENCOUNTER_TYPE.equals(((EncounterType) type).getUuid());
	}

	private static Object value(Object[] state, String[] names, String property) {
		for (int i = 0; i < names.length; i++) {
			if (names[i].equals(property)) {
				return state[i];
			}
		}
		throw new IllegalStateException("no mapped property " + property); // a core change: fail closed
	}

	/** Dates to the second (as stored), OpenMRS objects by uuid (either side may be a lazy proxy). */
	private static boolean same(Object a, Object b) {
		if (a == b) {
			return true;
		}
		if (a == null || b == null) {
			return false;
		}
		if (a instanceof Date && b instanceof Date) {
			return ((Date) a).getTime() / 1000L == ((Date) b).getTime() / 1000L;
		}
		if (a instanceof OpenmrsObject && b instanceof OpenmrsObject) {
			String u = ((OpenmrsObject) a).getUuid();
			return u != null && u.equals(((OpenmrsObject) b).getUuid());
		}
		return a.equals(b);
	}

	private static void noEdit() {
		refuse(MarService.CODE_NO_EDIT, "A dose record cannot be changed. Mark it as entered in error and record the dose "
		        + "again. Nothing was saved.");
	}

	private static void noOrder() {
		refuse(MarService.CODE_INVALID, "An order cannot be saved in a dose record. Nothing was saved.");
	}

	private static void refuse(String code, String message) {
		if (Daemon.isDaemonThread() || Daemon.isDaemonUser(Context.getAuthenticatedUser())) {
			return;
		}
		throw SupervisorServiceImpl.failure(code, message);
	}
}

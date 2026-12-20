/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.hibernate.FlushMode;
import org.hibernate.Session;
import org.hibernate.SessionFactory;
import org.hibernate.StatelessSession;
import org.hibernate.Transaction;
import org.hibernate.query.NativeQuery;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.openmrs.Concept;
import org.openmrs.Encounter;
import org.openmrs.EncounterType;
import org.openmrs.Location;
import org.openmrs.Obs;
import org.openmrs.Order;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.User;
import org.openmrs.Visit;
import org.openmrs.api.EncounterService;
import org.openmrs.api.ObsService;
import org.openmrs.api.UnchangeableObjectException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.api.MarService;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService;
import org.openmrs.module.agenticmrsepisodes.api.db.MarDao;
import org.openmrs.module.agenticmrsepisodes.api.guard.MarGuard;
import org.openmrs.module.agenticmrsepisodes.api.guard.SupervisorGuard;
import org.openmrs.module.agenticmrsepisodes.api.impl.MarServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.impl.SupervisorServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConcepts;
import org.openmrs.module.webservices.rest.web.RequestContext;
import org.openmrs.module.webservices.rest.web.annotation.PropertySetter;
import org.openmrs.module.webservices.rest.web.representation.Representation;
import org.openmrs.module.webservices.rest.web.resource.impl.DataDelegatingCrudResource;
import org.openmrs.module.webservices.rest.web.resource.impl.DelegatingResourceDescription;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.AnnotationTransactionAttributeSource;
import org.springframework.transaction.interceptor.MatchAlwaysTransactionAttributeSource;
import org.springframework.transaction.interceptor.TransactionAttributeSource;
import org.springframework.transaction.interceptor.TransactionInterceptor;
import org.springframework.transaction.support.AbstractPlatformTransactionManager;
import org.springframework.transaction.support.DefaultTransactionStatus;

/**
 * SEC-1580 / SEC-1581 / the 1.7.2 obs-edit 500 (TASK-0074 rollback), reproduced the way they happened live: REST
 * {@code POST /obs/{uuid}} and {@code POST /encounter/{uuid}} update a PERSISTENT object in the request's Hibernate
 * session (OpenMRS opens it in FlushMode MANUAL) through the real REST conversion code
 * ({@code BaseDelegatingResource.setConvertedProperties}, what {@code DelegatingCrudResource.update} runs), then call
 * the service proxy: SupervisorGuard and MarGuard (config.xml order, OUTSIDE core's transaction), then core's
 * transaction. The module services run behind real Spring {@link TransactionInterceptor}s reading their real
 * {@code @Transactional} annotations, over a transaction manager that behaves like HibernateTransactionManager on that
 * session: a read-write transaction switches the session to AUTO and its commit FLUSHES the session (core's
 * ImmutableEntityInterceptor then refuses a dirty Obs; a dirty Encounter is written). The real MarDao reads the stored
 * row through the simulated SessionFactory; the caller's session fails on any transaction use.
 */
public class GuardRestEditTest {

	// ── the simulated database row + the caller's Hibernate session ─────────────────────────────────────────────

	static final String VISIT_NOTE = "d7151f82-c1f3-4152-a605-2f9ea7414a79";

	/** The stored encounter row (what the database holds). */
	static class Row {

		String typeUuid;

		Date datetime;

		Integer patientId = 1, visitId = 1, locationId = 70;

		final Set<Integer> obsIds = new LinkedHashSet<Integer>();

		Row copy() {
			Row r = new Row();
			r.typeUuid = typeUuid;
			r.datetime = datetime;
			r.patientId = patientId;
			r.visitId = visitId;
			r.locationId = locationId;
			r.obsIds.addAll(obsIds);
			return r;
		}

		@Override
		public String toString() {
			return typeUuid + "@" + (datetime.getTime() / 1000L) + " p" + patientId + " v" + visitId + " l" + locationId
			        + " obs" + obsIds;
		}
	}

	Row db;

	/** Value text of the stored obs by id. */
	final Map<Integer, String> obsDb = new HashMap<Integer, String>();

	final List<String> log = new ArrayList<String>();

	FlushMode flushMode = FlushMode.MANUAL; // HibernateContextDAO.openSession

	/** The persistent encounter (and its obs) in the caller's session. */
	Encounter persistent;

	final Set<Object> evicted = Collections.newSetFromMap(new IdentityHashMap<Object, Boolean>());

	/** Core's pending inserts / voids (flushed at core's commit). */
	final List<String[]> coreWrites = new ArrayList<String[]>();

	int flushes;

	/** Session.flush(): what Hibernate does with the caller's dirty objects. */
	void flush() {
		flushes++;
		log.add("flush");
		for (Obs o : allObs(persistent)) {
			if (!evicted.contains(o) && o.isDirty()) {
				// ImmutableEntityInterceptor.onFlushDirty (the live 1.7.2 stack trace)
				throw new UnchangeableObjectException("Editing the fields [valueText] on Obs is not allowed");
			}
		}
		if (!evicted.contains(persistent)) {
			Row now = rowOf(persistent);
			if (!now.toString().equals(db.toString())) {
				log.add("WRITE encounter " + now);
				db = now;
			}
		}
		for (String[] w : coreWrites) {
			log.add("WRITE " + w[0]);
			obsDb.put(Integer.valueOf(w[1]), w[2]);
		}
		coreWrites.clear();
	}

	static Row rowOf(Encounter e) {
		Row r = new Row();
		r.typeUuid = e.getEncounterType().getUuid();
		r.datetime = e.getEncounterDatetime();
		r.patientId = e.getPatient().getPatientId();
		r.visitId = e.getVisit() == null ? null : e.getVisit().getVisitId();
		r.locationId = e.getLocation() == null ? null : e.getLocation().getLocationId();
		for (Obs o : allObs(e)) {
			if (!Boolean.TRUE.equals(o.getVoided())) {
				r.obsIds.add(o.getObsId());
			}
		}
		return r;
	}

	/** Top-level obs and their group members. */
	static List<Obs> allObs(Encounter e) {
		List<Obs> out = new ArrayList<Obs>();
		java.util.ArrayDeque<Obs> todo = new java.util.ArrayDeque<Obs>(e.getAllObs(true));
		while (!todo.isEmpty()) {
			Obs o = todo.removeFirst();
			out.add(o);
			if (o.getGroupMembers(true) != null) {
				todo.addAll(o.getGroupMembers(true));
			}
		}
		return out;
	}

	/** The request's session: only flush mode, flush and evict are expected; any transaction use fails the test. */
	final Session session = (Session) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] { Session.class },
	    (proxy, m, args) -> {
		    switch (m.getName()) {
			    case "flush":
				    flush();
				    return null;
			    case "setHibernateFlushMode":
				    flushMode = (FlushMode) args[0];
				    return null;
			    case "getHibernateFlushMode":
				    return flushMode;
			    case "evict":
				    evicted.add(args[0]);
				    return null;
			    case "getTransaction":
			    case "beginTransaction":
				    throw new AssertionError("the guard path used the caller's session transaction (" + m.getName() + ")");
			    case "hashCode":
				    return System.identityHashCode(proxy);
			    case "equals":
				    return proxy == args[0];
			    default:
				    throw new AssertionError("unexpected call on the caller's session: " + m.getName());
		    }
	    });

	/** A separate connection (openStatelessSession) answering MarDao's stored-state queries from {@link #db}. */
	StatelessSession stateless() {
		log.add("stateless open");
		final boolean[] active = { false };
		final Transaction tx = (Transaction) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { Transaction.class }, (p, m, a) -> {
			    if ("begin".equals(m.getName())) {
				    active[0] = true;
			    } else if ("rollback".equals(m.getName()) || "commit".equals(m.getName())) {
				    log.add("stateless " + m.getName());
				    active[0] = false;
			    } else if ("isActive".equals(m.getName())) {
				    return active[0];
			    }
			    return null;
		    });
		return (StatelessSession) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { StatelessSession.class }, (p, m, a) -> {
			    if ("beginTransaction".equals(m.getName())) {
				    active[0] = true;
				    return tx;
			    }
			    if ("getTransaction".equals(m.getName())) {
				    return tx;
			    }
			    if ("close".equals(m.getName())) {
				    log.add("stateless close");
				    return null;
			    }
			    if ("createNativeQuery".equals(m.getName()) && a.length == 1) {
				    return query((String) a[0]);
			    }
			    throw new AssertionError("unexpected stateless call " + m.getName());
		    });
	}

	NativeQuery<?> query(final String sql) {
		return (NativeQuery<?>) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] { NativeQuery.class },
		    (p, m, a) -> {
			    if ("list".equals(m.getName())) {
				    List<Object> out = new ArrayList<Object>();
				    if (db == null) {
					    return out;
				    }
				    if (sql.contains("from encounter e join encounter_type")) {
					    out.add(new Object[] { db.typeUuid, db.datetime, db.patientId, db.visitId, db.locationId, null,
					            Boolean.FALSE });
				    } else if (sql.contains("from obs where encounter_id")) {
					    out.addAll(db.obsIds); // one scalar column: Hibernate returns the values themselves
				    } else if (!sql.contains("from encounter_provider where encounter_id")) {
					    throw new AssertionError("unexpected SQL " + sql);
				    }
				    return out;
			    }
			    return m.getReturnType().isInstance(p) ? p : null;
		    });
	}

	final SessionFactory sessionFactory = (SessionFactory) Proxy.newProxyInstance(getClass().getClassLoader(),
	    new Class<?>[] { SessionFactory.class }, (p, m, a) -> {
		    if ("getCurrentSession".equals(m.getName())) {
			    return session;
		    }
		    if ("openStatelessSession".equals(m.getName()) && (a == null || a.length == 0)) {
			    return stateless();
		    }
		    throw new AssertionError("unexpected SessionFactory call " + m.getName());
	    });

	/**
	 * HibernateTransactionManager on the request's session: begin read-write = session to AUTO (read-only keeps MANUAL);
	 * commit = Hibernate flushBeforeTransactionCompletion (flush unless MANUAL); rollback restores the row.
	 */
	final AbstractPlatformTransactionManager tm = new AbstractPlatformTransactionManager() {

		boolean active;

		Row snapshot;

		FlushMode previous;

		@Override
		protected Object doGetTransaction() {
			return new boolean[] { active };
		}

		@Override
		protected boolean isExistingTransaction(Object transaction) {
			return ((boolean[]) transaction)[0];
		}

		@Override
		protected void doBegin(Object transaction, TransactionDefinition definition) {
			log.add("begin " + (definition.isReadOnly() ? "ro" : "rw"));
			active = true;
			snapshot = db == null ? null : db.copy();
			previous = flushMode;
			if (!definition.isReadOnly() && flushMode == FlushMode.MANUAL) {
				flushMode = FlushMode.AUTO;
			}
		}

		@Override
		protected void doCommit(DefaultTransactionStatus status) {
			log.add("commit");
			if (flushMode != FlushMode.MANUAL) {
				session.flush();
			}
		}

		@Override
		protected void doRollback(DefaultTransactionStatus status) {
			log.add("rollback");
			db = snapshot;
			coreWrites.clear();
		}

		@Override
		protected void doCleanupAfterCompletion(Object transaction) {
			active = false;
			flushMode = previous;
		}
	};

	<T> T transactional(Object target, Class<T> iface, TransactionAttributeSource attributes, Object... outerAdvice) {
		ProxyFactory pf = new ProxyFactory(target);
		pf.addInterface(iface);
		for (Object a : outerAdvice) {
			pf.addAdvice((org.aopalliance.aop.Advice) a);
		}
		pf.addAdvice(new TransactionInterceptor(tm, attributes));
		return iface.cast(pf.getProxy());
	}

	// ── the world ──────────────────────────────────────────────────────────────────────────────────────────────

	final Patient patient = new Patient(1);

	final Visit visit = new Visit(1);

	final Location ward = new Location(70);

	final EncounterType marType = new EncounterType(74), visitNote = new EncounterType(5);

	final Map<String, Object> refs = new HashMap<String, Object>();

	final User nurse = new User(10);

	MarService mar;

	SupervisorService supervisor;

	EncounterService encounterService;

	ObsService obsService;

	/** Set to wrap the module services with a read-write transaction on every method (the 1.7.2 behaviour). */
	TransactionAttributeSource moduleAttributes = new AnnotationTransactionAttributeSource();

	static Map<String, Object> REFS;

	@Before
	public void setUp() {
		REFS = refs;
		marType.setUuid(MarConcepts.ENCOUNTER_TYPE);
		visitNote.setUuid(VISIT_NOTE);
		refs.put(marType.getUuid(), marType);
		refs.put(visitNote.getUuid(), visitNote);
		patient.setUuid("2c0d6c47-0000-4000-8000-000000000001");
		visit.setPatient(patient);
		ward.setUuid("4b1c6e9a-0000-4000-8000-000000000070");
		nurse.setPerson(new Person(10));
		build();
	}

	@After
	public void tearDown() {
		REFS = null;
	}

	void build() {
		MarDao dao = new MarDao();
		dao.setSessionFactory(new DbSessionFactory(sessionFactory));
		MarServiceImpl marImpl = new MarServiceImpl() {

			@Override
			protected User currentUser() {
				return nurse;
			}

			@Override
			protected boolean isSystem(User user) {
				return false;
			}
		};
		marImpl.setDao(dao);
		SupervisorServiceImpl supImpl = new SupervisorServiceImpl() {

			@Override
			protected User currentUser() {
				return nurse;
			}

			@Override
			protected boolean isSystem(User user) {
				return false;
			}

			@Override
			protected boolean userHasRole(User user, String role) {
				return false; // a nurse: not a mid-level
			}
		};
		mar = transactional(marImpl, MarService.class, moduleAttributes);
		supervisor = transactional(supImpl, SupervisorService.class, moduleAttributes);
		final MarService marRules = mar;
		final SupervisorService supRules = supervisor;
		MarGuard marGuard = new MarGuard() {

			@Override
			protected MarService rules() {
				return marRules;
			}
		};
		SupervisorGuard supervisorGuard = new SupervisorGuard() {

			@Override
			protected SupervisorService rules() {
				return supRules;
			}
		};
		// core's ObsServiceImpl.saveObs on an existing obs: evict it, void it, save a new copy (flushed at commit)
		ObsService obsCore = (ObsService) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { ObsService.class }, (p, m, a) -> {
			    log.add("core." + m.getName());
			    Obs o = (Obs) a[0];
			    if ("saveObs".equals(m.getName()) && o.getObsId() != null && o.isDirty()) {
				    session.evict(o);
				    coreWrites.add(new String[] { "obs " + o.getObsId() + " voided, new obs '" + o.getValueText() + "'",
				            String.valueOf(o.getObsId() + 1000), o.getValueText() });
			    }
			    return o;
		    });
		MatchAlwaysTransactionAttributeSource coreTx = new MatchAlwaysTransactionAttributeSource();
		obsService = transactional(obsCore, ObsService.class, coreTx, marGuard);
		EncounterService encounterCore = (EncounterService) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { EncounterService.class }, (p, m, a) -> {
			    log.add("core." + m.getName());
			    Encounter e = (Encounter) a[0];
			    for (Obs o : e.getAllObs(true)) {
				    obsService.saveObs(o, null); // core saves each obs through the ObsService proxy
			    }
			    return e;
		    });
		encounterService = transactional(encounterCore, EncounterService.class, coreTx, supervisorGuard, marGuard);
	}

	static Date at(String iso) {
		return MarController.time(iso, "t");
	}

	/** A stored Medication administration record: group 901 + outcome member 902 (both clean, as loaded). */
	Encounter storedDose() {
		Encounter e = base(900, marType);
		Concept groupC = new Concept(1);
		groupC.setUuid(MarConcepts.GROUP);
		Concept outcomeC = new Concept(2);
		outcomeC.setUuid(MarConcepts.OUTCOME);
		Concept given = new Concept(3);
		given.setUuid(MarConcepts.GIVEN);
		Obs group = new Obs();
		group.setConcept(groupC);
		group.setOrder(new Order(100));
		Obs outcome = new Obs();
		outcome.setConcept(outcomeC);
		outcome.setValueCoded(given);
		group.addGroupMember(outcome);
		e.addObs(group);
		group.setObsId(901);
		outcome.setObsId(902);
		return load(e);
	}

	/** A stored Visit Note with one text obs 801 "probe note". */
	Encounter storedNote() {
		Encounter e = base(800, visitNote);
		Concept text = new Concept(9);
		text.setUuid("text-concept");
		Obs note = new Obs();
		note.setConcept(text);
		note.setPerson(patient);
		note.setValueText("probe note");
		e.addObs(note);
		note.setObsId(801);
		obsDb.put(801, "probe note");
		return load(e);
	}

	Encounter base(int id, EncounterType type) {
		Encounter e = new Encounter(id);
		e.setUuid("enc-" + id);
		e.setEncounterType(type);
		e.setEncounterDatetime(at("2026-12-20T08:59:01.000+0530"));
		e.setPatient(patient);
		e.setVisit(visit);
		e.setLocation(ward);
		return e;
	}

	Encounter load(Encounter e) {
		for (Obs o : allObs(e)) {
			assertFalse("loaded obs are clean", o.isDirty());
		}
		persistent = e;
		db = rowOf(e);
		return e;
	}

	// ── REST conversion (BaseDelegatingResource.setConvertedProperties, as DelegatingCrudResource.update) ───────

	public static class MiniEncounterResource extends DataDelegatingCrudResource<Encounter> {

		@PropertySetter("encounterType")
		public static void setEncounterType(Encounter e, Object v) {
			e.setEncounterType((EncounterType) REFS.get(v));
		}

		@PropertySetter("encounterDatetime")
		public static void setEncounterDatetime(Encounter e, Object v) {
			e.setEncounterDatetime(MarController.time((String) v, "encounterDatetime"));
		}

		@Override
		public DelegatingResourceDescription getUpdatableProperties() {
			DelegatingResourceDescription d = new DelegatingResourceDescription();
			d.addProperty("encounterType");
			d.addProperty("encounterDatetime");
			return d;
		}

		@Override
		public Encounter newDelegate() {
			return new Encounter();
		}

		@Override
		public DelegatingResourceDescription getRepresentationDescription(Representation rep) {
			return null;
		}

		@Override
		public Encounter save(Encounter delegate) {
			throw new AssertionError("not used");
		}

		@Override
		public Encounter getByUniqueId(String uniqueId) {
			return null;
		}

		@Override
		protected void delete(Encounter delegate, String reason, RequestContext context) {
		}

		@Override
		public void purge(Encounter delegate, RequestContext context) {
		}
	}

	/** ObsResource1_8.getValue / setValue for a text concept (update compares with the current value first). */
	public static class MiniObsResource extends DataDelegatingCrudResource<Obs> {

		@org.openmrs.module.webservices.rest.web.annotation.PropertyGetter("value")
		public static Object getValue(Obs o) {
			return o.getValueText();
		}

		@PropertySetter("value")
		public static void setValue(Obs o, Object v) {
			o.setValueText((String) v);
		}

		@Override
		public DelegatingResourceDescription getUpdatableProperties() {
			DelegatingResourceDescription d = new DelegatingResourceDescription();
			d.addProperty("value");
			return d;
		}

		@Override
		public Obs newDelegate() {
			return new Obs();
		}

		@Override
		public DelegatingResourceDescription getRepresentationDescription(Representation rep) {
			return null;
		}

		@Override
		public Obs save(Obs delegate) {
			throw new AssertionError("not used");
		}

		@Override
		public Obs getByUniqueId(String uniqueId) {
			return null;
		}

		@Override
		protected void delete(Obs delegate, String reason, RequestContext context) {
		}

		@Override
		public void purge(Obs delegate, RequestContext context) {
		}
	}

	static Map<String, Object> body(String key, Object value) {
		Map<String, Object> m = new HashMap<String, Object>();
		m.put(key, value);
		return m;
	}

	/** POST /encounter/{uuid}: convert onto the persistent encounter, then EncounterService.saveEncounter. */
	void postEncounter(Encounter e, Map<String, Object> body) {
		MiniEncounterResource r = new MiniEncounterResource();
		r.setConvertedProperties(e, body, r.getUpdatableProperties(), false);
		encounterService.saveEncounter(e);
	}

	/** POST /obs/{uuid}: convert onto the persistent obs, then ObsService.saveObs (ObsResource1_8.save). */
	void postObs(Obs o, Map<String, Object> body) {
		MiniObsResource r = new MiniObsResource();
		r.setConvertedProperties(o, body, r.getUpdatableProperties(), false);
		obsService.saveObs(o, "edited via REST");
	}

	void refusedWithNoWrite(Runnable request, String code, Row before) {
		try {
			request.run();
			fail("must be refused");
		}
		catch (ValidationException x) {
			assertEquals(x.getMessage(), code, x.getErrors().getGlobalError().getCode());
		}
		assertEquals("the stored row is unchanged", before.toString(), db.toString());
		assertEquals("the caller's session was never flushed: " + log, 0, flushes);
		assertFalse("no transaction was begun before the refusal: " + log, log.stream().anyMatch(s -> s.startsWith("begin")));
		assertFalse("core's save never ran: " + log, log.stream().anyMatch(s -> s.startsWith("core.")));
		assertTrue("the stored row was read on a separate connection: " + log,
		    log.contains("stateless open") && log.contains("stateless rollback") && log.contains("stateless close"));
	}

	// ── tests ──────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void obs_edit_outside_a_dose_reaches_core_unflushed_as_on_1_6_1() {
		Encounter note = storedNote();
		Obs o = note.getAllObs(true).iterator().next();
		postObs(o, body("value", "edited by nurse"));
		assertEquals("core voided + replaced the obs; nothing before core's own transaction: " + log,
		    java.util.Arrays.asList("core.saveObs", "commit", "flush", "WRITE obs 801 voided, new obs 'edited by nurse'"),
		    log.subList(log.indexOf("begin rw") + 1, log.size()));
		assertEquals("only core's transaction", 0, log.indexOf("begin rw"));
		assertEquals("edited by nurse", obsDb.get(1801));
		assertEquals("probe note", obsDb.get(801));
	}

	@Test
	public void sec1581_moving_a_dose_in_time_is_refused_with_no_write() {
		final Encounter dose = storedDose();
		Row before = db.copy();
		refusedWithNoWrite(() -> postEncounter(dose, body("encounterDatetime", "2026-12-20T08:29:01.000+0530")),
		    MarService.CODE_NO_EDIT, before);
	}

	@Test
	public void sec1580_retyping_a_dose_to_visit_note_is_refused_with_no_write() {
		final Encounter dose = storedDose();
		Row before = db.copy();
		refusedWithNoWrite(() -> postEncounter(dose, body("encounterType", VISIT_NOTE)), MarService.CODE_NO_EDIT, before);
		assertEquals(MarConcepts.ENCOUNTER_TYPE, db.typeUuid);
	}

	@Test
	public void sec1581_retyping_a_visit_note_into_the_mar_is_refused_with_no_write() {
		final Encounter note = storedNote();
		Row before = db.copy();
		refusedWithNoWrite(() -> postEncounter(note, body("encounterType", MarConcepts.ENCOUNTER_TYPE)),
		    MarService.CODE_NO_EDIT, before);
		assertEquals(VISIT_NOTE, db.typeUuid);
	}

	@Test
	public void an_unchanged_dose_resave_and_a_note_edit_still_reach_core() {
		Encounter dose = storedDose();
		encounterService.saveEncounter(dose); // core's own re-save of a dose: nothing changed
		assertTrue(log.toString(), log.contains("core.saveEncounter") && log.contains("core.saveObs"));
		assertFalse(log.toString(), log.stream().anyMatch(s -> s.startsWith("WRITE")));
		log.clear();
		Encounter note = storedNote();
		postEncounter(note, body("encounterDatetime", "2026-12-20T08:30:00.000+0530")); // a plain note: core decides
		assertTrue(log.toString(), log.stream().anyMatch(s -> s.startsWith("WRITE encounter")));
		assertEquals("the first transaction is core's", "begin rw",
		    log.stream().filter(s -> s.startsWith("begin")).findFirst().get());
		assertTrue(log.indexOf("begin rw") > log.lastIndexOf("stateless close"));
	}

	@Test
	public void control_a_read_write_guard_transaction_reproduces_the_live_1_7_2_failures() {
		// the 1.7.2 attributes: every guard-path method of MarService / SupervisorService ran in its own read-write tx
		moduleAttributes = new MatchAlwaysTransactionAttributeSource();
		build();
		Encounter note = storedNote();
		Obs o = note.getAllObs(true).iterator().next();
		try {
			postObs(o, body("value", "edited by nurse"));
			fail("1.7.2 answered 500 here");
		}
		catch (UnchangeableObjectException expected) {
			assertTrue(expected.getMessage().contains("valueText"));
		}
		log.clear();
		flushes = 0;
		final Encounter dose = storedDose();
		try {
			postEncounter(dose, body("encounterType", VISIT_NOTE));
			fail("refused");
		}
		catch (ValidationException expected) {
			// 400 ... but the guard's own transaction had already committed the retype (SEC-1580)
		}
		assertEquals(VISIT_NOTE, db.typeUuid);
	}
}

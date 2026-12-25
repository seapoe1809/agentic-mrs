/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.UUID;

import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.openmrs.CareSetting;
import org.openmrs.Encounter;
import org.openmrs.EncounterRole;
import org.openmrs.Order;
import org.openmrs.Patient;
import org.openmrs.PatientIdentifier;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.TestOrder;
import org.openmrs.User;
import org.openmrs.api.EncounterService;
import org.openmrs.api.PatientService;
import org.openmrs.api.context.Context;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.Consult;
import org.openmrs.module.agenticmrsepisodes.PendingOrder;
import org.openmrs.module.agenticmrsepisodes.PendingOrderEvent;
import org.openmrs.module.agenticmrsepisodes.api.db.ConsultDao;
import org.openmrs.module.agenticmrsepisodes.api.db.OrderAckDao;
import org.openmrs.module.agenticmrsepisodes.api.db.PendingOrderDao;
import org.openmrs.module.agenticmrsepisodes.api.impl.PendingOrderServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionDao;
import org.openmrs.web.test.jupiter.BaseModuleWebContextSensitiveTest;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * BUG-0402 on real core (H2) with the module's real tables: a voided patient's pending orders leave the sender's list,
 * the cosigner's inbox, the patient list, the counts and the leaver's open work; the rows stay and come back when the
 * patient is unvoided. A patient voided by a real core MERGE is the exception: core does not move the module's rows to
 * the surviving patient, so those orders stay listed (hiding them would lose a real order). Also pins what the
 * acknowledge, supervised and consult lists do in the same cases. Synthetic patients only; rolled back.
 */
public class VoidedPatientListsTest extends BaseModuleWebContextSensitiveTest {

	static final List<String> OPEN = Arrays.asList(PendingOrder.PENDING, PendingOrder.RETURNED);

	@Autowired
	DbSessionFactory sessionFactory;

	PendingOrderDao dao;

	PendingOrderServiceImpl service;

	User me;

	Provider provider;

	EncounterRole supervising;

	int seq;

	@BeforeEach
	public void world() {
		dao = new PendingOrderDao();
		dao.setSessionFactory(sessionFactory);
		service = new PendingOrderServiceImpl();
		service.setDao(dao);
		me = Context.getAuthenticatedUser();
		provider = new Provider();
		provider.setPerson(me.getPerson());
		provider.setIdentifier("IT-0402");
		Context.getProviderService().saveProvider(provider);
		supervising = new EncounterRole();
		supervising.setName("it-0402-supervising");
		Context.getEncounterService().saveEncounterRole(supervising);
		fresh();
	}

	void fresh() {
		Context.flushSession();
		Context.clearSession();
	}

	Patient patient() {
		PatientService ps = Context.getPatientService();
		Patient p = new Patient();
		p.setGender("F");
		p.setBirthdate(new Date(0));
		p.addName(new PersonName("Zz" + (char) ('a' + seq), null, "Synthetic"));
		PatientIdentifier id = new PatientIdentifier("IT0402-" + seq++, ps.getPatientIdentifierType(2),
		        Context.getLocationService().getLocation(1));
		id.setPreferred(true);
		p.addIdentifier(id);
		return ps.savePatient(p);
	}

	/** Sent by the signed-in user to their own provider, so one login sees both the sent list and the inbox. */
	PendingOrder row(Patient p, String status) {
		PendingOrder o = new PendingOrder();
		o.setUuid(UUID.randomUUID().toString());
		o.setPatient(p);
		o.setSubmittedBy(me);
		o.setSubmitterProvider(provider);
		o.setCosigner(provider);
		o.setStatus(status);
		o.setBasketJson("{}");
		o.setDateSubmitted(new Date());
		o.setCreator(me);
		o.setDateCreated(new Date());
		dao.save(o);
		PendingOrderEvent e = new PendingOrderEvent();
		e.setPendingOrder(o);
		e.setAction(PendingOrderEvent.SUBMITTED);
		e.setUser(me);
		e.setDateOccurred(new Date());
		dao.saveEvent(e);
		return o;
	}

	static List<String> uuids(List<PendingOrder> rows) {
		List<String> out = new ArrayList<String>();
		for (PendingOrder p : rows) {
			out.add(p.getUuid());
		}
		Collections.sort(out);
		return out;
	}

	static List<String> sorted(PendingOrder... rows) {
		return uuids(Arrays.asList(rows));
	}

	/** Every list and every count agree on exactly {@code rows}. */
	void assertListed(String why, PendingOrder... rows) {
		fresh();
		List<String> want = sorted(rows);
		assertEquals(want, uuids(service.getForMeAsSubmitter(OPEN, 0, 0)), why + ": sent list");
		assertEquals(want.size(), service.countForMeAsSubmitter(OPEN), why + ": sent count");
		assertEquals(want, uuids(service.getForMeAsCosigner(OPEN, 0, 0)), why + ": inbox");
		assertEquals(want.size(), service.countForMeAsCosigner(OPEN), why + ": inbox count");
	}

	void assertPatientList(Patient p, PendingOrder... rows) {
		assertEquals(sorted(rows), uuids(service.getForPatient(p, OPEN, 0, 0)));
		assertEquals(rows.length, service.countForPatient(p, OPEN));
	}

	/** The row and its history are untouched. */
	void assertKept(PendingOrder o, String status) {
		PendingOrder now = dao.getByUuid(o.getUuid());
		assertNotNull(now);
		assertEquals(status, now.getStatus());
		assertEquals(Boolean.FALSE, now.getVoided());
		assertEquals(1, dao.getEvents(now).size());
	}

	AccountSessionDao.OpenWork openWork() {
		fresh();
		AccountSessionDao d = new AccountSessionDao();
		d.setSessionFactory(sessionFactory);
		return d.openWork(me.getUuid(), "it.a", "it.b", new Date());
	}

	Consult consult(Patient p) {
		Consult c = new Consult();
		c.setUuid(UUID.randomUUID().toString());
		c.setPatient(p);
		c.setRequestedBy(me);
		c.setRequesterProvider(provider);
		c.setAssignee(provider);
		c.setQuestion("synthetic question");
		c.setStatus(Consult.REQUESTED);
		c.setDateRequested(new Date());
		c.setCreator(me);
		c.setDateCreated(new Date());
		ConsultDao d = new ConsultDao();
		d.setSessionFactory(sessionFactory);
		return d.save(c);
	}

	@Test
	public void voidedPatient_leavesListsAndCounts_rowsKept_andComeBackOnUnvoid() {
		Patient ordinary = patient();
		Patient gone = patient();
		PendingOrder ok1 = row(ordinary, PendingOrder.PENDING);
		PendingOrder ok2 = row(ordinary, PendingOrder.RETURNED);
		PendingOrder v1 = row(gone, PendingOrder.PENDING);
		PendingOrder v2 = row(gone, PendingOrder.RETURNED);
		consult(ordinary);
		consult(gone);
		assertListed("before", ok1, ok2, v1, v2);

		PatientService ps = Context.getPatientService();
		ps.voidPatient(ps.getPatient(gone.getPatientId()), "it");
		assertListed("voided", ok1, ok2);
		assertPatientList(ps.getPatient(gone.getPatientId()));
		assertPatientList(ps.getPatient(ordinary.getPatientId()), ok1, ok2);
		assertKept(v1, PendingOrder.PENDING);
		assertKept(v2, PendingOrder.RETURNED);
		AccountSessionDao.OpenWork w = openWork();
		assertEquals(1, w.pendingCosigns.size());
		assertEquals(2, w.pendingSubmitted.size());
		assertEquals(1, w.openConsults.size());

		ps.unvoidPatient(ps.getPatient(gone.getPatientId()));
		assertListed("unvoided", ok1, ok2, v1, v2);
		assertPatientList(ps.getPatient(gone.getPatientId()), v1, v2);
		w = openWork();
		assertEquals(2, w.pendingCosigns.size());
		assertEquals(4, w.pendingSubmitted.size());
		assertEquals(2, w.openConsults.size());
	}

	/** Core's merge leaves the module's rows on the losing (voided) patient: they must stay in sight. */
	@Test
	public void mergedPatient_ordersStayListed_becauseCoreDoesNotMoveThem() throws Exception {
		Patient winner = patient();
		Patient loser = patient();
		Patient gone = patient();
		PendingOrder own = row(winner, PendingOrder.PENDING);
		PendingOrder m1 = row(loser, PendingOrder.PENDING);
		PendingOrder m2 = row(loser, PendingOrder.RETURNED);
		row(gone, PendingOrder.RETURNED);
		consult(loser);
		fresh();
		PatientService ps = Context.getPatientService();
		ps.voidPatient(ps.getPatient(gone.getPatientId()), "it");
		ps.mergePatients(ps.getPatient(winner.getPatientId()), ps.getPatient(loser.getPatientId()));
		fresh();

		assertTrue(ps.getPatient(loser.getPatientId()).getVoided());
		assertEquals(loser.getPatientId(), dao.getByUuid(m1.getUuid()).getPatient().getPatientId(),
		    "core does not move the row to the winner (if it ever does, BUG-0403 is done and the exception can go)");
		assertListed("merged", own, m1, m2);
		assertPatientList(ps.getPatient(loser.getPatientId()), m1, m2);
		assertPatientList(ps.getPatient(winner.getPatientId()), own);
		assertKept(m1, PendingOrder.PENDING);
		assertKept(m2, PendingOrder.RETURNED);
		AccountSessionDao.OpenWork w = openWork();
		assertEquals(2, w.pendingCosigns.size());
		assertEquals(3, w.pendingSubmitted.size());
		assertEquals(1, w.openConsults.size(), "a merged patient's consult is still reported as open work");

		// losing patient restored by hand (core refuses unvoidPatient here: the identifiers now belong to the winner):
		// not voided AND a merge log row = listed once, not twice
		sessionFactory.getCurrentSession().createSQLQuery("update patient set voided = false where patient_id = :p")
		        .setParameter("p", loser.getPatientId()).executeUpdate();
		assertListed("merged, then the losing patient restored", own, m1, m2);
	}

	/** The cosigner sees the losing patient's order and can answer it: Return sends it back to the sender. */
	@Test
	public void mergedPatient_cosignerCanReturnTheOrder() throws Exception {
		Patient winner = patient();
		Patient loser = patient();
		PendingOrder o = row(loser, PendingOrder.PENDING);
		o.setSubmittedBy(Context.getUserService().getUser(501)); // someone else sent it (nobody answers their own)
		o.setSubmitterProvider(Context.getProviderService().getProvider(1));
		dao.save(o);
		fresh();
		PatientService ps = Context.getPatientService();
		ps.mergePatients(ps.getPatient(winner.getPatientId()), ps.getPatient(loser.getPatientId()));
		fresh();
		List<PendingOrder> inbox = service.getForMeAsCosigner(OPEN, 0, 0);
		assertEquals(sorted(o), uuids(inbox));
		service.returnToSubmitter(inbox.get(0), "Merged record, please send it again");
		fresh();
		assertEquals(PendingOrder.RETURNED, dao.getByUuid(o.getUuid()).getStatus());
	}

	/** The other lists: real orders and encounters move with core's merge, a voided patient's leave the list. */
	@Test
	public void acknowledgeAndSupervisedLists_voidedLeavesOut_mergeMovesToTheWinner() throws Exception {
		Patient winner = patient();
		Patient loser = patient();
		Encounter e = new Encounter();
		EncounterService es = Context.getEncounterService();
		e.setPatient(loser);
		e.setEncounterType(es.getEncounterType(1));
		e.setLocation(Context.getLocationService().getLocation(1));
		e.setEncounterDatetime(new Date(System.currentTimeMillis() - 60000L));
		e.addProvider(supervising, provider);
		TestOrder t = new TestOrder();
		t.setPatient(loser);
		t.setConcept(Context.getConceptService().getConcept(5497));
		t.setOrderer(provider);
		t.setCareSetting(Context.getOrderService().getCareSettingByName(CareSetting.CareSettingType.OUTPATIENT.name()));
		t.setOrderType(Context.getOrderService().getOrderTypeByName("Test order"));
		t.setDateActivated(e.getEncounterDatetime());
		e.addOrder(t);
		es.saveEncounter(e);
		fresh();
		assertRealLists(e, t, loser, 1);
		PatientService ps = Context.getPatientService();
		ps.mergePatients(ps.getPatient(winner.getPatientId()), ps.getPatient(loser.getPatientId()));
		fresh();
		assertRealLists(e, t, winner, 1);
		ps.voidPatient(ps.getPatient(winner.getPatientId()), "it");
		fresh();
		assertRealLists(e, t, winner, 0);
	}

	void assertRealLists(Encounter e, Order t, Patient owner, int expected) {
		OrderAckDao acks = new OrderAckDao();
		acks.setSessionFactory(sessionFactory);
		int found = 0;
		for (Order o : acks.getPending("nurse", null, null, null, false, new Date(), 0, 0)) {
			if (o.getUuid().equals(t.getUuid())) {
				found++;
				assertEquals(owner.getPatientId(), o.getPatient().getPatientId());
			}
		}
		assertEquals(expected, found, "acknowledge list");
		List<Provider> mine = Collections.singletonList(provider);
		EncounterRole role = Context.getEncounterService().getEncounterRoleByUuid(supervising.getUuid());
		List<Encounter> supervised = dao.listSupervisedEncounters(mine, role, new Date(0), 0, 50);
		assertEquals(expected, supervised.size(), "supervised list");
		assertEquals(expected, dao.countSupervisedEncounters(mine, role, new Date(0)));
		for (Encounter x : supervised) {
			assertEquals(e.getUuid(), x.getUuid());
			assertEquals(owner.getPatientId(), x.getPatient().getPatientId());
		}
	}

	/**
	 * The patient is fetched with its rows: more rows add no statement; more patients add only the steps of core's
	 * batched name / address / attribute loads, not one SELECT per patient (1.9.4 did).
	 */
	@Test
	public void statements_doNotGrowWithRowsOrPatients() {
		Patient p = patient();
		for (int i = 0; i < 3; i++) {
			row(p, PendingOrder.RETURNED);
		}
		long few = statements();
		for (int i = 0; i < 20; i++) {
			row(p, PendingOrder.RETURNED);
		}
		assertEquals(few, statements(), "20 more rows");
		for (int i = 0; i < 2; i++) {
			row(patient(), PendingOrder.RETURNED);
		}
		long three = statements();
		for (int i = 0; i < 20; i++) {
			row(patient(), PendingOrder.RETURNED);
		}
		long many = statements();
		assertTrue(many - three < 10, "20 more patients: " + three + " -> " + many + " statements");
		fresh();
		Statistics s = statistics();
		assertEquals(45, dao.count(PendingOrderDao.Party.SUBMITTER, me, OPEN));
		assertEquals(1, s.getPrepareStatementCount(), "a count is one statement");
	}

	Statistics statistics() {
		Statistics s = sessionFactory.getHibernateSessionFactory().getStatistics();
		s.setStatisticsEnabled(true);
		s.clear();
		return s;
	}

	long statements() {
		fresh();
		Statistics s = statistics();
		dao.list(PendingOrderDao.Party.SUBMITTER, me, OPEN, 0, 100);
		return s.getPrepareStatementCount();
	}
}

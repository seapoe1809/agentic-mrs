/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Field;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.openmrs.EncounterRole;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Privilege;
import org.openmrs.Provider;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.UserService;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.UsernamePasswordCredentials;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.PendingOrder;
import org.openmrs.module.agenticmrsepisodes.PendingOrderEvent;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService;
import org.openmrs.module.agenticmrsepisodes.api.db.PendingOrderDao;
import org.openmrs.module.agenticmrsepisodes.api.impl.PendingOrderServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.impl.SupervisorServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionDao;
import org.openmrs.util.PrivilegeConstants;
import org.openmrs.web.test.jupiter.BaseModuleWebContextSensitiveTest;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * BUG-0419 on real core (H2) with the module's real tables and DAO: the sender withdraws a RETURNED request (a stop
 * request and a new order). It leaves the sent list, the counts and the leaver's open work; the row, the return and its
 * reason stay readable; the real order is not touched. Refused for anyone else, after a cosign and after it was sent
 * again. Synthetic users only; rolled back.
 */
public class WithdrawReturnedTest extends BaseModuleWebContextSensitiveTest {

	static final String PATIENT = PendingOrderStopTest.PATIENT;

	static final String DRUG_ORDER = PendingOrderStopTest.DRUG_ORDER;

	static final List<String> OPEN = Arrays.asList(PendingOrder.PENDING, PendingOrder.RETURNED);

	@Autowired
	DbSessionFactory sessionFactory;

	PendingOrderDao dao;

	PendingOrderServiceImpl service;

	String nurse;

	String nurse2;

	String doctor;

	@BeforeEach
	public void world() throws Exception {
		nurse = user("nurse", PendingOrderService.PRIV_SUBMIT);
		nurse2 = user("nurse2", PendingOrderService.PRIV_SUBMIT);
		doctor = user("doctor", PendingOrderService.PRIV_COSIGN, PendingOrderService.PRIV_SUBMIT, "Add Orders");
		dao = new PendingOrderDao();
		dao.setSessionFactory(sessionFactory);
		service = new PendingOrderServiceImpl() {

			@Override
			protected void writeUserProperty(User user, String key, String value) {
				// the last-cosigner property: not part of this test
			}
		};
		service.setDao(dao);
		SupervisorServiceImpl sup = new SupervisorServiceImpl();
		sup.setDao(dao);
		service.setSupervisorService(sup);
		fresh();
	}

	void fresh() {
		Context.flushSession();
		Context.clearSession();
	}

	String user(String name, String... extra) throws Exception {
		UserService us = Context.getUserService();
		Role role = new Role("it-" + name, "x");
		List<String> privileges = new ArrayList<String>(Arrays.asList(extra));
		for (Field f : PrivilegeConstants.class.getFields()) {
			String v = f.getType() == String.class ? (String) f.get(null) : "";
			if (v.startsWith("Get ")) {
				privileges.add(v);
			}
		}
		for (String p : privileges) {
			Privilege x = us.getPrivilege(p);
			role.addPrivilege(x != null ? x : us.savePrivilege(new Privilege(p, "x")));
		}
		us.saveRole(role);
		Person person = new Person();
		person.setGender("F");
		person.addName(new PersonName("Zz" + name, null, "Synthetic"));
		User u = new User(person);
		u.setUsername("it-" + name);
		u.addRole(role);
		us.createUser(u, PendingOrderStopTest.PASSWORD);
		Provider p = new Provider();
		p.setPerson(person);
		p.setIdentifier("it-" + name);
		return Context.getProviderService().saveProvider(p).getUuid();
	}

	void as(String name) {
		fresh();
		Context.logout();
		Context.authenticate(new UsernamePasswordCredentials("it-" + name, PendingOrderStopTest.PASSWORD));
	}

	String row(String text, Object... values) {
		Context.flushSession();
		try (PreparedStatement s = getConnection().prepareStatement(text)) {
			for (int i = 0; i < values.length; i++) {
				s.setObject(i + 1, values[i]);
			}
			try (ResultSet r = s.executeQuery()) {
				StringBuilder b = new StringBuilder();
				while (r.next()) {
					for (int i = 1; i <= r.getMetaData().getColumnCount(); i++) {
						b.append(r.getString(i)).append('|');
					}
					b.append(';');
				}
				return b.toString();
			}
		}
		catch (Exception e) {
			throw new IllegalStateException(e);
		}
	}

	/** {@code stop}: Request stop of order 3; else a new test order (the concept of a test order of the dataset). */
	Map<String, Object> basket(boolean stop) {
		Map<String, Object> line = new LinkedHashMap<String, Object>();
		line.put("patient", PATIENT);
		line.put("orderer", nurse);
		if (stop) {
			line.put("action", "DISCONTINUE");
			line.put("type", "drugorder");
			line.put("previousOrder", DRUG_ORDER);
			line.put("orderReasonNonCoded", "Patient refused");
		} else {
			line.put("action", "NEW");
			line.put("type", "testorder");
			line.put("careSetting", Context.getOrderService().getCareSetting(1).getUuid());
			line.put("concept", Context.getConceptService().getConcept(5497).getUuid());
		}
		Map<String, Object> ep = new LinkedHashMap<String, Object>();
		ep.put("provider", nurse);
		ep.put("encounterRole", EncounterRole.UNKNOWN_ENCOUNTER_ROLE_UUID);
		Map<String, Object> b = new LinkedHashMap<String, Object>();
		b.put("patient", PATIENT);
		b.put("encounterType", PendingOrderStopTest.ENCOUNTER_TYPE);
		b.put("visit", PendingOrderStopTest.VISIT);
		b.put("location", PendingOrderStopTest.LOCATION);
		b.put("encounterProviders", new ArrayList<Object>(Arrays.asList(ep)));
		b.put("obs", new ArrayList<Object>());
		b.put("orders", new ArrayList<Object>(Arrays.asList(line)));
		return b;
	}

	/** Sent by the nurse, returned by the doctor; the nurse is signed in afterwards. */
	String returned(boolean stop) {
		as("nurse");
		String uuid = service.submit(null, null, doctor, basket(stop), null, null).getUuid();
		as("doctor");
		service.returnToSubmitter(dao.getByUuid(uuid), "Keep it for now");
		as("nurse");
		return uuid;
	}

	void assertOpen(int sent, int patient) {
		fresh();
		assertEquals(sent, service.getForMeAsSubmitter(OPEN, 0, 0).size(), "sent list");
		assertEquals(sent, service.countForMeAsSubmitter(OPEN), "sent count");
		Patient p = Context.getPatientService().getPatientByUuid(PATIENT);
		assertEquals(patient, service.getForPatient(p, OPEN, 0, 0).size(), "patient list");
		assertEquals(patient, service.countForPatient(p, OPEN), "patient count");
		AccountSessionDao d = new AccountSessionDao();
		d.setSessionFactory(sessionFactory);
		assertEquals(sent, d.openWork(Context.getAuthenticatedUser().getUuid(), "it.a", "it.b", new Date())
		        .pendingSubmitted.size(), "open work");
	}

	String status(String uuid) {
		return row("select status from agenticmrs_pending_order where uuid = ?", uuid);
	}

	static final String ORDERS = "select (select count(*) from orders), (select count(*) from encounter),"
	        + " (select concat(coalesce(cast(date_stopped as varchar(40)), 'active'), voided) from orders where uuid = ?)";

	@Test
	public void sender_withdrawsAReturnedStopRequest_andAReturnedOrder_historyStays() {
		String before = row(ORDERS, DRUG_ORDER);
		assertTrue(before.contains("active"), before);
		String stop = returned(true);
		String order = returned(false);
		assertOpen(2, 2);
		int left = 2;
		for (String uuid : new String[] { stop, order }) {
			service.withdraw(dao.getByUuid(uuid), "agreed");
			assertOpen(--left, left);
			assertEquals("WITHDRAWN|Keep it for now|it-nurse|FALSE|;", row("select p.status, p.return_reason, u.username,"
			        + " p.voided from agenticmrs_pending_order p join users u on u.user_id = p.decided_by where p.uuid = ?",
			    uuid));
			assertEquals("SUBMITTED|it-nurse|null|;RETURNED|it-doctor|Keep it for now|;WITHDRAWN|it-nurse|agreed|;",
			    row("select e.action, u.username, e.detail from agenticmrs_pending_order_event e join users u on"
			            + " u.user_id = e.user_id join agenticmrs_pending_order p on p.pending_order_id = e.pending_order_id"
			            + " where p.uuid = ? order by e.pending_order_event_id", uuid));
			PendingOrder p = service.getByUuid(uuid);
			assertEquals(3, service.getEvents(p).size());
			assertEquals(PendingOrderEvent.RETURNED, service.getEvents(p).get(1).getAction());
		}
		assertEquals(2, service.getForMeAsSubmitter(Arrays.asList(PendingOrder.WITHDRAWN), 0, 0).size(), "still readable");
		assertEquals(before, row(ORDERS, DRUG_ORDER), "no order or encounter written, the order to stop still active");
	}

	@Test
	public void refused_forAnyoneElse_afterACosign_andWhenSentAgain() {
		String uuid = returned(true);
		for (String other : new String[] { "nurse2", "doctor" }) {
			as(other);
			assertThrows(APIAuthenticationException.class, () -> service.withdraw(dao.getByUuid(uuid), null), other);
		}
		assertEquals("RETURNED|;", status(uuid));
		// sent again: the new request is the open one
		String first = returned(false);
		String again = service.submit(null, null, doctor, basket(false), null, first).getUuid();
		fresh();
		ValidationException e = assertThrows(ValidationException.class, () -> service.withdraw(dao.getByUuid(first), null));
		assertTrue(e.getMessage().contains("already sent again"), e.getMessage());
		assertEquals("RETURNED|;", status(first));
		assertEquals("PENDING|;", status(again));
		// cosigned (state only: the cosign itself is PendingOrderStopTest's)
		PendingOrder c = dao.getByUuid(again);
		c.setStatus(PendingOrder.COSIGNED);
		dao.save(c);
		fresh();
		ValidationException f = assertThrows(ValidationException.class, () -> service.withdraw(dao.getByUuid(again), null));
		assertTrue(f.getMessage().contains("cosigned"), f.getMessage());
		// dropped: it cannot be sent again as a resend
		service.withdraw(dao.getByUuid(uuid), null);
		fresh();
		assertThrows(ValidationException.class, () -> service.submit(null, null, doctor, basket(false), null, uuid));
		assertEquals("WITHDRAWN|;", status(uuid));
	}

	int sent(String... statuses) {
		List<String> st = Arrays.asList(statuses);
		int n = service.getForMeAsSubmitter(st, 0, 0).size();
		assertEquals(n, service.countForMeAsSubmitter(st), "the total matches the list");
		return n;
	}

	/** The gap left by 1.9.7: whatever became of the newer request, the replaced one is off the sender's list. */
	@Test
	public void bug0419_replacedRequest_isLeftOutOfTheSendersListAndTotal_historyStays() {
		String first = returned(false);
		assertEquals(1, sent(PendingOrder.RETURNED));
		String second = service.submit(null, null, doctor, basket(false), null, first).getUuid();
		fresh();
		assertEquals(0, sent(PendingOrder.RETURNED));
		assertEquals(1, sent(PendingOrder.PENDING, PendingOrder.RETURNED));
		assertEquals(1, sent(), "without a status filter too");
		// returned a second time: shown once, the newer one
		as("doctor");
		service.returnToSubmitter(dao.getByUuid(second), "Still no");
		as("nurse");
		List<PendingOrder> l = service.getForMeAsSubmitter(Arrays.asList(PendingOrder.RETURNED), 0, 0);
		assertEquals(1, l.size());
		assertEquals(second, l.get(0).getUuid());
		// whatever happens to the newer one
		for (String st : new String[] { PendingOrder.COSIGNED, PendingOrder.WITHDRAWN }) {
			PendingOrder p = dao.getByUuid(second);
			p.setStatus(st);
			dao.save(p);
			fresh();
			assertEquals(0, sent(PendingOrder.PENDING, PendingOrder.RETURNED), st);
			assertEquals(1, sent(st));
		}
		// by uuid, with its history, and in the patient's list
		PendingOrder old = service.getByUuid(first);
		assertEquals(PendingOrder.RETURNED, old.getStatus());
		assertEquals("Keep it for now", old.getReturnReason());
		assertEquals(2, service.getEvents(old).size());
		assertEquals(1, service.countForPatient(old.getPatient(), OPEN));
		// a request nobody sent again is still shown
		returned(true);
		assertEquals(1, sent(PendingOrder.RETURNED));
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.File;
import java.lang.reflect.Field;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Savepoint;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.List;

import javax.xml.parsers.DocumentBuilderFactory;

import org.aopalliance.aop.Advice;
import org.hibernate.FlushMode;
import org.hibernate.SessionFactory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.openmrs.DrugOrder;
import org.openmrs.Encounter;
import org.openmrs.Obs;
import org.openmrs.Order;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Privilege;
import org.openmrs.Provider;
import org.openmrs.ProviderAttribute;
import org.openmrs.ProviderAttributeType;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.api.UserService;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.UsernamePasswordCredentials;
import org.openmrs.customdatatype.datatype.FreeTextDatatype;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks;
import org.openmrs.module.agenticmrsepisodes.api.guard.OrderingPrivilegeGuard;
import org.openmrs.module.webservices.rest.web.v1_0.controller.jupiter.RestControllerTestUtils;
import org.openmrs.util.PrivilegeConstants;
import org.springframework.beans.factory.annotation.Autowired;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

/**
 * TASK-0085 on real core (H2, standard test dataset) with the module's own config.xml advice: a provider an admin
 * marked "not credentialed" or deactivated cannot sign a new / revised order through OrderService.saveOrder or
 * EncounterService.saveEncounter (400 with the agenticmrs.ordering.* code, nothing stored: no encounter, no obs, no
 * order row), while a DISCONTINUE still goes through. Owner rule: a provider whose licence and DEA are expired
 * (Credential Status "expired") still orders. A request is simulated as in MarBypassTest (FlushMode MANUAL, flush
 * only on success, savepoint rollback on refusal). Synthetic users only; the test transaction is rolled back.
 */
public class OrderingPrivilegeTest extends RestControllerTestUtils {

	static final String DRUG_ORDER = "e3d621f0-a4d5-47d1-a4e1-5ace3f66d43a"; // order 3 of patient 2, active

	static final String PASSWORD = "Synthetic123";

	static final String CREDENTIAL_STATUS = "a9e1c005-0000-4000-8000-000000000008";

	@Autowired
	SessionFactory sessions;

	final List<Object[]> advice = new ArrayList<Object[]>();

	String doctor;

	static File repo() {
		File d = new File(System.getProperty("user.dir")).getAbsoluteFile();
		while (d != null && !new File(d, "knowledgebase/credentialing/attribute-types.json").isFile()) {
			d = d.getParentFile();
		}
		assertNotNull(d, "repo root");
		return d;
	}

	void loadAdvice() throws Exception {
		File config = new File(repo(), "src/backend-modules/agenticmrs-episodes/omod/src/main/resources/config.xml");
		NodeList l = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(config).getElementsByTagName("advice");
		boolean ordering = false;
		for (int i = 0; i < l.getLength(); i++) {
			Element a = (Element) l.item(i);
			Class<?> point = Class.forName(a.getElementsByTagName("point").item(0).getTextContent().trim());
			String cls = a.getElementsByTagName("class").item(0).getTextContent().trim();
			ordering |= cls.equals(OrderingPrivilegeGuard.class.getName());
			Advice guard = (Advice) Class.forName(cls).getDeclaredConstructor().newInstance();
			Context.addAdvice(point, guard);
			advice.add(new Object[] { point, guard });
		}
		assertTrue(ordering, "config.xml registers OrderingPrivilegeGuard");
	}

	@AfterEach
	public void removeAdvice() {
		for (Object[] a : advice) {
			Context.removeAdvice((Class<?>) a[0], (Advice) a[1]);
		}
	}

	ProviderAttributeType type(String uuid, String name) {
		ProviderAttributeType t = new ProviderAttributeType();
		t.setUuid(uuid);
		t.setName(name);
		t.setMinOccurs(0);
		t.setMaxOccurs(1);
		t.setDatatypeClassname(FreeTextDatatype.class.getName());
		return Context.getProviderService().saveProviderAttributeType(t);
	}

	@BeforeEach
	public void world() throws Exception {
		type(CredentialChecks.ORDERING_ATTRIBUTE_UUID, "Ordering Privileges");
		type(CREDENTIAL_STATUS, "Credential Status");
		doctor = user("doctor", "Add Orders", "Edit Orders", "Add Encounters", "Edit Encounters", "Add Observations",
		    "Edit Observations");
		loadAdvice();
		Context.flushSession();
	}

	/** A synthetic login with every read privilege plus {@code extra}, and a provider record; returns its uuid. */
	String user(String name, String... extra) throws Exception {
		UserService us = Context.getUserService();
		Role role = new Role("it-" + name, "x");
		List<String> privileges = new ArrayList<String>(Arrays.asList(extra));
		for (Field f : PrivilegeConstants.class.getFields()) {
			String v = f.getType() == String.class ? (String) f.get(null) : "";
			if (v.startsWith("Get ") || v.startsWith("View ")) {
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
		us.createUser(u, PASSWORD);
		Provider p = new Provider();
		p.setPerson(person);
		p.setIdentifier("it-" + name);
		return Context.getProviderService().saveProvider(p).getUuid();
	}

	/** As the admin (setup): the provider attribute, stored through core. */
	void attribute(String typeUuid, String value) {
		Context.logout();
		authenticate();
		Provider p = Context.getProviderService().getProviderByUuid(doctor);
		ProviderAttribute a = new ProviderAttribute();
		a.setAttributeType(Context.getProviderService().getProviderAttributeTypeByUuid(typeUuid));
		a.setValue(value);
		p.setAttribute(a);
		Context.getProviderService().saveProvider(p);
		Context.flushSession();
		Context.clearSession();
	}

	void retireDoctor() {
		Context.logout();
		authenticate();
		Context.getProviderService().retireProvider(Context.getProviderService().getProviderByUuid(doctor), "left");
		Context.flushSession();
		Context.clearSession();
	}

	void as(String name) {
		Context.logout();
		Context.authenticate(new UsernamePasswordCredentials("it-" + name, PASSWORD));
	}

	String row(String text, Object... values) {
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

	String counts() {
		return row("select (select count(*) from encounter), (select count(*) from obs), (select count(*) from orders)");
	}

	interface Call {

		void run() throws Exception;
	}

	/** One request (see MarBypassTest.request): null, or the refusal. */
	Throwable request(Call call) {
		Context.clearSession();
		sessions.getCurrentSession().setHibernateFlushMode(FlushMode.MANUAL);
		Savepoint start = null;
		try {
			start = getConnection().setSavepoint();
			call.run();
			sessions.getCurrentSession().flush();
			return null;
		}
		catch (Throwable t) {
			try {
				getConnection().rollback(start);
			}
			catch (SQLException e) {
				throw new IllegalStateException(e);
			}
			return t;
		}
		finally {
			Context.clearSession();
			sessions.getCurrentSession().setHibernateFlushMode(FlushMode.AUTO);
		}
	}

	static String code(Throwable t) {
		for (Throwable x = t; x != null; x = x.getCause()) {
			if (x instanceof ValidationException && ((ValidationException) x).getErrors() != null
			        && ((ValidationException) x).getErrors().getGlobalError() != null) {
				return ((ValidationException) x).getErrors().getGlobalError().getCode();
			}
		}
		return String.valueOf(t);
	}

	/** A REVISE of order 3 by the doctor (a new signature), in order 3's encounter. */
	DrugOrder revision() {
		Order o3 = Context.getOrderService().getOrderByUuid(DRUG_ORDER);
		DrugOrder r = (DrugOrder) o3.cloneForRevision();
		r.setOrderer(Context.getProviderService().getProviderByUuid(doctor));
		r.setEncounter(o3.getEncounter());
		r.setDateActivated(new Date());
		return r;
	}

	/** POST /encounter as the domain sees it: a new encounter of patient 2 with an obs and one order. */
	Encounter newEncounter(Order order, boolean withObs) {
		Order o3 = Context.getOrderService().getOrderByUuid(DRUG_ORDER);
		Encounter e = new Encounter();
		e.setPatient(o3.getPatient());
		e.setEncounterType(o3.getEncounter().getEncounterType());
		e.setLocation(o3.getEncounter().getLocation());
		e.setEncounterDatetime(new Date());
		e.addProvider(Context.getEncounterService().getEncounterRoleByUuid(
		    org.openmrs.EncounterRole.UNKNOWN_ENCOUNTER_ROLE_UUID), Context.getProviderService().getProviderByUuid(doctor));
		if (withObs) {
			Obs note = new Obs();
			note.setPerson(o3.getPatient());
			note.setConcept(Context.getConceptService().getConcept(19)); // a text concept of the standard dataset
			note.setValueText("synthetic note");
			note.setObsDatetime(new Date());
			e.addObs(note);
		}
		order.setEncounter(e);
		e.addOrder(order);
		return e;
	}

	@Test
	public void notCredentialed_cannotSign_overOrderOrEncounter_nothingStored_discontinueStillWorks() {
		attribute(CredentialChecks.ORDERING_ATTRIBUTE_UUID, "not_credentialed");
		String before = counts();
		as("doctor");
		Throwable t = request(() -> Context.getOrderService().saveOrder(revision(), null));
		assertEquals(OrderingPrivilegeGuard.CODE_NOT_CREDENTIALED, code(t), String.valueOf(t));
		Throwable e = request(() -> Context.getEncounterService().saveEncounter(newEncounter(revision(), true)));
		assertEquals(OrderingPrivilegeGuard.CODE_NOT_CREDENTIALED, code(e), String.valueOf(e));
		assertEquals(before, counts(), "no partial encounter / obs / order");
		assertEquals("null|;", row("select date_stopped from orders where uuid = ?", DRUG_ORDER));
		// DISCONTINUE: stopping never needs ordering privileges
		Throwable stop = request(() -> {
			Order o3 = Context.getOrderService().getOrderByUuid(DRUG_ORDER);
			Order d = o3.cloneForDiscontinuing();
			d.setOrderer(Context.getProviderService().getProviderByUuid(doctor));
			d.setOrderReasonNonCoded("Patient refused");
			Context.getEncounterService().saveEncounter(newEncounter(d, false));
		});
		assertNull(stop, String.valueOf(stop));
		assertFalse(row("select date_stopped from orders where uuid = ?", DRUG_ORDER).startsWith("null"),
		    "core stopped order 3");
	}

	@Test
	public void deactivated_cannotSign() {
		retireDoctor();
		String before = counts();
		as("doctor");
		Throwable t = request(() -> Context.getOrderService().saveOrder(revision(), null));
		assertEquals(OrderingPrivilegeGuard.CODE_DEACTIVATED, code(t), String.valueOf(t));
		assertEquals(before, counts());
	}

	@Test
	public void ownerRule_expiredCredentialStatus_stillSigns() {
		attribute(CREDENTIAL_STATUS, "expired"); // licence + DEA expired: computed status, alerts only
		String orders = row("select count(*) from orders");
		as("doctor");
		Throwable t = request(() -> Context.getOrderService().saveOrder(revision(), null));
		assertNull(t, String.valueOf(t));
		assertEquals(Integer.parseInt(orders.replaceAll("[|;]", "")) + 1,
		    Integer.parseInt(row("select count(*) from orders").replaceAll("[|;]", "")), "the revision was stored");
		// and back from not credentialed: credentialed again = can order again
		attribute(CredentialChecks.ORDERING_ATTRIBUTE_UUID, "not_credentialed");
		attribute(CredentialChecks.ORDERING_ATTRIBUTE_UUID, "credentialed");
		assertTrue(CredentialChecks.canOrder(Context.getProviderService().getProviderByUuid(doctor)));
	}
}

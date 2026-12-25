/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.guard;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.Method;
import java.util.Date;
import java.util.LinkedHashSet;
import java.util.concurrent.atomic.AtomicInteger;

import org.aopalliance.intercept.MethodInvocation;
import org.junit.Before;
import org.junit.Test;
import org.openmrs.Drug;
import org.openmrs.DrugOrder;
import org.openmrs.Encounter;
import org.openmrs.EncounterProvider;
import org.openmrs.EncounterRole;
import org.openmrs.Order;
import org.openmrs.api.OrderContext;
import org.openmrs.OrderGroup;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.ProviderAttribute;
import org.openmrs.ProviderAttributeType;
import org.openmrs.TestOrder;
import org.openmrs.api.EncounterService;
import org.openmrs.api.OrderService;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks;

/**
 * TASK-0085: ordering is blocked only by an administrator (provider retired = deactivated, Ordering Privileges =
 * not_credentialed); licence / DEA expiry never blocks (owner decision 2026-12-24). The advice on EncounterService /
 * OrderService refuses NEW / REVISE / RENEW, lets DISCONTINUE through, checks the mid-level's supervising provider,
 * and runs without a Context (no query, no transaction: nothing of the caller's session is flushed). Synthetic staff.
 */
public class OrderingPrivilegeGuardTest {

	static final Method SAVE_ENCOUNTER = Invocations.method(EncounterService.class, "saveEncounter", Encounter.class);

	static final Method SAVE_ORDER = Invocations.method(OrderService.class, "saveOrder", Order.class, OrderContext.class);

	static final Method SAVE_RETRO = Invocations.method(OrderService.class, "saveRetrospectiveOrder", Order.class,
	    OrderContext.class);

	static final Method SAVE_GROUP = Invocations.method(OrderService.class, "saveOrderGroup", OrderGroup.class);

	static final Method DISCONTINUE = Invocations.method(OrderService.class, "discontinueOrder", Order.class,
	    String.class, Date.class, Provider.class, Encounter.class);

	final AtomicInteger proceeded = new AtomicInteger();

	boolean system;

	final OrderingPrivilegeGuard guard = new OrderingPrivilegeGuard() {

		@Override
		protected boolean isSystem() {
			return system;
		}
	};

	Provider doctor;

	static final ProviderAttributeType ORDERING = type(CredentialChecks.ORDERING_ATTRIBUTE_UUID);

	static final ProviderAttributeType CREDENTIAL_STATUS = type("a9e1c005-0000-4000-8000-000000000008");

	static final ProviderAttributeType LICENCE_EXPIRY = type("a9e1c005-0000-4000-8000-000000000006");

	static ProviderAttributeType type(String uuid) {
		ProviderAttributeType t = new ProviderAttributeType();
		t.setUuid(uuid);
		return t;
	}

	static Provider provider(int id, String given, String family) {
		Person person = new Person(100 + id);
		person.addName(new PersonName(given, null, family));
		Provider p = new Provider(id);
		p.setUuid("prov-" + id);
		p.setPerson(person);
		p.setRetired(false);
		return p;
	}

	/** A stored (loaded) attribute: FreeText keeps the text as its value reference. */
	static void attribute(Provider p, ProviderAttributeType t, String stored) {
		ProviderAttribute a = new ProviderAttribute();
		a.setAttributeType(t);
		a.setValueReferenceInternal(stored);
		p.addAttribute(a);
	}

	@Before
	public void setUp() {
		doctor = provider(12, "Ada", "Okafor");
	}

	static DrugOrder drugOrder(Provider orderer, Order.Action action) {
		DrugOrder o = new DrugOrder();
		o.setOrderer(orderer);
		o.setAction(action);
		return o;
	}

	static Encounter encounter(Order... orders) {
		Encounter e = new Encounter();
		e.setOrders(new LinkedHashSet<Order>());
		for (Order o : orders) {
			e.addOrder(o);
		}
		return e;
	}

	Object call(Method m, Object... args) throws Throwable {
		return guard.invoke(Invocations.of(m, args, proceeded));
	}

	String refused(String code, Method m, Object... args) throws Throwable {
		try {
			call(m, args);
			fail("expected 400 " + code);
			return null;
		}
		catch (ValidationException e) {
			assertEquals(e.getMessage(), code, e.getErrors().getGlobalError().getCode());
			assertEquals("nothing reached core's save", 0, proceeded.get());
			return e.getMessage();
		}
	}

	@Test
	public void task0085_activeProvider_newOrder_passes() throws Throwable {
		call(SAVE_ENCOUNTER, encounter(drugOrder(doctor, Order.Action.NEW)));
		call(SAVE_ORDER, drugOrder(doctor, Order.Action.NEW), null);
		assertEquals(2, proceeded.get());
		assertTrue("no attribute = credentialed (staff ordering before 1.9.1 keep ordering)", CredentialChecks.canOrder(doctor));
	}

	@Test
	public void task0085_notCredentialed_newOrder_isRefused_withAPlainMessage() throws Throwable {
		attribute(doctor, ORDERING, "not_credentialed");
		String msg = refused(OrderingPrivilegeGuard.CODE_NOT_CREDENTIALED, SAVE_ENCOUNTER,
		    encounter(drugOrder(doctor, Order.Action.NEW)));
		assertTrue(msg, msg.startsWith("Ada Okafor can't sign new orders"));
		assertTrue(msg, msg.contains("an administrator marked them not credentialed for ordering"));
		assertTrue(msg, msg.contains("Stopping an order still works"));
		assertFalse("no stack trace / class names", msg.contains("Exception"));
	}

	@Test
	public void task0085_deactivated_newOrder_isRefused() throws Throwable {
		doctor.setRetired(true);
		String msg = refused(OrderingPrivilegeGuard.CODE_DEACTIVATED, SAVE_ORDER, drugOrder(doctor, Order.Action.NEW),
		    null);
		assertTrue(msg, msg.contains("an administrator deactivated this provider record"));
	}

	@Test
	public void task0085_deactivatedWins_overNotCredentialed() {
		attribute(doctor, ORDERING, "not_credentialed");
		doctor.setRetired(true);
		assertEquals(CredentialChecks.STATE_DEACTIVATED, CredentialChecks.orderingState(doctor));
	}

	@Test
	public void task0085_reviseAndRenew_areRefused_testOrdersToo() throws Throwable {
		attribute(doctor, ORDERING, "not_credentialed");
		refused(OrderingPrivilegeGuard.CODE_NOT_CREDENTIALED, SAVE_ORDER, drugOrder(doctor, Order.Action.REVISE), null);
		refused(OrderingPrivilegeGuard.CODE_NOT_CREDENTIALED, SAVE_RETRO, drugOrder(doctor, Order.Action.RENEW), null);
		TestOrder lab = new TestOrder();
		lab.setOrderer(doctor);
		refused(OrderingPrivilegeGuard.CODE_NOT_CREDENTIALED, SAVE_ENCOUNTER, encounter(lab));
	}

	@Test
	public void task0085_discontinue_staysAllowed_forABlockedProvider() throws Throwable {
		attribute(doctor, ORDERING, "not_credentialed");
		call(SAVE_ENCOUNTER, encounter(drugOrder(doctor, Order.Action.DISCONTINUE)));
		call(SAVE_ORDER, drugOrder(doctor, Order.Action.DISCONTINUE), null);
		call(DISCONTINUE, new DrugOrder(), "stop", null, doctor, new Encounter());
		doctor.setRetired(true);
		call(SAVE_ENCOUNTER, encounter(drugOrder(doctor, Order.Action.DISCONTINUE)));
		assertEquals(4, proceeded.get());
	}

	@Test
	public void task0085_aBasketWithAStopAndANewOrder_isRefused() throws Throwable {
		attribute(doctor, ORDERING, "not_credentialed");
		refused(OrderingPrivilegeGuard.CODE_NOT_CREDENTIALED, SAVE_ENCOUNTER,
		    encounter(drugOrder(doctor, Order.Action.DISCONTINUE), drugOrder(doctor, Order.Action.NEW)));
	}

	@Test
	public void task0085_existingVoidedAndDaemonSaves_passThrough() throws Throwable {
		attribute(doctor, ORDERING, "not_credentialed");
		DrugOrder stored = drugOrder(doctor, Order.Action.NEW);
		stored.setOrderId(5); // a re-save of an existing order (core's own updates), not a new signature
		call(SAVE_ORDER, stored, null);
		call(SAVE_ENCOUNTER, encounter(stored)); // edit of an encounter whose orders are all stored
		DrugOrder voided = drugOrder(doctor, Order.Action.NEW);
		voided.setVoided(true);
		call(SAVE_ENCOUNTER, encounter(voided));
		Encounter voidedEncounter = encounter(drugOrder(doctor, Order.Action.NEW));
		voidedEncounter.setVoided(true);
		call(SAVE_ENCOUNTER, voidedEncounter);
		system = true;
		call(SAVE_ENCOUNTER, encounter(drugOrder(doctor, Order.Action.NEW)));
		assertEquals(5, proceeded.get());
	}

	@Test
	public void task0085_orderGroup_newOrdersAreChecked() throws Throwable {
		attribute(doctor, ORDERING, "not_credentialed");
		OrderGroup g = new OrderGroup();
		g.addOrder(drugOrder(doctor, Order.Action.NEW));
		refused(OrderingPrivilegeGuard.CODE_NOT_CREDENTIALED, SAVE_GROUP, g);
	}

	EncounterProvider supervisorOn(Encounter e, Provider sup, boolean byName) {
		EncounterRole role = new EncounterRole();
		if (byName) {
			role.setUuid("site-specific-role-uuid");
			role.setName(SupervisorService.ROLE_NAME);
		} else {
			role.setUuid(SupervisorService.DEFAULT_ENCOUNTER_ROLE_UUID);
		}
		EncounterProvider ep = new EncounterProvider();
		ep.setProvider(sup);
		ep.setEncounterRole(role);
		e.getEncounterProviders().add(ep);
		return ep;
	}

	@Test
	public void task0085_midLevel_blockedSupervisingProvider_isRefused() throws Throwable {
		Provider midLevel = provider(21, "Mia", "Mid");
		Provider sup = provider(22, "Sam", "Senior");
		attribute(sup, ORDERING, "not_credentialed");
		Encounter e = encounter(drugOrder(midLevel, Order.Action.NEW));
		supervisorOn(e, sup, false);
		String msg = refused(OrderingPrivilegeGuard.CODE_SUPERVISOR, SAVE_ENCOUNTER, e);
		assertTrue(msg, msg.startsWith("Your supervising doctor Sam Senior can't sign orders now"));
		// POST /order into that encounter: same rule
		DrugOrder o = drugOrder(midLevel, Order.Action.NEW);
		o.setEncounter(e);
		refused(OrderingPrivilegeGuard.CODE_SUPERVISOR, SAVE_ORDER, o, null);
		// the role matched by name too; a voided supervisor row does not count
		Encounter byName = encounter(drugOrder(midLevel, Order.Action.NEW));
		supervisorOn(byName, sup, true);
		refused(OrderingPrivilegeGuard.CODE_SUPERVISOR, SAVE_ENCOUNTER, byName);
		Encounter voidedRow = encounter(drugOrder(midLevel, Order.Action.NEW));
		supervisorOn(voidedRow, sup, false).setVoided(true);
		call(SAVE_ENCOUNTER, voidedRow);
		// a stop by the mid-level under a blocked supervisor still goes through
		Encounter stop = encounter(drugOrder(midLevel, Order.Action.DISCONTINUE));
		supervisorOn(stop, sup, false);
		call(SAVE_ENCOUNTER, stop);
		assertEquals(2, proceeded.get());
	}

	@Test
	public void task0085_ownerRule_expiredLicenceAndDea_doNotBlock_evenAControlledSubstance() throws Throwable {
		// Credential Status computed "expired" by the licence sync / nightly job, licence expiry in the past
		attribute(doctor, CREDENTIAL_STATUS, "expired");
		attribute(doctor, LICENCE_EXPIRY, "2026-01-31");
		DrugOrder morphine = drugOrder(doctor, Order.Action.NEW);
		Drug d = new Drug();
		d.setName("Morphine sulfate 10 mg (synthetic test drug, schedule II)");
		morphine.setDrug(d);
		call(SAVE_ENCOUNTER, encounter(morphine));
		call(SAVE_ORDER, drugOrder(doctor, Order.Action.REVISE), null);
		assertEquals(2, proceeded.get());
		assertTrue(CredentialChecks.canOrder(doctor));
	}

	@Test
	public void task0085_storedValue_trimmedAndCaseInsensitive_voidedOrOtherValues_doNotBlock() {
		attribute(doctor, ORDERING, " Not_Credentialed ");
		assertEquals(CredentialChecks.STATE_NOT_CREDENTIALED, CredentialChecks.orderingState(doctor));
		Provider other = provider(30, "Oli", "Other");
		attribute(other, ORDERING, "not_credentialed");
		other.getAttributes().iterator().next().setVoided(true);
		assertEquals(CredentialChecks.STATE_ACTIVE, CredentialChecks.orderingState(other));
		Provider third = provider(31, "Tia", "Third");
		attribute(third, ORDERING, "credentialed");
		assertTrue(CredentialChecks.canOrder(third));
		Provider unsaved = provider(32, "Uma", "Unsaved");
		ProviderAttribute a = new ProviderAttribute();
		a.setAttributeType(ORDERING);
		a.setValue("not_credentialed"); // a new attribute before core serialises it
		unsaved.addAttribute(a);
		assertFalse(CredentialChecks.canOrder(unsaved));
	}

	@Test
	public void task0085_otherMethods_passUntouched() throws Throwable {
		attribute(doctor, ORDERING, "not_credentialed");
		MethodInvocation inv = Invocations.of(Invocations.method(OrderService.class, "getOrderByUuid", String.class),
		    new Object[] { "x" }, proceeded);
		guard.invoke(inv);
		assertEquals(1, proceeded.get());
	}
}

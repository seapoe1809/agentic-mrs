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
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.Proxy;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.Before;
import org.junit.Test;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.NewStaff;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.NewStaffValues;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.StaffAccounts;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.StaffAddException;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.springframework.validation.MapBindingResult;

/** TASK-0088: POST /credentialing/provider parsing, status, no-store, body shape and the 400 details for the phone. */
public class CredentialingAddStaffControllerTest {

	static final String U1 = "6f1c3a2e-0088-4b30-9a01-0000000000b1";

	final List<String> calls = new ArrayList<String>();

	NewStaffValues got;

	boolean manage = true;

	boolean replay;

	RuntimeException addFails;

	CredentialingController controller;

	NewStaff staff(boolean created) {
		Person person = new Person(9);
		person.setUuid("person-9");
		person.setGender("F");
		person.addName(new PersonName("Zara", null, "Testwell"));
		Provider p = new Provider(9);
		p.setUuid(U1);
		p.setIdentifier("AMRS-DR-0088");
		p.setPerson(person);
		User u = new User(person);
		u.setUuid("user-9");
		u.setUsername("zara.testwell");
		Role r = new Role("Organizational: Doctor");
		r.setUuid(StaffAccounts.persona("doctor").roleUuid);
		u.addRole(r);
		u.setUserProperty(StaffAccounts.FORCE_PASSWORD_PROPERTY, "true");
		NewStaff s = new NewStaff();
		s.provider = p;
		s.user = u;
		s.persona = "doctor";
		s.created = created;
		s.temporaryPassword = created ? "Abcdefgh23456789" : null;
		return s;
	}

	@Before
	public void setUp() {
		final CredentialingService service = (CredentialingService) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { CredentialingService.class }, (proxy, m, a) -> {
			    calls.add(m.getName());
			    switch (m.getName()) {
				    case "checkCanManage":
					    if (!manage) {
						    throw new APIAuthenticationException("Privilege required: " + CredentialingService.PRIV_MANAGE);
					    }
					    return null;
				    case "addStaff":
					    got = (NewStaffValues) a[0];
					    if (addFails != null) {
						    throw addFails;
					    }
					    return staff(!replay);
				    case "getOrdering":
					    CredentialingService.Ordering o = new CredentialingService.Ordering();
					    o.state = CredentialChecks.STATE_NOT_CREDENTIALED;
					    o.privileges = CredentialChecks.PRIVILEGES_NOT_CREDENTIALED;
					    o.canOrder = false;
					    o.reason = "New staff member";
					    return o;
				    case "suggestUsername":
					    return "zara.testwell2";
				    default:
					    throw new UnsupportedOperationException(m.getName());
			    }
		    });
		controller = new CredentialingController() {

			@Override
			protected CredentialingService service() {
				return service;
			}
		};
	}

	static SimpleObject body(Object... kv) {
		SimpleObject b = new SimpleObject();
		for (int i = 0; i < kv.length; i += 2) {
			b.add((String) kv[i], kv[i + 1]);
		}
		return b;
	}

	@SuppressWarnings("unchecked")
	static Map<String, Object> map(Object o) {
		return (Map<String, Object>) o;
	}

	@Test
	public void task0088_add_201_noStore_passwordOnce_orderingOff() {
		CredentialingControllerTest.Resp r = new CredentialingControllerTest.Resp();
		SimpleObject o = controller.addStaff(body("uuid", U1, "givenName", " Zara ", "familyName", "Testwell", "gender",
		    "F", "birthdate", "1990-02-03", "identifier", "AMRS-DR-0088", "persona", "doctor", "username", "zara.t",
		    "email", "zara@example.org", "phone", "+91 98765 43210", "category", "Doctor", "confirmDuplicate", true),
		    r.proxy);
		assertEquals(201, r.status);
		assertEquals("no-store", r.headers.get("Cache-Control"));
		assertEquals("no-cache", r.headers.get("Pragma"));
		assertEquals("checkCanManage", calls.get(0)); // privilege before the body is used
		assertEquals("Zara", got.givenName);
		assertEquals(LocalDate.of(1990, 2, 3), got.birthdate);
		assertTrue(got.confirmDuplicate);
		assertEquals(U1, got.uuid);
		assertEquals(U1, map(o.get("provider")).get("uuid"));
		assertEquals("AMRS-DR-0088", map(o.get("provider")).get("identifier"));
		assertEquals("person-9", map(o.get("person")).get("uuid"));
		Map<String, Object> acct = map(o.get("account"));
		assertEquals("zara.testwell", acct.get("username"));
		assertEquals("doctor", acct.get("persona"));
		assertEquals("Abcdefgh23456789", acct.get("temporaryPassword"));
		assertEquals(true, acct.get("forcePasswordChange"));
		assertEquals("Organizational: Doctor", map(acct.get("role")).get("display"));
		assertEquals("not_credentialed", map(o.get("ordering")).get("state"));
		assertEquals(false, map(o.get("ordering")).get("canOrder"));
		assertEquals(true, o.get("created"));
		// replay: 200, no password
		replay = true;
		r = new CredentialingControllerTest.Resp();
		o = controller.addStaff(body("uuid", U1, "identifier", "AMRS-DR-0088"), r.proxy);
		assertEquals(200, r.status);
		assertNull(map(o.get("account")).get("temporaryPassword"));
		assertEquals(false, o.get("created"));
	}

	@Test
	public void task0088_add_badBodies_400_beforeTheService() {
		CredentialingControllerTest.Resp r = new CredentialingControllerTest.Resp();
		for (SimpleObject b : Arrays.asList(body("password", "x"), body("roles", "x"), body("confirmDuplicate", "yes"),
		    body("birthdate", "03/02/1990"), body("uuid", "not-a-uuid"), body("givenName", 5))) {
			try {
				controller.addStaff(b, r.proxy);
				fail("expected 400 for " + b);
			}
			catch (IllegalRequestException e) {
				// expected
			}
		}
		assertFalse(calls.contains("addStaff"));
	}

	@Test
	public void task0088_add_withoutManage_403_bodyNeverRead() {
		manage = false;
		try {
			controller.addStaff(body("password", "x"), new CredentialingControllerTest.Resp().proxy);
			fail("expected 403");
		}
		catch (APIAuthenticationException e) {
			// expected: before the unknown-field check
		}
		try {
			controller.usernameSuggestion("Zara", "Testwell");
			fail("expected 403");
		}
		catch (APIAuthenticationException e) {
			// expected
		}
		try {
			controller.staffPersonas();
			fail("expected 403");
		}
		catch (APIAuthenticationException e) {
			// expected
		}
		assertFalse(calls.contains("addStaff"));
	}

	@Test
	@SuppressWarnings("unchecked")
	public void task0088_errorDetails_duplicatesAndSuggestion_personas_suggestion() {
		Provider p = staff(true).provider;
		p.getPerson().setBirthdate(java.sql.Date.valueOf("1980-05-01"));
		SimpleObject out = new SimpleObject();
		out.add("error", new HashMap<String, Object>());
		CredentialingController.addStaffDetails(new StaffAddException("dup", new MapBindingResult(new HashMap<String, Object>(),
		        "x"), Arrays.asList(p), null), out);
		List<Object> d = (List<Object>) map(out.get("error")).get("duplicates");
		assertEquals(1, d.size());
		assertEquals("1980-05-01", map(d.get(0)).get("birthdate"));
		assertEquals(true, map(d.get(0)).get("active"));
		assertEquals(U1, map(map(d.get(0)).get("provider")).get("uuid"));
		assertNull(map(out.get("error")).get("suggestion"));
		SimpleObject out2 = new SimpleObject();
		out2.add("error", new HashMap<String, Object>());
		CredentialingController.addStaffDetails(new StaffAddException("taken", new MapBindingResult(
		        new HashMap<String, Object>(), "x"), null, "zara.testwell2"), out2);
		assertEquals("zara.testwell2", map(out2.get("error")).get("suggestion"));
		assertNull(map(out2.get("error")).get("duplicates"));
		List<Object> personas = (List<Object>) controller.staffPersonas().get("results");
		assertEquals(7, personas.size());
		assertEquals("doctor", map(personas.get(0)).get("key"));
		for (Object x : personas) {
			assertFalse(String.valueOf(map(map(x).get("role")).get("display")).toLowerCase().contains("admin"));
		}
		assertEquals("zara.testwell2", controller.usernameSuggestion("Zara", "Testwell").get("username"));
	}

	/** 1.9.4: the service's saveFailed (core refused the store) reaches the phone as that contract code, not agenticmrs.error. */
	@Test
	public void task0094_saveFailed_isAContract400_notTheGenericError() {
		MapBindingResult errors = new MapBindingResult(new HashMap<String, Object>(), "staff");
		errors.reject(CredentialChecks.PREFIX + "saveFailed", "the new staff member could not be saved");
		addFails = new org.openmrs.api.ValidationException("the new staff member could not be saved", errors);
		try {
			controller.addStaff(body("givenName", "Zara", "familyName", "Testwell", "identifier", "AMRS-DR-0088",
			    "persona", "nurse"), new CredentialingControllerTest.Resp().proxy);
			fail("expected 400");
		}
		catch (org.openmrs.api.ValidationException e) {
			assertEquals("agenticmrs.credentialing.saveFailed", e.getErrors().getGlobalError().getCode());
		}
		// a raw core APIException (should not happen any more) still becomes a 400, never a 500
		addFails = new org.openmrs.api.APIException("core text");
		try {
			controller.addStaff(body("givenName", "Zara"), new CredentialingControllerTest.Resp().proxy);
			fail("expected 400");
		}
		catch (IllegalRequestException e) {
			// expected
		}
	}
}

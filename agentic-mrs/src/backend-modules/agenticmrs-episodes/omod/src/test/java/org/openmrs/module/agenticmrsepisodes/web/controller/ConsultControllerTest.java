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
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

import org.junit.After;
import org.junit.Test;
import org.openmrs.Concept;
import org.openmrs.Encounter;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.UserContext;
import org.openmrs.module.agenticmrsepisodes.Consult;
import org.openmrs.module.agenticmrsepisodes.ConsultEvent;
import org.openmrs.module.agenticmrsepisodes.api.ConsultService;
import org.openmrs.module.agenticmrsepisodes.api.impl.ConsultServiceImpl;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ObjectNotFoundException;

/**
 * TASK-0072: REST /agenticmrs/consult: uuid-only references, allowed fields, the list parameters, the response JSON
 * (contract in TASK-0072.md), 400 for validation, 404 for an unknown uuid, 403 for a signed-in user without the
 * privilege (the real service check, mapped by the REST base handler).
 */
public class ConsultControllerTest {

	private final Set<String> privileges = new HashSet<String>(
	        Arrays.asList(ConsultService.PRIV_REQUEST, ConsultService.PRIV_RESPOND));

	private final List<String> calls = new ArrayList<String>();

	private final Patient patient = new Patient(7);

	private final User doctor = new User(1);

	private final Provider doctorP = new Provider(11);

	private final Provider pharmacistP = new Provider(13);

	private final Concept pharmacy = new Concept(502);

	private final Consult row = new Consult();

	static final String CLIENT_UUID = "5b1f0c2e-7d2a-4c1b-9e3f-0000000000c1";

	{
		patient.setUuid("pat-uuid");
		Person dp = new Person(101);
		dp.addName(new PersonName("Ada", null, "Okafor"));
		doctor.setUuid("user-1");
		doctor.setPerson(dp);
		doctorP.setUuid("prov-11");
		doctorP.setPerson(dp);
		Person pp = new Person(103);
		pp.addName(new PersonName("Pia", null, "Okoro"));
		pharmacistP.setUuid("prov-13");
		pharmacistP.setPerson(pp);
		pharmacistP.setIdentifier("PH-1");
		pharmacy.setUuid("svc-pharmacy");
		row.setUuid("consult-1");
		row.setPatient(patient);
		row.setRequestedBy(doctor);
		row.setRequesterProvider(doctorP);
		row.setConsultant(pharmacistP);
		row.setAssignee(pharmacistP);
		row.setQuestion("Interaction check?");
		row.setUrgency(Consult.URGENT);
		row.setContextNote("on warfarin");
		row.setStatus(Consult.REQUESTED);
		row.setDateRequested(new Date(1_800_000_000_000L));
		row.setVoided(false);
	}

	/** The real impl (its own privilege checks), with the data parts replaced. */
	private final ConsultServiceImpl service = new ConsultServiceImpl() {

		@Override
		protected boolean hasPrivilege(String privilege) {
			return privileges.contains(privilege);
		}

		@Override
		protected User currentUser() {
			return doctor;
		}

		@Override
		public Consult request(String clientUuid, String patientUuid, String visitUuid, String serviceUuid,
		        String consultantUuid, String question, String urgency, String contextNote) {
			requireAll(PRIV_REQUEST);
			calls.add("request:" + clientUuid + ":" + patientUuid + ":" + visitUuid + ":" + serviceUuid + ":"
			        + consultantUuid + ":" + question + ":" + urgency + ":" + contextNote);
			return row;
		}

		@Override
		public Consult getByUuid(String uuid) {
			requireRead();
			return "consult-1".equals(uuid) ? row : null;
		}

		@Override
		public List<ConsultEvent> getEvents(Consult c) {
			ConsultEvent e = new ConsultEvent();
			e.setAction(Consult.REQUESTED);
			e.setUser(doctor);
			e.setProvider(doctorP);
			e.setDateOccurred(c.getDateRequested());
			return Collections.singletonList(e);
		}

		@Override
		public List<String> allowedActions(Consult c) {
			return Collections.singletonList(ACTION_WITHDRAW);
		}

		@Override
		public List<Consult> getForMeAsAssignee(List<String> statuses, int startIndex, int limit) {
			requireRead();
			calls.add("assignee:" + statuses + ":" + startIndex + ":" + limit);
			return Collections.singletonList(row);
		}

		@Override
		public long countForMeAsAssignee(List<String> statuses) {
			return 1L;
		}

		@Override
		public List<Consult> getForMeAsRequester(List<String> statuses, int startIndex, int limit) {
			calls.add("requester:" + statuses);
			return Collections.singletonList(row);
		}

		@Override
		public long countForMeAsRequester(List<String> statuses) {
			return 1L;
		}

		@Override
		public List<Consult> getForPatient(Patient p, List<String> statuses, int startIndex, int limit) {
			calls.add("patient:" + p.getUuid());
			return Collections.emptyList();
		}

		@Override
		public long countForPatient(Patient p, List<String> statuses) {
			return 0L;
		}

		@Override
		public List<Provider> searchConsultants(String query, int limit) {
			requireRead();
			calls.add("search:" + query + ":" + limit);
			return Collections.singletonList(pharmacistP);
		}

		@Override
		public String roleLabel(Provider provider) {
			return "Pharmacist";
		}

		@Override
		public List<Concept> getServices() {
			requireRead();
			return Collections.singletonList(pharmacy);
		}

		@Override
		public List<String> getMyServiceUuids() {
			return Collections.singletonList("svc-pharmacy");
		}

		@Override
		public Consult accept(Consult c) {
			requireAll(PRIV_RESPOND);
			calls.add("accept");
			return c;
		}

		@Override
		public Consult decline(Consult c, String reason) {
			calls.add("decline:" + reason);
			return c;
		}

		@Override
		public Consult answer(Consult c, String encounterUuid, boolean close) {
			calls.add("answer:" + encounterUuid + ":" + close);
			Encounter e = new Encounter(5);
			e.setUuid(encounterUuid);
			User creator = new User(3);
			creator.setUuid("user-3");
			creator.setPerson(pharmacistP.getPerson());
			e.setCreator(creator);
			c.setResponseEncounter(e);
			c.setStatus(close ? Consult.CLOSED : Consult.ANSWERED);
			return c;
		}

		@Override
		public Consult close(Consult c) {
			calls.add("close");
			return c;
		}

		@Override
		public Consult withdraw(Consult c, String reason) {
			calls.add("withdraw:" + reason);
			return c;
		}
	};

	private final ConsultController controller = new ConsultController() {

		@Override
		protected ConsultService service() {
			return service;
		}

		@Override
		protected Patient findPatient(String uuid) {
			return "pat-uuid".equals(uuid) ? patient : null;
		}

		@Override
		protected String conceptName(Concept c) {
			return "Clinical pharmacy";
		}
	};

	@After
	public void tearDown() {
		Context.clearUserContext();
	}

	private static SimpleObject body(Object... kv) {
		SimpleObject o = new SimpleObject();
		for (int i = 0; i < kv.length; i += 2) {
			o.add((String) kv[i], kv[i + 1]);
		}
		return o;
	}

	interface Call {

		void run();
	}

	private static void expect400(Call c) {
		try {
			c.run();
			fail("expected 400");
		}
		catch (IllegalRequestException expected) {
			// 400
		}
	}

	@Test
	public void request_passesFields_andReturnsTheRepresentation() {
		SimpleObject r = controller.request(body("uuid", CLIENT_UUID, "patient", "pat-uuid", "visit", "visit-uuid",
		    "consultant", "prov-13", "question", "Interaction check?", "urgency", "urgent", "context", "on warfarin"));
		assertEquals("[request:" + CLIENT_UUID + ":pat-uuid:visit-uuid:null:prov-13:Interaction check?:urgent:on warfarin]",
		    calls.toString());
		assertEquals("consult-1", r.get("uuid"));
		assertEquals("REQUESTED", r.get("status"));
		assertEquals("URGENT", r.get("urgency"));
		assertEquals("pat-uuid", ((SimpleObject) r.get("patient")).get("uuid"));
		SimpleObject requester = (SimpleObject) r.get("requester");
		assertEquals("user-1", requester.get("uuid"));
		assertEquals("prov-11", ((SimpleObject) requester.get("provider")).get("uuid"));
		assertEquals("prov-13", ((SimpleObject) r.get("consultant")).get("uuid"));
		assertEquals("Pia Okoro", ((SimpleObject) r.get("assignee")).get("display"));
		assertNull(r.get("service"));
		assertEquals("Interaction check?", r.get("question"));
		assertEquals("on warfarin", r.get("context"));
		assertNull(r.get("responseEncounter"));
		assertEquals(Arrays.asList("withdraw"), r.get("allowedActions"));
		assertTrue(((String) r.get("dateRequested")).startsWith("20"));
		assertEquals("REQUESTED", ((SimpleObject) ((List<?>) r.get("events")).get(0)).get("action"));
	}

	@Test
	public void request_uuidOnlyReferences_andKnownFieldsOnly() {
		Map<String, Object> asObject = new LinkedHashMap<String, Object>();
		asObject.put("uuid", "prov-13");
		asObject.put("name", "changed");
		for (SimpleObject b : Arrays.asList(body("patient", "pat-uuid", "consultant", asObject, "question", "q"),
		    body("patient", asObject, "service", "svc", "question", "q"),
		    body("patient", "pat-uuid", "service", 12, "question", "q"),
		    body("patient", "pat uuid; drop", "service", "svc", "question", "q"),
		    body("patient", "pat-uuid", "service", "svc", "question", 5),
		    body("patient", "pat-uuid", "service", "svc", "question", "q", "status", "CLOSED"),
		    body("patient", "pat-uuid", "service", "svc", "question", "q", "assignee", "prov-13"),
		    // SEC-1504 (b): the client uuid must be a real UUID
		    body("uuid", "client-1", "patient", "pat-uuid", "service", "svc", "question", "q"),
		    body("uuid", "5b1f0c2e7d2a4c1b9e3f0000000000c1", "patient", "pat-uuid", "service", "svc", "question", "q"),
		    body("uuid", CLIENT_UUID + "0", "patient", "pat-uuid", "service", "svc", "question", "q"),
		    body("uuid", CLIENT_UUID.replace('c', 'z'), "patient", "pat-uuid", "service", "svc", "question", "q"))) {
			expect400(() -> controller.request(b));
		}
		assertTrue(calls.isEmpty());
	}

	@Test
	public void request_withoutThePrivilege_is403_forASignedInUser() {
		privileges.remove(ConsultService.PRIV_REQUEST);
		APIAuthenticationException thrown = null;
		try {
			controller.request(body("patient", "pat-uuid", "service", "svc-pharmacy", "question", "q"));
			fail("expected 403");
		}
		catch (APIAuthenticationException e) {
			thrown = e;
		}
		assertEquals("Privilege required: " + ConsultService.PRIV_REQUEST, thrown.getMessage());
		Context.setUserContext(new UserContext(null) {

			@Override
			public User getAuthenticatedUser() {
				return doctor;
			}
		});
		assertEquals(403, statusFor(thrown));
	}

	@Test
	public void list_exactlyOneParty_meOnly() {
		for (String[] p : new String[][] { { null, null, null }, { "me", "me", null }, { "other", null, null },
		        { null, "someone", null }, { null, null, "{\"uuid\":1}" } }) {
			expect400(() -> controller.list(p[0], p[1], p[2], null, null, null));
		}
		try {
			controller.list(null, null, "no-such-patient", null, null, null);
			fail("expected 400");
		}
		catch (IllegalRequestException expected) {
			assertTrue(expected.getMessage().contains("unknown patient"));
		}
		SimpleObject r = controller.list("me", null, null, "REQUESTED,ACCEPTED", 5, 1000);
		assertEquals("[assignee:[REQUESTED, ACCEPTED]:5:" + ConsultService.MAX_PAGE + "]", calls.toString());
		assertEquals(Long.valueOf(1L), r.get("totalCount"));
		assertFalse(((SimpleObject) ((List<?>) r.get("results")).get(0)).containsKey("events")); // list rows: no trail
		controller.list(null, "ME", null, null, null, null);
		controller.list(null, null, "pat-uuid", null, null, null);
		assertEquals("requester:null", calls.get(1));
		assertEquals("patient:pat-uuid", calls.get(2));
	}

	@Test
	public void get_unknown_is404() {
		assertEquals("consult-1", controller.get("consult-1").get("uuid"));
		for (String u : new String[] { "nope", "bad uuid!" }) {
			try {
				controller.get(u);
				fail("expected 404 for " + u);
			}
			catch (ObjectNotFoundException | IllegalRequestException expected) {
				// 404 (or 400 for a malformed uuid)
			}
		}
		row.setVoided(true);
		try {
			controller.get("consult-1");
			fail("expected 404");
		}
		catch (ObjectNotFoundException expected) {
			// a voided consult is not shown
		}
	}

	@Test
	public void transitions_passTheirFields() {
		controller.accept("consult-1", null);
		controller.decline("consult-1", body("reason", "Not pharmacy"));
		SimpleObject r = controller.answer("consult-1", body("encounter", "enc-1", "close", true));
		controller.close("consult-1", body());
		controller.withdraw("consult-1", null);
		assertEquals("[accept, decline:Not pharmacy, answer:enc-1:true, close, withdraw:null]", calls.toString());
		assertEquals("CLOSED", r.get("status"));
		SimpleObject enc = (SimpleObject) r.get("responseEncounter");
		assertEquals("enc-1", enc.get("uuid"));
		// SEC-1503: the note's creator is shown with the link
		assertEquals("user-3", ((SimpleObject) enc.get("creator")).get("uuid"));
		assertEquals("Pia Okoro", ((SimpleObject) enc.get("creator")).get("display"));
	}

	@Test
	public void transitions_badBodies_are400() {
		Map<String, Object> enc = new LinkedHashMap<String, Object>();
		enc.put("uuid", "enc-1");
		expect400(() -> controller.answer("consult-1", body("encounter", enc)));
		expect400(() -> controller.answer("consult-1", body("encounter", "enc-1", "close", "yes")));
		expect400(() -> controller.answer("consult-1", body("encounter", "enc-1", "obs", "x")));
		expect400(() -> controller.accept("consult-1", body("assignee", "prov-11")));
		expect400(() -> controller.close("consult-1", body("status", "CLOSED")));
		expect400(() -> controller.decline("consult-1", body("reason", 3)));
		expect400(() -> controller.withdraw("consult-1", body("reason", "x", "patient", "p")));
		assertTrue(calls.isEmpty());
	}

	@Test
	public void accept_withoutRespond_is403() {
		privileges.remove(ConsultService.PRIV_RESPOND);
		try {
			controller.accept("consult-1", null);
			fail("expected 403");
		}
		catch (APIAuthenticationException expected) {
			assertEquals("Privilege required: " + ConsultService.PRIV_RESPOND, expected.getMessage());
		}
	}

	@Test
	public void pickers() {
		SimpleObject r = controller.consultants("ok", null);
		assertEquals("[search:ok:" + ConsultService.MAX_CONSULTANTS + "]", calls.toString());
		SimpleObject p = (SimpleObject) ((List<?>) r.get("results")).get(0);
		assertEquals("prov-13", p.get("uuid"));
		assertEquals("Okoro", p.get("familyName"));
		assertEquals("Pharmacist", p.get("label"));
		SimpleObject s = controller.services();
		assertEquals(Boolean.TRUE, s.get("configured"));
		SimpleObject svc = (SimpleObject) ((List<?>) s.get("results")).get(0);
		assertEquals("svc-pharmacy", svc.get("uuid"));
		assertEquals("Clinical pharmacy", svc.get("display"));
		assertEquals(Boolean.TRUE, svc.get("member"));
	}

	private int statusFor(Exception ex) {
		final int[] status = { 0 };
		HttpServletResponse response = (HttpServletResponse) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { HttpServletResponse.class }, (p, m, a) -> {
			    if ("setStatus".equals(m.getName())) {
				    status[0] = (Integer) a[0];
			    }
			    return null;
		    });
		HttpServletRequest request = (HttpServletRequest) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { HttpServletRequest.class }, (p, m, a) -> null);
		try {
			controller.apiAuthenticationExceptionHandler(ex, request, response);
		}
		catch (Throwable afterStatus) {
			// building the error body may need a running Context; the status is set before that
		}
		return status[0];
	}
}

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
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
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
import org.openmrs.DrugOrder;
import org.openmrs.Encounter;
import org.openmrs.Order;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.TestOrder;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.UserContext;
import org.openmrs.module.agenticmrsepisodes.PendingOrder;
import org.openmrs.module.agenticmrsepisodes.PendingOrderEvent;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService.CosignResult;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService.EncounterBuilder;
import org.openmrs.module.agenticmrsepisodes.api.impl.PendingOrderServiceImpl;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ObjectNotFoundException;

/**
 * TASK-0070: REST /agenticmrs/pendingorder: request checks, the response JSON (contract in TASK-0070.md), 400 for
 * validation errors, 404 for an unknown uuid, and 403 for a signed-in user without the privilege (the real service
 * check, mapped by the REST base handler).
 */
public class PendingOrderControllerTest {

	private final Set<String> privileges = new HashSet<String>(Arrays.asList(PendingOrderService.PRIV_SUBMIT,
	    PendingOrderService.PRIV_GET_ORDERS));

	private final List<String> calls = new ArrayList<String>();

	private final Patient patient = new Patient(7);

	private final User nurse = new User(1);

	private final Provider nurseP = new Provider(11);

	private final Provider doctorP = new Provider(12);

	private PendingOrder row;

	private Map<String, Object> lastBasket;

	private EncounterBuilder lastBuilder;

	{
		patient.setUuid("pat-uuid");
		Person np = new Person(101);
		np.addName(new PersonName("Nia", null, "Nurse"));
		nurse.setUuid("user-1");
		nurse.setPerson(np);
		nurseP.setUuid("prov-11");
		nurseP.setPerson(np);
		Person dp = new Person(102);
		dp.addName(new PersonName("Ada", null, "Okafor"));
		doctorP.setUuid("prov-12");
		doctorP.setPerson(dp);
		doctorP.setIdentifier("DOC-1");
		row = new PendingOrder();
		row.setUuid("pending-1");
		row.setPatient(patient);
		row.setSubmittedBy(nurse);
		row.setSubmitterProvider(nurseP);
		row.setCosigner(doctorP);
		row.setStatus(PendingOrder.PENDING);
		row.setBasketJson("{\"patient\":\"pat-uuid\",\"encounterType\":\"et\",\"orders\":[{\"type\":\"testorder\",\"concept\":\"cbc\",\"careSetting\":\"cs\"}]}");
		row.setNote("please review");
		row.setDateSubmitted(new Date(1_800_000_000_000L));
		row.setVoided(false);
	}

	/** The real impl (its own privilege checks), with the data parts replaced. */
	private final PendingOrderServiceImpl service = new PendingOrderServiceImpl() {

		@Override
		protected boolean hasPrivilege(String privilege) {
			return privileges.contains(privilege);
		}

		@Override
		protected User currentUser() {
			return nurse;
		}

		@Override
		public PendingOrder submit(String clientUuid, String patientUuid, String cosignerUuid, Map<String, Object> basket,
		        String note, String previousUuid) {
			requireAll(PRIV_SUBMIT);
			calls.add("submit:" + clientUuid + ":" + cosignerUuid + ":" + note);
			lastBasket = basket;
			return row;
		}

		@Override
		public PendingOrder getByUuid(String uuid) {
			requireRead();
			return "pending-1".equals(uuid) ? row : null;
		}

		@Override
		public List<PendingOrderEvent> getEvents(PendingOrder p) {
			PendingOrderEvent e = new PendingOrderEvent();
			e.setAction(PendingOrderEvent.SUBMITTED);
			e.setUser(nurse);
			e.setProvider(nurseP);
			e.setDateOccurred(p.getDateSubmitted());
			e.setDetail("please review");
			return Collections.singletonList(e);
		}

		@Override
		public List<Map<String, Object>> describeBasket(Map<String, Object> basket) {
			Map<String, Object> line = new LinkedHashMap<String, Object>();
			line.put("type", "testorder");
			line.put("name", "Complete blood count");
			line.put("detail", "Routine");
			return Collections.singletonList(line);
		}

		@Override
		public List<PendingOrder> getForMeAsCosigner(List<String> statuses, int startIndex, int limit) {
			requireRead();
			calls.add("cosigner:" + statuses + ":" + startIndex + ":" + limit);
			return Collections.singletonList(row);
		}

		@Override
		public long countForMeAsCosigner(List<String> statuses) {
			return 1L;
		}

		@Override
		public List<Provider> searchCosigners(String query, int limit) {
			requireLookup();
			calls.add("search:" + query + ":" + limit);
			return Collections.singletonList(doctorP);
		}

		@Override
		public String roleLabel(Provider provider) {
			return "Doctor";
		}

		@Override
		public CosignResult cosign(PendingOrder p, Map<String, Object> editedBasket, EncounterBuilder builder) {
			requireAll(PRIV_COSIGN, PRIV_ADD_ORDERS);
			lastBasket = editedBasket;
			lastBuilder = builder;
			Encounter e = new Encounter(5);
			e.setUuid("enc-1");
			DrugOrder d = new DrugOrder(31);
			d.setUuid("order-1");
			TestOrder t = new TestOrder();
			t.setUuid("order-2");
			p.setStatus(PendingOrder.COSIGNED);
			p.setCosignedEncounter(e);
			p.setCreatedOrders("[\"order-1\",\"order-2\"]");
			return new CosignResult(p, e, Arrays.<Order> asList(d, t), false);
		}

		@Override
		public PendingOrder returnToSubmitter(PendingOrder p, String reason) {
			requireAll(PRIV_COSIGN, PRIV_ADD_ORDERS);
			if (reason == null) {
				throw new ValidationException("a reason is required to return an order");
			}
			p.setStatus(PendingOrder.RETURNED);
			p.setReturnReason(reason);
			return p;
		}
	};

	private final PendingOrderController controller = new PendingOrderController() {

		@Override
		protected PendingOrderService service() {
			return service;
		}

		@Override
		protected Patient findPatient(String uuid) {
			return "pat-uuid".equals(uuid) ? patient : null;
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

	private static Map<String, Object> basket() {
		Map<String, Object> b = new LinkedHashMap<String, Object>();
		b.put("patient", "pat-uuid");
		b.put("orders", new ArrayList<Object>());
		return b;
	}

	@Test
	public void submit_passesFields_andReturnsTheRepresentation() {
		SimpleObject r = controller.submit(body("uuid", "client-1", "cosigner", "prov-12", "basket", basket(), "note",
		    "please review"));
		assertEquals("[submit:client-1:prov-12:please review]", calls.toString());
		assertNotNull(lastBasket);
		assertEquals("pending-1", r.get("uuid"));
		assertEquals("PENDING", r.get("status"));
		assertEquals("pat-uuid", ((SimpleObject) r.get("patient")).get("uuid"));
		SimpleObject submitter = (SimpleObject) r.get("submitter");
		assertEquals("user-1", submitter.get("uuid"));
		assertEquals("prov-11", ((SimpleObject) submitter.get("provider")).get("uuid"));
		assertEquals("prov-12", ((SimpleObject) r.get("cosigner")).get("uuid"));
		assertEquals("et", ((Map<?, ?>) r.get("basket")).get("encounterType"));
		assertNull(r.get("cosignedBasket"));
		assertNull(r.get("changes"));
		assertEquals("Complete blood count", ((Map<?, ?>) ((List<?>) r.get("lines")).get(0)).get("name"));
		assertEquals(Collections.emptyList(), r.get("orders"));
		assertTrue(((String) r.get("dateSubmitted")).startsWith("20"));
		List<?> events = (List<?>) r.get("events");
		assertEquals("SUBMITTED", ((SimpleObject) events.get(0)).get("action"));
	}

	@Test
	public void submit_badBodies_are400() {
		for (SimpleObject b : Arrays.asList(body("cosigner", "prov-12"), body("cosigner", "prov-12", "basket", "text"),
		    body("cosigner", "prov-12", "basket", basket(), "orderer", "x"), body("cosigner", 5, "basket", basket()))) {
			try {
				controller.submit(b);
				fail("expected 400 for " + b);
			}
			catch (IllegalRequestException expected) {
				// 400
			}
		}
		assertTrue(calls.isEmpty());
	}

	@Test
	public void submit_withoutThePrivilege_is403_forASignedInUser() throws Exception {
		privileges.remove(PendingOrderService.PRIV_SUBMIT);
		APIAuthenticationException thrown = null;
		try {
			controller.submit(body("cosigner", "prov-12", "basket", basket()));
			fail("expected 403");
		}
		catch (APIAuthenticationException e) {
			thrown = e;
		}
		assertEquals("Privilege required: " + PendingOrderService.PRIV_SUBMIT, thrown.getMessage());
		assertTrue(calls.isEmpty());
		Context.setUserContext(new UserContext(null) {

			@Override
			public User getAuthenticatedUser() {
				return nurse;
			}
		});
		assertEquals(403, statusFor(thrown));
	}

	@Test
	public void list_exactlyOneParty_meOnly() {
		for (String[] p : new String[][] { { null, null, null }, { "me", "me", null }, { "other", null, null },
		        { null, "someone", null } }) {
			try {
				controller.list(p[0], p[1], p[2], null, null, null);
				fail("expected 400 for " + Arrays.toString(p));
			}
			catch (IllegalRequestException expected) {
				// 400
			}
		}
		try {
			controller.list(null, null, "no-such-patient", null, null, null);
			fail("expected 400");
		}
		catch (IllegalRequestException expected) {
			assertTrue(expected.getMessage().contains("unknown patient"));
		}
		SimpleObject r = controller.list("me", null, null, "PENDING,RETURNED", 5, 1000);
		assertEquals("[cosigner:[PENDING, RETURNED]:5:" + PendingOrderService.MAX_PAGE + "]", calls.toString());
		assertEquals(Long.valueOf(1L), r.get("totalCount"));
		assertEquals(1, ((List<?>) r.get("results")).size());
		assertFalse(((SimpleObject) ((List<?>) r.get("results")).get(0)).containsKey("events")); // list rows: no trail
	}

	@Test
	public void cosigners_rowsHaveNameIdentifierAndLabel() {
		SimpleObject r = controller.cosigners("oka", null);
		assertEquals("[search:oka:" + PendingOrderService.MAX_COSIGNERS + "]", calls.toString());
		SimpleObject row0 = (SimpleObject) ((List<?>) r.get("results")).get(0);
		assertEquals("prov-12", row0.get("uuid"));
		assertEquals("Okafor", row0.get("familyName"));
		assertEquals("Ada", row0.get("givenName"));
		assertEquals("DOC-1", row0.get("identifier"));
		assertEquals("Doctor", row0.get("label"));
		assertNotNull(row0.get("display"));
	}

	@Test
	public void cosign_returnsEncounterAndOrders_passesTheEditedBasketAndABuilder() {
		privileges.addAll(Arrays.asList(PendingOrderService.PRIV_COSIGN, PendingOrderService.PRIV_ADD_ORDERS));
		Map<String, Object> edited = basket();
		SimpleObject r = controller.cosign("pending-1", body("basket", edited));
		assertSame(edited, lastBasket);
		assertNotNull(lastBuilder);
		assertEquals("enc-1", ((SimpleObject) r.get("encounter")).get("uuid"));
		List<?> orders = (List<?>) r.get("orders");
		assertEquals("drugorder", ((SimpleObject) orders.get(0)).get("type"));
		assertEquals("testorder", ((SimpleObject) orders.get(1)).get("type"));
		assertEquals(Boolean.FALSE, r.get("alreadyCosigned"));
		SimpleObject p = (SimpleObject) r.get("pendingOrder");
		assertEquals("COSIGNED", p.get("status"));
		assertEquals(Arrays.asList("order-1", "order-2"), p.get("orders"));
		controller.cosign("pending-1", null); // no body = cosign as submitted
		assertNull(lastBasket);
	}

	@Test
	public void return_withoutReason_is400_unknownUuid_is404() {
		privileges.addAll(Arrays.asList(PendingOrderService.PRIV_COSIGN, PendingOrderService.PRIV_ADD_ORDERS));
		try {
			controller.returnToSubmitter("pending-1", body());
			fail("expected 400");
		}
		catch (IllegalRequestException expected) {
			assertTrue(expected.getMessage().contains("reason"));
		}
		SimpleObject r = controller.returnToSubmitter("pending-1", body("reason", "Dose too high"));
		assertEquals("RETURNED", r.get("status"));
		assertEquals("Dose too high", r.get("returnReason"));
		try {
			controller.get("nope");
			fail("expected 404");
		}
		catch (ObjectNotFoundException expected) {
			// 404
		}
	}

	/** Runs the controller's APIAuthenticationException handler and returns the HTTP status it set. */
	/**
	 * TASK-0078: a stop-request refusal keeps its agenticmrs.pendingOrder.* code (core REST: 400 with
	 * error.globalErrors[0].code); every other refusal stays the plain 400 message, as before.
	 */
	@Test
	public void task0078_stopRefusals_keepTheirCode_otherRefusalsStayPlain() {
		ValidationException coded = org.openmrs.module.agenticmrsepisodes.api.impl.BasketJson
		        .failure(org.openmrs.module.agenticmrsepisodes.api.impl.BasketJson.CODE_DUPLICATE_STOP, "already waiting");
		assertSame(coded, PendingOrderController.badRequest(coded));
		assertEquals("agenticmrs.pendingOrder.duplicateStopRequest", coded.getErrors().getGlobalError().getCode());
		RuntimeException plain = PendingOrderController.badRequest(new ValidationException("basket is required"));
		assertTrue(plain instanceof IllegalRequestException);
		assertEquals("basket is required", plain.getMessage());
		ValidationException supervisor = org.openmrs.module.agenticmrsepisodes.api.impl.SupervisorServiceImpl
		        .failure("agenticmrs.supervisor.required", "Choose your supervising doctor first");
		assertTrue("other coded refusals keep the 1.8.x envelope",
		    PendingOrderController.badRequest(supervisor) instanceof IllegalRequestException);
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

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

import org.junit.After;
import org.junit.Test;
import org.openmrs.DrugOrder;
import org.openmrs.Location;
import org.openmrs.Order;
import org.openmrs.TestOrder;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.UserContext;
import org.openmrs.module.agenticmrsepisodes.api.OrderAckService;
import org.openmrs.module.agenticmrsepisodes.api.impl.OrderAckServiceImpl;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.springframework.web.bind.annotation.ExceptionHandler;

/**
 * TASK-0065: GET agenticmrs/orderack/pending: scope / location / paging handling, the response shape, and 403 for a
 * signed-in user without "AgenticMRS: Acknowledge Orders" (the real service check, mapped by the REST base handler).
 */
public class OrderAckPendingControllerTest {

	private final Set<String> privileges = new HashSet<String>(
	        Arrays.asList(OrderAckService.PRIV_GET_ORDERS, OrderAckService.PRIV_ACKNOWLEDGE));

	private final List<String> calls = new ArrayList<String>();

	private final Location ward = new Location(5);

	private final DrugOrder pending = new DrugOrder(21);

	{
		ward.setUuid("ward-uuid");
		pending.setUuid("order-uuid");
	}

	/** The real impl (its own privilege check), with the DB part replaced. */
	private final OrderAckServiceImpl service = new OrderAckServiceImpl() {

		@Override
		protected boolean hasPrivilege(String privilege) {
			return privileges.contains(privilege);
		}

		@Override
		public List<Order> getPendingOrders(String scope, Location location, int startIndex, int limit) {
			requireAcknowledge();
			calls.add("list:" + scope + ":" + (location == null ? "-" : location.getUuid()) + ":" + startIndex + ":" + limit);
			return Arrays.<Order> asList(pending);
		}

		@Override
		public long countPendingOrders(String scope, Location location) {
			requireAcknowledge();
			return 1L;
		}
	};

	private final OrderAckPendingController controller = new OrderAckPendingController() {

		@Override
		protected OrderAckService service() {
			return service;
		}

		@Override
		protected Location findLocation(String uuid) {
			return "ward-uuid".equals(uuid) ? ward : null;
		}

		@Override
		protected Object represent(Order order) {
			SimpleObject o = new SimpleObject();
			o.add("uuid", order.getUuid());
			return o;
		}
	};

	@After
	public void tearDown() {
		Context.clearUserContext();
	}

	@Test
	public void pending_returnsScopeTotalPageAndRows() {
		SimpleObject r = controller.pending(" Pharmacist ", "ward-uuid", 10, 20);
		assertEquals("pharmacist", r.get("scope"));
		assertEquals("ward-uuid", r.get("location"));
		assertEquals(Long.valueOf(1L), r.get("totalCount"));
		assertEquals(Integer.valueOf(10), r.get("startIndex"));
		assertEquals(Integer.valueOf(20), r.get("limit"));
		List<?> rows = (List<?>) r.get("results");
		assertEquals(1, rows.size());
		assertEquals("order-uuid", ((SimpleObject) rows.get(0)).get("uuid"));
		assertEquals("[list:pharmacist:ward-uuid:10:20]", calls.toString());
	}

	/** TASK-0089 H7: only drug orders are asked for dosing properties; every earlier field stays in both. */
	@Test
	public void dosingFields_areAskedOfDrugOrdersOnly() {
		String drug = OrderAckPendingController.repFor(pending);
		String other = OrderAckPendingController.repFor(new TestOrder());
		for (String f : new String[] { "dose,", "doseUnits:", "route:", "frequency:", "asNeeded,", "asNeededCondition",
		        "dosingInstructions", "dosingType", "drugNonCoded", "drug:", "duration," }) {
			assertTrue(f, drug.contains("," + f));
			assertFalse(f, other.contains("," + f));
		}
		for (String f : new String[] { "(uuid,display,orderNumber", "orderType:", "action", "urgency", "dateActivated",
		        "scheduledDate", "instructions", "concept:", "orderer:(uuid,display", "encounter:", "patient:" }) {
			assertTrue(f, drug.contains(f));
			assertTrue(f, other.contains(f));
		}
		assertEquals(other, OrderAckPendingController.repFor(new Order()));
	}

	@Test
	public void pending_defaultsAndCaps() {
		SimpleObject r = controller.pending("lab", null, null, null);
		assertNull(r.get("location"));
		assertEquals(Integer.valueOf(OrderAckPendingController.DEFAULT_LIMIT), r.get("limit"));
		controller.pending("lab", "", -3, 100000);
		assertEquals("[list:lab:-:0:50, list:lab:-:0:" + OrderAckService.MAX_PAGE + "]", calls.toString());
	}

	@Test
	public void badScopeOrUnknownLocation_is400() {
		for (String scope : new String[] { null, "", "doctor", "all" }) {
			try {
				controller.pending(scope, null, null, null);
				fail("expected 400 for " + scope);
			}
			catch (IllegalRequestException expected) {
				// 400
			}
		}
		try {
			controller.pending("nurse", "no-such-location", null, null);
			fail("expected 400");
		}
		catch (IllegalRequestException expected) {
			assertTrue(expected.getMessage().contains("unknown location"));
		}
		assertTrue(calls.isEmpty());
	}

	@Test
	public void withoutAcknowledgeOrders_is403_forASignedInUser() throws Exception {
		privileges.remove(OrderAckService.PRIV_ACKNOWLEDGE);
		APIAuthenticationException thrown = null;
		try {
			controller.pending("pharmacist", null, null, null);
			fail("expected APIAuthenticationException");
		}
		catch (APIAuthenticationException e) {
			thrown = e;
		}
		assertTrue(calls.isEmpty());
		assertEquals("Privilege required: AgenticMRS: Acknowledge Orders", thrown.getMessage());

		// the handler this controller declares for it (the REST base handler: 403 if signed in, 401 if not)
		Method h = OrderAckPendingController.class.getMethod("apiAuthenticationExceptionHandler", Exception.class,
		    HttpServletRequest.class, HttpServletResponse.class);
		assertArrayEquals(new Class<?>[] { APIAuthenticationException.class }, h.getAnnotation(ExceptionHandler.class).value());

		final User signedIn = new User(3);
		Context.setUserContext(new UserContext(null) {

			@Override
			public User getAuthenticatedUser() {
				return signedIn;
			}
		});
		assertEquals(403, statusFor(thrown));
	}

	@Test
	public void withoutGetOrders_is403Too() throws Exception {
		privileges.remove(OrderAckService.PRIV_GET_ORDERS);
		try {
			controller.pending("nurse", "ward-uuid", null, null);
			fail("expected APIAuthenticationException");
		}
		catch (APIAuthenticationException e) {
			assertEquals("Privilege required: Get Orders", e.getMessage());
		}
	}

	/** Runs the controller's APIAuthenticationException handler and returns the HTTP status it set. */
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

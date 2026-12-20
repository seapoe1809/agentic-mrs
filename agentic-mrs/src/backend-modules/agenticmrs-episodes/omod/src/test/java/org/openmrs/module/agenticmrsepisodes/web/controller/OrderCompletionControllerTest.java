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

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.Test;
import org.openmrs.DrugOrder;
import org.openmrs.Order;
import org.openmrs.OrderType;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.OrderCompletionEvent;
import org.openmrs.module.agenticmrsepisodes.api.OrderCompletionService;
import org.openmrs.module.agenticmrsepisodes.api.db.OrderCompletionDao;
import org.openmrs.module.agenticmrsepisodes.api.impl.OrderCompletionServiceImpl;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ObjectNotFoundException;

/**
 * TASK-0073 / BUG-0330: REST /agenticmrs/order/{uuid}/complete | /undo-complete | /completion on the real service
 * (its own privilege and rule checks) with an in-memory DAO: the response body (contract in BUG-0330.md), allowed
 * fields, uuid-only values, 404 / 400 / 403.
 */
public class OrderCompletionControllerTest {

	static final String CLIENT_UUID = "6f1c3a2e-0073-4b30-9a01-0000000000c1";

	final Set<String> privileges = new HashSet<String>(
	        Arrays.asList(OrderCompletionService.PRIV_EDIT_ORDERS, OrderCompletionService.PRIV_GET_ORDERS));

	final List<OrderCompletionEvent> events = new ArrayList<OrderCompletionEvent>();

	final User nurse = new User(1);

	final Provider nurseProvider = new Provider(11);

	final Patient patient = new Patient(7);

	final Order other = new Order(21);

	final DrugOrder drug = new DrugOrder(23);

	{
		Person p = new Person(101);
		p.addName(new PersonName("Asha", null, "Nurse"));
		nurse.setUuid("user-1");
		nurse.setPerson(p);
		nurseProvider.setUuid("prov-11");
		nurseProvider.setPerson(p);
		patient.setVoided(false);
		for (Order o : new Order[] { other, drug }) {
			OrderType t = new OrderType(o.getOrderId());
			t.setJavaClassName(o.getClass().getName());
			o.setOrderType(t);
			o.setUuid("order-" + o.getOrderId());
			o.setPatient(patient);
			o.setVoided(false);
			o.setAction(Order.Action.NEW);
			o.setDateActivated(new Date(1_799_990_000_000L));
		}
	}

	final OrderCompletionServiceImpl service = new OrderCompletionServiceImpl() {

		@Override
		protected User currentUser() {
			return nurse;
		}

		@Override
		protected Date now() {
			return new Date(1_800_000_000_000L);
		}

		@Override
		protected boolean hasPrivilege(String privilege) {
			return privileges.contains(privilege);
		}
	};

	{
		service.setDao(new OrderCompletionDao() {

			Order find(String uuid) {
				return other.getUuid().equals(uuid) ? other : drug.getUuid().equals(uuid) ? drug : null;
			}

			@Override
			public Order lockOrder(String uuid) {
				return find(uuid);
			}

			@Override
			public Order getOrder(String uuid) {
				return find(uuid);
			}

			@Override
			public OrderCompletionEvent getByUuid(String uuid, boolean locking) {
				for (OrderCompletionEvent e : events) {
					if (e.getUuid().equals(uuid)) {
						return e;
					}
				}
				return null;
			}

			@Override
			public OrderCompletionEvent getLatest(Order order, boolean locking) {
				OrderCompletionEvent latest = null;
				for (OrderCompletionEvent e : events) {
					if (e.getOrder() == order) {
						latest = e;
					}
				}
				return latest;
			}

			@Override
			public OrderCompletionEvent getUndoOf(OrderCompletionEvent c, boolean locking) {
				for (OrderCompletionEvent e : events) {
					if (e.getReverses() == c) {
						return e;
					}
				}
				return null;
			}

			@Override
			public Provider getProviderOf(Person person) {
				return nurseProvider;
			}

			@Override
			public OrderCompletionEvent save(OrderCompletionEvent event, Order order) {
				event.setId(events.size() + 1);
				events.add(event);
				return event;
			}
		});
	}

	final OrderCompletionController controller = new OrderCompletionController() {

		@Override
		protected OrderCompletionService service() {
			return service;
		}
	};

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
	public void complete_then_read_then_undo_to_null() {
		SimpleObject r = controller.complete("order-21", body("uuid", CLIENT_UUID, "comment", "Dressing changed"));
		assertEquals("order-21", r.get("order"));
		assertEquals("COMPLETED", r.get("fulfillerStatus"));
		assertEquals("Dressing changed", r.get("fulfillerComment"));
		assertEquals(true, r.get("done"));
		assertEquals(true, r.get("canUndo"));
		Map<String, Object> e = map(r.get("event"));
		assertEquals(CLIENT_UUID, e.get("uuid"));
		assertEquals("COMPLETED", e.get("action"));
		assertEquals("Asha Nurse", map(e.get("user")).get("display"));
		assertEquals("prov-11", map(map(e.get("user")).get("provider")).get("uuid"));
		assertTrue(((String) e.get("date")).startsWith("20"));
		assertNull(e.get("previousStatus"));
		assertEquals("COMPLETED", e.get("status"));
		// the Done-by line comes from the server record
		SimpleObject read = controller.completion("order-21");
		assertEquals(CLIENT_UUID, map(read.get("event")).get("uuid"));
		assertEquals(true, read.get("done"));
		// retry of the same tap: same event, nothing new
		controller.complete("order-21", body("uuid", CLIENT_UUID, "comment", "Dressing changed"));
		assertEquals(1, events.size());
		SimpleObject u = controller.undo("order-21", body("event", CLIENT_UUID));
		assertNull("cleared, not left COMPLETED (BUG-0330)", u.get("fulfillerStatus"));
		assertNull(u.get("fulfillerComment"));
		assertEquals(false, u.get("done"));
		assertEquals(false, u.get("canUndo"));
		assertEquals("UNDONE", map(u.get("event")).get("action"));
		assertEquals(CLIENT_UUID, map(u.get("event")).get("reverses"));
		assertEquals("COMPLETED", map(u.get("event")).get("previousStatus"));
		assertNull(map(u.get("event")).get("status"));
		assertNull(other.getFulfillerStatus());
		assertNull(other.getFulfillerComment());
	}

	@Test
	public void never_touched_order_reads_with_no_event() {
		SimpleObject r = controller.completion("order-21");
		assertNull(r.get("event"));
		assertNull(r.get("fulfillerStatus"));
		assertEquals(false, r.get("done"));
		assertEquals(false, r.get("canUndo"));
	}

	@Test
	public void unknown_order_is_404_and_bad_input_400() {
		for (Runnable r : new Runnable[] { () -> controller.complete("order-999", null),
		        () -> controller.undo("order-999", null), () -> controller.completion("order-999") }) {
			try {
				r.run();
				fail("404");
			}
			catch (ObjectNotFoundException expected) {
				// 404
			}
		}
		Runnable[] bad = { () -> controller.complete("order-21", body("status", "COMPLETED")),
		        () -> controller.complete("order-21", body("uuid", "not-a-uuid")),
		        () -> controller.complete("order-21", body("uuid", body("uuid", CLIENT_UUID))),
		        () -> controller.complete("order-21", body("comment", 5)),
		        () -> controller.undo("order-21", body("event", "x y")),
		        () -> controller.undo("order-21", body("fulfillerStatus", null)),
		        () -> controller.completion("{\"uuid\":1}") };
		for (Runnable r : bad) {
			try {
				r.run();
				fail("400");
			}
			catch (IllegalRequestException expected) {
				// 400
			}
		}
		assertTrue(events.isEmpty());
	}

	@Test
	public void rule_errors_keep_their_code_and_privileges_give_403() {
		try {
			controller.complete("order-23", body());
			fail("drug order");
		}
		catch (ValidationException e) {
			assertEquals(OrderCompletionServiceImpl.CODE_DRUG_ORDER, e.getErrors().getGlobalError().getCode());
		}
		try {
			controller.undo("order-21", null);
			fail("nothing to undo");
		}
		catch (ValidationException e) {
			assertEquals(OrderCompletionServiceImpl.CODE_NOTHING_TO_UNDO, e.getErrors().getGlobalError().getCode());
		}
		privileges.remove(OrderCompletionService.PRIV_EDIT_ORDERS);
		try {
			controller.complete("order-21", body());
			fail("403");
		}
		catch (APIAuthenticationException expected) {
			// 403 (signed in, no Edit Orders)
		}
		assertFalse(events.size() > 0);
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.Before;
import org.junit.Test;
import org.openmrs.DrugOrder;
import org.openmrs.Order;
import org.openmrs.OrderType;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.Provider;
import org.openmrs.TestOrder;
import org.openmrs.User;
import org.openmrs.annotation.Authorized;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.OrderCompletionEvent;
import org.openmrs.module.agenticmrsepisodes.api.OrderCompletionService;
import org.openmrs.module.agenticmrsepisodes.api.db.OrderCompletionDao;

/**
 * TASK-0073 / BUG-0330: Mark done and Undo on the real service with real Order / User objects and an in-memory DAO.
 * Undo restores the EXACT earlier fulfiller status and comment, null included (core cannot), records an append-only
 * event per step, and enforces the server-side rules (no drug orders, active order, patient not voided, own undo
 * within 24 h or the admin privilege, idempotent by client uuid).
 */
public class OrderCompletionServiceImplTest {

	static final String CLIENT_UUID = "6f1c3a2e-0073-4b30-9a01-0000000000a1";

	private Date now = new Date(1_800_000_000_000L);

	private final Set<String> privileges = new HashSet<String>(
	        Arrays.asList(OrderCompletionService.PRIV_EDIT_ORDERS, OrderCompletionService.PRIV_GET_ORDERS));

	private final List<OrderCompletionEvent> events = new ArrayList<OrderCompletionEvent>();

	private final Map<String, Order> orders = new HashMap<String, Order>();

	private final List<String> calls = new ArrayList<String>();

	/** The order's fulfiller fields at the moment of each DAO save (what Hibernate would write). */
	private final List<Object[]> writes = new ArrayList<Object[]>();

	private final User nurse = user(1, "nurse-uuid");

	private final User nurse2 = user(2, "nurse2-uuid");

	private final Provider nurseProvider = new Provider(11);

	private User me = nurse;

	private final Patient patient = new Patient(7);

	private OrderCompletionServiceImpl service;

	private static User user(int id, String uuid) {
		User u = new User(id);
		u.setUuid(uuid);
		u.setPerson(new Person(100 + id));
		return u;
	}

	private Order order(Order o, int id, Class<?> kind) {
		OrderType t = new OrderType(id);
		t.setJavaClassName(kind.getName());
		o.setOrderType(t);
		o.setOrderId(id);
		o.setUuid("order-" + id);
		o.setPatient(patient);
		o.setVoided(false);
		o.setAction(Order.Action.NEW);
		o.setDateActivated(new Date(now.getTime() - 3600000L));
		orders.put(o.getUuid(), o);
		return o;
	}

	private Order other;

	private Order test;

	private Order drug;

	@Before
	public void setUp() {
		patient.setVoided(false);
		other = order(new Order(), 21, Order.class); // e.g. a nursing procedure order
		test = order(new TestOrder(), 22, TestOrder.class);
		drug = order(new DrugOrder(), 23, DrugOrder.class);
		service = new OrderCompletionServiceImpl() {

			@Override
			protected User currentUser() {
				return me;
			}

			@Override
			protected Date now() {
				return now;
			}

			@Override
			protected boolean hasPrivilege(String privilege) {
				return privileges.contains(privilege);
			}
		};
		service.setDao(new OrderCompletionDao() {

			@Override
			public Order lockOrder(String uuid) {
				calls.add("lock " + uuid);
				return orders.get(uuid);
			}

			@Override
			public Order getOrder(String uuid) {
				return orders.get(uuid);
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
				calls.add("latest locking=" + locking);
				OrderCompletionEvent latest = null;
				for (OrderCompletionEvent e : events) {
					if (e.getOrder() == order && !Boolean.TRUE.equals(e.getVoided())) {
						latest = e; // appended in time order
					}
				}
				return latest;
			}

			@Override
			public OrderCompletionEvent getUndoOf(OrderCompletionEvent completion, boolean locking) {
				for (OrderCompletionEvent e : events) {
					if (e.getReverses() == completion && !Boolean.TRUE.equals(e.getVoided())) {
						return e;
					}
				}
				return null;
			}

			@Override
			public Provider getProviderOf(Person person) {
				return person.getPersonId() == 101 ? nurseProvider : null;
			}

			@Override
			public OrderCompletionEvent save(OrderCompletionEvent event, Order order) {
				writes.add(new Object[] { order, order.getFulfillerStatus(), order.getFulfillerComment() });
				event.setId(events.size() + 1);
				events.add(event);
				return event;
			}
		});
	}

	static void expect(String code, Runnable r) {
		try {
			r.run();
			fail("expected " + code);
		}
		catch (ValidationException e) {
			assertNotNull(e.getMessage(), e.getErrors());
			assertEquals(e.getMessage(), code, e.getErrors().getGlobalError().getCode());
		}
	}

	static void expect403(Runnable r) {
		try {
			r.run();
			fail("expected 403");
		}
		catch (APIAuthenticationException expected) {
			// REST: 403 for a signed-in user
		}
	}

	// ── Mark done ──────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void complete_sets_completed_and_comment_and_records_who_when_and_before() {
		OrderCompletionEvent e = service.complete(other.getUuid(), "  Dressing changed  ", CLIENT_UUID);
		assertEquals(Order.FulfillerStatus.COMPLETED, other.getFulfillerStatus());
		assertEquals("Dressing changed", other.getFulfillerComment());
		assertEquals(OrderCompletionEvent.ACTION_COMPLETED, e.getAction());
		assertEquals(CLIENT_UUID, e.getUuid());
		assertSame(nurse, e.getUser());
		assertSame(nurseProvider, e.getProvider());
		assertEquals(now, e.getDateOccurred());
		assertNull(e.getPreviousStatus());
		assertNull(e.getPreviousComment());
		assertEquals(Order.FulfillerStatus.COMPLETED, e.getNewStatus());
		assertEquals("Dressing changed", e.getNewComment());
		assertNull(e.getReverses());
		assertEquals(1, writes.size());
		assertEquals("the order is written with the event, under the row lock", "lock order-21", calls.get(0));
		// an unstarted test order may be marked done too
		service.complete(test.getUuid(), null, null);
		assertEquals(Order.FulfillerStatus.COMPLETED, test.getFulfillerStatus());
		assertNull(test.getFulfillerComment());
	}

	@Test
	public void complete_is_idempotent_by_client_uuid() {
		OrderCompletionEvent first = service.complete(other.getUuid(), "done", CLIENT_UUID);
		OrderCompletionEvent again = service.complete(other.getUuid(), "done", CLIENT_UUID);
		assertSame(first, again);
		assertEquals("nothing written on the retry", 1, writes.size());
		// the same uuid for another order, or by another user, is refused
		expect(OrderCompletionServiceImpl.CODE_INVALID, () -> service.complete(test.getUuid(), null, CLIENT_UUID));
		me = nurse2;
		expect(OrderCompletionServiceImpl.CODE_INVALID, () -> service.complete(other.getUuid(), null, CLIENT_UUID));
		expect(OrderCompletionServiceImpl.CODE_INVALID, () -> service.complete(test.getUuid(), null, "not-a-uuid"));
	}

	@Test
	public void complete_refuses_an_order_already_done_and_long_comments() {
		other.setFulfillerStatus(Order.FulfillerStatus.COMPLETED); // e.g. finished at the lab bench
		expect(OrderCompletionServiceImpl.CODE_ALREADY_DONE, () -> service.complete(other.getUuid(), null, null));
		char[] c = new char[OrderCompletionEvent.COMMENT_MAX + 1];
		Arrays.fill(c, 'x');
		expect(OrderCompletionServiceImpl.CODE_INVALID, () -> service.complete(test.getUuid(), new String(c), null));
		expect(OrderCompletionServiceImpl.CODE_INVALID, () -> service.complete("order-999", null, null));
		assertTrue(writes.isEmpty());
	}

	@Test
	public void drug_orders_are_refused_on_both_paths_sec1521() {
		expect(OrderCompletionServiceImpl.CODE_DRUG_ORDER, () -> service.complete(drug.getUuid(), null, null));
		// also when only the order type says drug order (a plain Order row of a drug order type)
		Order typed = order(new Order(), 24, DrugOrder.class);
		expect(OrderCompletionServiceImpl.CODE_DRUG_ORDER, () -> service.complete(typed.getUuid(), null, null));
		expect(OrderCompletionServiceImpl.CODE_DRUG_ORDER, () -> service.undo(drug.getUuid(), null));
		assertNull(drug.getFulfillerStatus());
		assertTrue(writes.isEmpty());
	}

	@Test
	public void inactive_voided_or_voided_patient_orders_are_refused() {
		Order voided = order(new Order(), 31, Order.class);
		voided.setVoided(true);
		Order stopped = order(new Order(), 32, Order.class);
		stopped.setDateStopped(new Date(now.getTime() - 1000L));
		Order expired = order(new Order(), 33, Order.class);
		expired.setAutoExpireDate(new Date(now.getTime() - 1000L));
		Order dc = order(new Order(), 34, Order.class);
		dc.setAction(Order.Action.DISCONTINUE);
		Order future = order(new Order(), 35, Order.class);
		future.setDateActivated(new Date(now.getTime() + 60000L));
		for (Order o : new Order[] { voided, stopped, expired, dc, future }) {
			expect(OrderCompletionServiceImpl.CODE_NOT_ACTIVE, () -> service.complete(o.getUuid(), null, null));
		}
		Order later = order(new Order(), 36, Order.class);
		later.setDateStopped(new Date(now.getTime() + 60000L)); // stops later today: still active
		service.complete(later.getUuid(), null, null);
		patient.setVoided(true);
		expect(OrderCompletionServiceImpl.CODE_NOT_ACTIVE, () -> service.complete(test.getUuid(), null, null));
		assertEquals(1, writes.size());
	}

	// ── Undo ───────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void undo_to_null_actually_clears_status_and_comment() {
		assertNull(other.getFulfillerStatus());
		service.complete(other.getUuid(), "Done by the ward nurse", CLIENT_UUID);
		OrderCompletionEvent u = service.undo(other.getUuid(), null);
		assertNull("status back to none (core's updateOrderFulfillerStatus cannot do this)", other.getFulfillerStatus());
		assertNull("comment cleared", other.getFulfillerComment());
		Object[] written = writes.get(1);
		assertSame(other, written[0]);
		assertNull("null is what reaches the save", written[1]);
		assertNull(written[2]);
		assertEquals(OrderCompletionEvent.ACTION_UNDONE, u.getAction());
		assertEquals(Order.FulfillerStatus.COMPLETED, u.getPreviousStatus());
		assertEquals("Done by the ward nurse", u.getPreviousComment());
		assertNull(u.getNewStatus());
		assertNull(u.getNewComment());
		assertSame(events.get(0), u.getReverses());
		assertEquals("append only: the completion row is unchanged", Order.FulfillerStatus.COMPLETED,
		    events.get(0).getNewStatus());
		// and Mark done works again afterwards (a new row)
		service.complete(other.getUuid(), null, null);
		assertEquals(3, events.size());
	}

	@Test
	public void undo_restores_the_exact_earlier_status_and_comment() {
		test.setFulfillerStatus(Order.FulfillerStatus.RECEIVED);
		test.setFulfillerComment("Sample at the bench 07:40");
		service.complete(test.getUuid(), "Bedside test done", null);
		service.undo(test.getUuid(), events.get(0).getUuid());
		assertEquals(Order.FulfillerStatus.RECEIVED, test.getFulfillerStatus());
		assertEquals("Sample at the bench 07:40", test.getFulfillerComment());
	}

	@Test
	public void undo_is_idempotent() {
		service.complete(other.getUuid(), null, CLIENT_UUID);
		OrderCompletionEvent u = service.undo(other.getUuid(), CLIENT_UUID);
		assertSame(u, service.undo(other.getUuid(), CLIENT_UUID));
		assertSame(u, service.undo(other.getUuid(), null));
		assertEquals(2, writes.size());
	}

	@Test
	public void undo_only_own_within_24h_or_admin() {
		service.complete(other.getUuid(), null, null);
		me = nurse2;
		expect403(() -> service.undo(other.getUuid(), null));
		assertFalse(service.canUndo(events.get(0)));
		me = nurse;
		assertTrue(service.canUndo(events.get(0)));
		now = new Date(now.getTime() + 24 * 3600000L + 1000L);
		assertFalse(service.canUndo(events.get(0)));
		expect403(() -> service.undo(other.getUuid(), null));
		assertEquals(Order.FulfillerStatus.COMPLETED, other.getFulfillerStatus());
		privileges.add(OrderCompletionService.PRIV_UNDO_ANY);
		me = nurse2;
		assertTrue(service.canUndo(events.get(0)));
		OrderCompletionEvent u = service.undo(other.getUuid(), null);
		assertSame(nurse2, u.getUser());
		assertNull(other.getFulfillerStatus());
	}

	@Test
	public void undo_never_overwrites_a_later_change() {
		service.complete(test.getUuid(), "done at the bedside", null);
		test.setFulfillerStatus(Order.FulfillerStatus.IN_PROGRESS); // the lab changed it afterwards (stock REST)
		expect(OrderCompletionServiceImpl.CODE_CHANGED_SINCE, () -> service.undo(test.getUuid(), null));
		assertEquals(Order.FulfillerStatus.IN_PROGRESS, test.getFulfillerStatus());
		test.setFulfillerStatus(Order.FulfillerStatus.COMPLETED);
		test.setFulfillerComment("lab comment"); // comment rewritten
		expect(OrderCompletionServiceImpl.CODE_CHANGED_SINCE, () -> service.undo(test.getUuid(), null));
		// an older Mark done that is not the latest step
		test.setFulfillerComment("done at the bedside");
		String firstUuid = events.get(0).getUuid();
		service.undo(test.getUuid(), null);
		service.complete(test.getUuid(), "again", null);
		expect(OrderCompletionServiceImpl.CODE_INVALID, () -> service.undo(test.getUuid(), events.get(1).getUuid()));
		assertSame("the first one was already undone: its undo is returned", events.get(1),
		    service.undo(test.getUuid(), firstUuid));
	}

	@Test
	public void undo_needs_a_mark_done_of_this_order() {
		expect(OrderCompletionServiceImpl.CODE_NOTHING_TO_UNDO, () -> service.undo(other.getUuid(), null));
		service.complete(other.getUuid(), null, CLIENT_UUID);
		expect(OrderCompletionServiceImpl.CODE_INVALID, () -> service.undo(test.getUuid(), CLIENT_UUID));
		expect(OrderCompletionServiceImpl.CODE_INVALID,
		    () -> service.undo(other.getUuid(), "6f1c3a2e-0073-4b30-9a01-0000000000ff"));
		assertEquals(1, writes.size());
	}

	@Test
	public void undo_and_complete_use_locking_reads() {
		service.complete(other.getUuid(), null, null);
		calls.clear();
		service.undo(other.getUuid(), null);
		assertEquals(Arrays.asList("lock order-21", "latest locking=true"), calls);
	}

	// ── privileges ─────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void edit_and_get_orders_are_required() throws Exception {
		privileges.remove(OrderCompletionService.PRIV_EDIT_ORDERS);
		expect403(() -> service.complete(other.getUuid(), null, null));
		expect403(() -> service.undo(other.getUuid(), null));
		assertFalse(service.canUndo(null));
		privileges.clear();
		expect403(() -> service.getOrderByUuid(other.getUuid()));
		expect403(() -> service.getLatest(other));
		me = null;
		privileges.addAll(Arrays.asList(OrderCompletionService.PRIV_EDIT_ORDERS, OrderCompletionService.PRIV_GET_ORDERS));
		expect403(() -> service.complete(other.getUuid(), null, null));
		for (String m : new String[] { "complete", "undo" }) {
			Method method = null;
			for (Method x : OrderCompletionService.class.getMethods()) {
				if (x.getName().equals(m)) {
					method = x;
				}
			}
			Authorized a = method.getAnnotation(Authorized.class);
			assertTrue(m, a.requireAll());
			assertEquals(m, new HashSet<String>(Arrays.asList(OrderCompletionService.PRIV_EDIT_ORDERS,
			    OrderCompletionService.PRIV_GET_ORDERS)), new HashSet<String>(Arrays.asList(a.value())));
		}
		assertTrue(writes.isEmpty());
	}
}

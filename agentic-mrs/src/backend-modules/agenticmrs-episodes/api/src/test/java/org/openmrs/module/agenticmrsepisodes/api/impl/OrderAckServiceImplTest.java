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
import static org.junit.Assert.assertNotSame;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import org.junit.Before;
import org.junit.Test;
import org.openmrs.DrugOrder;
import org.openmrs.Location;
import org.openmrs.Order;
import org.openmrs.OrderType;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.Provider;
import org.openmrs.ReferralOrder;
import org.openmrs.TestOrder;
import org.openmrs.User;
import org.openmrs.annotation.Authorized;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.OrderAck;
import org.openmrs.module.agenticmrsepisodes.api.OrderAckService;
import org.openmrs.module.agenticmrsepisodes.api.db.OrderAckDao;

/**
 * TASK-0065: acknowledge (create), duplicate-safe re-POST with a client uuid (ADR 0014), undo, scope rules, pending
 * list per scope (pharmacist / lab / clerk / nurse), privilege checks (Get Orders + AgenticMRS: Acknowledge Orders),
 * and the order is never changed.
 */
public class OrderAckServiceImplTest {

	private final Date now = new Date(1_800_000_000_000L);

	private final List<OrderAck> rows = new ArrayList<OrderAck>();

	private final Set<String> privileges = new HashSet<String>(
	        Arrays.asList(OrderAckService.PRIV_GET_ORDERS, OrderAckService.PRIV_ACKNOWLEDGE));

	private User user = user(1);

	private final Provider provider = new Provider(11);

	private String clerkGp = null;

	private int saves;

	private final List<List<Order>> dosingPages = new ArrayList<List<Order>>();

	/** Last pending call: scope, classes, extra types, locations, byActiveVisit, start, limit. */
	private Object[] lastPending;

	private final Patient patient = new Patient(7);

	private OrderAckServiceImpl service;

	private static User user(int id) {
		User u = new User(id);
		u.setPerson(new Person(100 + id));
		return u;
	}

	private static OrderType type(int id, Class<?> javaClass, String uuid) {
		OrderType t = new OrderType(id);
		t.setJavaClassName(javaClass.getName());
		t.setUuid(uuid);
		return t;
	}

	private final OrderType drugType = type(2, DrugOrder.class, "131168f4-15f5-102d-96e4-000c29c2a5d7");

	private final OrderType testType = type(3, TestOrder.class, "52a447d3-a64a-11e3-9aeb-50e549534c5e");

	private final OrderType referralType = type(4, ReferralOrder.class, "ref-type");

	private final OrderType followUpType = type(5, Order.class, "follow-up-type");

	private Order order(Order o, int id, OrderType t) {
		o.setOrderId(id);
		o.setOrderType(t);
		o.setPatient(patient);
		o.setVoided(false);
		o.setAction(Order.Action.NEW);
		return o;
	}

	private final Order drug = order(new DrugOrder(), 21, drugType);

	private final Order test = order(new TestOrder(), 22, testType);

	private final Order referral = order(new ReferralOrder(), 23, referralType);

	private final Order followUp = order(new Order(), 24, followUpType);

	@Before
	public void setUp() {
		service = new OrderAckServiceImpl() {

			@Override
			protected User currentUser() {
				return user;
			}

			@Override
			protected Date now() {
				return now;
			}

			@Override
			protected boolean hasPrivilege(String privilege) {
				return privileges.contains(privilege);
			}

			@Override
			protected String clerkTypesProperty() {
				return clerkGp;
			}
		};
		service.setDao(new OrderAckDao() {

			@Override
			public OrderAck getByUuid(String uuid) {
				for (OrderAck a : rows) {
					if (a.getUuid().equals(uuid)) {
						return a;
					}
				}
				return null;
			}

			@Override
			public OrderAck getActive(Order o, User u, String scope) {
				for (OrderAck a : rows) {
					if (a.getOrder() == o && a.getAcknowledgedBy().getUserId().equals(u.getUserId())
					        && a.getScope().equals(scope) && !Boolean.TRUE.equals(a.getVoided())) {
						return a;
					}
				}
				return null;
			}

			@Override
			public List<OrderAck> getByOrder(Order o, boolean includeVoided) {
				List<OrderAck> out = new ArrayList<OrderAck>();
				for (OrderAck a : rows) {
					if (a.getOrder() == o && (includeVoided || !Boolean.TRUE.equals(a.getVoided()))) {
						out.add(a);
					}
				}
				return out;
			}

			@Override
			public Provider getProviderOf(Person person) {
				return person.getPersonId() == 101 ? provider : null;
			}

			@Override
			public OrderAck save(OrderAck ack) {
				saves++;
				if (ack.getId() == null) {
					ack.setId(rows.size() + 1);
					rows.add(ack);
				}
				return ack;
			}

			@Override
			public List<Order> getPending(String scope, Collection<String> classes, Collection<String> extra,
			        Collection<Location> locations, boolean byActiveVisit, Date at, int startIndex, int limit) {
				lastPending = new Object[] { scope, classes, extra, locations, byActiveVisit, startIndex, limit };
				List<Order> out = new ArrayList<Order>();
				for (Order o : Arrays.asList(drug, test, referral, followUp)) {
					boolean typeOk = classes == null || classes.contains(o.getOrderType().getJavaClassName())
					        || (extra != null && extra.contains(o.getOrderType().getUuid()));
					boolean acked = false;
					for (OrderAck a : rows) {
						acked |= a.getOrder() == o && a.getScope().equals(scope) && !Boolean.TRUE.equals(a.getVoided());
					}
					if (typeOk && !acked) {
						out.add(o);
					}
				}
				return out;
			}

			@Override
			public void fetchDosing(List<Order> page) {
				dosingPages.add(new ArrayList<Order>(page));
			}

			@Override
			public long countPending(String scope, Collection<String> classes, Collection<String> extra,
			        Collection<Location> locations, boolean byActiveVisit, Date at) {
				return getPending(scope, classes, extra, locations, byActiveVisit, at, 0, 0).size();
			}
		});
	}

	// ── create ─────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void acknowledge_createsOneRowWithUserProviderScopeTimeAndClientUuid() {
		OrderAck a = service.acknowledge(drug, " Pharmacist ", "  verified, dose ok  ", "client-uuid-1");
		assertEquals(1, rows.size());
		assertEquals("client-uuid-1", a.getUuid());
		assertSame(drug, a.getOrder());
		assertSame(user, a.getAcknowledgedBy());
		assertSame(provider, a.getProvider());
		assertEquals("pharmacist", a.getScope());
		assertEquals(now, a.getDateAcknowledged());
		assertEquals("verified, dose ok", a.getNote());
		assertEquals(Boolean.TRUE, a.getActiveKey());
		assertFalse(Boolean.TRUE.equals(a.getVoided()));
	}

	@Test
	public void acknowledge_withoutClientUuidKeepsTheServerUuid_andUserWithoutProviderIsAllowed() {
		user = user(2);
		OrderAck a = service.acknowledge(test, "lab", null, null);
		assertTrue(a.getUuid() != null && a.getUuid().length() == 36);
		assertNull(a.getProvider());
		assertNull(a.getNote());
	}

	@Test
	public void acknowledge_neverChangesTheOrder() {
		Date activated = new Date(now.getTime() - 3600000L);
		drug.setDateActivated(activated);
		drug.setFulfillerStatus(null);
		drug.setInstructions("after food");
		service.acknowledge(drug, "nurse", "seen", "u-n");
		service.acknowledge(drug, "pharmacist", null, "u-p");
		assertEquals(activated, drug.getDateActivated());
		assertNull(drug.getFulfillerStatus());
		assertNull(drug.getDateStopped());
		assertNull(drug.getChangedBy());
		assertNull(drug.getDateChanged());
		assertEquals("after food", drug.getInstructions());
		assertEquals(Order.Action.NEW, drug.getAction());
		for (OrderAck a : rows) {
			assertSame(drug, a.getOrder()); // only ack rows went through dao.save
		}
	}

	// ── idempotent re-POST (ADR 0014) ──────────────────────────────────────────────────────────────────────────

	@Test
	public void rePost_sameClientUuid_returnsTheSameRow_nothingWritten() {
		OrderAck first = service.acknowledge(drug, "pharmacist", "a", "client-uuid-1");
		int before = saves;
		OrderAck again = service.acknowledge(drug, "pharmacist", "changed text", "client-uuid-1");
		assertSame(first, again);
		assertEquals(before, saves);
		assertEquals(1, rows.size());
		assertEquals("a", again.getNote());
	}

	@Test
	public void rePost_newUuidSameOrderUserScope_returnsTheActiveRow() {
		OrderAck first = service.acknowledge(drug, "pharmacist", null, "client-uuid-1");
		OrderAck again = service.acknowledge(drug, "pharmacist", null, "client-uuid-2");
		assertSame(first, again);
		assertEquals(1, rows.size());
	}

	@Test
	public void rePost_clientUuidOfAnotherRecord_isRefused() {
		service.acknowledge(drug, "pharmacist", null, "client-uuid-1");
		try {
			service.acknowledge(test, "lab", null, "client-uuid-1");
			fail("expected ValidationException");
		}
		catch (ValidationException expected) {
			assertTrue(expected.getMessage().contains("already used"));
		}
		user = user(2);
		try {
			service.acknowledge(drug, "pharmacist", null, "client-uuid-1"); // same order, other user
			fail("expected ValidationException");
		}
		catch (ValidationException expected) {
			// another user's row is never returned
		}
		assertEquals(1, rows.size());
	}

	@Test
	public void sameOrder_otherScopeOrOtherUser_isAnotherRow() {
		service.acknowledge(drug, "pharmacist", null, "u1");
		service.acknowledge(drug, "nurse", null, "u2");
		user = user(2);
		service.acknowledge(drug, "nurse", null, "u3");
		assertEquals(3, rows.size());
		assertEquals(3, service.getAcksByOrder(drug, false).size());
	}

	// ── undo ───────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void undo_voidsTheRow_freesTheSlot_andReAckWritesANewRow() {
		OrderAck a = service.acknowledge(drug, "pharmacist", null, "u1");
		service.voidAck(a, null);
		assertTrue(a.getVoided());
		assertSame(user, a.getVoidedBy());
		assertEquals(now, a.getDateVoided());
		assertEquals("undone", a.getVoidReason());
		assertNull(a.getActiveKey());
		assertTrue(service.getAcksByOrder(drug, false).isEmpty());
		assertEquals(1, service.getAcksByOrder(drug, true).size());

		OrderAck b = service.acknowledge(drug, "pharmacist", null, "u2");
		assertNotSame(a, b);
		assertEquals("u2", b.getUuid());
		assertEquals(Boolean.TRUE, b.getActiveKey());
		assertEquals(2, rows.size()); // the undo stays in the history
	}

	@Test
	public void undo_twice_isANoOp_andRetryOfTheUndoneTapReturnsTheVoidedRow() {
		OrderAck a = service.acknowledge(drug, "pharmacist", null, "u1");
		service.voidAck(a, "wrong patient");
		int before = saves;
		service.voidAck(a, "again");
		assertEquals(before, saves);
		assertEquals("wrong patient", a.getVoidReason());
		OrderAck late = service.acknowledge(drug, "pharmacist", null, "u1"); // late retry of the first POST
		assertSame(a, late);
		assertTrue(late.getVoided()); // not silently re-activated
		assertEquals(1, rows.size());
	}

	@Test(expected = APIAuthenticationException.class)
	public void undo_byAnotherUser_isRefused() {
		OrderAck a = service.acknowledge(drug, "pharmacist", null, "u1");
		user = user(2);
		service.voidAck(a, null);
	}

	// ── scope rules ────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void scope_mustFitTheOrderType() {
		expectInvalid(test, "pharmacist");
		expectInvalid(drug, "lab");
		expectInvalid(test, "clerk");
		expectInvalid(followUp, "clerk"); // not listed in the GP
		expectInvalid(drug, "doctor");
		expectInvalid(drug, null);
		service.acknowledge(drug, "pharmacist", null, "a");
		service.acknowledge(test, "lab", null, "b");
		service.acknowledge(referral, "clerk", null, "c");
		clerkGp = " follow-up-type , ";
		service.acknowledge(followUp, "clerk", null, "d");
		for (Order o : Arrays.asList(drug, test, referral, followUp)) {
			service.acknowledge(o, "nurse", null, "n" + o.getOrderId());
		}
		assertEquals(8, rows.size());
	}

	@Test
	public void voidedOrder_orMissingOrder_orLongNote_isRefused() {
		Order v = order(new DrugOrder(), 30, drugType);
		v.setVoided(true);
		expectInvalid(v, "pharmacist");
		expectInvalid(null, "pharmacist");
		char[] longNote = new char[OrderAck.NOTE_MAX + 1];
		Arrays.fill(longNote, 'x');
		try {
			service.acknowledge(drug, "pharmacist", new String(longNote), null);
			fail("expected ValidationException");
		}
		catch (ValidationException expected) {
			// 400
		}
		assertTrue(rows.isEmpty());
	}

	private void expectInvalid(Order o, String scope) {
		try {
			service.acknowledge(o, scope, null, null);
			fail("expected ValidationException for " + scope);
		}
		catch (ValidationException expected) {
			// 400
		}
	}

	/** TASK-0089 H7: the page's dosing is loaded once per page, and only after the privilege check. */
	@Test
	public void pending_loadsTheDosingOfThePageOnce() {
		List<Order> page = service.getPendingOrders("pharmacist", null, 0, 0);
		assertEquals(Collections.singletonList(page), dosingPages);
	}

	// ── pending lists per scope ────────────────────────────────────────────────────────────────────────────────

	@Test
	public void pending_pharmacist_isDrugOrders_minusAcknowledged() {
		assertEquals(Collections.singletonList(drug), service.getPendingOrders("pharmacist", null, 0, 0));
		assertEquals(Collections.singletonList(OrderAckServiceImpl.DRUG_ORDER_CLASS), lastPending[1]);
		assertNull(lastPending[3]);
		assertEquals(false, lastPending[4]);
		assertEquals(50, lastPending[6]); // default page
		service.acknowledge(drug, "pharmacist", null, null);
		assertTrue(service.getPendingOrders("pharmacist", null, 0, 10).isEmpty());
		assertEquals(0L, service.countPendingOrders("pharmacist", null));
		// a nurse acknowledgement does not clear the pharmacist list
		rows.clear();
		service.acknowledge(drug, "nurse", null, null);
		assertEquals(1L, service.countPendingOrders("pharmacist", null));
	}

	@Test
	public void pending_lab_isTestOrders() {
		assertEquals(Collections.singletonList(test), service.getPendingOrders("lab", null, 0, 500));
		assertEquals(Collections.singletonList(OrderAckServiceImpl.TEST_ORDER_CLASS), lastPending[1]);
		assertEquals(OrderAckService.MAX_PAGE, lastPending[6]); // capped
	}

	@Test
	public void pending_clerk_isReferralOrders_plusGpFollowUpTypes() {
		assertEquals(Collections.singletonList(referral), service.getPendingOrders("clerk", null, 0, 0));
		assertEquals(Collections.singletonList(OrderAckServiceImpl.REFERRAL_ORDER_CLASS), lastPending[1]);
		clerkGp = "follow-up-type";
		assertEquals(Arrays.asList(referral, followUp), service.getPendingOrders("clerk", null, 0, 0));
		assertEquals(Collections.singletonList("follow-up-type"), lastPending[2]);
	}

	@Test
	public void pending_nurse_isAnyType_atTheLocationsActiveVisits_locationRequired() {
		Location ward = new Location(5);
		Location bay = new Location(6);
		bay.setChildLocations(new HashSet<Location>()); // as Hibernate loads a leaf
		ward.addChildLocation(bay);
		List<Order> all = service.getPendingOrders("nurse", ward, 0, 0);
		assertEquals(4, all.size());
		assertNull(lastPending[1]); // any order type
		assertEquals(true, lastPending[4]); // by active visit
		assertTrue(((Collection<?>) lastPending[3]).contains(ward));
		assertTrue(((Collection<?>) lastPending[3]).contains(bay)); // and below
		try {
			service.getPendingOrders("nurse", null, 0, 0);
			fail("expected ValidationException");
		}
		catch (ValidationException expected) {
			assertTrue(expected.getMessage().contains("location"));
		}
	}

	@Test
	public void pending_otherScopes_filterByEncounterLocationWhenGiven() {
		Location lab = new Location(8);
		lab.setChildLocations(new HashSet<Location>());
		service.getPendingOrders("lab", lab, 5, 20);
		assertEquals(false, lastPending[4]);
		assertTrue(((Collection<?>) lastPending[3]).contains(lab));
		assertEquals(5, lastPending[5]);
		assertEquals(20, lastPending[6]);
	}

	@Test(expected = ValidationException.class)
	public void pending_unknownScope_isRefused() {
		service.getPendingOrders("doctor", null, 0, 0);
	}

	// ── privileges (403 at REST: APIAuthenticationException for a signed-in user) ─────────────────────────────

	@Test
	public void withoutAcknowledgeOrders_writesAndPendingAreRefused_readsStillWork() {
		OrderAck a = service.acknowledge(drug, "pharmacist", null, "u1");
		privileges.remove(OrderAckService.PRIV_ACKNOWLEDGE);
		expectRefused(() -> service.acknowledge(test, "lab", null, null));
		expectRefused(() -> service.voidAck(a, null));
		expectRefused(() -> service.getPendingOrders("lab", null, 0, 0));
		expectRefused(() -> service.countPendingOrders("lab", null));
		assertEquals(1, service.getAcksByOrder(drug, false).size()); // Get Orders is enough to read
		assertSame(a, service.getAckByUuid("u1"));
		assertFalse(Boolean.TRUE.equals(a.getVoided()));
		assertEquals(1, rows.size());
	}

	@Test
	public void withoutGetOrders_everythingIsRefused() {
		privileges.remove(OrderAckService.PRIV_GET_ORDERS);
		expectRefused(() -> service.acknowledge(drug, "pharmacist", null, null));
		expectRefused(() -> service.getPendingOrders("pharmacist", null, 0, 0));
		expectRefused(() -> service.getAcksByOrder(drug, false));
		expectRefused(() -> service.getAckByUuid("x"));
		assertTrue(rows.isEmpty());
	}

	private static void expectRefused(Runnable r) {
		try {
			r.run();
			fail("expected APIAuthenticationException");
		}
		catch (APIAuthenticationException expected) {
			assertTrue(expected.getMessage().startsWith("Privilege required: "));
		}
	}

	@Test
	public void serviceInterface_declaresBothPrivilegesOnWritesAndPending() throws Exception {
		for (String m : new String[] { "acknowledge", "voidAck", "getPendingOrders", "countPendingOrders" }) {
			Authorized a = find(m).getAnnotation(Authorized.class);
			assertTrue(m, a != null && a.requireAll());
			assertEquals(m, new HashSet<String>(Arrays.asList(OrderAckService.PRIV_GET_ORDERS, OrderAckService.PRIV_ACKNOWLEDGE)),
			    new HashSet<String>(Arrays.asList(a.value())));
		}
		for (String m : new String[] { "getAckByUuid", "getAcksByOrder" }) {
			assertEquals(Collections.singletonList(OrderAckService.PRIV_GET_ORDERS),
			    Arrays.asList(find(m).getAnnotation(Authorized.class).value()));
		}
		assertEquals("AgenticMRS: Acknowledge Orders", OrderAckService.PRIV_ACKNOWLEDGE);
	}

	private static Method find(String name) {
		for (Method m : OrderAckService.class.getMethods()) {
			if (m.getName().equals(name)) {
				return m;
			}
		}
		throw new AssertionError(name);
	}
}

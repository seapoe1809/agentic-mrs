/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.resource;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import org.junit.Test;
import org.openmrs.DrugOrder;
import org.openmrs.Order;
import org.openmrs.OrderType;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.module.agenticmrsepisodes.OrderAck;
import org.openmrs.module.agenticmrsepisodes.api.OrderAckService;
import org.openmrs.module.agenticmrsepisodes.api.impl.OrderAckServiceImpl;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;

/** TASK-0065: POST passes the client uuid on, maps errors (400 / 403), refuses edits; search needs ?order=. */
public class OrderAckResourceTest {

	private final Set<String> privileges = new HashSet<String>(
	        Arrays.asList(OrderAckService.PRIV_GET_ORDERS, OrderAckService.PRIV_ACKNOWLEDGE));

	private final List<String> calls = new ArrayList<String>();

	private final User user = new User(1);

	private final DrugOrder drug = new DrugOrder(21);

	{
		OrderType t = new OrderType(2);
		t.setJavaClassName(DrugOrder.class.getName());
		drug.setOrderType(t);
		drug.setVoided(false);
	}

	private final OrderAckServiceImpl service = new OrderAckServiceImpl() {

		@Override
		protected boolean hasPrivilege(String privilege) {
			return privileges.contains(privilege);
		}

		@Override
		protected User currentUser() {
			return user;
		}

		@Override
		public OrderAck acknowledge(Order order, String scope, String note, String clientUuid) {
			requireAcknowledge();
			calls.add("ack:" + order.getOrderId() + ":" + scope + ":" + note + ":" + clientUuid);
			if ("lab".equals(scope)) {
				return super.acknowledge(order, scope, note, clientUuid); // real scope check, no DB reached
			}
			OrderAck a = new OrderAck();
			a.setUuid(clientUuid);
			a.setOrder(order);
			a.setScope(scope);
			return a;
		}

		@Override
		public List<OrderAck> getAcksByOrder(Order order, boolean includeVoided) {
			calls.add("byOrder:" + order.getOrderId() + ":" + includeVoided);
			return Collections.emptyList();
		}
	};

	private final OrderAckResource resource = new OrderAckResource() {

		@Override
		protected OrderAckService service() {
			return service;
		}

		@Override
		protected Order findOrder(String uuid) {
			return "order-uuid".equals(uuid) ? drug : null;
		}

		@Override
		protected void revert(OrderAck delegate) {
			calls.add("revert");
		}
	};

	private OrderAck posted(String uuid, String scope) {
		OrderAck d = resource.newDelegate();
		d.setUuid(uuid);
		d.setOrder(drug);
		d.setScope(scope);
		d.setNote("seen");
		return d;
	}

	@Test
	public void post_passesTheClientUuidToTheService() {
		OrderAck saved = resource.save(posted("client-uuid-1", "pharmacist"));
		assertEquals("client-uuid-1", saved.getUuid());
		assertEquals("[ack:21:pharmacist:seen:client-uuid-1]", calls.toString());
	}

	@Test
	public void post_validationError_is400() {
		try {
			resource.save(posted("u", "lab")); // a drug order in the lab scope
			fail("expected 400");
		}
		catch (IllegalRequestException expected) {
			assertTrue(expected.getMessage().contains("test orders only"));
		}
	}

	@Test
	public void post_withoutThePrivilege_staysAnAuthError_not400() {
		privileges.remove(OrderAckService.PRIV_ACKNOWLEDGE);
		try {
			resource.save(posted("u", "pharmacist"));
			fail("expected APIAuthenticationException");
		}
		catch (APIAuthenticationException expected) {
			assertEquals("Privilege required: AgenticMRS: Acknowledge Orders", expected.getMessage());
		}
		assertTrue(calls.isEmpty());
	}

	@Test
	public void postToAnExistingAck_isRefused() {
		OrderAck existing = posted("u", "pharmacist");
		existing.setId(9);
		try {
			resource.save(existing);
			fail("expected 400");
		}
		catch (IllegalRequestException expected) {
			assertTrue(expected.getMessage().contains("not edited"));
		}
		assertEquals("[revert]", calls.toString());
	}

	@Test
	public void search_needsOrder() {
		try {
			resource.search(null, false);
			fail("expected 400");
		}
		catch (IllegalRequestException expected) {
			assertTrue(expected.getMessage().contains("pending"));
		}
		assertTrue(resource.search("unknown", false).isEmpty());
		resource.search("order-uuid", true);
		assertEquals("[byOrder:21:true]", calls.toString());
	}

	@Test
	public void display_namesTheScope() {
		OrderAck a = posted("u", "clerk");
		assertEquals("Order acknowledged (clerk)", resource.getDisplayString(a));
	}
}

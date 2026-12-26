/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.List;
import java.util.Set;

import org.junit.jupiter.api.Test;
import org.openmrs.Provider;
import org.openmrs.module.agenticmrsepisodes.api.ConsultService;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService;
import org.openmrs.module.agenticmrsepisodes.api.secret.Bech32;
import org.openmrs.module.agenticmrsepisodes.web.controller.ConsultController;
import org.openmrs.module.agenticmrsepisodes.web.controller.MessagingStaffController;
import org.openmrs.module.agenticmrsepisodes.web.controller.PendingOrderController;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.web.OpenmrsBindingInitializer;
import org.openmrs.web.test.jupiter.BaseModuleWebContextSensitiveTest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerAdapter;

/**
 * BUG-0535: list parameters as the live server binds them. The handler adapter here is the one of core's own
 * openmrs-servlet.xml (the base class loads it; the file in the live openmrs.war is the same). It has no conversion
 * service, so a {@code List<String>} parameter is NOT split at commas. A test that calls the controller method itself
 * never sees that. Generated addresses only.
 */
public class ListParametersTest extends BaseModuleWebContextSensitiveTest {

	@Autowired
	RequestMappingHandlerAdapter adapter;

	/** What reached the service. */
	Collection<String> got;

	/** GET with these query parameters, bound and called by the adapter; returns the HTTP status. */
	int get(Object controller, String method, String... nameValue) throws Exception {
		assertTrue(adapter.getWebBindingInitializer() instanceof OpenmrsBindingInitializer, "core's own binding setup");
		MockHttpServletRequest request = new MockHttpServletRequest("GET", "/rest/v1/agenticmrs");
		for (int i = 0; i < nameValue.length; i += 2) {
			request.addParameter(nameValue[i], nameValue[i + 1]);
		}
		Method handler = null;
		for (Method m : controller.getClass().getSuperclass().getDeclaredMethods()) {
			if (m.getName().equals(method)) {
				handler = m;
			}
		}
		MockHttpServletResponse response = new MockHttpServletResponse();
		got = null;
		adapter.handle(request, response, new HandlerMethod(controller, handler));
		return response.getStatus();
	}

	static String npub(int n) {
		byte[] b = new byte[32];
		Arrays.fill(b, (byte) n);
		return Bech32.encode("npub", b);
	}

	final MessagingStaffController staff = new MessagingStaffController() {

		@Override
		protected List<Provider> find(Set<String> npubs) {
			got = npubs;
			return new ArrayList<Provider>();
		}
	};

	void assertAddresses(String... nameValue) throws Exception {
		assertEquals(200, get(staff, "byAddress", nameValue));
		assertEquals(Arrays.asList(npub(1), npub(2), npub(3)), new ArrayList<String>(got));
	}

	@Test
	public void messagingStaff_commaList_repeated_andBoth() throws Exception {
		assertAddresses("npub", npub(1) + "," + npub(2) + "," + npub(3));
		assertAddresses("npub", npub(1), "npub", npub(2), "npub", npub(3));
		assertAddresses("npub", npub(1) + "," + npub(2), "npub", npub(3));
		assertAddresses("npub", " " + npub(1) + " , " + npub(2) + ",," + npub(3).toUpperCase() + "," + npub(1) + ",");
		assertEquals(200, get(staff, "byAddress", "npub", npub(1)));
		assertEquals(Arrays.asList(npub(1)), new ArrayList<String>(got));
	}

	@Test
	public void messagingStaff_refusals() {
		StringBuilder many = new StringBuilder();
		for (int i = 1; i <= 51; i++) {
			many.append(npub(i)).append(',');
		}
		String fifty = many.substring(0, many.length() - npub(51).length() - 1);
		for (String bad : new String[] { "", ",", " , ", npub(1) + ",nobody", npub(1) + ";" + npub(2), many.toString() }) {
			assertThrows(IllegalRequestException.class, () -> get(staff, "byAddress", "npub", bad), bad);
			assertEquals(null, got);
		}
		assertThrows(IllegalRequestException.class, () -> get(staff, "byAddress"));
		assertThrows(IllegalRequestException.class, () -> get(staff, "byAddress", "npub", fifty, "npub", npub(51)));
		try {
			assertEquals(200, get(staff, "byAddress", "npub", fifty));
		}
		catch (Exception e) {
			throw new IllegalStateException(e);
		}
		assertEquals(50, got.size());
	}

	/** A service that only notes the statuses it is asked for. */
	@SuppressWarnings("unchecked")
	<T> T notes(Class<T> type) {
		return type.cast(Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[] { type }, (p, m, a) -> {
			got = (List<String>) a[0];
			return m.getReturnType() == long.class ? (Object) 0L : new ArrayList<Object>();
		}));
	}

	/** The module's other list parameters: a String that the controller splits itself. */
	@Test
	public void status_ofRequestsAndConsults_commaListAndRepeated() throws Exception {
		PendingOrderController orders = new PendingOrderController() {

			@Override
			protected PendingOrderService service() {
				return notes(PendingOrderService.class);
			}
		};
		ConsultController consults = new ConsultController() {

			@Override
			protected ConsultService service() {
				return notes(ConsultService.class);
			}
		};
		List<String> two = Arrays.asList("PENDING", "RETURNED");
		assertEquals(200, get(orders, "list", "submitter", "me", "status", "PENDING,RETURNED"));
		assertEquals(two, got);
		assertEquals(200, get(orders, "list", "submitter", "me", "status", "PENDING", "status", "RETURNED", "limit", "5"));
		assertEquals(two, got);
		assertEquals(200, get(consults, "list", "requester", "me", "status", "PENDING,RETURNED"));
		assertEquals(two, got);
		assertEquals(200, get(consults, "list", "requester", "me", "status", "PENDING", "status", "RETURNED"));
		assertEquals(two, got);
	}
}

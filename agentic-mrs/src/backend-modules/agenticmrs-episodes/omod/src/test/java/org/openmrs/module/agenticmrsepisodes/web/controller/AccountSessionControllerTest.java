/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.fail;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;

import org.junit.Test;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionDao;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionService;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ObjectNotFoundException;

/** SEC-1624 (1.8.2): POST /agenticmrs/accounts/{userUuid}/revoke-sessions = Edit Users only; unknown user 404. */
public class AccountSessionControllerTest {

	static final String U = "6f1c3a2e-1624-4b30-9a01-0000000000aa";

	final List<String> revoked = new ArrayList<String>();

	final List<String> read = new ArrayList<String>();

	boolean edit = true;

	final AccountSessionService svc = (AccountSessionService) Proxy.newProxyInstance(getClass().getClassLoader(),
	    new Class<?>[] { AccountSessionService.class }, (p, m, a) -> {
		    if ("revokeSessions".equals(m.getName())) {
			    revoked.add((String) a[0]);
			    return U.equals(a[0]) ? "epoch-1" : null;
		    }
		    if ("openWork".equals(m.getName())) {
			    read.add((String) a[0]);
			    if (!U.equals(a[0])) {
				    return null;
			    }
			    AccountSessionDao.OpenWork w = new AccountSessionDao.OpenWork(U);
			    w.providerUuids.add("prov-1");
			    w.supervisedMidlevels.add("test-midlevel");
			    w.defaultCosignerFor.add("test-nurse");
			    w.pendingCosigns.add(new AccountSessionDao.Item("po-1", "PENDING", new java.util.Date(0)));
			    w.openConsults.add(new AccountSessionDao.Item("co-1", "REQUESTED", null));
			    w.activeOrdersAsOrderer = 3;
			    return w;
		    }
		    return null;
	    });

	final AccountSessionController c = new AccountSessionController() {

		@Override
		protected AccountSessionService service() {
			return svc;
		}

		@Override
		protected boolean canEditUsers() {
			return edit;
		}
	};

	@Test
	public void revoke_ok_unknown404_noPrivilege403_badUuid400() {
		SimpleObject out = c.revokeSessions(U);
		assertEquals(U, out.get("user"));
		assertEquals(Boolean.TRUE, out.get("revoked"));
		try {
			c.revokeSessions("6f1c3a2e-1624-4b30-9a01-0000000000bb");
			fail();
		}
		catch (ObjectNotFoundException expected) {}
		try {
			c.revokeSessions("x' or '1'='1");
			fail();
		}
		catch (IllegalRequestException expected) {}
		edit = false;
		try {
			c.revokeSessions(U);
			fail();
		}
		catch (APIAuthenticationException expected) {}
		assertEquals("nothing revoked without the privilege or with a bad uuid", 2, revoked.size());
	}

	/** 1.8.4 SEC-1622: GET .../{userUuid}/open-work = Edit Users only, read only; unknown 404; bad uuid 400. */
	@Test
	@SuppressWarnings("unchecked")
	public void openWork_ok_unknown404_noPrivilege403_badUuid400() {
		org.springframework.mock.web.MockHttpServletResponse res = new org.springframework.mock.web.MockHttpServletResponse();
		SimpleObject out = c.openWork(U, res);
		assertEquals(U, out.get("user"));
		assertEquals("no-store", res.getHeader("Cache-Control"));
		assertEquals(java.util.Arrays.asList("test-midlevel"), out.get("supervisedMidlevels"));
		assertEquals(java.util.Arrays.asList("test-nurse"), out.get("defaultCosignerFor"));
		List<java.util.Map<String, Object>> pc = (List<java.util.Map<String, Object>>) out.get("pendingCosigns");
		assertEquals("po-1", pc.get(0).get("uuid"));
		assertEquals("PENDING", pc.get(0).get("status"));
		assertEquals(java.util.Arrays.asList("uuid", "status", "date"), new ArrayList<String>(pc.get(0).keySet()));
		assertEquals(null, ((List<java.util.Map<String, Object>>) out.get("openConsults")).get(0).get("date"));
		assertEquals((Object) 3L, out.get("activeOrdersAsOrderer"));
		assertEquals((Object) 7, out.get("count"));
		assertEquals(Boolean.FALSE, out.get("truncated"));
		try {
			c.openWork("6f1c3a2e-1624-4b30-9a01-0000000000bb", null);
			fail();
		}
		catch (ObjectNotFoundException expected) {}
		try {
			c.openWork("x' or '1'='1", null);
			fail();
		}
		catch (IllegalRequestException expected) {}
		edit = false;
		try {
			c.openWork(U, null);
			fail();
		}
		catch (APIAuthenticationException expected) {}
		assertEquals("nothing read without the privilege or with a bad uuid", 2, read.size());
	}
}

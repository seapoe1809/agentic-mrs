/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.session;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.Method;
import java.util.Arrays;
import java.util.HashSet;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

import org.junit.Test;
import org.openmrs.User;
import org.openmrs.annotation.Authorized;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionService.AuthState;
import org.openmrs.util.PrivilegeConstants;
import org.springframework.transaction.annotation.Transactional;

/** SEC-1624 (1.8.2): the revoke service (Edit Users, new epoch, cache dropped) and the short-TTL state cache. */
public class AccountSessionTest {

	@Test
	public void cache_ttl_fresh_invalidate() {
		AtomicLong now = new AtomicLong(1000);
		AtomicInteger loads = new AtomicInteger();
		AuthStateCache c = new AuthStateCache(now::get);
		java.util.function.Function<Integer, AuthState> loader = id -> {
			loads.incrementAndGet();
			return new AuthState(true, false, new HashSet<String>(Arrays.asList("Nurse")), "e" + loads.get());
		};
		AuthState a = c.state(5, loader);
		assertSame(a, c.state(5, loader));
		assertEquals(1, loads.get());
		now.addAndGet(AuthStateCache.TTL_MS - 1);
		assertSame("still fresh", a, c.state(5, loader));
		now.addAndGet(1);
		AuthState b = c.state(5, loader);
		assertEquals("expired after the TTL", 2, loads.get());
		assertEquals("e2", b.epoch);
		assertEquals("e3", c.fresh(5, loader).epoch);
		c.invalidate(5);
		c.state(5, loader);
		assertEquals(4, loads.get());
		c.invalidate(null);
		assertEquals(1, c.size());
	}

	@Test
	public void authState_rolesSorted_andImmutable() {
		AuthState s = new AuthState(true, false, new HashSet<String>(Arrays.asList("b", "a")), null);
		assertEquals("[a, b]", s.roles.toString());
		try {
			s.roles.add("x");
			fail();
		}
		catch (UnsupportedOperationException expected) {}
		assertTrue(new AuthState(false, false, null, null).roles.isEmpty());
	}

	static class Svc extends AccountSessionServiceImpl {

		boolean allowed = true;

		User target;

		String written;

		@Override
		protected boolean hasPrivilege(String privilege) {
			return allowed && PrivilegeConstants.EDIT_USERS.equals(privilege);
		}

		@Override
		protected User userByUuid(String uuid) {
			return target != null && target.getUuid().equals(uuid) ? target : null;
		}

		@Override
		protected void writeEpoch(User user, String value) {
			written = value;
			user.setUserProperty(EPOCH_PROPERTY, value);
		}
	}

	@Test
	public void revoke_needsEditUsers_writesNewEpoch_dropsCache() {
		Svc s = new Svc();
		s.target = new User(42);
		s.target.setUuid("user-42");
		AuthStateCache.get().fresh(42, id -> new AuthState(true, false, null, null));
		String e = s.revokeSessions("user-42");
		assertNotNull(e);
		assertEquals(e, s.written);
		assertEquals(e, s.target.getUserProperty(AccountSessionService.EPOCH_PROPERTY));
		AtomicInteger loads = new AtomicInteger();
		AuthStateCache.get().state(42, id -> {
			loads.incrementAndGet();
			return new AuthState(true, false, null, e);
		});
		assertEquals("the cached state was dropped", 1, loads.get());
		String e2 = s.revokeSessions("user-42");
		assertTrue("each revoke is a new epoch", !e.equals(e2));
		assertNull("unknown user", s.revokeSessions("nobody"));
		s.allowed = false;
		try {
			s.revokeSessions("user-42");
			fail();
		}
		catch (APIAuthenticationException expected) {}
	}

	/** 1.8.4 SEC-1622: the open-work listing is Edit Users only, read only, and passes the two property names. */
	@Test
	public void openWork_needsEditUsers_readOnly_unknownIsNull() throws Exception {
		final String[] seen = new String[3];
		Svc s = new Svc();
		s.setDao(new AccountSessionDao() {

			@Override
			public OpenWork openWork(String userUuid, String sup, String cos, java.util.Date now) {
				seen[0] = userUuid;
				seen[1] = sup;
				seen[2] = cos;
				return "user-42".equals(userUuid) ? new OpenWork(userUuid) : null;
			}
		});
		assertEquals("user-42", s.openWork(" user-42 ").userUuid);
		assertEquals("agenticmrs.defaultSupervisor", seen[1]);
		assertEquals("agenticmrs.lastCosigner", seen[2]);
		assertNull(s.openWork("nobody"));
		assertNull(s.openWork(" "));
		s.allowed = false;
		seen[0] = null;
		try {
			s.openWork("user-42");
			fail();
		}
		catch (APIAuthenticationException expected) {}
		assertNull("nothing read without the privilege", seen[0]);
		Method m = AccountSessionService.class.getMethod("openWork", String.class);
		assertEquals(PrivilegeConstants.EDIT_USERS, m.getAnnotation(Authorized.class).value()[0]);
		assertTrue(m.getAnnotation(Transactional.class).readOnly());
	}

	@Test
	public void authState_roleDefinition_optional() {
		assertNull(new AuthState(true, false, null, null).roleDefinition);
		assertEquals("fp", new AuthState(true, false, null, null, "fp").roleDefinition);
	}

	@Test
	public void interface_annotations() throws Exception {
		Method r = AccountSessionService.class.getMethod("revokeSessions", String.class);
		assertEquals(PrivilegeConstants.EDIT_USERS, r.getAnnotation(Authorized.class).value()[0]);
		for (String m : new String[] { "currentState", "storedUserProperty" }) {
			Method x = m.equals("currentState") ? AccountSessionService.class.getMethod(m, Integer.class)
			        : AccountSessionService.class.getMethod(m, Integer.class, String.class);
			assertTrue(m + " read only", x.getAnnotation(Transactional.class).readOnly());
			assertNull(m + " needs no privilege (filter / guard only)", x.getAnnotation(Authorized.class));
		}
		assertNull(new AccountSessionServiceImpl().currentState(null).epoch);
	}
}

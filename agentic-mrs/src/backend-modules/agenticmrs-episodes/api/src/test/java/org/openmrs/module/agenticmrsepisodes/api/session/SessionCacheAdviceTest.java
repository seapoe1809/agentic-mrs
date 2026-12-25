/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.session;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertSame;

import java.lang.reflect.AccessibleObject;
import java.lang.reflect.Method;
import java.util.concurrent.atomic.AtomicInteger;

import org.aopalliance.intercept.MethodInvocation;
import org.junit.After;
import org.junit.Test;
import org.openmrs.Privilege;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.api.UserService;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionService.AuthState;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** 1.8.4 SEC-1624 residue: role / privilege / user writes through core drop the revoke filter's cache (after commit). */
public class SessionCacheAdviceTest {

	final AtomicInteger loads = new AtomicInteger();

	final AuthStateCache cache = AuthStateCache.withClock(() -> 1000L);

	final SessionCacheAdvice advice = new SessionCacheAdvice() {

		@Override
		protected AuthStateCache cache() {
			return cache;
		}
	};

	final Object result = new Object();

	@After
	public void clearTx() {
		if (TransactionSynchronizationManager.isSynchronizationActive()) {
			TransactionSynchronizationManager.clearSynchronization();
		}
	}

	void warm(int... ids) {
		for (int id : ids) {
			cache.state(id, x -> {
				loads.incrementAndGet();
				return new AuthState(true, false, null, null, "fp");
			});
		}
	}

	Object call(String name, Class<?>[] types, Object... args) throws Throwable {
		final Method m = UserService.class.getMethod(name, types);
		return advice.invoke(new MethodInvocation() {

			@Override
			public Method getMethod() {
				return m;
			}

			@Override
			public Object[] getArguments() {
				return args;
			}

			@Override
			public Object proceed() {
				return result;
			}

			@Override
			public Object getThis() {
				return null;
			}

			@Override
			public AccessibleObject getStaticPart() {
				return m;
			}
		});
	}

	@Test
	public void roleOrPrivilegeWrite_dropsEveryEntry_resultUnchanged() throws Throwable {
		Object[][] calls = { { "saveRole", new Class<?>[] { Role.class }, new Role("Nurse") },
		        { "purgeRole", new Class<?>[] { Role.class }, new Role("Nurse") },
		        { "savePrivilege", new Class<?>[] { Privilege.class }, new Privilege("Get Patients") },
		        { "purgePrivilege", new Class<?>[] { Privilege.class }, new Privilege("Get Patients") } };
		for (Object[] c : calls) {
			warm(1, 2, 3);
			assertEquals(3, cache.size());
			assertSame(result, call((String) c[0], (Class<?>[]) c[1], c[2]));
			assertEquals(c[0].toString(), 0, cache.size());
		}
	}

	@Test
	public void userWrite_dropsThatUserOnly() throws Throwable {
		warm(1, 2);
		call("saveUser", new Class<?>[] { User.class }, new User(2));
		assertEquals(1, cache.size());
		warm(2);
		call("retireUser", new Class<?>[] { User.class, String.class }, new User(1), "left");
		assertEquals(1, cache.size());
		call("getUser", new Class<?>[] { Integer.class }, 2); // a read changes nothing
		assertEquals(1, cache.size());
	}

	@Test
	public void insideATransaction_dropsAfterCompletion_notBefore() throws Throwable {
		TransactionSynchronizationManager.initSynchronization();
		warm(1, 2);
		call("saveRole", new Class<?>[] { Role.class }, new Role("Nurse"));
		assertEquals("not yet: a read before the commit would cache the old state again", 2, cache.size());
		for (TransactionSynchronization s : TransactionSynchronizationManager.getSynchronizations()) {
			s.afterCompletion(TransactionSynchronization.STATUS_COMMITTED);
		}
		assertEquals(0, cache.size());
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.session;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.AccessibleObject;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;

import org.aopalliance.intercept.MethodInvocation;
import org.junit.Before;
import org.junit.Test;
import org.openmrs.User;
import org.openmrs.api.APIException;
import org.openmrs.api.UserService;

/**
 * 1.9.4 TASK-0088: changing your own password clears core's forcePassword flag; an admin reset of someone else keeps
 * it; a refused change keeps it; and the flag itself is not redacted as a secret (the phone reads it on the session).
 */
public class ForcePasswordAdviceTest {

	final List<String> calls = new ArrayList<String>();

	User me;

	final Object result = new Object();

	ForcePasswordAdvice advice;

	@Before
	public void setUp() {
		me = new User(7);
		me.setUserProperty(ForcePasswordAdvice.FORCE_PASSWORD, "true");
		final UserService users = (UserService) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { UserService.class }, (proxy, m, a) -> {
			    calls.add(m.getName() + ":" + ((User) a[0]).getUserId() + ":" + a[1]);
			    ((User) a[0]).removeUserProperty((String) a[1]);
			    return a[0];
		    });
		advice = new ForcePasswordAdvice() {

			@Override
			protected User authenticatedUser() {
				return me;
			}

			@Override
			protected UserService users() {
				return users;
			}

			@Override
			protected void lend(boolean on) {
				calls.add(on ? "lend" : "giveBack");
			}
		};
	}

	Object call(boolean refused, String name, Class<?>[] types, Object... args) throws Throwable {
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
				if (refused) {
					throw new APIException("old.password.not.correct");
				}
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
	public void ownChange_restPasswordEndpoint_clearsTheFlag_once() throws Throwable {
		assertSame(result, call(false, "changePassword", new Class<?>[] { String.class, String.class }, "Temp1234abcd",
		    "NewPassw0rd99"));
		assertEquals("[lend, removeUserProperty:7:forcePassword, giveBack]", calls.toString());
		assertEquals("", me.getUserProperty(ForcePasswordAdvice.FORCE_PASSWORD));
		// a second change: nothing left to clear, no write
		call(false, "changePassword", new Class<?>[] { String.class, String.class }, "NewPassw0rd99", "Other1234xyz");
		assertEquals(3, calls.size());
	}

	@Test
	public void ownChange_withUserAndOldPassword_clears() throws Throwable {
		call(false, "changePassword", new Class<?>[] { User.class, String.class, String.class }, new User(7), "old",
		    "NewPassw0rd99");
		assertEquals("[lend, removeUserProperty:7:forcePassword, giveBack]", calls.toString());
	}

	@Test
	public void adminResetOfSomeoneElse_orWithoutOldPassword_keepsTheFlag() throws Throwable {
		call(false, "changePassword", new Class<?>[] { User.class, String.class }, new User(7), "NewPassw0rd99");
		call(false, "changePassword", new Class<?>[] { User.class, String.class, String.class }, new User(8), "old",
		    "NewPassw0rd99");
		call(false, "changePassword", new Class<?>[] { User.class, String.class, String.class }, new User(7), null,
		    "NewPassw0rd99");
		assertTrue(calls.isEmpty());
		assertEquals("true", me.getUserProperty(ForcePasswordAdvice.FORCE_PASSWORD));
	}

	@Test
	public void refusedChange_keepsTheFlag() throws Throwable {
		try {
			call(true, "changePassword", new Class<?>[] { String.class, String.class }, "wrong", "NewPassw0rd99");
			fail("core refusal passes through");
		}
		catch (APIException e) {
			assertEquals("old.password.not.correct", e.getMessage());
		}
		assertTrue(calls.isEmpty());
		assertEquals("true", me.getUserProperty(ForcePasswordAdvice.FORCE_PASSWORD));
	}

	@Test
	public void otherMethods_andSignedOut_untouched() throws Throwable {
		call(false, "saveUser", new Class<?>[] { User.class }, me);
		me = null;
		call(false, "changePassword", new Class<?>[] { String.class, String.class }, "a", "b");
		assertTrue(calls.isEmpty());
	}

	@Test
	public void forcePassword_isNotRedacted_butPasswordLikeKeysStillAre() {
		assertFalse(SecretUserProperties.isSecret(ForcePasswordAdvice.FORCE_PASSWORD));
		assertTrue(SecretUserProperties.isSecret("smtp.password"));
		assertTrue(SecretUserProperties.isSecret("forcePassword.value"));
		assertTrue(SecretUserProperties.isSecret("ForcePassword")); // only the exact core key is exempt
	}
}

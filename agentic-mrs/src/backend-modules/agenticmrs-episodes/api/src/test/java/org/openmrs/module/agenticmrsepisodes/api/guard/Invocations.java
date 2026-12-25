/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.guard;

import java.lang.reflect.AccessibleObject;
import java.lang.reflect.Method;
import java.util.concurrent.atomic.AtomicInteger;

import org.aopalliance.intercept.MethodInvocation;

/** A minimal MethodInvocation for advice tests: records whether proceed() ran and with which arguments. */
final class Invocations {

	private Invocations() {
	}

	static Method method(Class<?> c, String name, Class<?>... types) {
		try {
			return c.getMethod(name, types);
		}
		catch (NoSuchMethodException e) {
			throw new IllegalStateException(e);
		}
	}

	static MethodInvocation of(final Method m, final Object[] args, final AtomicInteger proceeded) {
		return of(m, args, proceeded, null);
	}

	/** As above; proceed() returns {@code result}. */
	static MethodInvocation of(final Method m, final Object[] args, final AtomicInteger proceeded, final Object result) {
		return new MethodInvocation() {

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
				proceeded.incrementAndGet();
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
		};
	}
}

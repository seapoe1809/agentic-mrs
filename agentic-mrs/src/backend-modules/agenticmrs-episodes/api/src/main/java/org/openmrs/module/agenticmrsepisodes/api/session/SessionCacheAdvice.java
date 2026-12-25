/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.session;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;

import org.aopalliance.intercept.MethodInterceptor;
import org.aopalliance.intercept.MethodInvocation;
import org.openmrs.User;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * SEC-1624 residue (1.8.4): advice on {@code org.openmrs.api.UserService}. After a role or privilege write
 * (saveRole / purgeRole / savePrivilege / purgePrivilege: legacy UI, REST /role, Initializer) every entry of
 * {@link AuthStateCache} is dropped; after a user write (saveUser / retireUser / unretireUser / voidUser / unvoidUser /
 * purgeUser) that user's entry is dropped. So the revoke filter's next request reads the database and sees the change at
 * once instead of within {@link AuthStateCache#TTL_MS}; the comparison itself (roles, retired, epoch, role-definition
 * fingerprint) stays in {@code SessionRevokeFilter}. Runs after the commit when a transaction is active (a read before
 * the commit would cache the old state again), else at once. Never changes the call, its arguments or its result.
 */
public class SessionCacheAdvice implements MethodInterceptor {

	static final Set<String> ROLE_WRITES = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList("saveRole",
	    "purgeRole", "savePrivilege", "purgePrivilege")));

	static final Set<String> USER_WRITES = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList("saveUser",
	    "createUser", "retireUser", "unretireUser", "voidUser", "unvoidUser", "purgeUser")));

	protected AuthStateCache cache() {
		return AuthStateCache.get();
	}

	@Override
	public Object invoke(MethodInvocation invocation) throws Throwable {
		String m = invocation.getMethod().getName();
		Object[] a = invocation.getArguments();
		Object result = invocation.proceed();
		if (ROLE_WRITES.contains(m)) {
			afterCommit(() -> cache().clear());
		} else if (USER_WRITES.contains(m) && a != null && a.length >= 1 && a[0] instanceof User) {
			final Integer id = ((User) a[0]).getUserId();
			if (id != null) {
				afterCommit(() -> cache().invalidate(id));
			}
		}
		return result;
	}

	static void afterCommit(final Runnable r) {
		if (TransactionSynchronizationManager.isSynchronizationActive()) {
			TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {

				@Override
				public void afterCompletion(int status) {
					r.run(); // committed or rolled back: a dropped entry is only re-read, never wrong
				}
			});
		} else {
			r.run();
		}
	}
}

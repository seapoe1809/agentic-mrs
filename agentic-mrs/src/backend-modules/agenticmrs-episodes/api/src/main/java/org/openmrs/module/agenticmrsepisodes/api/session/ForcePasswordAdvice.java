/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.session;

import org.aopalliance.intercept.MethodInterceptor;
import org.aopalliance.intercept.MethodInvocation;
import org.openmrs.User;
import org.openmrs.api.UserService;
import org.openmrs.api.context.Context;
import org.openmrs.util.PrivilegeConstants;

/**
 * 1.9.4 (TASK-0088): advice on {@code org.openmrs.api.UserService}. A user who changes their OWN password (REST
 * {@code POST /ws/rest/v1/password {oldPassword, newPassword}} = {@code changePassword(String, String)}, or
 * {@code changePassword(user, oldPassword, newPassword)} for the signed-in user with the old password given) loses the
 * forced-change flag: core user property {@value #FORCE_PASSWORD} (OpenmrsConstants.USER_PROPERTY_CHANGE_PASSWORD) is
 * removed, in the database and on the session's user, in the same transaction as the password change (core only does
 * this in legacyui's change-password page). Only after the change returned normally; an admin reset of someone
 * else's password ({@code changePassword(user, newPassword)}, REST {@code POST /password/{uuid}}) keeps the flag.
 */
// SEC[P2|AUTHN|SEC-1893]: 1.9.4: forcePassword is only a flag the phone reads at sign-in ("Set a new password" screen); the server does not block REST while it is set (legacyui's ForcePasswordChangeFilter skips every /ws URL), so a temporary-password login (TASK-0088) can call every REST endpoint its role allows, including chart writes, before changing the password. Before production: a module filter on /ws/* that, while the session user's forcePassword is "true", allows only GET /session, POST /password, DELETE /session (logout) and answers 403 with a contract code otherwise (owner: security + schema; authentication = human approval)
public class ForcePasswordAdvice implements MethodInterceptor {

	public static final String FORCE_PASSWORD = "forcePassword";

	protected User authenticatedUser() {
		return Context.isAuthenticated() ? Context.getAuthenticatedUser() : null;
	}

	protected UserService users() {
		return Context.getUserService();
	}

	/** Get Global Properties lent (on) / given back (off) for the one removeUserProperty call. */
	protected void lend(boolean on) {
		if (on) {
			Context.addProxyPrivilege(PrivilegeConstants.GET_GLOBAL_PROPERTIES);
		} else {
			Context.removeProxyPrivilege(PrivilegeConstants.GET_GLOBAL_PROPERTIES);
		}
	}

	/** The call changed the signed-in user's own password (old password checked by core). */
	boolean ownChange(MethodInvocation invocation, User me) {
		if (me == null || !"changePassword".equals(invocation.getMethod().getName())) {
			return false;
		}
		Class<?>[] types = invocation.getMethod().getParameterTypes();
		Object[] a = invocation.getArguments();
		if (types.length == 2 && types[0] == String.class && types[1] == String.class) {
			return true;
		}
		if (types.length == 3 && types[0] == User.class && a[0] instanceof User && a[1] != null) {
			Integer id = ((User) a[0]).getUserId();
			return id != null && id.equals(me.getUserId());
		}
		return false;
	}

	@Override
	public Object invoke(MethodInvocation invocation) throws Throwable {
		Object result = invocation.proceed();
		User me = authenticatedUser();
		if (ownChange(invocation, me) && me.getUserProperty(FORCE_PASSWORD, null) != null) {
			// core 2.8 re-validates the user on this save (name validator reads global properties); 2.9 does not
			lend(true);
			try {
				users().removeUserProperty(me, FORCE_PASSWORD);
			}
			finally {
				lend(false);
			}
		}
		return result;
	}
}

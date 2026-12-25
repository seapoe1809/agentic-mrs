/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.guard;

import java.util.LinkedHashMap;
import java.util.Map;

import org.aopalliance.intercept.MethodInterceptor;
import org.aopalliance.intercept.MethodInvocation;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.api.secret.UserSecretService;
import org.openmrs.module.agenticmrsepisodes.api.session.SecretUserProperties;
import org.openmrs.util.PrivilegeConstants;

/**
 * SEC-1790 / SEC-1798 (1.8.3): the Nostr secret key never lands in user_property. This advice on
 * {@code org.openmrs.api.UserService} takes {@link SecretUserProperties#NSEC} out of every write and keeps it in the
 * module table instead ({@link UserSecretService}, kind {@value UserSecretService#KIND_NOSTR_NSEC}):
 * <ul>
 * <li>{@code saveUser} / {@code createUser}: the key is removed from the user's map (the rest is saved by core); its value is
 * stored for that user after the save (the caller already passed core's Edit Users check);</li>
 * <li>{@code setUserProperty(user, key, value)} / {@code removeUserProperty(user, key)} for the key: stored / removed,
 * core is not called; only for the signed-in user, or with Edit Users;</li>
 * <li>{@code saveUserProperty(key, value)} / {@code saveUserProperties(map)} (signed-in user): the key is taken out and
 * stored.</li>
 * </ul>
 * So the 1.8.2 "keep the stored value when a map without it is posted back" rule is no longer needed (the key is not in
 * the map any more), and no core User representation (session, user, creator / changedBy of any resource) can carry it.
 * Existing rows were copied by Liquibase changeset agenticmrsepisodes-20261224-38; the old copies are deleted only by
 * -39, which runs only once the owner has approved it (global property
 * {@code agenticmrsepisodes.secrets.removeUserPropertyCopies} = true, see TASK-0077). Until then
 * {@link #keepsTheOldCopy(User)} keeps them unchanged on core saves, and {@code UserPropertyRedactionFilter} keeps them
 * out of every response.
 */
public class SecretUserPropertyGuard implements MethodInterceptor {

	static final String KEY = SecretUserProperties.NSEC;

	protected UserSecretService secrets() {
		return Context.getService(UserSecretService.class);
	}

	protected User authenticatedUser() {
		return Context.isAuthenticated() ? Context.getAuthenticatedUser() : null;
	}

	protected boolean canEditUsers() {
		return Context.hasPrivilege(PrivilegeConstants.EDIT_USERS);
	}

	void requireSelfOrEditUsers(User u) {
		User me = authenticatedUser();
		boolean self = me != null && u != null && me.getUserId() != null && me.getUserId().equals(u.getUserId());
		if (!self && !canEditUsers()) {
			throw new APIAuthenticationException("Privilege required: " + PrivilegeConstants.EDIT_USERS);
		}
	}

	/** Removes the key from the user's in-memory map; returns its value (null when absent). */
	static String take(User u) {
		Map<String, String> props = u == null ? null : u.getUserProperties();
		if (props == null || !props.containsKey(KEY)) {
			return null;
		}
		String v = props.get(KEY);
		props.remove(KEY);
		return v == null ? "" : v;
	}

	static String norm(String v) {
		return v == null ? "" : v.trim();
	}

	/**
	 * 1.8.3, while changeset -39 (delete of the moved user_property copies) is not approved: a saved user whose old core
	 * copy of the key is still in user_property. Returns true when the save must go through unchanged:
	 * <ul>
	 * <li>the map does not name the key (a client posted back the redacted map): the old copy is put back into the map, so
	 * core does not delete it implicitly (only -39 removes it, after approval);</li>
	 * <li>the map holds the same value as the old copy (core loaded it from the database): nothing is written to the module
	 * table, so an older copy never overwrites a key the owner set later.</li>
	 * </ul>
	 * A different value is a real write (e.g. seed_nostr.py posting a new key): false, it goes to the module table and
	 * replaces the superseded copy (as a write of this property always did). Unsaved users have no copy.
	 */
	boolean keepsTheOldCopy(User u) {
		if (u == null || u.getUserId() == null) {
			return false;
		}
		String copy;
		try {
			copy = secrets().getUserPropertyCopy(u.getUserId());
		}
		catch (org.openmrs.api.APIException noService) {
			return false; // module service not available (start-up): behave as 1.8.3
		}
		if (copy == null) {
			return false;
		}
		Map<String, String> props = u.getUserProperties();
		if (props == null || !props.containsKey(KEY)) {
			u.setUserProperty(KEY, copy);
			return true;
		}
		return norm(props.get(KEY)).equals(norm(copy));
	}

	@Override
	@SuppressWarnings("unchecked")
	public Object invoke(MethodInvocation invocation) throws Throwable {
		String m = invocation.getMethod().getName();
		Object[] a = invocation.getArguments();
		if (("saveUser".equals(m) || "createUser".equals(m)) && a.length >= 1 && a[0] instanceof User) {
			User u = (User) a[0];
			if (keepsTheOldCopy(u)) {
				return invocation.proceed();
			}
			String v = take(u);
			Object result = invocation.proceed();
			if (v != null) {
				User saved = result instanceof User ? (User) result : u;
				if (saved.getUserId() != null) {
					secrets().setSecret(saved.getUserId(), UserSecretService.KIND_NOSTR_NSEC, v);
				}
			}
			return result;
		}
		if ("setUserProperty".equals(m) && a.length == 3 && a[0] instanceof User && KEY.equals(a[1])) {
			User u = (User) a[0];
			requireSelfOrEditUsers(u);
			take(u);
			secrets().setSecret(u.getUserId(), UserSecretService.KIND_NOSTR_NSEC, (String) a[2]);
			return u;
		}
		if ("removeUserProperty".equals(m) && a.length == 2 && a[0] instanceof User && KEY.equals(a[1])) {
			User u = (User) a[0];
			requireSelfOrEditUsers(u);
			take(u);
			secrets().removeSecret(u.getUserId(), UserSecretService.KIND_NOSTR_NSEC);
			return u;
		}
		if ("saveUserProperty".equals(m) && a.length == 2 && KEY.equals(a[0])) {
			User me = authenticatedUser();
			if (me == null || me.getUserId() == null) {
				throw new APIAuthenticationException("authentication required");
			}
			take(me);
			secrets().setSecret(me.getUserId(), UserSecretService.KIND_NOSTR_NSEC, (String) a[1]);
			return me;
		}
		if ("saveUserProperties".equals(m) && a.length == 1 && a[0] instanceof Map
		        && ((Map<String, String>) a[0]).containsKey(KEY)) {
			User me = authenticatedUser();
			if (me == null || me.getUserId() == null) {
				throw new APIAuthenticationException("authentication required");
			}
			Map<String, String> in = new LinkedHashMap<String, String>((Map<String, String>) a[0]);
			String v = in.remove(KEY);
			a[0] = in;
			take(me);
			Object result = invocation.proceed();
			secrets().setSecret(me.getUserId(), UserSecretService.KIND_NOSTR_NSEC, v);
			return result;
		}
		return invocation.proceed();
	}
}

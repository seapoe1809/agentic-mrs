/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.session;

import java.util.Collections;
import java.util.Set;
import java.util.TreeSet;

import org.openmrs.annotation.Authorized;
import org.openmrs.api.OpenmrsService;
import org.openmrs.util.PrivilegeConstants;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * SEC-1624 (1.8.2): server-side session revoke. Core keeps the signed-in {@code User} (and its roles and user
 * properties) in the HTTP session and refreshes it only for the user's own saves, so a session opened before the
 * account was retired or moved kept working. The module filter {@code SessionRevokeFilter} compares, on every
 * authenticated request, the session's user with the database ({@link #currentState}): retired, a different set of
 * roles, or a different {@link #EPOCH_PROPERTY} = the session is invalidated (REST 401). An admin bumps the epoch with
 * {@link #revokeSessions} (REST {@code POST /agenticmrs/accounts/{userUuid}/revoke-sessions}) to end every session of
 * a user at once.
 */
@Transactional
public interface AccountSessionService extends OpenmrsService {

	/** User property holding the per-user auth epoch. Any change ends the sessions opened before it. */
	String EPOCH_PROPERTY = "agenticmrs.authEpoch";

	/** The database view of one user: what the revoke filter compares the session's cached user with. */
	final class AuthState {

		public final boolean exists;

		public final boolean retired;

		public final Set<String> roles;

		public final String epoch;

		/**
		 * 1.8.4 (SEC-1624 residue): {@link RoleDefinitions#fingerprint} of the user's effective roles (direct + inherited,
		 * with their privileges and inherited roles), or null when not read (then not compared).
		 */
		public final String roleDefinition;

		public AuthState(boolean exists, boolean retired, Set<String> roles, String epoch) {
			this(exists, retired, roles, epoch, null);
		}

		public AuthState(boolean exists, boolean retired, Set<String> roles, String epoch, String roleDefinition) {
			this.exists = exists;
			this.retired = retired;
			this.roles = Collections.unmodifiableSet(new TreeSet<String>(roles == null ? Collections.<String> emptySet()
			        : roles));
			this.epoch = epoch;
			this.roleDefinition = roleDefinition;
		}
	}

	/**
	 * Retired flag, direct role names, auth epoch and role-definition fingerprint of the user, read with plain SQL (no Hibernate entity cache, no
	 * flush). No privilege: called by the filter for the signed-in user only.
	 */
	@Transactional(propagation = Propagation.SUPPORTS, readOnly = true)
	AuthState currentState(Integer userId);

	/**
	 * The stored value of one user property, read with plain SQL (no flush, so it is the value before a pending save).
	 * No privilege: used by the secret-property guard only.
	 */
	@Transactional(propagation = Propagation.SUPPORTS, readOnly = true)
	String storedUserProperty(Integer userId, String property);

	/**
	 * Ends every session of the user: writes a new {@link #EPOCH_PROPERTY}. Admin only (Edit Users, the privilege that
	 * retiring or changing a user's roles needs anyway). Returns the new epoch.
	 */
	@Authorized(PrivilegeConstants.EDIT_USERS)
	String revokeSessions(String userUuid);

	/**
	 * 1.8.4 (SEC-1622): what a user still owns before they are retired, for the account tool's leaver step: the users
	 * who name one of this user's providers as default supervisor ({@code agenticmrs.defaultSupervisor}) or last
	 * cosigner ({@code agenticmrs.lastCosigner}) (usernames only), pending cosigns waiting for them, orders they
	 * submitted that are pending / returned, open consults (requested / accepted) they asked, are assigned or consult on
	 * (uuid, status, date only: no patient, no order text), and the count of their active orders. Read only. Admin only:
	 * Edit Users (what the retire needs anyway). Null when no user has this uuid.
	 */
	@Authorized(PrivilegeConstants.EDIT_USERS)
	@Transactional(readOnly = true)
	AccountSessionDao.OpenWork openWork(String userUuid);
}

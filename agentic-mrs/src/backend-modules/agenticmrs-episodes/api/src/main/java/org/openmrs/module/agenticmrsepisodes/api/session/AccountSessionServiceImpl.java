/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.session;

import java.util.UUID;

import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.impl.BaseOpenmrsService;
import org.openmrs.util.PrivilegeConstants;

/** See {@link AccountSessionService}. */
public class AccountSessionServiceImpl extends BaseOpenmrsService implements AccountSessionService {

	private AccountSessionDao dao;

	public void setDao(AccountSessionDao dao) {
		this.dao = dao;
	}

	// ── seams (overridden in tests) ────────────────────────────────────────────────────────────────────────────

	protected boolean hasPrivilege(String privilege) {
		return Context.hasPrivilege(privilege);
	}

	protected User userByUuid(String uuid) {
		return Context.getUserService().getUserByUuid(uuid);
	}

	/** Core setUserProperty: needs Edit Users for another user's account (the caller holds it). */
	protected void writeEpoch(User user, String value) {
		Context.getUserService().setUserProperty(user, EPOCH_PROPERTY, value);
	}

	protected String newEpoch() {
		return System.currentTimeMillis() + "-" + UUID.randomUUID().toString().substring(0, 8);
	}

	// ── API ────────────────────────────────────────────────────────────────────────────────────────────────────

	@Override
	public AuthState currentState(Integer userId) {
		return userId == null ? new AuthState(false, false, null, null) : dao.load(userId, EPOCH_PROPERTY);
	}

	@Override
	public String storedUserProperty(Integer userId, String property) {
		return userId == null || property == null ? null : dao.userProperty(userId, property);
	}

	@Override
	public String revokeSessions(String userUuid) {
		if (!hasPrivilege(PrivilegeConstants.EDIT_USERS)) {
			throw new APIAuthenticationException("Privileges required: " + PrivilegeConstants.EDIT_USERS);
		}
		User u = userUuid == null ? null : userByUuid(userUuid);
		if (u == null) {
			return null;
		}
		String epoch = newEpoch();
		writeEpoch(u, epoch);
		AuthStateCache.get().invalidate(u.getUserId());
		return epoch;
	}

	protected java.util.Date now() {
		return new java.util.Date();
	}

	@Override
	public AccountSessionDao.OpenWork openWork(String userUuid) {
		if (!hasPrivilege(PrivilegeConstants.EDIT_USERS)) {
			throw new APIAuthenticationException("Privileges required: " + PrivilegeConstants.EDIT_USERS);
		}
		if (userUuid == null || userUuid.trim().isEmpty()) {
			return null;
		}
		return dao.openWork(userUuid.trim(), org.openmrs.module.agenticmrsepisodes.api.SupervisorService.USER_PROPERTY,
		    org.openmrs.module.agenticmrsepisodes.api.PendingOrderService.LAST_COSIGNER_PROPERTY, now());
	}
}

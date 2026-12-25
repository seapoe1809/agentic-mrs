/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.secret;

import org.openmrs.User;
import org.openmrs.api.context.Context;
import org.openmrs.api.impl.BaseOpenmrsService;

/** See {@link UserSecretService}. */
public class UserSecretServiceImpl extends BaseOpenmrsService implements UserSecretService {

	private UserSecretDao dao;

	public void setDao(UserSecretDao dao) {
		this.dao = dao;
	}

	protected Integer actorId(Integer owner) {
		User u = Context.isAuthenticated() ? Context.getAuthenticatedUser() : null;
		return u != null && u.getUserId() != null ? u.getUserId() : owner;
	}

	static void check(Integer userId, String kind) {
		if (userId == null || kind == null || kind.trim().isEmpty()) {
			throw new IllegalArgumentException("user and kind required");
		}
	}

	@Override
	public String getSecret(Integer userId, String kind) {
		check(userId, kind);
		String v = dao.get(userId, kind);
		return v == null || v.trim().isEmpty() ? null : v.trim();
	}

	@Override
	public void setSecret(Integer userId, String kind, String value) {
		check(userId, kind);
		if (value == null || value.trim().isEmpty()) {
			dao.remove(userId, kind);
			return;
		}
		dao.put(userId, kind, value.trim(), actorId(userId));
	}

	@Override
	public boolean removeSecret(Integer userId, String kind) {
		check(userId, kind);
		return dao.remove(userId, kind);
	}

	@Override
	public String getUserPropertyCopy(Integer userId) {
		if (userId == null) {
			return null;
		}
		return dao.getUserPropertyCopy(userId);
	}
}

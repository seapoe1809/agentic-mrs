/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.secret;

import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Timestamp;
import java.util.UUID;

import org.openmrs.api.db.hibernate.DbSessionFactory;

/**
 * SEC-1790 / SEC-1798 (1.8.3): plain JDBC on the module table agenticmrs_user_secret (one row per user and kind), in the
 * current Hibernate session's connection and transaction. Never logs a value.
 */
public class UserSecretDao {

	static final String GET_SQL = "select secret_value from agenticmrs_user_secret where user_id = ? and kind = ?";

	static final String UPDATE_SQL = "update agenticmrs_user_secret set secret_value = ?, changed_by = ?, date_changed = ? "
	        + "where user_id = ? and kind = ?";

	static final String INSERT_SQL = "insert into agenticmrs_user_secret (user_id, kind, secret_value, creator, date_created, uuid) "
	        + "values (?, ?, ?, ?, ?, ?)";

	static final String DELETE_SQL = "delete from agenticmrs_user_secret where user_id = ? and kind = ?";

	/** 1.8.3: the old core copy (read only; removed by changeset -39 once approved). */
	static final String LEGACY_SQL = "select property_value from user_property where user_id = ? and property = ?";

	static final String LEGACY_KEY = "agenticmrs.nostr.nsec";

	private DbSessionFactory sessionFactory;

	public void setSessionFactory(DbSessionFactory sessionFactory) {
		this.sessionFactory = sessionFactory;
	}

	public String get(final int userId, final String kind) {
		return sessionFactory.getCurrentSession().doReturningWork(c -> {
			try (PreparedStatement ps = c.prepareStatement(GET_SQL)) {
				ps.setInt(1, userId);
				ps.setString(2, kind);
				try (ResultSet rs = ps.executeQuery()) {
					return rs.next() ? rs.getString(1) : null;
				}
			}
		});
	}

	/** The stored user_property copy of the Nostr key (DB state, not the session's map), or null. */
	public String getUserPropertyCopy(final int userId) {
		return sessionFactory.getCurrentSession().doReturningWork(c -> {
			try (PreparedStatement ps = c.prepareStatement(LEGACY_SQL)) {
				ps.setInt(1, userId);
				ps.setString(2, LEGACY_KEY);
				try (ResultSet rs = ps.executeQuery()) {
					return rs.next() ? rs.getString(1) : null;
				}
			}
		});
	}

	/** Insert or update; {@code actorId} = the signed-in user (or the owner when nobody is). */
	public void put(final int userId, final String kind, final String value, final int actorId) {
		sessionFactory.getCurrentSession().doWork(c -> {
			Timestamp now = new Timestamp(System.currentTimeMillis());
			int n;
			try (PreparedStatement ps = c.prepareStatement(UPDATE_SQL)) {
				ps.setString(1, value);
				ps.setInt(2, actorId);
				ps.setTimestamp(3, now);
				ps.setInt(4, userId);
				ps.setString(5, kind);
				n = ps.executeUpdate();
			}
			if (n == 0) {
				try (PreparedStatement ps = c.prepareStatement(INSERT_SQL)) {
					ps.setInt(1, userId);
					ps.setString(2, kind);
					ps.setString(3, value);
					ps.setInt(4, actorId);
					ps.setTimestamp(5, now);
					ps.setString(6, UUID.randomUUID().toString());
					ps.executeUpdate();
				}
			}
		});
	}

	public boolean remove(final int userId, final String kind) {
		return sessionFactory.getCurrentSession().doReturningWork(c -> {
			try (PreparedStatement ps = c.prepareStatement(DELETE_SQL)) {
				ps.setInt(1, userId);
				ps.setString(2, kind);
				return ps.executeUpdate() > 0;
			}
		});
	}
}

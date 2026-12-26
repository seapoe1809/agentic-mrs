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

	/**
	 * BUG-0525: the caller's transaction waits here for any other key write of the same user. The unique key (user, kind)
	 * alone would not do: two first inserts would leave one with an error.
	 */
	public void lockUser(final int userId) {
		sessionFactory.getCurrentSession().doWork(c -> {
			try (PreparedStatement ps = c.prepareStatement("select user_id from users where user_id = ? for update")) {
				ps.setInt(1, userId);
				try (ResultSet rs = ps.executeQuery()) {
					if (!rs.next()) {
						throw new java.sql.SQLException("no such user");
					}
				}
			}
		});
	}

	/** Like {@link #get}, but always the last committed value, whatever this transaction read before. */
	public String getForUpdate(final int userId, final String kind) {
		return sessionFactory.getCurrentSession().doReturningWork(c -> {
			try (PreparedStatement ps = c.prepareStatement(GET_SQL + " for update")) {
				ps.setInt(1, userId);
				ps.setString(2, kind);
				try (ResultSet rs = ps.executeQuery()) {
					return rs.next() ? rs.getString(1) : null;
				}
			}
		});
	}

	/** Reads the provider and its attributes from the database again. */
	public void refresh(org.openmrs.Provider p) {
		sessionFactory.getCurrentSession().refresh(p);
	}

	static final String BY_ATTRIBUTE_HQL = "from Provider p where p.retired = false and exists (select a.id from"
	        + " ProviderAttribute a where a.provider = p and a.voided = false and a.attributeType.uuid = :type"
	        + " and a.valueReference in (:values))";

	/** Active providers with one of these attribute values. One query. */
	@SuppressWarnings("unchecked")
	public java.util.List<org.openmrs.Provider> getProvidersByAttribute(String typeUuid, java.util.Collection<String> values) {
		return sessionFactory.getCurrentSession().createQuery(BY_ATTRIBUTE_HQL).setParameter("type", typeUuid)
		        .setParameterList("values", values).list();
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

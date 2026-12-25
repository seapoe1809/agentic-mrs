/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.session;

import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionService.AuthState;

/**
 * Plain JDBC reads on core's users / user_role / user_property / role_role / role_privilege (read only, never altered). JDBC through
 * {@code doReturningWork}, not HQL or a Hibernate native query, so nothing is flushed first and no cached entity
 * answers: the values are what is committed in the database for this connection.
 */
public class AccountSessionDao {

	static final String USER_SQL = "select retired from users where user_id = ?";

	static final String ROLES_SQL = "select role from user_role where user_id = ?";

	/** 1.8.4: role inheritance (child role → parent role), all rows (a few dozen). */
	static final String ROLE_ROLE_SQL = "select child_role, parent_role from role_role";

	/** 1.8.4: privileges of the roles reached from the user's direct roles (lower-case names, {@code ?} list appended). */
	static final String ROLE_PRIVILEGE_SQL = "select role, privilege from role_privilege where lower(role) in ";

	static final String PROP_SQL = "select property_value from user_property where user_id = ? and property = ?";

	private DbSessionFactory sessionFactory;

	public void setSessionFactory(DbSessionFactory sessionFactory) {
		this.sessionFactory = sessionFactory;
	}

	public AuthState load(final int userId, final String epochProperty) {
		return sessionFactory.getCurrentSession().doReturningWork(c -> {
			boolean exists;
			boolean retired = false;
			try (PreparedStatement ps = c.prepareStatement(USER_SQL)) {
				ps.setInt(1, userId);
				try (ResultSet rs = ps.executeQuery()) {
					exists = rs.next();
					if (exists) {
						retired = rs.getBoolean(1);
					}
				}
			}
			Set<String> roles = new HashSet<String>();
			if (exists) {
				try (PreparedStatement ps = c.prepareStatement(ROLES_SQL)) {
					ps.setInt(1, userId);
					try (ResultSet rs = ps.executeQuery()) {
						while (rs.next()) {
							roles.add(rs.getString(1));
						}
					}
				}
			}
			String epoch = exists ? property(c, userId, epochProperty) : null;
			String definition = exists ? roleDefinition(c, roles) : null;
			return new AuthState(exists, retired, roles, epoch, definition);
		});
	}

	/** {@link RoleDefinitions#fingerprint} of the closure of {@code direct} (two small reads). */
	static String roleDefinition(java.sql.Connection c, Set<String> direct) throws java.sql.SQLException {
		Map<String, Set<String>> parents = new HashMap<String, Set<String>>();
		try (PreparedStatement ps = c.prepareStatement(ROLE_ROLE_SQL); ResultSet rs = ps.executeQuery()) {
			while (rs.next()) {
				add(parents, rs.getString(1), rs.getString(2));
			}
		}
		Set<String> reach = RoleDefinitions.closure(RoleDefinitions.sorted(direct), RoleDefinitions.normalise(parents));
		Map<String, Set<String>> privileges = new HashMap<String, Set<String>>();
		if (!reach.isEmpty()) {
			StringBuilder sql = new StringBuilder(ROLE_PRIVILEGE_SQL).append('(');
			for (int i = 0; i < reach.size(); i++) {
				sql.append(i == 0 ? "?" : ", ?");
			}
			sql.append(')');
			try (PreparedStatement ps = c.prepareStatement(sql.toString())) {
				int i = 1;
				for (String r : reach) {
					ps.setString(i++, r);
				}
				try (ResultSet rs = ps.executeQuery()) {
					while (rs.next()) {
						add(privileges, rs.getString(1), rs.getString(2));
					}
				}
			}
		}
		return RoleDefinitions.fingerprint(RoleDefinitions.ofRows(direct, parents, privileges));
	}

	static void add(Map<String, Set<String>> m, String k, String v) {
		if (k == null || v == null) {
			return;
		}
		Set<String> s = m.get(k);
		if (s == null) {
			s = new HashSet<String>();
			m.put(k, s);
		}
		s.add(v);
	}

	public String userProperty(final int userId, final String property) {
		return sessionFactory.getCurrentSession().doReturningWork(c -> property(c, userId, property));
	}

	static String property(java.sql.Connection c, int userId, String property) throws java.sql.SQLException {
		try (PreparedStatement ps = c.prepareStatement(PROP_SQL)) {
			ps.setInt(1, userId);
			ps.setString(2, property);
			try (ResultSet rs = ps.executeQuery()) {
				return rs.next() ? rs.getString(1) : null;
			}
		}
	}

	// ── 1.8.4 SEC-1622: open work of a user being retired (read only; uuids, statuses, dates, usernames, counts) ────

	/** At most this many rows per list (the response says when a list was cut). */
	public static final int OPEN_WORK_LIMIT = 500;

	static final String OW_USER_SQL = "select user_id, person_id from users where uuid = ?";

	static final String OW_PROVIDERS_SQL = "select provider_id, uuid from provider where person_id = ? order by provider_id";

	static final String OW_NAMING_SQL = "select u.username, up.property from user_property up join users u "
	        + "on u.user_id = up.user_id where u.retired = 0 and u.user_id <> ? and up.property in (?, ?) "
	        + "and up.property_value in ";

	/**
	 * BUG-0402: open work of a voided patient is not counted (nobody can act on it), unless a core merge voided the
	 * patient: the merge leaves these rows on the losing patient, so they are still real work. Same rule as
	 * PendingOrderDao.PATIENT_LISTED.
	 */
	static String patientListed(String table) {
		return "and (exists (select 1 from patient pt where pt.patient_id = " + table + ".patient_id and pt.voided = 0) "
		        + "or exists (select 1 from person_merge_log ml where ml.loser_person_id = " + table + ".patient_id)) ";
	}

	static final String OW_PENDING_COSIGNS_SQL = "select uuid, status, date_submitted from agenticmrs_pending_order "
	        + "where voided = 0 " + patientListed("agenticmrs_pending_order") + "and status = 'PENDING' and cosigner_provider_id in ";

	static final String OW_PENDING_SUBMITTED_SQL = "select uuid, status, date_submitted from agenticmrs_pending_order "
	        + "where voided = 0 " + patientListed("agenticmrs_pending_order")
	        + "and status in ('PENDING', 'RETURNED') and submitter_provider_id in ";

	static final String OW_CONSULTS_SQL = "select uuid, status, date_created from agenticmrs_consult where voided = 0 "
	        + patientListed("agenticmrs_consult")
	        + "and status in ('REQUESTED', 'ACCEPTED') and (assignee_provider_id in {ids} or consultant_provider_id in {ids} "
	        + "or requester_provider_id in {ids})";

	static final String OW_ORDERS_SQL = "select count(*) from orders where voided = 0 and date_stopped is null "
	        + "and (auto_expire_date is null or auto_expire_date > ?) and orderer in ";

	/** One open item: uuid, status, date. */
	public static final class Item {

		public final String uuid;

		public final String status;

		public final java.util.Date date;

		public Item(String uuid, String status, java.util.Date date) {
			this.uuid = uuid;
			this.status = status;
			this.date = date;
		}
	}

	/** What a leaver still owns; null fields never (empty lists). */
	public static final class OpenWork {

		public final String userUuid;

		public final java.util.List<String> providerUuids = new java.util.ArrayList<String>();

		public final java.util.List<String> supervisedMidlevels = new java.util.ArrayList<String>();

		public final java.util.List<String> defaultCosignerFor = new java.util.ArrayList<String>();

		public final java.util.List<Item> pendingCosigns = new java.util.ArrayList<Item>();

		public final java.util.List<Item> pendingSubmitted = new java.util.ArrayList<Item>();

		public final java.util.List<Item> openConsults = new java.util.ArrayList<Item>();

		public long activeOrdersAsOrderer;

		public boolean truncated;

		public OpenWork(String userUuid) {
			this.userUuid = userUuid;
		}

		public int count() {
			return supervisedMidlevels.size() + defaultCosignerFor.size() + pendingCosigns.size() + pendingSubmitted.size()
			        + openConsults.size() + (int) Math.min(Integer.MAX_VALUE, activeOrdersAsOrderer);
		}
	}

	static String placeholders(int n) {
		StringBuilder sb = new StringBuilder("(");
		for (int i = 0; i < n; i++) {
			sb.append(i == 0 ? "?" : ", ?");
		}
		return sb.append(')').toString();
	}

	/** Null when no user has this uuid. Plain JDBC, parameters only (no caller text in the SQL). */
	public OpenWork openWork(final String userUuid, final String supervisorProperty, final String lastCosignerProperty,
	        final java.util.Date now) {
		return sessionFactory.getCurrentSession().doReturningWork(c -> {
			Integer userId = null;
			Integer personId = null;
			try (PreparedStatement ps = c.prepareStatement(OW_USER_SQL)) {
				ps.setString(1, userUuid);
				try (ResultSet rs = ps.executeQuery()) {
					if (!rs.next()) {
						return null;
					}
					userId = rs.getInt(1);
					int p = rs.getInt(2);
					personId = rs.wasNull() ? null : p;
				}
			}
			OpenWork w = new OpenWork(userUuid);
			java.util.List<Integer> ids = new java.util.ArrayList<Integer>();
			if (personId != null) {
				try (PreparedStatement ps = c.prepareStatement(OW_PROVIDERS_SQL)) {
					ps.setInt(1, personId);
					try (ResultSet rs = ps.executeQuery()) {
						while (rs.next()) {
							ids.add(rs.getInt(1));
							w.providerUuids.add(rs.getString(2));
						}
					}
				}
			}
			if (ids.isEmpty()) {
				return w;
			}
			try (PreparedStatement ps = c.prepareStatement(OW_NAMING_SQL + placeholders(w.providerUuids.size())
			        + " order by u.username")) {
				int i = 1;
				ps.setInt(i++, userId);
				ps.setString(i++, supervisorProperty);
				ps.setString(i++, lastCosignerProperty);
				for (String u : w.providerUuids) {
					ps.setString(i++, u);
				}
				try (ResultSet rs = ps.executeQuery()) {
					while (rs.next()) {
						java.util.List<String> to = supervisorProperty.equals(rs.getString(2)) ? w.supervisedMidlevels
						        : w.defaultCosignerFor;
						if (to.size() >= OPEN_WORK_LIMIT) {
							w.truncated = true;
						} else if (!to.contains(rs.getString(1))) {
							to.add(rs.getString(1));
						}
					}
				}
			}
			String in = placeholders(ids.size());
			items(c, OW_PENDING_COSIGNS_SQL + in + " order by date_submitted", ids, 1, w.pendingCosigns, w);
			items(c, OW_PENDING_SUBMITTED_SQL + in + " order by date_submitted", ids, 1, w.pendingSubmitted, w);
			items(c, OW_CONSULTS_SQL.replace("{ids}", in) + " order by date_created", ids, 3, w.openConsults, w);
			try (PreparedStatement ps = c.prepareStatement(OW_ORDERS_SQL + in)) {
				ps.setTimestamp(1, new java.sql.Timestamp(now.getTime()));
				int i = 2;
				for (Integer id : ids) {
					ps.setInt(i++, id);
				}
				try (ResultSet rs = ps.executeQuery()) {
					w.activeOrdersAsOrderer = rs.next() ? rs.getLong(1) : 0L;
				}
			}
			return w;
		});
	}

	/** Runs {@code sql} with the provider ids bound {@code times} times in a row; fills {@code out}. */
	static void items(java.sql.Connection c, String sql, java.util.List<Integer> ids, int times,
	        java.util.List<Item> out, OpenWork w) throws java.sql.SQLException {
		try (PreparedStatement ps = c.prepareStatement(sql)) {
			ps.setMaxRows(OPEN_WORK_LIMIT + 1);
			int i = 1;
			for (int t = 0; t < times; t++) {
				for (Integer id : ids) {
					ps.setInt(i++, id);
				}
			}
			try (ResultSet rs = ps.executeQuery()) {
				while (rs.next()) {
					if (out.size() >= OPEN_WORK_LIMIT) {
						w.truncated = true;
						break;
					}
					java.sql.Timestamp t = rs.getTimestamp(3);
					out.add(new Item(rs.getString(1), rs.getString(2), t == null ? null : new java.util.Date(t.getTime())));
				}
			}
		}
	}
}

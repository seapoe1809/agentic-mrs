/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Date;
import java.util.UUID;

import org.junit.jupiter.api.Test;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.api.context.Context;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionDao;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionService;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionService.AuthState;
import org.openmrs.web.test.jupiter.BaseModuleWebContextSensitiveTest;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 1.8.4 on a real core schema (H2): the SEC-1624 role-definition fingerprint reads role_role / role_privilege and
 * changes when a role the user inherits gains a privilege (and not for a user who does not inherit it); the SEC-1622
 * open-work SQL runs against core's users / provider / user_property / orders and the module tables (mapped entities
 * in this context). Synthetic data only.
 */
public class AccountSessionDaoTest extends BaseModuleWebContextSensitiveTest {

	@Autowired
	DbSessionFactory sessionFactory;

	AccountSessionDao dao() {
		AccountSessionDao d = new AccountSessionDao();
		d.setSessionFactory(sessionFactory);
		return d;
	}

	void exec(String... sql) {
		sessionFactory.getCurrentSession().doWork(c -> {
			try (java.sql.Statement st = c.createStatement()) {
				for (String s : sql) {
					st.execute(s);
				}
			}
		});
	}

	/** One statement with bound parameters. */
	void execp(String sql, Object... params) {
		sessionFactory.getCurrentSession().doWork(c -> {
			try (java.sql.PreparedStatement ps = c.prepareStatement(sql)) {
				for (int i = 0; i < params.length; i++) {
					ps.setObject(i + 1, params[i]);
				}
				ps.executeUpdate();
			}
		});
	}

	User otherUser() {
		for (User u : Context.getUserService().getAllUsers()) {
			if (!u.getUserId().equals(Context.getAuthenticatedUser().getUserId()) && !u.getRoles().isEmpty()
			        && !Boolean.TRUE.equals(u.getRetired())) {
				return u;
			}
		}
		return null;
	}

	@Test
	public void roleDefinition_changesWithAnInheritedRolesPrivileges_onlyForItsHolders() {
		User admin = Context.getAuthenticatedUser();
		AuthState a0 = dao().load(admin.getUserId(), AccountSessionService.EPOCH_PROPERTY);
		assertNotNull(a0.roleDefinition);
		assertTrue(a0.roleDefinition.matches("[0-9a-f]{64}"));
		assertEquals(a0.roleDefinition, dao().load(admin.getUserId(), AccountSessionService.EPOCH_PROPERTY).roleDefinition,
		    "stable when nothing changed");
		String held = a0.roles.iterator().next();
		User other = otherUser();
		assertNotNull(other, "the core test data has a second user with a role");
		boolean otherInherits = false;
		AuthState o0 = dao().load(other.getUserId(), AccountSessionService.EPOCH_PROPERTY);
		otherInherits = o0.roles.contains(held);

		execp("insert into role (role, description, uuid) values (?, 'synthetic', ?)", "IT Parent 1624",
		    UUID.randomUUID().toString());
		execp("insert into role_role (parent_role, child_role) values (?, ?)", "IT Parent 1624", held);
		AuthState a1 = dao().load(admin.getUserId(), AccountSessionService.EPOCH_PROPERTY);
		assertNotEquals(a0.roleDefinition, a1.roleDefinition, "inherited roles changed");

		execp("insert into privilege (privilege, description, uuid) values (?, 'synthetic', ?)", "IT Privilege 1624",
		    UUID.randomUUID().toString());
		execp("insert into role_privilege (role, privilege) values (?, ?)", "IT Parent 1624", "IT Privilege 1624");
		AuthState a2 = dao().load(admin.getUserId(), AccountSessionService.EPOCH_PROPERTY);
		assertNotEquals(a1.roleDefinition, a2.roleDefinition, "a privilege added two levels up");
		if (!otherInherits) {
			assertEquals(o0.roleDefinition, dao().load(other.getUserId(), AccountSessionService.EPOCH_PROPERTY).roleDefinition,
			    "a user without the edited role keeps their sessions");
		}
	}

	@Test
	public void openWork_realSql_listsWhatTheLeaverStillOwns() {
		// the module tables exist here (mapped entities); only their NOT NULL columns are filled
		User leaver = Context.getAuthenticatedUser();
		Provider p = new Provider();
		p.setPerson(leaver.getPerson());
		p.setIdentifier("IT-1622");
		Context.getProviderService().saveProvider(p);
		Context.flushSession();
		int pid = p.getProviderId();
		User mid = otherUser();
		String up = "insert into user_property (user_id, property, property_value) values (?, ?, ?)";
		execp(up, mid.getUserId(), "agenticmrs.defaultSupervisor", p.getUuid());
		execp(up, mid.getUserId(), "agenticmrs.lastCosigner", p.getUuid());
		Provider q = new Provider();
		q.setPerson(mid.getPerson());
		q.setIdentifier("IT-1622-other");
		Context.getProviderService().saveProvider(q);
		Context.flushSession();
		int other = q.getProviderId();
		int me = leaver.getUserId();
		int patient = Context.getPatientService().getAllPatients().get(0).getPatientId();
		String po = "insert into agenticmrs_pending_order (uuid, patient_id, submitted_by, submitter_provider_id, "
		        + "cosigner_provider_id, status, basket_json, date_submitted, creator, date_created, voided) "
		        + "values (?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?)";
		java.sql.Timestamp t10 = java.sql.Timestamp.valueOf("2026-12-24 10:00:00");
		execp(po, "po-wait-1622", patient, me, other, pid, "PENDING", t10, me, t10, false);
		execp(po, "po-done-1622", patient, me, other, pid, "COSIGNED", t10, me, t10, false);
		execp(po, "po-mine-1622", patient, me, pid, other, "RETURNED", java.sql.Timestamp.valueOf("2026-12-24 11:00:00"),
		    me, t10, false);
		execp(po, "po-void-1622", patient, me, other, pid, "PENDING", t10, me, t10, true);
		String co = "insert into agenticmrs_consult (uuid, patient_id, requested_by, requester_provider_id, "
		        + "consultant_provider_id, assignee_provider_id, question, urgency, status, date_requested, creator, "
		        + "date_created, voided) values (?, ?, ?, ?, ?, ?, 'synthetic question', 'ROUTINE', ?, ?, ?, ?, false)";
		java.sql.Timestamp t9 = java.sql.Timestamp.valueOf("2026-12-24 09:00:00");
		execp(co, "co-open-1622", patient, me, other, null, pid, "ACCEPTED", t9, me, t9);
		execp(co, "co-closed-1622", patient, me, pid, null, null, "CLOSED", t9, me, t9);

		AccountSessionDao.OpenWork w = dao().openWork(leaver.getUuid(), "agenticmrs.defaultSupervisor",
		    "agenticmrs.lastCosigner", new Date());
		assertNotNull(w);
		assertTrue(w.providerUuids.contains(p.getUuid()));
		assertEquals(1, w.supervisedMidlevels.size());
		assertEquals(mid.getUsername(), w.supervisedMidlevels.get(0));
		assertEquals(1, w.defaultCosignerFor.size());
		assertEquals(1, w.pendingCosigns.size());
		assertEquals("po-wait-1622", w.pendingCosigns.get(0).uuid);
		assertEquals("PENDING", w.pendingCosigns.get(0).status);
		assertNotNull(w.pendingCosigns.get(0).date);
		assertEquals(1, w.pendingSubmitted.size());
		assertEquals("po-mine-1622", w.pendingSubmitted.get(0).uuid);
		assertEquals(1, w.openConsults.size());
		assertEquals("co-open-1622", w.openConsults.get(0).uuid);
		// the core test data has active orders placed by the admin's existing providers: counted, not listed
		assertTrue(w.activeOrdersAsOrderer > 0);
		assertFalse(w.truncated);
		assertEquals(5 + w.activeOrdersAsOrderer, w.count());
		assertNull(dao().openWork("6f1c3a2e-1622-4b30-9a01-0000000000bb", "a", "b", new Date()));
	}
}

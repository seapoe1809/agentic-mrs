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
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;
import org.openmrs.User;
import org.openmrs.api.context.Context;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.api.secret.UserSecretDao;
import org.openmrs.module.agenticmrsepisodes.api.secret.UserSecretService;
import org.openmrs.module.agenticmrsepisodes.api.secret.UserSecretServiceImpl;
import org.openmrs.web.test.jupiter.BaseModuleWebContextSensitiveTest;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 1.8.3 (SEC-1790 / SEC-1798): the module secret store's SQL on a real core session (H2): insert, update, read, remove,
 * one row per user and kind, audit columns set; and the core User of the owner never carries the key. The table is
 * created here with the columns of changeset agenticmrsepisodes-20261224-36 (module Liquibase does not run in this
 * context). Synthetic key text only.
 */
public class UserSecretDaoTest extends BaseModuleWebContextSensitiveTest {

	@Autowired
	DbSessionFactory sessionFactory;

	@Test
	public void putGetUpdateRemove_oneRowPerUserAndKind_neverAUserProperty() {
		sessionFactory.getCurrentSession().doWork(c -> {
			try (java.sql.Statement st = c.createStatement()) {
				st.execute("create table if not exists agenticmrs_user_secret (user_secret_id int auto_increment primary key, user_id int not null, "
				        + "kind varchar(50) not null, secret_value varchar(1024) not null, creator int not null, "
				        + "date_created datetime not null, changed_by int, date_changed datetime, uuid char(38) not null unique, "
				        + "constraint agenticmrs_user_secret_user_kind unique (user_id, kind))");
			}
		});
		UserSecretDao dao = new UserSecretDao();
		dao.setSessionFactory(sessionFactory);
		UserSecretServiceImpl s = new UserSecretServiceImpl();
		s.setDao(dao);
		User admin = Context.getAuthenticatedUser();
		int id = admin.getUserId();
		String k = UserSecretService.KIND_NOSTR_NSEC;
		assertNull(s.getSecret(id, k));
		s.setSecret(id, k, " nsec1syntheticone ");
		assertEquals("nsec1syntheticone", s.getSecret(id, k));
		s.setSecret(id, k, "nsec1synthetictwo");
		assertEquals("nsec1synthetictwo", s.getSecret(id, k));
		Object[] row = sessionFactory.getCurrentSession().doReturningWork(c -> {
			try (java.sql.Statement st = c.createStatement();
			        java.sql.ResultSet rs = st.executeQuery("select count(*), max(creator), max(changed_by), max(date_changed) "
			                + "from agenticmrs_user_secret")) {
				rs.next();
				return new Object[] { rs.getInt(1), rs.getInt(2), rs.getInt(3), rs.getTimestamp(4) };
			}
		});
		assertEquals(1, row[0]);
		assertEquals(id, row[1]);
		assertEquals(id, row[2]);
		assertTrue(row[3] != null);
		assertFalse(admin.getUserProperties().containsKey("agenticmrs.nostr.nsec"));
		s.setSecret(id, k, "");
		assertNull(s.getSecret(id, k));
		assertFalse(s.removeSecret(id, k));
	}
}

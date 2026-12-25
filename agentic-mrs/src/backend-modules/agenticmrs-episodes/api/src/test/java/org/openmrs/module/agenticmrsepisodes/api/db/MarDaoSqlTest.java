/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.db;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Fixed query text, values bound; the save path's read is a LOCKING read (R2 under REPEATABLE READ). */
public class MarDaoSqlTest {

	@Test
	public void records_sql_is_fixed_bound_and_locking_in_the_save_path() {
		String save = MarDao.recordsSql(true), list = MarDao.recordsSql(false);
		assertTrue(save.endsWith(" for update"));
		assertFalse(list.contains("for update"));
		for (String p : new String[] { ":os", ":gc", ":qs" }) {
			assertTrue(p, save.contains(p));
		}
		assertTrue("voided groups and encounters are not records", save.contains("g.voided = 0 and e.voided = 0"));
		assertTrue("voided members are skipped", save.contains("m.voided = 0"));
		assertFalse("no string building with request values", save.contains("'"));
		// SEC-1551: only Medication administration encounters of the order's patient
		assertTrue(save.contains("e.encounter_type = :et"));
		assertTrue(save.contains("e.patient_id = :pid and g.person_id = :pid"));
		assertTrue(save.contains("m.person_id = g.person_id"));
	}

	@Test
	public void sec1552_saved_state_and_sec1553_nonce_sql_are_fixed_and_bound() {
		for (String q : new String[] { MarDao.SAVED_ENCOUNTER_SQL, MarDao.SAVED_OBS_SQL, MarDao.SAVED_PROVIDERS_SQL }) {
			assertTrue(q, q.contains("= :id"));
			assertFalse(q, q.contains("'"));
		}
		assertTrue(MarDao.SAVED_OBS_SQL.contains("voided = 0"));
		assertTrue(MarDao.SAVED_PROVIDERS_SQL.contains("voided = 0"));
		assertTrue(MarDao.NONCE_INSERT_SQL.contains("values (:n, :u, :iat, :now)"));
		assertTrue(MarDao.NONCE_PURGE_SQL.contains("date_used < :before"));
		assertTrue(MarDao.NONCE_COUNT_SQL.contains("nonce = :n"));
	}

	@Test
	public void hql_texts() {
		assertTrue(MarDao.ACTIVE_DRUG_ORDERS_HQL.contains("o.voided = false"));
		assertTrue(MarDao.ACTIVE_DRUG_ORDERS_HQL.contains("o.action <> :dc"));
		assertTrue(MarDao.ACTIVE_DRUG_ORDERS_HQL.contains("o.dateStopped is null or o.dateStopped > :now"));
		// BUG-0352: recently stopped / revised drug orders (never voided ones, never the DISCONTINUE action rows)
		assertTrue(MarDao.RECENT_DRUG_ORDERS_HQL.contains("o.voided = false"));
		assertTrue(MarDao.RECENT_DRUG_ORDERS_HQL.contains("o.action <> :dc"));
		assertTrue(MarDao.RECENT_DRUG_ORDERS_HQL.contains("o.dateStopped is null or o.dateStopped > :since"));
		assertTrue(MarDao.RECENT_DRUG_ORDERS_HQL.contains("o.autoExpireDate is null or o.autoExpireDate > :since"));
		assertTrue(MarDao.DRUG_ORDER_BY_ID_HQL.contains("o.orderId = :id"));
		assertTrue(MarDao.ADT_HQL.contains("v.stopDatetime is null"));
		assertTrue(MarDao.LATEST_OBS_HQL.contains("order by o.obsDatetime desc"));
		assertTrue(MarDao.ENCOUNTER_UUID_SQL.contains("uuid = :u"));
	}
}

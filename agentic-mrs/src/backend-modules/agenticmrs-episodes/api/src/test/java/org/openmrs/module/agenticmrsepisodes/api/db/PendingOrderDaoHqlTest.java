/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.db;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;
import org.openmrs.module.agenticmrsepisodes.api.db.PendingOrderDao.Party;

/** TASK-0070: fixed HQL fragments (bound values only) for the inbox lists and the cosigner search. */
public class PendingOrderDaoHqlTest {

	/** BUG-0402: not a voided patient, unless the patient was voided by a merge (core leaves our rows on the loser). */
	static final String LISTED = " and (pt.voided = false or exists (select ml.personMergeLogId from PersonMergeLog ml"
	        + " where ml.loser.personId = pt.patientId))";

	@Test
	public void everyListAndCount_leavesOutVoidedPatients_butNotMergedOnes() {
		for (Party party : Party.values()) {
			for (boolean count : new boolean[] { true, false }) {
				for (boolean statuses : new boolean[] { true, false }) {
					String hql = PendingOrderDao.listHql(count, party, statuses);
					assertTrue(hql, hql.contains(" where p.voided = false" + LISTED + " and "));
				}
			}
		}
	}

	/** Whole expected query; #LISTED stands for the fixed patient filter above. */
	private static String expected(String hql) {
		return hql.replace("#LISTED", LISTED);
	}

	@Test
	public void lists() {
		assertEquals(expected("select p from PendingOrder p join fetch p.patient pt where p.voided = false#LISTED and p.cosigner in (:who) and p.status in (:st) order by p.dateSubmitted asc, p.id asc"),
		    PendingOrderDao.listHql(false, Party.COSIGNER, true));
		assertEquals(expected("select p from PendingOrder p join fetch p.patient pt where p.voided = false#LISTED and p.submittedBy = :who and not (p.status = 'RETURNED' and exists (select q.id from PendingOrder q where q.voided = false and q.previousPendingOrder = p)) order by p.dateSubmitted desc, p.id desc"),
		    PendingOrderDao.listHql(false, Party.SUBMITTER, false));
		assertEquals(expected("select count(p) from PendingOrder p join p.patient pt where p.voided = false#LISTED and p.patient = :who and p.status in (:st)"),
		    PendingOrderDao.listHql(true, Party.PATIENT, true));
	}

	@Test
	public void cosignerSearch() {
		String family = PendingOrderDao.candidateHql(true, true, true);
		assertTrue(family.contains(" and lower(n.familyName) like :q"));
		assertTrue(family.contains("exists (select ra.role from User ua join ua.roles ra where ua = u and ra.role in (:ra))"));
		assertTrue(family.contains("exists (select rb.role from User ub join ub.roles rb where ub = u and rb.role in (:rb))"));
		assertTrue(family.contains("p.retired = false and n.voided = false and u.person = per and u.retired = false"));
		assertTrue(family.endsWith(" order by n.familyName, n.givenName, p.providerId"));
		String given = PendingOrderDao.candidateHql(false, false, true);
		assertTrue(given.contains(" and lower(n.givenName) like :q"));
		assertFalse(given.contains(":ra"));
	}
}

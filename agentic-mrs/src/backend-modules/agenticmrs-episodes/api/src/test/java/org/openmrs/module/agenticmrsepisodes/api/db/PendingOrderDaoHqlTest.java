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

	@Test
	public void lists() {
		assertEquals("select p from PendingOrder p where p.voided = false and p.cosigner in (:who) and p.status in (:st)"
		        + " order by p.dateSubmitted asc, p.id asc",
		    PendingOrderDao.listHql(false, Party.COSIGNER, true));
		assertEquals("select p from PendingOrder p where p.voided = false and p.submittedBy = :who"
		        + " order by p.dateSubmitted desc, p.id desc",
		    PendingOrderDao.listHql(false, Party.SUBMITTER, false));
		assertEquals("select count(p) from PendingOrder p where p.voided = false and p.patient = :who and p.status in (:st)",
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

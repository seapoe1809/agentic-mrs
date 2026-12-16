/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.db;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

/** TASK-0041 item 5: fixed HQL fragments (no user input concatenated). */
public class MedReviewDaoHqlTest {

	@Test
	public void listAndCount() {
		assertEquals("from MedReview r where r.patient = :p and r.voided = false order by r.dateReviewed desc, r.id desc",
		    MedReviewDao.reviewHql(false, false, false));
		assertEquals("from MedReview r where r.patient = :p and r.visit = :v order by r.dateReviewed desc, r.id desc",
		    MedReviewDao.reviewHql(false, true, true));
		assertEquals("select count(r) from MedReview r where r.patient = :p and r.visit = :v and r.voided = false",
		    MedReviewDao.reviewHql(true, true, false));
	}
}

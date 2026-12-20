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

/** TASK-0073 / BUG-0330: fixed HQL, bound values; voided events are never read; newest step first. */
public class OrderCompletionDaoHqlTest {

	@Test
	public void hql_texts() {
		assertTrue(OrderCompletionDao.LATEST_HQL.contains("e.order = :o and e.voided = false"));
		assertTrue(OrderCompletionDao.LATEST_HQL.endsWith("order by e.dateOccurred desc, e.id desc"));
		assertTrue(OrderCompletionDao.UNDO_OF_HQL.contains("e.reverses = :c and e.voided = false"));
		assertTrue(OrderCompletionDao.BY_UUID_HQL.contains("e.uuid = :u"));
		for (String q : new String[] { OrderCompletionDao.LATEST_HQL, OrderCompletionDao.UNDO_OF_HQL,
		        OrderCompletionDao.BY_UUID_HQL }) {
			assertFalse(q, q.contains("'"));
		}
	}
}

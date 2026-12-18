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
import org.openmrs.Order;

/** TASK-0065: the pending-order HQL per scope (fixed fragments, bound values only). */
public class OrderAckDaoHqlTest {

	private static final String ACTIVE = "o.voided = false and o.patient.voided = false and o.action <> :dc and o.dateStopped is null"
	        + " and o.dateActivated <= :now and (o.autoExpireDate is null or o.autoExpireDate > :now)";

	private static final String NOT_ACKED = "not exists (select a.id from OrderAck a where a.order = o and a.scope = :scope and a.voided = false)";

	@Test
	public void pharmacistOrLab_byJavaClass_noLocation() {
		String hql = OrderAckDao.pendingHql(false, true, false, false, false);
		assertTrue(hql.startsWith("select o from Order o join o.orderType ot left join o.encounter e "));
		assertTrue(hql.contains(ACTIVE));
		assertTrue(hql.contains(" and ot.javaClassName in (:classes)"));
		assertTrue(hql.contains(NOT_ACKED));
		assertTrue(hql.contains("o.fulfillerStatus is null or o.fulfillerStatus not in (:done)"));
		assertTrue(hql.endsWith(" order by o.dateActivated asc, o.orderId asc"));
		assertFalse(hql.contains(":locs"));
		assertFalse(hql.contains(":types"));
	}

	@Test
	public void clerk_classOrExtraTypes_withEncounterLocation() {
		String hql = OrderAckDao.pendingHql(false, true, true, true, false);
		assertTrue(hql.contains(" and (ot.javaClassName in (:classes) or ot.uuid in (:types))"));
		assertTrue(hql.contains(" and e.location in (:locs)"));
		assertFalse(hql.contains("from Visit"));
	}

	@Test
	public void nurse_anyType_activeVisitAtLocation() {
		String hql = OrderAckDao.pendingHql(false, false, false, true, true);
		assertFalse(hql.contains("javaClassName"));
		assertTrue(hql.contains(" and exists (select v.id from Visit v where v.patient = o.patient and v.voided = false"
		        + " and v.stopDatetime is null and v.location in (:locs))"));
		assertFalse(hql.contains("e.location in"));
		assertTrue(hql.contains(NOT_ACKED));
	}

	@Test
	public void count_hasNoOrderBy() {
		String hql = OrderAckDao.pendingHql(true, true, false, false, false);
		assertTrue(hql.startsWith("select count(o) from Order o"));
		assertFalse(hql.contains("order by"));
	}

	@Test
	public void doneStatuses_areCompletedAndDeclined() {
		assertTrue(OrderAckDao.DONE.contains(Order.FulfillerStatus.COMPLETED));
		assertTrue(OrderAckDao.DONE.contains(Order.FulfillerStatus.DECLINED));
		assertFalse(OrderAckDao.DONE.contains(Order.FulfillerStatus.RECEIVED));
	}
}

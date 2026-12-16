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

/** TASK-0039 item 5: fixed HQL fragments (no user input concatenated). */
public class CriticalResultAckDaoHqlTest {

	@Test
	public void ackQueries() {
		assertEquals("from CriticalResultAck a where a.voided = false and a.obs = :o order by a.dateAcknowledged desc",
		    CriticalResultAckDao.ackHql("a.obs = :o", false));
		assertEquals("from CriticalResultAck a where a.obs.person = :p order by a.dateAcknowledged desc",
		    CriticalResultAckDao.ackHql("a.obs.person = :p", true));
	}

	@Test
	public void criticalObsQuery_windowOptional() {
		assertEquals("from Obs o where o.person = :p and o.voided = false and o.interpretation in (:crit) "
		        + "and o.obsDatetime >= :since order by o.obsDatetime desc, o.obsId desc",
		    CriticalResultAckDao.criticalObsHql(true));
		assertEquals("from Obs o where o.person = :p and o.voided = false and o.interpretation in (:crit) "
		        + "order by o.obsDatetime desc, o.obsId desc",
		    CriticalResultAckDao.criticalObsHql(false));
	}

	@Test
	public void criticalObsAcrossQuery_filtersAndCount() {
		// fixed fragments only: compare piece by piece (no string building in the test)
		String list = CriticalResultAckDao.criticalObsAcrossHql(false, true, true, "unacknowledged");
		assertTrue(list.startsWith("select o from Obs o left join o.encounter e where o.voided = false"));
		assertTrue(list.contains("o.person.personVoided = false and o.interpretation in (:crit)"));
		assertTrue(list.contains(" and o.obsDatetime >= :since"));
		assertTrue(list.contains(" and (o.location in (:locs) or e.location in (:locs))"));
		assertTrue(list.contains(" and not exists (select a.id from CriticalResultAck a where a.obs = o and a.voided = false)"));
		assertTrue(list.endsWith(" order by o.obsDatetime desc, o.obsId desc"));
		String count = CriticalResultAckDao.criticalObsAcrossHql(true, false, false, "acknowledged");
		assertTrue(count.startsWith("select count(o) from Obs o"));
		assertTrue(count.endsWith(" and exists (select a.id from CriticalResultAck a where a.obs = o and a.voided = false)"));
		assertFalse(count.contains(":since") || count.contains(":locs") || count.contains("order by"));
		String all = CriticalResultAckDao.criticalObsAcrossHql(false, false, false, "all");
		assertFalse(all.contains("CriticalResultAck"));
		assertFalse(all.contains(":labClasses") || all.contains("o.order"));
	}

	@Test
	public void labOnly_joinsOrderAndFiltersOnConceptClassOrTestOrder() {
		String list = CriticalResultAckDao.criticalObsAcrossHql(false, true, true, "unacknowledged", true);
		assertTrue(list.startsWith("select o from Obs o left join o.encounter e left join o.order lo "
		        + "left join lo.orderType lot where o.voided = false"));
		assertTrue(list.contains(" and (o.concept.conceptClass.uuid in (:labClasses) or lot.uuid = :labOrderType)"));
		assertTrue(list.endsWith(" order by o.obsDatetime desc, o.obsId desc"));
		String count = CriticalResultAckDao.criticalObsAcrossHql(true, false, false, "all", true);
		assertTrue(count.startsWith("select count(o) from Obs o left join o.encounter e left join o.order lo"));
		assertTrue(count.contains(":labClasses"));
		assertEquals("select o from Obs o left join o.order lo left join lo.orderType lot where o.person = :p "
		        + "and o.voided = false and o.interpretation in (:crit) and o.obsDatetime >= :since "
		        + "and (o.concept.conceptClass.uuid in (:labClasses) or lot.uuid = :labOrderType) "
		        + "order by o.obsDatetime desc, o.obsId desc", CriticalResultAckDao.criticalObsHql(true, true));
		assertEquals(CriticalResultAckDao.criticalObsHql(false), CriticalResultAckDao.criticalObsHql(false, false));
		// Test + LabSet concept classes (core uuids) and the core Test Order type; vitals/BMI are class Finding
		assertEquals(java.util.Arrays.asList("8d4907b2-c2cc-11de-8d13-0010c6dffd0f",
		    "8d492026-c2cc-11de-8d13-0010c6dffd0f"), CriticalResultAckDao.LAB_CONCEPT_CLASS_UUIDS);
		assertFalse(CriticalResultAckDao.LAB_CONCEPT_CLASS_UUIDS.contains("8d491a9a-c2cc-11de-8d13-0010c6dffd0f"));
		assertEquals("52a447d3-a64a-11e3-9aeb-50e549534c5e", CriticalResultAckDao.TEST_ORDER_TYPE_UUID);
	}
}

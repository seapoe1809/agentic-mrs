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

/** Item 16 (TASK-0038): default queries unchanged; includeVoided drops only the voided filter. */
public class EpisodeEncounterDaoHqlTest {

	@Test
	public void defaultPatientQuery_isUnchanged() {
		assertEquals("from EpisodeEncounter l where l.voided = false and l.episode.patient = :p "
		        + "order by l.encounter.encounterDatetime desc",
		    EpisodeEncounterDao.hql("l.episode.patient = :p", false, true));
	}

	@Test
	public void defaultEncounterQuery_isUnchanged() {
		assertEquals("from EpisodeEncounter l where l.voided = false and l.encounter = :enc",
		    EpisodeEncounterDao.hql("l.encounter = :enc", false, false));
	}

	@Test
	public void includeVoided_dropsVoidedFilter_andOrdersHistory() {
		String q = EpisodeEncounterDao.hql("l.episode.patient = :p", true, true);
		assertFalse(q.contains("voided"));
		assertTrue(q.endsWith("order by l.encounter.encounterDatetime desc, l.dateCreated desc"));
	}

	@Test
	public void includeVoided_encounterQuery_ordersByDateCreated() {
		assertEquals("from EpisodeEncounter l where l.encounter = :enc order by l.dateCreated desc",
		    EpisodeEncounterDao.hql("l.encounter = :enc", true, false));
	}
}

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

import java.sql.SQLIntegrityConstraintViolationException;

import org.hibernate.exception.ConstraintViolationException;
import org.junit.Test;
import org.openmrs.module.agenticmrsepisodes.api.db.ConsultDao.Party;

/** TASK-0072: fixed HQL fragments (bound values only) for the consult lists and the service membership. */
public class ConsultDaoHqlTest {

	@Test
	public void assigneeInbox_directAndServiceQueue() {
		assertEquals("select c from Consult c join c.patient pt left join c.serviceConcept sc where c.voided = false and pt.voided = false and c.requestedBy <> :me"
		        + " and (c.assignee in (:mine) or (c.assignee is null and sc.uuid in (:svc))) and c.status in (:st)"
		        + " order by c.dateRequested asc, c.id asc",
		    ConsultDao.listHql(false, Party.ASSIGNEE, true, true, true));
		assertEquals("select count(c) from Consult c join c.patient pt left join c.serviceConcept sc where c.voided = false and pt.voided = false"
		        + " and c.requestedBy <> :me and (c.assignee in (:mine))",
		    ConsultDao.listHql(true, Party.ASSIGNEE, false, true, false));
		assertTrue(ConsultDao.listHql(false, Party.ASSIGNEE, false, false, true)
		        .contains(" and ((c.assignee is null and sc.uuid in (:svc)))"));
	}

	@Test
	public void requesterAndPatient_newestFirst() {
		assertEquals("select c from Consult c join c.patient pt left join c.serviceConcept sc where c.voided = false and pt.voided = false and c.requestedBy = :me"
		        + " order by c.dateRequested desc, c.id desc",
		    ConsultDao.listHql(false, Party.REQUESTER, false, false, false));
		assertEquals("select count(c) from Consult c join c.patient pt left join c.serviceConcept sc where c.voided = false and pt.voided = false"
		        + " and c.patient = :who and c.status in (:st)",
		    ConsultDao.listHql(true, Party.PATIENT, true, false, false));
	}

	@Test
	public void membership() {
		assertEquals("select distinct a.valueReference from ProviderAttribute a join a.attributeType t"
		        + " where a.provider in (:p) and a.voided = false and t.uuid = :t and t.retired = false",
		    ConsultDao.MEMBERSHIP_HQL);
	}

	@Test
	public void duplicateResponse_detectsTheUniqueKeyOnly() {
		// MariaDB message through Hibernate (constraint name not extracted), and the extracted name
		assertTrue(ConsultDao.isDuplicateResponse(new RuntimeException("tx", new ConstraintViolationException(
		        "could not execute statement", new SQLIntegrityConstraintViolationException(
		                "Duplicate entry '901' for key 'agenticmrs_consult_response_encounter_uq'", "23000", 1062),
		        null))));
		assertTrue(ConsultDao.isDuplicateResponse(new ConstraintViolationException("x",
		        new SQLIntegrityConstraintViolationException("dup"), "AGENTICMRS_CONSULT_RESPONSE_ENCOUNTER_UQ")));
		assertFalse(ConsultDao.isDuplicateResponse(new ConstraintViolationException("x",
		        new SQLIntegrityConstraintViolationException("Duplicate entry 'u' for key 'agenticmrs_consult_uuid'"),
		        "agenticmrs_consult_uuid")));
		assertFalse(ConsultDao.isDuplicateResponse(new IllegalStateException("other")));
		assertFalse(ConsultDao.isDuplicateResponse(null));
	}
}

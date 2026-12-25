/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.it;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.Date;

import org.junit.jupiter.api.Test;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialExpiryTask;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.LegacyExpiryTaskGuard;
import org.openmrs.scheduler.TaskDefinition;
import org.openmrs.web.test.jupiter.BaseModuleWebContextSensitiveTest;

/**
 * 1.9.3 on real core (the platform's SchedulerService and scheduler_task_config): the retired 1.8.0 row, switched back
 * on as core 2.9 leaves it after a restart (start_on_startup = 1, started = 1), is unscheduled by the module guard
 * (both 0, row kept), twice in a row without error; a missing row is reported, not created.
 */
public class LegacyExpiryRowTest extends BaseModuleWebContextSensitiveTest {

	String row() throws Exception {
		Context.flushSession();
		try (PreparedStatement s = getConnection().prepareStatement(
		    "select start_on_startup, started, schedulable_class from scheduler_task_config where uuid = ?")) {
			s.setString(1, LegacyExpiryTaskGuard.TASK_UUID);
			try (ResultSet r = s.executeQuery()) {
				StringBuilder b = new StringBuilder();
				while (r.next()) {
					b.append(r.getBoolean(1)).append('|').append(r.getBoolean(2)).append('|').append(r.getString(3))
					        .append(';');
				}
				return b.toString();
			}
		}
	}

	@Test
	public void switchedBackOnRow_isUnscheduled_rowKept_idempotent() throws Exception {
		assertEquals(LegacyExpiryTaskGuard.ABSENT, LegacyExpiryTaskGuard.disable(Context.getSchedulerService()));
		assertEquals("", row(), "absent: nothing created");
		TaskDefinition td = new TaskDefinition();
		td.setUuid(LegacyExpiryTaskGuard.TASK_UUID);
		td.setName("AgenticMRS credential expiry");
		td.setTaskClass(CredentialExpiryTask.class.getName());
		td.setRepeatInterval(86400L);
		td.setStartTime(new Date(System.currentTimeMillis() + 3_600_000L));
		td.setStartOnStartup(true);
		td.setStarted(true);
		Context.getSchedulerService().saveTaskDefinition(td);
		assertEquals("true|true|" + CredentialExpiryTask.class.getName() + ";", row());
		Context.clearSession();
		assertEquals(LegacyExpiryTaskGuard.UNSCHEDULED, LegacyExpiryTaskGuard.disable(Context.getSchedulerService()));
		assertEquals("false|false|" + CredentialExpiryTask.class.getName() + ";", row());
		assertEquals(LegacyExpiryTaskGuard.UNSCHEDULED, LegacyExpiryTaskGuard.disable(Context.getSchedulerService()));
		assertEquals("false|false|" + CredentialExpiryTask.class.getName() + ";", row());
	}
}

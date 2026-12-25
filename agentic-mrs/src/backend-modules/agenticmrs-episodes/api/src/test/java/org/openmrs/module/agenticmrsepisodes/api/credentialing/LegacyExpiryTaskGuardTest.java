/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import org.junit.Test;
import org.openmrs.module.DaemonToken;
import org.openmrs.scheduler.SchedulerService;
import org.openmrs.scheduler.TaskDefinition;

/**
 * 1.9.3: the retired 1.8.0 scheduler row is unscheduled at module start and again after the core scheduler's startup
 * pass (core 2.9 re-schedules every row); the legacy task class is a no-op (CredentialExpiryRunnerTest).
 */
public class LegacyExpiryTaskGuardTest {

	final List<String> calls = Collections.synchronizedList(new ArrayList<String>());

	TaskDefinition row;

	SchedulerService scheduler() {
		return (SchedulerService) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { SchedulerService.class }, (p, m, a) -> {
			    switch (m.getName()) {
				    case "getTaskByUuid":
					    calls.add("get " + a[0]);
					    return row;
				    case "shutdownTask":
					    TaskDefinition td = (TaskDefinition) a[0];
					    assertSame(row, td);
					    calls.add("shutdown startOnStartup=" + td.getStartOnStartup());
					    td.setStarted(false); // what core does (and it saves the row)
					    return null;
				    default:
					    throw new UnsupportedOperationException(m.getName());
			    }
		    });
	}

	TaskDefinition legacyRow() {
		TaskDefinition td = new TaskDefinition();
		td.setUuid(LegacyExpiryTaskGuard.TASK_UUID);
		td.setTaskClass(CredentialExpiryTask.class.getName());
		td.setStartOnStartup(true); // as core 2.9 leaves it after a restart
		td.setStarted(true);
		return td;
	}

	@Test
	public void disable_turnsStartOnStartupOff_thenCoreShutdown_idempotent() throws Exception {
		row = legacyRow();
		assertEquals(LegacyExpiryTaskGuard.UNSCHEDULED, LegacyExpiryTaskGuard.disable(scheduler()));
		assertFalse(row.getStartOnStartup());
		assertFalse(row.getStarted());
		assertEquals(LegacyExpiryTaskGuard.UNSCHEDULED, LegacyExpiryTaskGuard.disable(scheduler()));
		assertEquals("[get " + LegacyExpiryTaskGuard.TASK_UUID + ", shutdown startOnStartup=false, get "
		        + LegacyExpiryTaskGuard.TASK_UUID + ", shutdown startOnStartup=false]", calls.toString());
	}

	@Test
	public void disable_rowAbsent_nothingDone() throws Exception {
		row = null;
		assertEquals(LegacyExpiryTaskGuard.ABSENT, LegacyExpiryTaskGuard.disable(scheduler()));
		assertEquals(1, calls.size());
	}

	@Test
	public void start_runsAsDaemon_now_andAfterTheSchedulerStartup_stopEnds() throws Exception {
		row = legacyRow();
		final CountDownLatch first = new CountDownLatch(1);
		final List<DaemonToken> tokens = Collections.synchronizedList(new ArrayList<DaemonToken>());
		LegacyExpiryTaskGuard g = new LegacyExpiryTaskGuard() {

			@Override
			protected <T> T inDaemon(Callable<T> c, DaemonToken token) throws Exception {
				tokens.add(token);
				try {
					return c.call();
				}
				finally {
					first.countDown();
				}
			}

			@Override
			protected SchedulerService scheduler() {
				return LegacyExpiryTaskGuardTest.this.scheduler();
			}
		};
		assertArrayEquals(new long[] { 0, 120, 600 }, LegacyExpiryTaskGuard.DELAYS_SECONDS);
		g.start(null);
		assertFalse("no daemon token: nothing scheduled", g.isScheduled());
		DaemonToken t = new DaemonToken("episodes");
		g.start(t);
		g.start(t); // idempotent
		assertTrue(g.isScheduled());
		assertTrue(first.await(10, TimeUnit.SECONDS));
		g.stop();
		assertFalse(g.isScheduled());
		assertEquals(1, tokens.size());
		assertSame(t, tokens.get(0));
		assertFalse(row.getStarted());
	}

	@Test
	public void runOnce_failure_isLogged_nextPassTriesAgain() {
		LegacyExpiryTaskGuard g = new LegacyExpiryTaskGuard() {

			@Override
			protected <T> T inDaemon(Callable<T> c, DaemonToken token) {
				throw new IllegalStateException("no context yet");
			}
		};
		assertEquals("failed", g.runOnce(new DaemonToken("t")));
	}
}

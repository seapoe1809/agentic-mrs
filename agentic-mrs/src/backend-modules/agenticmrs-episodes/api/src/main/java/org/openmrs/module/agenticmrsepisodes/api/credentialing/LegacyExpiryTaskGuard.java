/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import java.util.concurrent.Callable;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

import org.openmrs.api.context.Context;
import org.openmrs.api.context.Daemon;
import org.openmrs.module.DaemonToken;
import org.openmrs.scheduler.SchedulerService;
import org.openmrs.scheduler.TaskDefinition;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * 1.9.3: keeps the retired 1.8.0 scheduler row "AgenticMRS credential expiry"
 * ({@value #TASK_UUID}) unscheduled, so the expiry routine runs only from {@link CredentialExpiryRunner}.
 * <p>
 * Why it comes back: core 2.9.0-SNAPSHOT {@code JobRunrSchedulerService.onStartup()} (javap of the live
 * openmrs-api-2.9.0-SNAPSHOT.jar, sha256 6e888e26...) walks every scheduler_task_config row: start_on_startup = 1 enqueues
 * a run now, and, independent of start_on_startup, a row with no JobRunr recurring / one-off job is passed to
 * {@code scheduleTask}, which creates the recurring job and sets started = 1 (saved as daemon). The 1.8.3 changeset
 * (start_on_startup = 0, started = 0) cannot stop that, and the scheduler starts after the modules, so an unschedule in
 * {@code started()} alone would be undone. This guard therefore runs at module start and again
 * {@link #DELAYS_SECONDS} later (after the scheduler's startup pass), as daemon, and calls core
 * {@code shutdownTask} (deletes the JobRunr jobs of the row, started = 0) after setting start_on_startup = 0. Row
 * kept (no delete). The task class itself is a no-op since 1.9.3, so even a run in between does nothing.
 */
public class LegacyExpiryTaskGuard {

	private static final Logger log = LoggerFactory.getLogger(LegacyExpiryTaskGuard.class);

	public static final String TASK_UUID = "5c0a1f57-0077-4a10-9a03-000000000001";

	/** Seconds after module start: now, after the core scheduler's startup pass, and once more as a backstop. */
	static final long[] DELAYS_SECONDS = { 0, 120, 600 };

	static final String THREAD = "agenticmrs-legacy-expiry-guard";

	public static final String ABSENT = "absent", UNSCHEDULED = "unscheduled";

	private ScheduledExecutorService executor;

	/**
	 * Unschedules the legacy row: start_on_startup = 0, then core shutdownTask (removes its jobs, started = 0, saves).
	 * Idempotent; returns {@link #ABSENT} or {@link #UNSCHEDULED}. Needs Manage Scheduler (the daemon has it).
	 */
	public static String disable(SchedulerService scheduler) throws Exception {
		TaskDefinition td = scheduler.getTaskByUuid(TASK_UUID);
		if (td == null) {
			return ABSENT;
		}
		td.setStartOnStartup(false);
		scheduler.shutdownTask(td);
		return UNSCHEDULED;
	}

	public synchronized void start(DaemonToken token) {
		if (token == null || executor != null) {
			return;
		}
		executor = newExecutor();
		for (long d : DELAYS_SECONDS) {
			executor.schedule(new Runnable() {

				@Override
				public void run() {
					runOnce(token);
				}
			}, d, TimeUnit.SECONDS);
		}
	}

	public synchronized void stop() {
		if (executor != null) {
			executor.shutdownNow();
			executor = null;
		}
	}

	public synchronized boolean isScheduled() {
		return executor != null;
	}

	/** One pass as daemon; failures are logged (class name only) and the next pass tries again. */
	String runOnce(final DaemonToken token) {
		try {
			String outcome = inDaemon(new Callable<String>() {

				@Override
				public String call() throws Exception {
					return disable(scheduler());
				}
			}, token);
			log.info("legacy credential expiry scheduler row: {}", outcome);
			return outcome;
		}
		catch (Exception e) {
			log.warn("legacy credential expiry scheduler row not unscheduled this pass: {}", e.getClass().getSimpleName());
			return "failed";
		}
	}

	// ── seams (overridden in tests) ───────────────────────────────────────────────────────────────────────────

	protected <T> T inDaemon(Callable<T> c, DaemonToken token) throws Exception {
		return Daemon.runInDaemonThread(c, token).get(2, TimeUnit.MINUTES);
	}

	protected SchedulerService scheduler() {
		return Context.getSchedulerService();
	}

	protected ScheduledExecutorService newExecutor() {
		return Executors.newSingleThreadScheduledExecutor(r -> {
			Thread t = new Thread(r, THREAD);
			t.setDaemon(true);
			return t;
		});
	}
}

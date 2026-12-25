/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import java.util.concurrent.atomic.AtomicBoolean;

import org.openmrs.scheduler.tasks.AbstractTask;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Retired in 1.8.3; a no-op since 1.9.3. The daily job is {@link CredentialExpiryRunner}, scheduled by the module. The
 * class stays because the 1.8.0 scheduler_task_config row still names it, and core 2.9.0-SNAPSHOT
 * (JobRunrSchedulerService.onStartup) re-schedules EVERY scheduler_task_config row that has no JobRunr job at each
 * backend start, whatever start_on_startup says (start_on_startup only adds an immediate run), and sets started = 1 as
 * daemon. 1.8.3 handed such a run over to the runner (guarded once a day); 1.9.3 does nothing at all, so the expiry
 * routine can only ever run from the module's own runner. {@link LegacyExpiryTaskGuard} unschedules the row after start.
 * Logs once per JVM.
 */
public class CredentialExpiryTask extends AbstractTask {

	private static final Logger log = LoggerFactory.getLogger(CredentialExpiryTask.class);

	static final AtomicBoolean LOGGED = new AtomicBoolean();

	/** Runs nothing (1.9.3): the module's daily runner is the only path to the expiry routine. */
	@Override
	public void execute() {
		if (!LOGGED.getAndSet(true)) {
			log.warn("retired legacy task 'AgenticMRS credential expiry' was started by the core scheduler; it does"
			        + " nothing (the module's daily runner owns the job) and the module unschedules it");
		}
	}
}

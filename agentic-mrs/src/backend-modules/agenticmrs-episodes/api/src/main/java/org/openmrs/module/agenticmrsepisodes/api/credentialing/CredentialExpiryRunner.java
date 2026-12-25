/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;

import org.openmrs.api.context.Context;
import org.openmrs.api.context.Daemon;
import org.openmrs.module.DaemonToken;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.ExpiryRun;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 1.8.3: the daily credential expiry job, scheduled by the module itself (TASK-0077 "1.8.3"). Core 2.9.0-SNAPSHOT
 * replaced the legacy scheduler with JobRunr, and its JobRunr worker calls
 * {@code JobRunrSchedulerService.scheduleRecurrently} without a Hibernate session ("Could not obtain
 * transaction-synchronized Session for current thread", the same failure as the stock core tasks), so the
 * scheduler_task_config row of 1.8.0 never ran. This bean does not depend on either core scheduler:
 * <ul>
 * <li>one module-owned daemon thread ({@value #THREAD}) wakes every {@value #TICK_MINUTES} minutes;</li>
 * <li>each run goes through {@link Daemon#runInDaemonThread(Callable, DaemonToken)} (core opens a session with
 * {@code Context.openSession} and runs as the daemon user), then through a {@link TransactionTemplate} on core's
 * transaction manager (the Hibernate session is bound for the whole run), then
 * {@link CredentialingService#runExpiryJob};</li>
 * <li>the service decides: due when the server-local time is at or past the run time (alerts.json
 * {@code expiry_run_time}, default {@value CredentialingService#DEFAULT_EXPIRY_RUN_TIME}) and the global property
 * {@value CredentialingService#GP_EXPIRY_LAST_RUN} holds no run of today, so restarts never run it twice on one day and
 * a server that was down at the run time catches up at its first tick;</li>
 * <li>one JVM lock: a scheduled run and an admin run-now never overlap (the second gets {@code busy}).</li>
 * </ul>
 * Logs counts only, never names or numbers.
 */
// SEC[P3|AUDIT|SEC-1791]: the once-per-day guard is a JVM lock + a global property (no database lock): two backend nodes could both run on one day (harmless: the update is idempotent, history gets duplicate expiry rows only for records both saw), and a holder of Manage Global Properties can edit the last-run record to skip or force a day. Single-node dev only; add a DB lock / cluster-safe scheduler before a multi-node deployment (owner: setup)
public class CredentialExpiryRunner {

	private static final Logger log = LoggerFactory.getLogger(CredentialExpiryRunner.class);

	public static final String BEAN = "agenticmrsepisodes.CredentialExpiryRunner";

	static final String THREAD = "agenticmrs-credential-expiry";

	static final long TICK_MINUTES = 5;

	static final long FIRST_TICK_SECONDS = 120;

	static final long RUN_TIMEOUT_MINUTES = 30;

	private final ReentrantLock lock = new ReentrantLock();

	private PlatformTransactionManager transactionManager;

	private volatile DaemonToken daemonToken;

	private ScheduledExecutorService executor;

	/** Day for which the job already ran (or was found done): later ticks that day skip the database. */
	private volatile LocalDate doneFor;

	public void setTransactionManager(PlatformTransactionManager transactionManager) {
		this.transactionManager = transactionManager;
	}

	// ── lifecycle (EpisodesActivator) ───────────────────────────────────────────────────────────────────────────

	/** Starts the daily schedule (idempotent). Without a daemon token nothing is scheduled. */
	public synchronized void start(DaemonToken token) {
		if (token == null) {
			log.error("credential expiry job not scheduled: no daemon token");
			return;
		}
		daemonToken = token;
		if (executor != null) {
			return;
		}
		executor = newExecutor();
		executor.scheduleWithFixedDelay(new Runnable() {

			@Override
			public void run() {
				tick();
			}
		}, FIRST_TICK_SECONDS, TICK_MINUTES * 60, TimeUnit.SECONDS);
		log.info("credential expiry job scheduled: checks every {} min, runs once a day at or after the run time",
		    TICK_MINUTES);
	}

	/** Stops the schedule (module stop / context refresh). A run in progress finishes in its daemon thread. */
	public synchronized void stop() {
		if (executor != null) {
			executor.shutdownNow();
			executor = null;
		}
		daemonToken = null;
		doneFor = null;
	}

	public synchronized boolean isScheduled() {
		return executor != null && !executor.isShutdown();
	}

	// ── runs ────────────────────────────────────────────────────────────────────────────────────────────────────

	/** One scheduled check. Never throws (an exception would cancel the schedule). */
	void tick() {
		try {
			if (daemonToken == null) {
				return;
			}
			LocalDate today = today();
			if (today.equals(doneFor)) {
				return;
			}
			ExpiryRun r = runAsDaemon(CredentialingService.TRIGGER_SCHEDULED);
			if (r != null && (r.ran || "alreadyRanToday".equals(r.outcome))) {
				doneFor = today;
			}
			if (r != null && r.ran) {
				log.info("credential expiry: {} credential(s) marked expired, {} provider(s) re-synced", r.expired,
				    r.providers);
			}
		}
		catch (Throwable e) {
			log.error("credential expiry job failed: {}", e.getClass().getSimpleName());
		}
	}

	/**
	 * A run in a core daemon thread (session opened by core, daemon user) and a transaction; the once-per-day guard
	 * applies. Used by the schedule and by the retired legacy scheduler task.
	 */
	public ExpiryRun runAsDaemon(final String trigger) throws Exception {
		if (daemonToken == null) {
			throw new IllegalStateException("credential expiry job not started (no daemon token)");
		}
		return inDaemon(new Callable<ExpiryRun>() {

			@Override
			public ExpiryRun call() {
				return runLocked(trigger, false);
			}
		});
	}

	/**
	 * Admin run-now (REST {@code POST /agenticmrs/credentialing/expiry/run-now}): runs as the signed-in user in the
	 * request's session (the service checks View + Manage Credentials), inside a transaction, guard skipped.
	 */
	public ExpiryRun runNow() {
		ExpiryRun r = runLocked(CredentialingService.TRIGGER_MANUAL, true);
		if (r.ran) {
			doneFor = today();
		}
		return r;
	}

	ExpiryRun runLocked(final String trigger, final boolean force) {
		if (!lock.tryLock()) {
			return ExpiryRun.busy(trigger);
		}
		try {
			TransactionTemplate tx = new TransactionTemplate(transactionManager);
			tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRED);
			tx.setName(THREAD);
			return tx.execute(status -> service().runExpiryJob(trigger, force));
		}
		finally {
			lock.unlock();
		}
	}

	// ── the guard (pure; used by CredentialingServiceImpl#runExpiryJob) ─────────────────────────────────────────

	/** null = due; else {@code notDue} (before the run time) or {@code alreadyRanToday}. */
	public static String notDue(LocalDateTime now, LocalTime runTime, LocalDate lastRun) {
		if (lastRun != null && !lastRun.isBefore(now.toLocalDate())) {
			return "alreadyRanToday";
		}
		return now.toLocalTime().isBefore(runTime) ? "notDue" : null;
	}

	/** The date of a last-run record, or null when empty / unreadable (= never ran: the job runs). */
	public static LocalDate lastRunDate(String value) {
		if (value == null || value.trim().length() < 10) {
			return null;
		}
		try {
			return LocalDate.parse(value.trim().substring(0, 10));
		}
		catch (DateTimeParseException e) {
			return null;
		}
	}

	static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss");

	public static String stamp(LocalDateTime at) {
		return STAMP.format(at);
	}

	public static String formatLastRun(LocalDateTime at, String trigger, int expired, int providers) {
		return stamp(at) + " " + trigger + " expired=" + expired + " providers=" + providers;
	}

	// ── seams (overridden in tests) ─────────────────────────────────────────────────────────────────────────────

	/** Core daemon thread: Context.openSession, daemon user, Context.closeSession after. Waits for the result. */
	protected <T> T inDaemon(Callable<T> c) throws Exception {
		return Daemon.runInDaemonThread(c, daemonToken).get(RUN_TIMEOUT_MINUTES, TimeUnit.MINUTES);
	}

	protected CredentialingService service() {
		return Context.getService(CredentialingService.class);
	}

	protected LocalDate today() {
		return LocalDate.now();
	}

	protected ScheduledExecutorService newExecutor() {
		return Executors.newSingleThreadScheduledExecutor(r -> {
			Thread t = new Thread(r, THREAD);
			t.setDaemon(true);
			return t;
		});
	}
}

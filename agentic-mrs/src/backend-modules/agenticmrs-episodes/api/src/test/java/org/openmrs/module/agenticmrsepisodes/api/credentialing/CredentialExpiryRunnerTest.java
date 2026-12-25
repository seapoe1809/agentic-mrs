/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.Proxy;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.openmrs.module.DaemonToken;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.ExpiryRun;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.SimpleTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * 1.8.3: the module-owned daily expiry job. The session / transaction setup (scheduled = core daemon thread, then a
 * transaction, then the service; run-now = the caller's session, a transaction, guard skipped), rollback on failure,
 * the in-memory once-a-day short cut, the lock (scheduled vs run-now = busy), lifecycle, and the pure guard.
 */
public class CredentialExpiryRunnerTest {

	final List<String> events = Collections.synchronizedList(new ArrayList<String>());

	LocalDate today = LocalDate.of(2026, 12, 24);

	/** What the fake service returns for (trigger, force). */
	Function<Object[], ExpiryRun> answer = a -> ran((String) a[0]);

	CredentialExpiryRunner runner;

	static ExpiryRun ran(String trigger) {
		ExpiryRun r = new ExpiryRun();
		r.ran = true;
		r.outcome = "ran";
		r.trigger = trigger;
		r.expired = 2;
		r.providers = 1;
		return r;
	}

	static ExpiryRun outcome(String outcome) {
		ExpiryRun r = new ExpiryRun();
		r.outcome = outcome;
		return r;
	}

	/** Records begin / commit / rollback; marks "in transaction" for the thread like Spring does. */
	class FakeTx implements PlatformTransactionManager {

		@Override
		public TransactionStatus getTransaction(TransactionDefinition d) {
			events.add("tx.begin propagation=" + d.getPropagationBehavior());
			TransactionSynchronizationManager.setActualTransactionActive(true);
			return new SimpleTransactionStatus(true);
		}

		@Override
		public void commit(TransactionStatus s) {
			TransactionSynchronizationManager.setActualTransactionActive(false);
			events.add("tx.commit");
		}

		@Override
		public void rollback(TransactionStatus s) {
			TransactionSynchronizationManager.setActualTransactionActive(false);
			events.add("tx.rollback");
		}
	}

	CredentialingService fakeService() {
		return (CredentialingService) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { CredentialingService.class }, (p, m, a) -> {
			    if (!"runExpiryJob".equals(m.getName())) {
				    throw new UnsupportedOperationException(m.getName());
			    }
			    events.add("service.runExpiryJob " + a[0] + " force=" + a[1] + " inTx="
			            + TransactionSynchronizationManager.isActualTransactionActive() + " daemon="
			            + Thread.currentThread().getName().equals("fake-daemon"));
			    return answer.apply(a);
		    });
	}

	@Before
	public void setUp() {
		final CredentialingService service = fakeService();
		final ExecutorService daemon = Executors.newSingleThreadExecutor(r -> {
			Thread t = new Thread(r, "fake-daemon");
			t.setDaemon(true);
			return t;
		});
		runner = new CredentialExpiryRunner() {

			/** Stands in for core's Daemon.runInDaemonThread: its own thread, session opened / closed around. */
			@Override
			protected <T> T inDaemon(Callable<T> c) throws Exception {
				Future<T> f = daemon.submit(() -> {
					events.add("daemon.openSession+daemonUser");
					try {
						return c.call();
					}
					finally {
						events.add("daemon.closeSession");
					}
				});
				return f.get(10, TimeUnit.SECONDS);
			}

			@Override
			protected CredentialingService service() {
				return service;
			}

			@Override
			protected LocalDate today() {
				return today;
			}
		};
		runner.setTransactionManager(new FakeTx());
	}

	@After
	public void tearDown() {
		runner.stop();
	}

	// ── session / transaction setup ─────────────────────────────────────────────────────────────────────────────

	@Test
	public void scheduled_runsInADaemonSession_thenATransaction_thenTheGuardedService() {
		runner.start(new DaemonToken("t"));
		runner.tick();
		assertEquals(Arrays.asList("daemon.openSession+daemonUser",
		    "tx.begin propagation=" + TransactionDefinition.PROPAGATION_REQUIRED,
		    "service.runExpiryJob scheduled force=false inTx=true daemon=true", "tx.commit", "daemon.closeSession"),
		    events);
	}

	@Test
	public void runNow_callerSession_transaction_guardSkipped_noDaemon() {
		ExpiryRun r = runner.runNow();
		assertTrue(r.ran);
		assertEquals(2, r.expired);
		assertEquals(Arrays.asList("tx.begin propagation=" + TransactionDefinition.PROPAGATION_REQUIRED,
		    "service.runExpiryJob manual force=true inTx=true daemon=false", "tx.commit"), events);
	}

	@Test
	public void failure_rollsBack_closesTheSession_releasesTheLock_andTheScheduleSurvives() {
		runner.start(new DaemonToken("t"));
		answer = a -> {
			throw new IllegalStateException("db down");
		};
		runner.tick(); // must not throw: an exception would cancel the fixed-delay schedule
		assertEquals(Arrays.asList("daemon.openSession+daemonUser",
		    "tx.begin propagation=" + TransactionDefinition.PROPAGATION_REQUIRED,
		    "service.runExpiryJob scheduled force=false inTx=true daemon=true", "tx.rollback", "daemon.closeSession"),
		    events);
		events.clear();
		answer = a -> ran((String) a[0]);
		runner.tick();
		assertTrue("not marked done after a failure; the lock was released", events.contains("tx.commit"));
	}

	// ── once per day ────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void afterARun_laterTicksThatDay_skipTheDatabase_nextDayChecksAgain() {
		runner.start(new DaemonToken("t"));
		runner.tick();
		events.clear();
		runner.tick();
		runner.tick();
		assertTrue(events.isEmpty());
		today = today.plusDays(1);
		runner.tick();
		assertTrue(events.contains("service.runExpiryJob scheduled force=false inTx=true daemon=true"));
	}

	@Test
	public void notDue_isCheckedAgain_alreadyRanToday_isRemembered() {
		runner.start(new DaemonToken("t"));
		answer = a -> outcome("notDue");
		runner.tick();
		runner.tick();
		assertEquals(2, count("service.runExpiryJob"));
		answer = a -> outcome("alreadyRanToday");
		runner.tick();
		runner.tick();
		assertEquals(3, count("service.runExpiryJob"));
	}

	@Test
	public void runNow_marksTheDayDone_forTheSchedule() {
		runner.start(new DaemonToken("t"));
		runner.runNow();
		events.clear();
		runner.tick();
		assertTrue(events.isEmpty());
	}

	// ── lock ────────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void scheduledRunInProgress_runNowIsBusy_andRunsNothing() throws Exception {
		runner.start(new DaemonToken("t"));
		final CountDownLatch inside = new CountDownLatch(1);
		final CountDownLatch release = new CountDownLatch(1);
		answer = a -> {
			inside.countDown();
			try {
				release.await(10, TimeUnit.SECONDS);
			}
			catch (InterruptedException e) {
				Thread.currentThread().interrupt();
			}
			return ran((String) a[0]);
		};
		Thread t = new Thread(() -> runner.tick());
		t.start();
		assertTrue(inside.await(10, TimeUnit.SECONDS));
		ExpiryRun busy = runner.runNow();
		assertFalse(busy.ran);
		assertEquals("busy", busy.outcome);
		assertEquals("manual", busy.trigger);
		release.countDown();
		t.join(10_000);
		assertEquals("the service ran once (the scheduled run)", 1, count("service.runExpiryJob"));
		answer = a -> ran((String) a[0]);
		assertTrue("lock free again", runner.runNow().ran);
	}

	// ── lifecycle ───────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void noDaemonToken_nothingScheduled_nothingRuns() throws Exception {
		runner.start(null);
		assertFalse(runner.isScheduled());
		runner.tick();
		assertTrue(events.isEmpty());
		try {
			runner.runAsDaemon(CredentialingService.TRIGGER_LEGACY);
			fail();
		}
		catch (IllegalStateException expected) {}
	}

	@Test
	public void start_isIdempotent_stop_endsTheSchedule() {
		runner.start(new DaemonToken("t"));
		runner.start(new DaemonToken("t"));
		assertTrue(runner.isScheduled());
		runner.stop();
		assertFalse(runner.isScheduled());
		runner.tick();
		assertTrue("stopped: the token is dropped", events.isEmpty());
	}

	@Test
	public void legacyTask_isANoOp_since193_theRunnerIsTheOnlyPath() {
		runner.start(new DaemonToken("t"));
		CredentialExpiryTask task = new CredentialExpiryTask();
		task.execute();
		task.execute();
		assertTrue("1.9.3: the legacy core task runs nothing (no daemon session, no service call)", events.isEmpty());
		assertTrue(CredentialExpiryTask.LOGGED.get());
	}

	// ── the pure guard ──────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void guard() {
		LocalTime at = LocalTime.of(1, 30);
		LocalDate d = LocalDate.of(2026, 12, 24);
		assertEquals("notDue", CredentialExpiryRunner.notDue(d.atTime(1, 29, 59), at, null));
		assertNull(CredentialExpiryRunner.notDue(d.atTime(1, 30), at, null));
		assertNull(CredentialExpiryRunner.notDue(d.atTime(23, 0), at, d.minusDays(1)));
		assertEquals("alreadyRanToday", CredentialExpiryRunner.notDue(d.atTime(23, 0), at, d));
		assertEquals("clock moved back: still done", "alreadyRanToday",
		    CredentialExpiryRunner.notDue(d.atTime(23, 0), at, d.plusDays(1)));
		assertEquals("alreadyRanToday", CredentialExpiryRunner.notDue(d.atTime(0, 5), at, d));
		assertEquals(d, CredentialExpiryRunner.lastRunDate("2026-12-24T01:30:00 scheduled expired=0 providers=0"));
		assertNull(CredentialExpiryRunner.lastRunDate(null));
		assertNull(CredentialExpiryRunner.lastRunDate(""));
		assertNull(CredentialExpiryRunner.lastRunDate("yesterday"));
		assertNull(CredentialExpiryRunner.lastRunDate("2026-13-45T00:00"));
		assertEquals("2026-12-24T01:30:00 manual expired=3 providers=2",
		    CredentialExpiryRunner.formatLastRun(LocalDateTime.of(2026, 12, 24, 1, 30, 0, 999), "manual", 3, 2));
	}

	int count(String prefix) {
		int n = 0;
		synchronized (events) {
			for (String e : events) {
				if (e.startsWith(prefix)) {
					n++;
				}
			}
		}
		return n;
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertSame;

import java.util.ArrayList;
import java.util.List;

import org.junit.Test;
import org.openmrs.module.DaemonToken;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialExpiryRunner;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.LegacyExpiryTaskGuard;

/** 1.8.3: the activator hands its daemon token to the expiry job at start and stops the job at stop. */
public class EpisodesActivatorTest {

	@Test
	public void started_startsTheExpiryJobWithTheDaemonToken_stopStopsIt() {
		final List<Object> calls = new ArrayList<Object>();
		final CredentialExpiryRunner runner = new CredentialExpiryRunner() {

			@Override
			public synchronized void start(DaemonToken token) {
				calls.add(token);
			}

			@Override
			public synchronized void stop() {
				calls.add("stop");
			}
		};
		final List<Object> guard = new ArrayList<Object>();
		final LegacyExpiryTaskGuard legacy = new LegacyExpiryTaskGuard() {

			@Override
			public synchronized void start(DaemonToken token) {
				guard.add(token);
			}

			@Override
			public synchronized void stop() {
				guard.add("stop");
			}
		};
		EpisodesActivator a = new EpisodesActivator() {

			@Override
			protected CredentialExpiryRunner runner() {
				return runner;
			}

			@Override
			protected LegacyExpiryTaskGuard legacyGuard() {
				return legacy;
			}
		};
		DaemonToken t = new DaemonToken("episodes");
		a.setDaemonToken(t);
		a.started(); // the GP check part has no core context here: it logs and goes on
		assertEquals(1, calls.size());
		assertSame(t, calls.get(0));
		assertEquals("1.9.3: the legacy scheduler row guard starts with the daemon token", 1, guard.size());
		assertSame(t, guard.get(0));
		a.willStop();
		a.stopped();
		assertEquals(3, calls.size());
		assertEquals("stop", calls.get(2));
		assertEquals("stop", guard.get(2));
	}

	@Test
	public void noRunnerBean_startDoesNotBreakTheModule() {
		EpisodesActivator a = new EpisodesActivator() {

			@Override
			protected CredentialExpiryRunner runner() {
				throw new IllegalStateException("no context");
			}

			@Override
			protected LegacyExpiryTaskGuard legacyGuard() {
				throw new IllegalStateException("no context");
			}
		};
		a.setDaemonToken(new DaemonToken("episodes"));
		a.started();
		a.stopped();
	}
}

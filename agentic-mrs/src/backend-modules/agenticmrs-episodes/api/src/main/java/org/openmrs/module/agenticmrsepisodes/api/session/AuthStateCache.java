/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.session;

import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import java.util.function.LongSupplier;

import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionService.AuthState;

/**
 * SEC-1624: a short-lived per-user copy of {@link AuthState} so the revoke filter costs one map lookup per request and
 * at most one small query per user per {@link #TTL_MS}. A revoke through {@link AccountSessionService#revokeSessions}
 * drops the entry at once (same JVM); a retire or role change through core is seen within the TTL. A mismatch is always
 * re-read from the database before a session is ended, so a stale entry never ends a fresh sign-in.
 */
public final class AuthStateCache {

	/** Detection delay for changes made outside this module (core REST retire, role edit). */
	public static final long TTL_MS = 10000L;

	static final int MAX_ENTRIES = 10000;

	static final class Entry {

		final AuthState state;

		final long at;

		Entry(AuthState state, long at) {
			this.state = state;
			this.at = at;
		}
	}

	private static final AuthStateCache INSTANCE = new AuthStateCache(System::currentTimeMillis);

	private final ConcurrentHashMap<Integer, Entry> map = new ConcurrentHashMap<Integer, Entry>();

	private final LongSupplier clock;

	/** A cache with its own clock (tests). */
	public static AuthStateCache withClock(LongSupplier clock) {
		return new AuthStateCache(clock);
	}

	AuthStateCache(LongSupplier clock) {
		this.clock = clock;
	}

	public static AuthStateCache get() {
		return INSTANCE;
	}

	/** Cached state if younger than the TTL, else loaded (and cached). */
	public AuthState state(Integer userId, Function<Integer, AuthState> loader) {
		long now = clock.getAsLong();
		Entry e = map.get(userId);
		if (e != null && now - e.at < TTL_MS) {
			return e.state;
		}
		return fresh(userId, loader);
	}

	/** Always loaded from the database (and cached). */
	public AuthState fresh(Integer userId, Function<Integer, AuthState> loader) {
		AuthState s = loader.apply(userId);
		if (map.size() >= MAX_ENTRIES) {
			map.clear();
		}
		map.put(userId, new Entry(s, clock.getAsLong()));
		return s;
	}

	public void invalidate(Integer userId) {
		if (userId != null) {
			map.remove(userId);
		}
	}

	/** 1.8.4: drops every entry (a role definition or a user changed through core in this JVM). */
	public void clear() {
		map.clear();
	}

	int size() {
		return map.size();
	}
}

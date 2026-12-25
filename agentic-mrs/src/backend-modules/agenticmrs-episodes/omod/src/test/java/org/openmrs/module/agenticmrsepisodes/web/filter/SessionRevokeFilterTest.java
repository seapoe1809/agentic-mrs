/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.filter;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import java.util.HashSet;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Function;

import org.junit.Test;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionService;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionService.AuthState;
import org.openmrs.module.agenticmrsepisodes.api.session.AuthStateCache;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.mock.web.MockHttpSession;

/**
 * SEC-1624 (1.8.2): a session whose cached user no longer matches the database (retired, roles changed, epoch bumped)
 * is ended with a 401 (REST) or a redirect; a matching one passes; the database is read at most once per TTL; a stale
 * cache entry never ends a fresh sign-in; a failed read lets the request through. Synthetic users only.
 */
public class SessionRevokeFilterTest {

	final AtomicLong now = new AtomicLong(1_000_000);

	final AtomicInteger loads = new AtomicInteger();

	final AtomicInteger logouts = new AtomicInteger();

	AuthState db;

	User signedIn;

	RuntimeException loadFails;

	final AuthStateCache cache = AuthStateCache.withClock(now::get);

	final SessionRevokeFilter filter = new SessionRevokeFilter() {

		@Override
		protected User authenticatedUser() {
			return signedIn;
		}

		@Override
		protected Function<Integer, AuthState> loader() {
			return id -> {
				loads.incrementAndGet();
				if (loadFails != null) {
					throw loadFails;
				}
				return db;
			};
		}

		@Override
		protected AuthStateCache cache() {
			return cache;
		}

		@Override
		protected void logout() {
			logouts.incrementAndGet();
		}
	};

	static User user(int id, String epoch, String... roles) {
		User u = new User(id);
		for (String r : roles) {
			u.addRole(new Role(r));
		}
		if (epoch != null) {
			u.setUserProperty(AccountSessionService.EPOCH_PROPERTY, epoch);
		}
		return u;
	}

	static AuthState state(boolean retired, String epoch, String... roles) {
		return new AuthState(true, retired, new HashSet<String>(Arrays.asList(roles)), epoch);
	}

	static class Run {

		MockHttpServletRequest req;

		MockHttpServletResponse res = new MockHttpServletResponse();

		MockFilterChain chain = new MockFilterChain();

		MockHttpSession session = new MockHttpSession();
	}

	Run run(String path) throws Exception {
		Run r = new Run();
		r.req = new MockHttpServletRequest("GET", "/openmrs" + path);
		r.req.setContextPath("/openmrs");
		r.req.setSession(r.session);
		filter.doFilter(r.req, r.res, r.chain);
		return r;
	}

	static boolean passed(Run r) {
		return r.chain.getRequest() != null;
	}

	@Test
	public void matchingSession_passes_andReadsTheDbOncePerTtl() throws Exception {
		signedIn = user(5, null, "Nurse");
		db = state(false, null, "Nurse");
		for (int i = 0; i < 20; i++) {
			assertTrue(passed(run("/ws/rest/v1/patient")));
		}
		assertEquals("one read for 20 requests", 1, loads.get());
		now.addAndGet(AuthStateCache.TTL_MS);
		assertTrue(passed(run("/ws/rest/v1/patient")));
		assertEquals(2, loads.get());
		assertEquals(0, logouts.get());
	}

	@Test
	public void retiredUser_401_sessionInvalidated() throws Exception {
		signedIn = user(5, null, "Nurse");
		db = state(true, null, "Nurse");
		Run r = run("/ws/rest/v1/patient");
		assertTrue(!passed(r));
		assertEquals(401, r.res.getStatus());
		assertTrue(r.res.getContentAsString().contains(SessionRevokeFilter.CODE));
		assertEquals("no-store", r.res.getHeader("Cache-Control"));
		assertTrue(r.session.isInvalid());
		assertEquals(1, logouts.get());
	}

	@Test
	public void movedUser_rolesDiffer_401() throws Exception {
		signedIn = user(5, null, "Nurse");
		db = state(false, null, "Registration Clerk");
		Run r = run("/ws/fhir2/R4/Patient");
		assertEquals(401, r.res.getStatus());
		assertTrue(r.session.isInvalid());
	}

	@Test
	public void revokedEpoch_401_andAnyEpochChangeCounts() throws Exception {
		signedIn = user(5, null, "Doctor");
		db = state(false, "1735000000000-abcd1234", "Doctor");
		assertEquals(401, run("/ws/rest/v1/session").res.getStatus());
		signedIn = user(5, "old", "Doctor");
		cache.invalidate(5);
		assertEquals(401, run("/ws/rest/v1/session").res.getStatus());
		signedIn = user(5, "1735000000000-abcd1234", "Doctor");
		assertTrue("a sign-in after the revoke carries the new epoch", passed(run("/ws/rest/v1/session")));
	}

	@Test
	public void staleCacheEntry_neverEndsAFreshSignIn() throws Exception {
		signedIn = user(5, null, "Nurse");
		db = state(false, null, "Nurse");
		assertTrue(passed(run("/ws/rest/v1/patient")));
		// role moved and the user signed in again inside the TTL: the cache still holds the old roles
		db = state(false, null, "Registration Clerk");
		signedIn = user(5, null, "Registration Clerk");
		Run r = run("/ws/rest/v1/patient");
		assertTrue(passed(r));
		assertEquals("the mismatch was re-read", 2, loads.get());
		assertTrue(!r.session.isInvalid());
	}

	@Test
	public void nonRestPath_redirects() throws Exception {
		signedIn = user(5, null, "Nurse");
		db = state(true, null, "Nurse");
		Run r = run("/admin/index.htm");
		assertEquals("/openmrs/", r.res.getRedirectedUrl());
		assertTrue(r.session.isInvalid());
	}

	@Test
	public void anonymous_and_failedRead_pass() throws Exception {
		signedIn = null;
		assertTrue(passed(run("/ws/rest/v1/session")));
		assertEquals(0, loads.get());
		signedIn = user(5, null, "Nurse");
		loadFails = new IllegalStateException("db down");
		assertTrue(passed(run("/ws/rest/v1/patient")));
		assertEquals(0, logouts.get());
	}

	// ── 1.8.4 SEC-1624 residue: role-definition edits (privileges / inherited roles of a held role) ─────────────

	Run run(String path, MockHttpSession session) throws Exception {
		Run r = new Run();
		r.session = session;
		r.req = new MockHttpServletRequest("GET", "/openmrs" + path);
		r.req.setContextPath("/openmrs");
		r.req.setSession(session);
		filter.doFilter(r.req, r.res, r.chain);
		return r;
	}

	static AuthState defined(String definition, String... roles) {
		return new AuthState(true, false, new HashSet<String>(Arrays.asList(roles)), null, definition);
	}

	@Test
	public void roleDefinitionEdited_endsTheOpenSession_afterTheFreshReadConfirms() throws Exception {
		MockHttpSession s = new MockHttpSession();
		signedIn = user(5, null, "Nurse");
		db = defined("fp-before", "Nurse");
		assertTrue(passed(run("/ws/rest/v1/patient", s)));
		assertEquals("5:fp-before", s.getAttribute(SessionRevokeFilter.ROLE_DEFINITION_ATTR));
		db = defined("fp-after", "Nurse"); // e.g. a privilege removed from a role Nurse inherits
		assertTrue("inside the TTL the cached value still matches", passed(run("/ws/rest/v1/patient", s)));
		now.addAndGet(AuthStateCache.TTL_MS);
		Run r = run("/ws/rest/v1/patient", s);
		assertEquals(401, r.res.getStatus());
		assertTrue(r.res.getContentAsString().contains(SessionRevokeFilter.CODE));
		assertTrue(s.isInvalid());
		// the next sign-in (new session) records the new definition and works
		MockHttpSession s2 = new MockHttpSession();
		assertTrue(passed(run("/ws/rest/v1/patient", s2)));
		assertTrue(passed(run("/ws/rest/v1/patient", s2)));
		assertEquals("5:fp-after", s2.getAttribute(SessionRevokeFilter.ROLE_DEFINITION_ATTR));
	}

	@Test
	public void staleCachedDefinition_isReReadBeforeEnding() throws Exception {
		MockHttpSession s = new MockHttpSession();
		signedIn = user(5, null, "Nurse");
		s.setAttribute(SessionRevokeFilter.ROLE_DEFINITION_ATTR, "5:fp-new");
		db = defined("fp-old", "Nurse");
		cache.fresh(5, id -> db); // cache holds an older value
		db = defined("fp-new", "Nurse");
		assertTrue(passed(run("/ws/rest/v1/patient", s)));
		assertTrue(!s.isInvalid());
	}

	@Test
	public void noDefinitionRead_orNoSession_orAnotherUser_nothingCompared() throws Exception {
		signedIn = user(5, null, "Nurse");
		db = defined(null, "Nurse");
		MockHttpSession s = new MockHttpSession();
		assertTrue(passed(run("/ws/rest/v1/patient", s)));
		assertNull(s.getAttribute(SessionRevokeFilter.ROLE_DEFINITION_ATTR));
		assertTrue(!SessionRevokeFilter.roleDefinitionChanged(null, signedIn, defined("x", "Nurse")));
		MockHttpSession other = new MockHttpSession();
		other.setAttribute(SessionRevokeFilter.ROLE_DEFINITION_ATTR, "6:fp");
		assertTrue("another user's value is replaced, not compared",
		    !SessionRevokeFilter.roleDefinitionChanged(other, signedIn, defined("fp2", "Nurse")));
		assertEquals("5:fp2", other.getAttribute(SessionRevokeFilter.ROLE_DEFINITION_ATTR));
	}

	@Test
	public void mismatch_rules() {
		User u = user(5, " e1 ", "A", "B");
		assertNull(SessionRevokeFilter.mismatch(u, state(false, "e1", "B", "A")));
		assertEquals("retired", SessionRevokeFilter.mismatch(u, state(true, "e1", "A", "B")));
		assertEquals("roles", SessionRevokeFilter.mismatch(u, state(false, "e1", "A")));
		assertEquals("roles", SessionRevokeFilter.mismatch(u, state(false, "e1", "A", "B", "C")));
		assertEquals("revoked", SessionRevokeFilter.mismatch(u, state(false, "e2", "A", "B")));
		assertEquals("revoked", SessionRevokeFilter.mismatch(u, state(false, null, "A", "B")));
		assertEquals("unknown", SessionRevokeFilter.mismatch(u, new AuthState(false, false, null, null)));
		assertNull("empty epoch = none", SessionRevokeFilter.mismatch(user(6, "", "A"), state(false, "", "A")));
		assertNotNull(SessionRevokeFilter.BODY);
	}
}

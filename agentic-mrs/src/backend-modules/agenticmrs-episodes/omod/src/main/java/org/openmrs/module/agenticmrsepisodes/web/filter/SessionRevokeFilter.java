/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.filter;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Function;

import javax.servlet.Filter;
import javax.servlet.FilterChain;
import javax.servlet.FilterConfig;
import javax.servlet.ServletException;
import javax.servlet.ServletRequest;
import javax.servlet.ServletResponse;
import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import javax.servlet.http.HttpSession;

import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionService;
import org.openmrs.module.agenticmrsepisodes.api.session.AccountSessionService.AuthState;
import org.openmrs.module.agenticmrsepisodes.api.session.AuthStateCache;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * SEC-1624 (1.8.2): ends a signed-in session whose user was retired, had its roles changed, or had its sessions
 * revoked ({@link AccountSessionService#EPOCH_PROPERTY} changed) since the session's user was loaded; 1.8.4: or whose
 * role definition (privileges / inherited roles of any role the user holds or inherits) changed since the session was
 * first seen ({@link #roleDefinitionChanged}). Core keeps that
 * {@code User} (roles and user properties included) in the HTTP session, so the session's copy is compared with the
 * database on every authenticated request. Cost: one map lookup per request; at most one small SQL read per user per
 * {@link AuthStateCache#TTL_MS} (a mismatch is re-read before anything is ended, so a stale cache entry never ends a
 * fresh sign-in). On a mismatch the HTTP session is invalidated and the request answered 401 (JSON) under
 * {@code /ws/}, or redirected to the start page elsewhere. Module filter on every path (config.xml); it runs after
 * core's OpenmrsFilter, which puts the session's user context on the thread.
 * <p>
 * A database read that fails lets the request through (logged): the request itself would hit the same database,
 * and failing closed would sign everyone out on a short outage.
 */
public class SessionRevokeFilter implements Filter {

	private static final Logger log = LoggerFactory.getLogger(SessionRevokeFilter.class);

	static final String CODE = "agenticmrs.session.revoked";

	static final String BODY = "{\"error\":{\"message\":\"Your session has ended. Sign in again.\",\"code\":\"" + CODE
	        + "\"}}";

	@Override
	public void init(FilterConfig filterConfig) {
	}

	@Override
	public void destroy() {
	}

	// ── seams (overridden in tests) ────────────────────────────────────────────────────────────────────────────

	protected User authenticatedUser() {
		try {
			return Context.isAuthenticated() ? Context.getAuthenticatedUser() : null;
		}
		catch (RuntimeException e) {
			return null; // no user context on this request (startup, static content)
		}
	}

	protected Function<Integer, AuthState> loader() {
		return id -> Context.getService(AccountSessionService.class).currentState(id);
	}

	protected AuthStateCache cache() {
		return AuthStateCache.get();
	}

	protected void logout() {
		Context.logout();
	}

	// ── the check ─────────────────────────────────────────────────────────────────────────────────────────────

	static String norm(String s) {
		return s == null || s.trim().isEmpty() ? null : s.trim();
	}

	static Set<String> roleNames(User u) {
		Set<String> out = new TreeSet<String>();
		if (u.getRoles() != null) {
			for (Role r : u.getRoles()) {
				if (r != null && r.getRole() != null) {
					out.add(r.getRole());
				}
			}
		}
		return out;
	}

	/** Why the session's user no longer matches the database, or null when it still does. */
	// SEC[P2|AUTHZ|SEC-1624]: rechecked by security 2026-12-24 (1.8.4 live, generated users): a role move through core REST ends the open cookie on its first request (401 revoked, 0.0 s; SessionCacheAdvice), revoke-sessions ends it at once, and the ai-gateway refuses the revoked cookie after 2.0 s on read-only /v1/status (SEC-0122 fixed; sensitive calls fresh). The role-definition fingerprint (roleDefinitionChanged) is code- and IT-reviewed only: no live role edit (roles change = human approval). Left: the fingerprint is recorded at the first request the filter sees, so a role edit between sign-in and that request is never compared; a retire / role change made with direct SQL or on another node is honoured only after the 10 s cache; edits of the implicit Authenticated / Anonymous roles are not compared (core 2.9 RolePrivilegeCache covers privilege checks); the check fails open on a DB error; a leaver's Nostr key still works on the open relay (SEC-0210 / SEC-0219). Before production: decide fail-open vs fail-closed (alert on repeated failures), live-test a role edit on a throwaway role, cluster-wide cache drop (owner: schema + setup)
	static String mismatch(User session, AuthState db) {
		if (!db.exists) {
			return "unknown";
		}
		if (db.retired) {
			return "retired";
		}
		if (!roleNames(session).equals(db.roles)) {
			return "roles";
		}
		String mine = session.getUserProperties() == null ? null
		        : norm(session.getUserProperties().get(AccountSessionService.EPOCH_PROPERTY));
		if (mine == null ? norm(db.epoch) != null : !mine.equals(norm(db.epoch))) {
			return "revoked";
		}
		return null;
	}

	/** HTTP session attribute: {@code userId + ":" + role-definition fingerprint} read when the session was first seen. */
	static final String ROLE_DEFINITION_ATTR = "agenticmrs.roleDefinition";

	/**
	 * SEC-1624 residue (1.8.4): true when the role definition behind this session changed since the filter first saw the
	 * session (database value then vs. now; see {@code RoleDefinitions}). The first sighting records the value. Without
	 * an HTTP session, or without a value from the database, nothing is compared.
	 */
	static boolean roleDefinitionChanged(HttpSession session, User u, AuthState db) {
		if (session == null || db == null || db.roleDefinition == null) {
			return false;
		}
		String now = u.getUserId() + ":" + db.roleDefinition;
		Object seen;
		try {
			seen = session.getAttribute(ROLE_DEFINITION_ATTR);
			if (seen == null || !String.valueOf(seen).startsWith(u.getUserId() + ":")) {
				session.setAttribute(ROLE_DEFINITION_ATTR, now); // first sighting, or another user in this session
				return false;
			}
		}
		catch (IllegalStateException invalidated) {
			return false;
		}
		return !now.equals(seen);
	}

	String reason(User u, AuthState db, HttpSession session) {
		String m = mismatch(u, db);
		if (m == null && roleDefinitionChanged(session, u, db)) {
			m = "role-definition";
		}
		return m;
	}

	/** The reason to end this session, or null. Cached read first; a mismatch is confirmed with a fresh read. */
	String check(User u) {
		return check(u, null);
	}

	String check(User u, HttpSession session) {
		Function<Integer, AuthState> load = loader();
		// the first sighting records the cached value: role / user writes through core clear the cache at commit
		// (SessionCacheAdvice), so it can only be older than an edit made by SQL in the last TTL (then that session ends
		// once and the next one records the new value); Basic-auth clients without cookies open a session per request,
		// so a forced fresh read here would cost one query per request
		if (reason(u, cache().state(u.getUserId(), load), session) == null) {
			return null;
		}
		return reason(u, cache().fresh(u.getUserId(), load), session);
	}

	@Override
	public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain)
	        throws IOException, ServletException {
		if (request instanceof HttpServletRequest && response instanceof HttpServletResponse) {
			HttpServletRequest req = (HttpServletRequest) request;
			User u = authenticatedUser();
			if (u != null && u.getUserId() != null) {
				String reason;
				try {
					reason = check(u, req.getSession(false));
				}
				catch (RuntimeException e) {
					log.warn("session check skipped for user {}: {}", u.getUserId(), e.getClass().getSimpleName());
					reason = null;
				}
				if (reason != null) {
					end(req, (HttpServletResponse) response, u, reason);
					return;
				}
			}
		}
		chain.doFilter(request, response);
	}

	void end(HttpServletRequest req, HttpServletResponse res, User u, String reason) throws IOException {
		log.info("ended a session of user {} ({})", u.getUserId(), reason);
		try {
			logout();
		}
		catch (RuntimeException ignored) {
			// the session is invalidated below either way
		}
		HttpSession s = req.getSession(false);
		if (s != null) {
			try {
				s.invalidate();
			}
			catch (IllegalStateException ignored) {
				// already invalidated
			}
		}
		String ctx = req.getContextPath() == null ? "" : req.getContextPath();
		String path = req.getRequestURI() == null ? "" : req.getRequestURI().substring(
		    Math.min(ctx.length(), req.getRequestURI().length()));
		if (path.startsWith("/ws/")) {
			byte[] b = BODY.getBytes(StandardCharsets.UTF_8);
			res.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
			res.setContentType("application/json;charset=UTF-8");
			res.setHeader("Cache-Control", "no-store");
			res.setContentLength(b.length);
			res.getOutputStream().write(b);
		} else {
			res.sendRedirect(ctx + "/");
		}
	}
}

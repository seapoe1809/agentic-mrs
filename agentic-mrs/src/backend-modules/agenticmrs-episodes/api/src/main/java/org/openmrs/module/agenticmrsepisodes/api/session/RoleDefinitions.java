/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.session;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.Deque;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;

/**
 * SEC-1624 residue (1.8.4): the "role definition" a signed-in user's privileges come from = every role the user holds
 * directly or inherits (transitively, role_role), each with its privileges (role_privilege) and its inherited roles.
 * One line per role: {@code role|priv1,priv2|parent1,parent2} (sorted, lower case and trimmed like the database's
 * case-insensitive collation), hashed to one sha256 value. {@code SessionRevokeFilter} keeps the value read when it first
 * sees a session and compares every later read with it: an edit of any held role's privileges or inherited roles,
 * through any path (legacy UI, REST /role, Initializer, SQL), changes the value, and only the sessions of users whose
 * effective roles include the edited role end. This is the per-user role-definition epoch, computed from the database
 * instead of stored, so a role edit writes no user rows, and it compares database with database (never the session's
 * detached Role objects), so it cannot sign a user out in a loop.
 */
public final class RoleDefinitions {

	private RoleDefinitions() {
	}

	/**
	 * Lines from database rows: {@code parentsOf} = role_role (child role → its parent roles) for every role,
	 * {@code privilegesOf} = role_privilege for (at least) the roles reached from {@code direct}.
	 */
	public static Set<String> ofRows(Set<String> direct, Map<String, Set<String>> parentsOf,
	        Map<String, Set<String>> privilegesOf) {
		Map<String, Set<String>> up = normalise(parentsOf);
		Map<String, Set<String>> pv = normalise(privilegesOf);
		Map<String, Set<String>> privs = new TreeMap<String, Set<String>>();
		Map<String, Set<String>> parents = new TreeMap<String, Set<String>>();
		for (String role : closure(sorted(direct), up)) {
			privs.put(role, sorted(pv.get(role)));
			parents.put(role, sorted(up.get(role)));
		}
		return lines(privs, parents);
	}

	/** The roles reached from {@code direct} through role_role (direct roles included). */
	public static Set<String> closure(Set<String> direct, Map<String, Set<String>> parentsOf) {
		Set<String> seen = new TreeSet<String>();
		Deque<String> todo = new ArrayDeque<String>();
		if (direct != null) {
			for (String r : direct) {
				if (r != null) {
					todo.push(r);
				}
			}
		}
		while (!todo.isEmpty()) {
			String r = todo.pop();
			if (!seen.add(r)) {
				continue;
			}
			Set<String> up = parentsOf == null ? null : parentsOf.get(r);
			if (up != null) {
				for (String p : up) {
					if (p != null) {
						todo.push(p);
					}
				}
			}
		}
		return seen;
	}

	static String key(String s) {
		return s == null ? null : s.trim().toLowerCase(Locale.ROOT);
	}

	static Set<String> sorted(Set<String> in) {
		Set<String> out = new TreeSet<String>();
		if (in != null) {
			for (String s : in) {
				if (s != null) {
					out.add(key(s));
				}
			}
		}
		return out;
	}

	/** Normalises row maps: keys and values lower case and trimmed (several spellings of one role merge). */
	public static Map<String, Set<String>> normalise(Map<String, Set<String>> rows) {
		Map<String, Set<String>> out = new TreeMap<String, Set<String>>();
		if (rows != null) {
			for (Map.Entry<String, Set<String>> e : rows.entrySet()) {
				if (e.getKey() != null) {
					Set<String> v = out.get(key(e.getKey()));
					if (v == null) {
						v = new TreeSet<String>();
						out.put(key(e.getKey()), v);
					}
					v.addAll(sorted(e.getValue()));
				}
			}
		}
		return out;
	}

	/** sha256 (hex) of the lines; the value the filter compares. */
	public static String fingerprint(Set<String> lines) {
		try {
			MessageDigest md = MessageDigest.getInstance("SHA-256");
			for (String l : lines) {
				md.update(l.getBytes(StandardCharsets.UTF_8));
				md.update((byte) '\n');
			}
			StringBuilder sb = new StringBuilder();
			for (byte b : md.digest()) {
				sb.append(String.format("%02x", b));
			}
			return sb.toString();
		}
		catch (NoSuchAlgorithmException e) {
			throw new IllegalStateException(e);
		}
	}

	static Set<String> lines(Map<String, Set<String>> privs, Map<String, Set<String>> parents) {
		Set<String> out = new TreeSet<String>();
		for (Map.Entry<String, Set<String>> e : privs.entrySet()) {
			out.add(e.getKey() + "|" + String.join(",", e.getValue()) + "|"
			        + String.join(",", parents.get(e.getKey()) == null ? Collections.<String> emptySet()
			                : parents.get(e.getKey())));
		}
		return Collections.unmodifiableSet(out);
	}
}

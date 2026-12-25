/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import java.security.SecureRandom;
import java.text.Normalizer;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

import org.openmrs.Privilege;
import org.openmrs.Role;

/**
 * TASK-0088: the fixed rules of "Add staff member" (credentialing): the persona roles a new login may get (allow-list,
 * one role, never admin-class), the username format and suggestion, and the temporary password. Same lists as the
 * account tool (src/ops/accounts/amrs_accounts.py ADMIN_ROLE_NAMES / ADMIN_PRIVS) and roles v13
 * (docker/initializer/roles/agenticmrs-roles.csv.v13-draft). Deterministic, no AI.
 */
public final class StaffAccounts {

	private StaffAccounts() {
	}

	/** One allowed persona: its primary role (knowledgebase/ui/&lt;persona&gt;.json roles[0]) and the staff category. */
	public static final class Persona {

		public final String key, roleUuid, roleName, category;

		Persona(String key, String roleUuid, String roleName, String category) {
			this.key = key;
			this.roleUuid = roleUuid;
			this.roleName = roleName;
			this.category = category;
		}
	}

	/** The allow-list (roles v13). Admin / super_admin / System Developer are not on it and never will be. */
	public static final Map<String, Persona> PERSONAS;
	static {
		Map<String, Persona> m = new LinkedHashMap<String, Persona>();
		for (Persona p : new Persona[] {
		        new Persona("doctor", "4ef1f0f9-fee6-414b-910d-28e17df345c2", "Organizational: Doctor", "Doctor"),
		        new Persona("nurse", "2749cd1b-251a-4d8b-bc35-0165f2b1af3e", "Organizational: Nurse", "Nurse"),
		        new Persona("midlevel", "5c0a1f57-0064-4a10-9a01-000000000002", "Organizational: Mid-level Provider",
		                "Mid-level Provider"),
		        new Persona("pharmacist", "5c0a1f57-0064-4a10-9a01-000000000001", "Organizational: Pharmacist",
		                "Pharmacist"),
		        new Persona("lab_tech", "5c0a1f57-0057-4a10-9a01-000000000003", "Organizational: Lab Technician",
		                "Lab Technician"),
		        new Persona("clerk", "fab43ac4-79bc-4f3d-805b-bd3a82ce41e9", "Organizational: Registration Clerk",
		                "Registration Clerk"),
		        new Persona("credentialer", "5c0a1f57-0086-4a10-9a01-000000000001", "Organizational: Credentialer",
		                "Credentialer") }) {
			m.put(p.key, p);
		}
		PERSONAS = Collections.unmodifiableMap(m);
	}

	/** Roles that make an account admin-class anywhere in the inherited closure (refused even if on the allow-list). */
	public static final Set<String> ADMIN_ROLE_NAMES = Collections.unmodifiableSet(new LinkedHashSet<String>(
	        Arrays.asList("System Developer", "Privilege Level: Full", "Privilege Level: High",
	            "Organizational: System Administrator", "Has Super User Privileges")));

	/** Privileges no staff login made here may hold (amrs_accounts.py ADMIN_PRIVS = gen_v4 FORBID minus Get Users). */
	public static final Set<String> ADMIN_PRIVILEGES = Collections.unmodifiableSet(new LinkedHashSet<String>(Arrays.asList(
	    "Manage Roles", "Manage Privileges", "Edit User Passwords", "Add Users", "Delete Users", "Manage Global Properties",
	    "Manage Modules", "Manage RESTWS", "Manage Providers", "Edit Users", "Manage Scheduler",
	    "Assign System Developer Role", "Purge Users")));

	/** Username: lower case, starts with a letter, 3..50 of a-z 0-9 . _ - (amrs_accounts.py USERNAME_RX). */
	public static final Pattern USERNAME_RX = Pattern.compile("^[a-z][a-z0-9._-]{2,49}$");

	/** Core user property: the authentication filter asks for a new password at the next sign-in. */
	public static final String FORCE_PASSWORD_PROPERTY = "forcePassword";

	/** Same property the account tool writes: who made the login, how, when. */
	public static final String APPROVAL_PROPERTY = "agenticmrs.account.approval";

	static final String UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ", LOWER = "abcdefghijkmnopqrstuvwxyz", DIGITS = "23456789";

	static final int PASSWORD_LENGTH = 16;

	static final SecureRandom RANDOM = new SecureRandom();

	public static Persona persona(String key) {
		return key == null ? null : PERSONAS.get(key.trim().toLowerCase(Locale.ROOT));
	}

	/**
	 * Why the role (with its inherited roles and their privileges) is admin-class, or null when it is not. Walks the
	 * live closure, so a role edited later to inherit an admin role is refused too.
	 */
	public static String adminClass(Role role) {
		if (role == null) {
			return null;
		}
		Set<Role> closure = new LinkedHashSet<Role>();
		closure.add(role);
		if (role.getAllParentRoles() != null) {
			closure.addAll(role.getAllParentRoles());
		}
		for (Role r : closure) {
			String n = r.getRole() == null ? "" : r.getRole();
			if (ADMIN_ROLE_NAMES.contains(n) || n.toLowerCase(Locale.ROOT).contains("admin")) {
				return "role " + n + " is admin-class";
			}
			if (r.getPrivileges() != null) {
				for (Privilege p : r.getPrivileges()) {
					if (p != null && ADMIN_PRIVILEGES.contains(p.getPrivilege())) {
						return "role " + n + " holds " + p.getPrivilege();
					}
				}
			}
		}
		return null;
	}

	/** Every privilege of the role and the roles it inherits (core checkPrivileges needs the creator to hold these). */
	public static Set<String> privilegesOf(Role role) {
		Set<String> out = new LinkedHashSet<String>();
		Set<Role> closure = new LinkedHashSet<Role>();
		closure.add(role);
		if (role.getAllParentRoles() != null) {
			closure.addAll(role.getAllParentRoles());
		}
		for (Role r : closure) {
			if (r.getPrivileges() != null) {
				for (Privilege p : r.getPrivileges()) {
					if (p != null && p.getPrivilege() != null) {
						out.add(p.getPrivilege());
					}
				}
			}
		}
		return out;
	}

	/** given.family, lower case ASCII letters / digits only; "staff" when nothing usable is left. */
	public static String usernameBase(String given, String family) {
		String g = ascii(given), f = ascii(family);
		String base = g.isEmpty() ? f : f.isEmpty() ? g : g + "." + f;
		if (base.isEmpty() || !Character.isLetter(base.charAt(0))) {
			base = "staff" + (base.isEmpty() ? "" : "." + base);
		}
		if (base.length() > 40) {
			base = base.substring(0, 40);
		}
		while (base.length() < 3) {
			base = base + "x";
		}
		return base;
	}

	static String ascii(String s) {
		if (s == null) {
			return "";
		}
		String n = Normalizer.normalize(s, Normalizer.Form.NFD).replaceAll("\\p{M}", "").toLowerCase(Locale.ROOT);
		return n.replaceAll("[^a-z0-9]", "");
	}

	/**
	 * A random temporary password: 16 characters with upper case, lower case and digits (no look-alikes), which passes
	 * core's default password rules. Shown once; never logged or stored in clear.
	 */
	public static String temporaryPassword() {
		char[] c = new char[PASSWORD_LENGTH];
		String all = UPPER + LOWER + DIGITS;
		c[0] = UPPER.charAt(RANDOM.nextInt(UPPER.length()));
		c[1] = LOWER.charAt(RANDOM.nextInt(LOWER.length()));
		c[2] = DIGITS.charAt(RANDOM.nextInt(DIGITS.length()));
		for (int i = 3; i < c.length; i++) {
			c[i] = all.charAt(RANDOM.nextInt(all.length()));
		}
		for (int i = c.length - 1; i > 0; i--) {
			int j = RANDOM.nextInt(i + 1);
			char t = c[i];
			c[i] = c[j];
			c[j] = t;
		}
		return new String(c);
	}
}

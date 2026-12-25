/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.session;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

import org.junit.Test;

/** 1.8.4 SEC-1624 residue: the role-definition fingerprint (database rows only). Synthetic role names. */
public class RoleDefinitionsTest {

	static Set<String> set(String... s) {
		return new HashSet<String>(Arrays.asList(s));
	}

	final Map<String, Set<String>> parents = new HashMap<String, Set<String>>();

	final Map<String, Set<String>> privs = new HashMap<String, Set<String>>();

	{
		parents.put("Nurse", set("Clinical Base"));
		parents.put("Clinical Base", set("Org: Viewer"));
		privs.put("Nurse", set("Add Observations"));
		privs.put("Clinical Base", set("Get Patients"));
		privs.put("Org: Viewer", set("Get Locations"));
		privs.put("Clerk", set("Add Patients"));
	}

	String fp(String... direct) {
		return RoleDefinitions.fingerprint(RoleDefinitions.ofRows(set(direct), parents, privs));
	}

	@Test
	public void closure_followsInheritance_transitively_andStopsOnCycles() {
		assertEquals(set("nurse", "clinical base", "org: viewer"),
		    RoleDefinitions.closure(set("nurse"), RoleDefinitions.normalise(parents)));
		parents.put("Org: Viewer", set("Nurse")); // a cycle never loops
		assertEquals(3, RoleDefinitions.closure(set("nurse"), RoleDefinitions.normalise(parents)).size());
	}

	@Test
	public void lines_oneRole_perLine_sorted() {
		Set<String> l = RoleDefinitions.ofRows(set("Nurse"), parents, privs);
		assertEquals(set("nurse|add observations|clinical base", "clinical base|get patients|org: viewer",
		    "org: viewer|get locations|"), l);
	}

	@Test
	public void anEditOfAnInheritedRole_changesTheFingerprint_ofItsHoldersOnly() {
		String nurse = fp("Nurse"), clerk = fp("Clerk");
		privs.get("Org: Viewer").remove("Get Locations"); // privilege removed two levels up
		assertNotEquals(nurse, fp("Nurse"));
		assertEquals("a clerk does not inherit it", clerk, fp("Clerk"));
	}

	@Test
	public void inheritedRolesChanged_changesTheFingerprint() {
		String before = fp("Nurse");
		parents.get("Clinical Base").add("Clerk");
		assertNotEquals(before, fp("Nurse"));
		parents.get("Clinical Base").remove("Clerk");
		assertEquals(before, fp("Nurse"));
	}

	@Test
	public void caseAndSpaces_likeTheDatabaseCollation_doNotCount() {
		String before = fp("Nurse");
		assertEquals(before, fp("NURSE "));
		privs.put("nurse", set("ADD OBSERVATIONS"));
		assertEquals("same privilege, other spelling", before, fp("Nurse"));
		assertTrue(RoleDefinitions.fingerprint(RoleDefinitions.ofRows(set(), parents, privs)).matches("[0-9a-f]{64}"));
	}
}

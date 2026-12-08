/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.validator;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

import org.junit.Test;
import org.openmrs.GlobalProperty;

/**
 * BUG-0027: GP row missing → default programs (rule on); GP row present with null / blank / comma-only value → no rule.
 */
public class SingleOpenEnrollmentValidatorTest {

	private static final String EPISODE = "b6a91e34-324c-4a29-b525-438fc91530c9";

	private static final String GENERAL_PLAN = "45c64aec-068c-472c-b023-0182ef898c0a";

	private static final String ONCOLOGY_PLAN = "d15aba8b-07e5-41a1-a3ff-f920549481fb";

	private static GlobalProperty gp(String value) {
		return new GlobalProperty(SingleOpenEnrollmentValidator.GP_PROGRAMS, value);
	}

	private static Set<String> set(String... uuids) {
		return new HashSet<String>(Arrays.asList(uuids));
	}

	@Test
	public void missingRow_usesDefaultPrograms() {
		assertEquals(set(EPISODE, GENERAL_PLAN, ONCOLOGY_PLAN), SingleOpenEnrollmentValidator.programUuids(null));
	}

	@Test
	public void nullValue_noRule() {
		assertTrue(SingleOpenEnrollmentValidator.programUuids(gp(null)).isEmpty());
	}

	@Test
	public void emptyValue_noRule() {
		assertTrue(SingleOpenEnrollmentValidator.programUuids(gp("")).isEmpty());
	}

	@Test
	public void whitespaceValue_noRule() {
		assertTrue(SingleOpenEnrollmentValidator.programUuids(gp("  ")).isEmpty());
	}

	@Test
	public void commaOnly_noRule() {
		assertTrue(SingleOpenEnrollmentValidator.programUuids(gp(",")).isEmpty());
		assertTrue(SingleOpenEnrollmentValidator.programUuids(gp(" , ,")).isEmpty());
	}

	@Test
	public void oneUuid_onlyThatProgram() {
		assertEquals(set(EPISODE), SingleOpenEnrollmentValidator.programUuids(gp(" " + EPISODE + " ")));
	}

	@Test
	public void severalUuids_trimmedAndBlankEntriesSkipped() {
		assertEquals(set(EPISODE, ONCOLOGY_PLAN),
		    SingleOpenEnrollmentValidator.programUuids(gp(EPISODE + " , ," + ONCOLOGY_PLAN + ",")));
	}
}

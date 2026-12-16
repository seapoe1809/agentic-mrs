/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.guard;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import org.junit.Test;
import org.openmrs.api.APIException;

/** BUG-0047: pointcut and the Context-free part of the check (fhir2 / HAPI classes are not on the test classpath). */
public class ImmunizationPerformerGuardTest {

	/** Stand-in with the same method names as org.hl7.fhir.r4.model.Immunization. */
	public static class FakeImmunization {

		private final List<Object> performer;

		public FakeImmunization(Object... performers) {
			performer = new ArrayList<>(Arrays.asList(performers));
		}

		public List<Object> getPerformer() {
			return performer;
		}

		public boolean hasEncounter() {
			return false;
		}
	}

	public static class FakePerformer {

		public boolean hasActor() {
			return false;
		}
	}

	public interface OtherService {

		Object create(Object o);
	}

	private final ImmunizationPerformerGuard guard = new ImmunizationPerformerGuard();

	@Test
	public void rejectsMissingPerformerAndActor() throws Exception {
		assertNotNull(guard.check(new FakeImmunization()));
		assertNotNull(guard.check(new FakeImmunization(new FakePerformer())));
	}

	@Test
	public void leavesSeveralPerformersToFhir2() throws Exception {
		assertNull(guard.check(new FakeImmunization(new FakePerformer(), new FakePerformer())));
	}

	@Test
	public void matchesOnlyFhirImmunizationServiceCreate() throws Exception {
		assertFalse(guard.matches(OtherService.class.getMethod("create", Object.class), OtherService.class));
		assertFalse(guard.matches(Object.class.getMethod("toString"), Object.class));
	}

	@Test
	public void fallsBackToApiExceptionWithoutHapi() {
		assertTrue(ImmunizationPerformerGuard.unprocessable(getClass().getClassLoader(), "x") instanceof APIException);
	}
}

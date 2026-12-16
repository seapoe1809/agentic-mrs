/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.resource;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import org.junit.Test;
import org.openmrs.Encounter;
import org.openmrs.Patient;
import org.openmrs.PatientProgram;
import org.openmrs.module.agenticmrsepisodes.EpisodeEncounter;
import org.openmrs.module.agenticmrsepisodes.api.EpisodeEncounterService;
import org.openmrs.module.agenticmrsepisodes.api.impl.EpisodeEncounterServiceImpl;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;

/** Item 16 (TASK-0038): doSearch honours includeAll=true for patient, episode and encounter searches. */
public class EpisodeEncounterResourceSearchTest {

	private final List<String> calls = new ArrayList<String>();

	private final EpisodeEncounter active = new EpisodeEncounter();

	private final EpisodeEncounter voided = new EpisodeEncounter();

	{
		voided.setVoided(true);
		voided.setVoidReason("moved");
	}

	private final EpisodeEncounterService stubService = new EpisodeEncounterServiceImpl() {

		private List<EpisodeEncounter> rows(String what, boolean includeVoided) {
			calls.add(what + ":" + includeVoided);
			return includeVoided ? Arrays.asList(active, voided) : Arrays.asList(active);
		}

		@Override
		public List<EpisodeEncounter> getByPatient(Patient patient, boolean includeVoided) {
			return rows("patient", includeVoided);
		}

		@Override
		public List<EpisodeEncounter> getByEpisode(PatientProgram episode, boolean includeVoided) {
			return rows("episode", includeVoided);
		}

		@Override
		public List<EpisodeEncounter> getByEncounter(Encounter encounter, boolean includeVoided) {
			return rows("encounter", includeVoided);
		}
	};

	private final EpisodeEncounterResource resource = new EpisodeEncounterResource() {

		@Override
		protected EpisodeEncounterService service() {
			return stubService;
		}

		@Override
		protected PatientProgram findEpisode(String uuid) {
			return new PatientProgram();
		}

		@Override
		protected Encounter findEncounter(String uuid) {
			return new Encounter();
		}

		@Override
		protected Patient findPatient(String uuid) {
			return "missing".equals(uuid) ? null : new Patient();
		}
	};

	@Test
	public void includeAllFlag_onlyExplicitTrueIncludesVoided() {
		assertTrue(EpisodeEncounterResource.includeVoided(Boolean.TRUE));
		assertFalse(EpisodeEncounterResource.includeVoided(Boolean.FALSE));
		assertFalse(EpisodeEncounterResource.includeVoided(null));
	}

	@Test
	public void patientSearch_default_hidesVoided() {
		List<EpisodeEncounter> r = resource.search("p1", null, null, false);
		assertEquals(Arrays.asList("patient:false"), calls);
		assertEquals(1, r.size());
	}

	@Test
	public void patientSearch_includeAll_returnsVoidedLinks() {
		List<EpisodeEncounter> r = resource.search("p1", null, null, true);
		assertEquals(Arrays.asList("patient:true"), calls);
		assertEquals(2, r.size());
		assertTrue(r.get(1).getVoided());
		assertEquals("moved", r.get(1).getVoidReason());
	}

	@Test
	public void episodeAndEncounterSearch_includeAll() {
		resource.search(null, "e1", null, true);
		resource.search(null, null, "x1", true);
		assertEquals(Arrays.asList("episode:true", "encounter:true"), calls);
	}

	@Test
	public void unknownPatient_emptyWithoutServiceCall() {
		assertTrue(resource.search("missing", null, null, true).isEmpty());
		assertTrue(calls.isEmpty());
	}

	@Test(expected = IllegalRequestException.class)
	public void noSearchParameter_isRejected() {
		resource.search(null, null, null, true);
	}
}

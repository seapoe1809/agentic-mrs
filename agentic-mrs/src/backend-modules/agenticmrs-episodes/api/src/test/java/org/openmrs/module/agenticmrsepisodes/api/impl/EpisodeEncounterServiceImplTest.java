/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import static org.junit.Assert.assertEquals;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

import org.junit.Before;
import org.junit.Test;
import org.openmrs.Encounter;
import org.openmrs.Patient;
import org.openmrs.PatientProgram;
import org.openmrs.module.agenticmrsepisodes.EpisodeEncounter;
import org.openmrs.module.agenticmrsepisodes.api.db.EpisodeEncounterDao;

/** Item 16 (TASK-0038): the service passes includeVoided through; the old one-argument methods stay non-voided. */
public class EpisodeEncounterServiceImplTest {

	private final List<String> calls = new ArrayList<String>();

	private EpisodeEncounterServiceImpl service;

	@Before
	public void setUp() {
		service = new EpisodeEncounterServiceImpl();
		service.setDao(new EpisodeEncounterDao() {

			@Override
			public List<EpisodeEncounter> getByPatient(Patient patient, boolean includeVoided) {
				calls.add("patient:" + includeVoided);
				return Collections.emptyList();
			}

			@Override
			public List<EpisodeEncounter> getByEpisode(PatientProgram episode, boolean includeVoided) {
				calls.add("episode:" + includeVoided);
				return Collections.emptyList();
			}

			@Override
			public List<EpisodeEncounter> getByEncounter(Encounter encounter, boolean includeVoided) {
				calls.add("encounter:" + includeVoided);
				return Collections.emptyList();
			}
		});
	}

	@Test
	public void oneArgumentMethods_excludeVoided() {
		service.getByPatient(new Patient());
		service.getByEpisode(new PatientProgram());
		service.getByEncounter(new Encounter());
		assertEquals(java.util.Arrays.asList("patient:false", "episode:false", "encounter:false"), calls);
	}

	@Test
	public void includeVoided_isPassedThrough() {
		service.getByPatient(new Patient(), true);
		service.getByEpisode(new PatientProgram(), true);
		service.getByEncounter(new Encounter(), true);
		assertEquals(java.util.Arrays.asList("patient:true", "episode:true", "encounter:true"), calls);
	}
}

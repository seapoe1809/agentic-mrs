/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes;

import javax.persistence.Column;
import javax.persistence.Entity;
import javax.persistence.GeneratedValue;
import javax.persistence.GenerationType;
import javax.persistence.Id;
import javax.persistence.JoinColumn;
import javax.persistence.ManyToOne;
import javax.persistence.Table;

import org.openmrs.BaseOpenmrsData;
import org.openmrs.Encounter;
import org.openmrs.PatientProgram;

/**
 * Links an encounter to an episode of care. The episode is a core PatientProgram (program "Episode of care"),
 * which fhir2 already exposes as FHIR EpisodeOfCare; this row is the FHIR Encounter.episodeOfCare reference
 * that core has no column for (ADR 0009). PHI: it says which encounters belong to which episode of a patient.
 */
@Entity
@Table(name = "agenticmrs_episode_encounter")
public class EpisodeEncounter extends BaseOpenmrsData {

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	@Column(name = "episode_encounter_id")
	private Integer id;

	@ManyToOne(optional = false)
	@JoinColumn(name = "patient_program_id", nullable = false)
	private PatientProgram episode;

	@ManyToOne(optional = false)
	@JoinColumn(name = "encounter_id", nullable = false)
	private Encounter encounter;

	@Override
	public Integer getId() {
		return id;
	}

	@Override
	public void setId(Integer id) {
		this.id = id;
	}

	public PatientProgram getEpisode() {
		return episode;
	}

	public void setEpisode(PatientProgram episode) {
		this.episode = episode;
	}

	public Encounter getEncounter() {
		return encounter;
	}

	public void setEncounter(Encounter encounter) {
		this.encounter = encounter;
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import java.util.Date;
import java.util.List;

import org.openmrs.Encounter;
import org.openmrs.Patient;
import org.openmrs.PatientProgram;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.impl.BaseOpenmrsService;
import org.openmrs.module.agenticmrsepisodes.EpisodeEncounter;
import org.openmrs.module.agenticmrsepisodes.api.EpisodeEncounterService;
import org.openmrs.module.agenticmrsepisodes.api.db.EpisodeEncounterDao;

public class EpisodeEncounterServiceImpl extends BaseOpenmrsService implements EpisodeEncounterService {

	private EpisodeEncounterDao dao;

	public void setDao(EpisodeEncounterDao dao) {
		this.dao = dao;
	}

	@Override
	public EpisodeEncounter getByUuid(String uuid) {
		return dao.getByUuid(uuid);
	}

	@Override
	public List<EpisodeEncounter> getByPatient(Patient patient) {
		return dao.getByPatient(patient);
	}

	@Override
	public List<EpisodeEncounter> getByEpisode(PatientProgram episode) {
		return dao.getByEpisode(episode);
	}

	@Override
	public List<EpisodeEncounter> getByEncounter(Encounter encounter) {
		return dao.getByEncounter(encounter);
	}

	@Override
	public List<EpisodeEncounter> getByPatient(Patient patient, boolean includeVoided) {
		return dao.getByPatient(patient, includeVoided);
	}

	@Override
	public List<EpisodeEncounter> getByEpisode(PatientProgram episode, boolean includeVoided) {
		return dao.getByEpisode(episode, includeVoided);
	}

	@Override
	public List<EpisodeEncounter> getByEncounter(Encounter encounter, boolean includeVoided) {
		return dao.getByEncounter(encounter, includeVoided);
	}

	@Override
	public EpisodeEncounter saveEpisodeEncounter(EpisodeEncounter link) {
		if (link.getEpisode() == null || link.getEncounter() == null) {
			throw new ValidationException("episode and encounter are required");
		}
		if (Boolean.TRUE.equals(link.getEpisode().getVoided()) || Boolean.TRUE.equals(link.getEncounter().getVoided())) {
			throw new ValidationException("cannot link a voided episode or encounter");
		}
		if (link.getEncounter().getPatient() == null
		        || !link.getEpisode().getPatient().getPatientId().equals(link.getEncounter().getPatient().getPatientId())) {
			throw new ValidationException("episode and encounter belong to different patients");
		}
		if (link.getId() == null) {
			EpisodeEncounter existing = dao.getByPair(link.getEpisode(), link.getEncounter());
			if (existing != null) {
				if (Boolean.TRUE.equals(existing.getVoided())) {
					existing.setVoided(false);
					existing.setVoidedBy(null);
					existing.setDateVoided(null);
					existing.setVoidReason(null);
					existing.setChangedBy(Context.getAuthenticatedUser());
					existing.setDateChanged(new Date());
					return dao.save(existing);
				}
				return existing;
			}
		}
		return dao.save(link);
	}

	@Override
	public EpisodeEncounter voidEpisodeEncounter(EpisodeEncounter link, String reason) {
		if (Boolean.TRUE.equals(link.getVoided())) {
			return link;
		}
		link.setVoided(true);
		link.setVoidedBy(Context.getAuthenticatedUser());
		link.setDateVoided(new Date());
		link.setVoidReason(reason == null || reason.isEmpty() ? "unlinked" : reason);
		return dao.save(link);
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.db;

import java.util.List;

import org.openmrs.Encounter;
import org.openmrs.Patient;
import org.openmrs.PatientProgram;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.EpisodeEncounter;

/** Hibernate DAO for agenticmrs_episode_encounter. HQL only; parameters bound, never concatenated. */
public class EpisodeEncounterDao {

	private DbSessionFactory sessionFactory;

	public void setSessionFactory(DbSessionFactory sessionFactory) {
		this.sessionFactory = sessionFactory;
	}

	public EpisodeEncounter getByUuid(String uuid) {
		return (EpisodeEncounter) sessionFactory.getCurrentSession()
		        .createQuery("from EpisodeEncounter l where l.uuid = :uuid").setParameter("uuid", uuid).uniqueResult();
	}

	@SuppressWarnings("unchecked")
	public List<EpisodeEncounter> getByPatient(Patient patient) {
		return sessionFactory.getCurrentSession()
		        .createQuery("from EpisodeEncounter l where l.voided = false and l.episode.patient = :p "
		                + "order by l.encounter.encounterDatetime desc")
		        .setParameter("p", patient).list();
	}

	@SuppressWarnings("unchecked")
	public List<EpisodeEncounter> getByEpisode(PatientProgram episode) {
		return sessionFactory.getCurrentSession()
		        .createQuery("from EpisodeEncounter l where l.voided = false and l.episode = :e "
		                + "order by l.encounter.encounterDatetime desc")
		        .setParameter("e", episode).list();
	}

	@SuppressWarnings("unchecked")
	public List<EpisodeEncounter> getByEncounter(Encounter encounter) {
		return sessionFactory.getCurrentSession()
		        .createQuery("from EpisodeEncounter l where l.voided = false and l.encounter = :enc")
		        .setParameter("enc", encounter).list();
	}

	public EpisodeEncounter getByPair(PatientProgram episode, Encounter encounter) {
		return (EpisodeEncounter) sessionFactory.getCurrentSession()
		        .createQuery("from EpisodeEncounter l where l.episode = :e and l.encounter = :enc")
		        .setParameter("e", episode).setParameter("enc", encounter).uniqueResult();
	}

	public EpisodeEncounter save(EpisodeEncounter link) {
		sessionFactory.getCurrentSession().saveOrUpdate(link);
		return link;
	}
}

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

	public List<EpisodeEncounter> getByPatient(Patient patient) {
		return getByPatient(patient, false);
	}

	public List<EpisodeEncounter> getByEpisode(PatientProgram episode) {
		return getByEpisode(episode, false);
	}

	public List<EpisodeEncounter> getByEncounter(Encounter encounter) {
		return getByEncounter(encounter, false);
	}

	/** Item 16 (TASK-0038): includeVoided=true also returns voided links (move history); newest change first. */
	@SuppressWarnings("unchecked")
	public List<EpisodeEncounter> getByPatient(Patient patient, boolean includeVoided) {
		return sessionFactory.getCurrentSession().createQuery(hql("l.episode.patient = :p", includeVoided, true))
		        .setParameter("p", patient).list();
	}

	@SuppressWarnings("unchecked")
	public List<EpisodeEncounter> getByEpisode(PatientProgram episode, boolean includeVoided) {
		return sessionFactory.getCurrentSession().createQuery(hql("l.episode = :e", includeVoided, true))
		        .setParameter("e", episode).list();
	}

	@SuppressWarnings("unchecked")
	public List<EpisodeEncounter> getByEncounter(Encounter encounter, boolean includeVoided) {
		return sessionFactory.getCurrentSession().createQuery(hql("l.encounter = :enc", includeVoided, false))
		        .setParameter("enc", encounter).list();
	}

	/**
	 * Builds the search HQL from fixed fragments only (no user input is concatenated). Default (includeVoided=false)
	 * keeps the original queries exactly. With voided rows the encounter-date order is kept and ties (same encounter,
	 * moved between episodes) are ordered by dateCreated so the history reads in order.
	 */
	static String hql(String condition, boolean includeVoided, boolean orderByEncounterDate) {
		StringBuilder q = new StringBuilder("from EpisodeEncounter l where ");
		if (!includeVoided) {
			q.append("l.voided = false and ");
		}
		q.append(condition);
		if (orderByEncounterDate) {
			q.append(" order by l.encounter.encounterDatetime desc");
			if (includeVoided) {
				q.append(", l.dateCreated desc");
			}
		} else if (includeVoided) {
			q.append(" order by l.dateCreated desc");
		}
		return q.toString();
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

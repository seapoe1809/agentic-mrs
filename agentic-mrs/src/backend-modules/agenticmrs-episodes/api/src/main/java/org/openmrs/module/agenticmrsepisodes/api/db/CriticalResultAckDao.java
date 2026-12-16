/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.db;

import java.util.Collection;
import java.util.Collections;
import java.util.Date;
import java.util.List;

import org.hibernate.Query;
import org.openmrs.Concept;
import org.openmrs.Location;
import org.openmrs.Obs;
import org.openmrs.Person;
import org.openmrs.User;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.CriticalResultAck;

/** Hibernate DAO for agenticmrs_critical_result_ack and the critical-obs reads. HQL only; parameters bound. */
public class CriticalResultAckDao {

	private DbSessionFactory sessionFactory;

	public void setSessionFactory(DbSessionFactory sessionFactory) {
		this.sessionFactory = sessionFactory;
	}

	public CriticalResultAck getByUuid(String uuid) {
		return (CriticalResultAck) sessionFactory.getCurrentSession()
		        .createQuery("from CriticalResultAck a where a.uuid = :uuid").setParameter("uuid", uuid).uniqueResult();
	}

	/** The one row for (obs, user), voided or not (unique key agenticmrs_critical_result_ack_obs_user). */
	public CriticalResultAck getByObsAndUser(Obs obs, User user) {
		return (CriticalResultAck) sessionFactory.getCurrentSession()
		        .createQuery("from CriticalResultAck a where a.obs = :o and a.acknowledgedBy = :u").setParameter("o", obs)
		        .setParameter("u", user).uniqueResult();
	}

	@SuppressWarnings("unchecked")
	public List<CriticalResultAck> getByObs(Obs obs, boolean includeVoided) {
		return sessionFactory.getCurrentSession().createQuery(ackHql("a.obs = :o", includeVoided)).setParameter("o", obs)
		        .list();
	}

	@SuppressWarnings("unchecked")
	public List<CriticalResultAck> getByPerson(Person person, boolean includeVoided) {
		return sessionFactory.getCurrentSession().createQuery(ackHql("a.obs.person = :p", includeVoided))
		        .setParameter("p", person).list();
	}

	/** Active acknowledgements of any of the given obs, oldest first. */
	@SuppressWarnings("unchecked")
	public List<CriticalResultAck> getActiveByObs(Collection<Obs> obs) {
		if (obs == null || obs.isEmpty()) {
			return Collections.emptyList();
		}
		return sessionFactory.getCurrentSession()
		        .createQuery("from CriticalResultAck a where a.voided = false and a.obs in (:obs) order by a.dateAcknowledged")
		        .setParameterList("obs", obs).list();
	}

	/**
	 * Lab-only filter (TASK-0043, category=laboratory): concept class Test or LabSet, or the obs is the result of a
	 * "Test Order". Vital signs and BMI (concept class Finding, never order-linked) fall out.
	 */
	public static final List<String> LAB_CONCEPT_CLASS_UUIDS = Collections.unmodifiableList(java.util.Arrays.asList(
	    "8d4907b2-c2cc-11de-8d13-0010c6dffd0f", // Test
	    "8d492026-c2cc-11de-8d13-0010c6dffd0f")); // LabSet

	/** Core "Test Order" order type (lab orders in O3). */
	public static final String TEST_ORDER_TYPE_UUID = "52a447d3-a64a-11e3-9aeb-50e549534c5e";

	/** Fixed HQL fragments for the lab-only filter (joins go after "from Obs o", the condition into the where clause). */
	static final String LAB_JOINS = " left join o.order lo left join lo.orderType lot";

	/** Per-patient lab-only query head (a fixed string: "select o from Obs o" plus {@link #LAB_JOINS}). */
	static final String LAB_FROM = "select o from Obs o left join o.order lo left join lo.orderType lot";

	static final String LAB_CONDITION = " and (o.concept.conceptClass.uuid in (:labClasses) or lot.uuid = :labOrderType)";

	/** Non-voided obs of the person whose interpretation is one of the given (critical) values, newest first. */
	public List<Obs> getCriticalObs(Person person, Collection<Obs.Interpretation> interpretations, Date since) {
		return getCriticalObs(person, interpretations, since, false);
	}

	/** As {@link #getCriticalObs(Person, Collection, Date)}; labOnly = only laboratory results (TASK-0043). */
	@SuppressWarnings("unchecked")
	public List<Obs> getCriticalObs(Person person, Collection<Obs.Interpretation> interpretations, Date since,
	        boolean labOnly) {
		Query q = sessionFactory.getCurrentSession().createQuery(criticalObsHql(since != null, labOnly))
		        .setParameter("p", person).setParameterList("crit", interpretations);
		if (since != null) {
			q.setParameter("since", since);
		}
		if (labOnly) {
			bindLab(q);
		}
		return q.list();
	}

	static void bindLab(Query q) {
		q.setParameterList("labClasses", LAB_CONCEPT_CLASS_UUIDS).setParameter("labOrderType", TEST_ORDER_TYPE_UUID);
	}

	/**
	 * Critical obs across patients (TASK-0040, Today tile), newest first, paged in the DB. Non-voided obs of non-voided
	 * persons; optional window, location (obs or encounter location in the given set) and ack status filter.
	 *
	 * @param status "unacknowledged", "acknowledged" or "all" (already normalised by the service)
	 */
	@SuppressWarnings("unchecked")
	public List<Obs> getCriticalObsAcross(Collection<Obs.Interpretation> interpretations, Date since,
	        Collection<Location> locations, String status, boolean labOnly, int startIndex, int limit) {
		Query q = acrossQuery(false, interpretations, since, locations, status, labOnly);
		q.setFirstResult(Math.max(0, startIndex));
		if (limit > 0) {
			q.setMaxResults(limit);
		}
		return q.list();
	}

	/** Row count for {@link #getCriticalObsAcross} (same filters, no paging). */
	public long countCriticalObsAcross(Collection<Obs.Interpretation> interpretations, Date since,
	        Collection<Location> locations, String status, boolean labOnly) {
		Number n = (Number) acrossQuery(true, interpretations, since, locations, status, labOnly).uniqueResult();
		return n == null ? 0L : n.longValue();
	}

	private Query acrossQuery(boolean count, Collection<Obs.Interpretation> interpretations, Date since,
	        Collection<Location> locations, String status, boolean labOnly) {
		boolean withLocations = locations != null && !locations.isEmpty();
		Query q = sessionFactory.getCurrentSession()
		        .createQuery(criticalObsAcrossHql(count, since != null, withLocations, status, labOnly))
		        .setParameterList("crit", interpretations);
		if (labOnly) {
			bindLab(q);
		}
		if (since != null) {
			q.setParameter("since", since);
		}
		if (withLocations) {
			q.setParameterList("locs", locations);
		}
		return q;
	}

	/** The newest non-voided obs of this concept for the person (for "later result" context). */
	public Obs getNewestObs(Person person, Concept concept) {
		return (Obs) sessionFactory.getCurrentSession()
		        .createQuery("from Obs o where o.person = :p and o.concept = :c and o.voided = false "
		                + "order by o.obsDatetime desc, o.obsId desc")
		        .setParameter("p", person).setParameter("c", concept).setMaxResults(1).uniqueResult();
	}

	public CriticalResultAck save(CriticalResultAck ack) {
		sessionFactory.getCurrentSession().saveOrUpdate(ack);
		return ack;
	}

	/** Fixed fragments only (no user input is concatenated). */
	static String ackHql(String condition, boolean includeVoided) {
		return "from CriticalResultAck a where " + (includeVoided ? "" : "a.voided = false and ") + condition
		        + " order by a.dateAcknowledged desc";
	}

	/** Fixed fragments only; status is one of the three normalised values (anything else = no ack filter). */
	static String criticalObsAcrossHql(boolean count, boolean withSince, boolean withLocations, String status) {
		return criticalObsAcrossHql(count, withSince, withLocations, status, false);
	}

	static String criticalObsAcrossHql(boolean count, boolean withSince, boolean withLocations, String status,
	        boolean labOnly) {
		String ackExists = "exists (select a.id from CriticalResultAck a where a.obs = o and a.voided = false)";
		return (count ? "select count(o) " : "select o ") + "from Obs o left join o.encounter e"
		        + (labOnly ? LAB_JOINS : "") + " "
		        + "where o.voided = false and o.person.personVoided = false and o.interpretation in (:crit)"
		        + (withSince ? " and o.obsDatetime >= :since" : "")
		        + (labOnly ? LAB_CONDITION : "")
		        + (withLocations ? " and (o.location in (:locs) or e.location in (:locs))" : "")
		        + ("unacknowledged".equals(status) ? " and not " + ackExists : "")
		        + ("acknowledged".equals(status) ? " and " + ackExists : "")
		        + (count ? "" : " order by o.obsDatetime desc, o.obsId desc");
	}

	static String criticalObsHql(boolean withSince) {
		return criticalObsHql(withSince, false);
	}

	static String criticalObsHql(boolean withSince, boolean labOnly) {
		return (labOnly ? LAB_FROM : "from Obs o")
		        + " where o.person = :p and o.voided = false and o.interpretation in (:crit)"
		        + (withSince ? " and o.obsDatetime >= :since" : "") + (labOnly ? LAB_CONDITION : "")
		        + " order by o.obsDatetime desc, o.obsId desc";
	}
}

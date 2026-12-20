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
import java.util.List;

import org.hibernate.LockOptions;
import org.hibernate.Query;
import org.hibernate.exception.ConstraintViolationException;
import org.openmrs.Encounter;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.Consult;
import org.openmrs.module.agenticmrsepisodes.ConsultEvent;

/**
 * Hibernate DAO for agenticmrs_consult(_event) and the service-membership look-up (TASK-0072). HQL with bound values
 * only; every query text is a fixed fragment chosen by flags (no request text is concatenated). The shared look-ups
 * (any object by uuid, providers / users of a person, roles, name search) are in {@link PendingOrderDao}.
 */
public class ConsultDao {

	/** Which list a query serves. */
	public enum Party {
		ASSIGNEE, REQUESTER, PATIENT
	}

	private DbSessionFactory sessionFactory;

	public void setSessionFactory(DbSessionFactory sessionFactory) {
		this.sessionFactory = sessionFactory;
	}

	public Consult getByUuid(String uuid) {
		return (Consult) sessionFactory.getCurrentSession().createQuery("from Consult c where c.uuid = :u")
		        .setParameter("u", uuid).uniqueResult();
	}

	/** Re-reads the row with SELECT ... FOR UPDATE, so two concurrent transitions run one after the other. */
	public Consult lock(Consult c) {
		if (c.getId() != null) {
			sessionFactory.getCurrentSession().refresh(c, LockOptions.UPGRADE);
		}
		return c;
	}

	public Consult save(Consult c) {
		sessionFactory.getCurrentSession().saveOrUpdate(c);
		return c;
	}

	/** Save + flush, so a unique-key violation (SEC-1504 a) surfaces inside the service call, not at commit. */
	public Consult saveAndFlush(Consult c) {
		save(c);
		sessionFactory.getCurrentSession().flush();
		return c;
	}

	/** The unique index on response_encounter_id (changeSet agenticmrsepisodes-20261219-19-consult-response-unique). */
	public static final String RESPONSE_UNIQUE = "agenticmrs_consult_response_encounter_uq";

	/**
	 * True if {@code t} (or a cause) is the violation of {@link #RESPONSE_UNIQUE}: Hibernate's constraint name, or the
	 * driver message (MariaDB: "Duplicate entry '..' for key 'agenticmrs_consult_response_encounter_uq'").
	 */
	public static boolean isDuplicateResponse(Throwable t) {
		int depth = 0;
		for (Throwable x = t; x != null && depth < 20; x = x.getCause() == x ? null : x.getCause(), depth++) {
			if (x instanceof ConstraintViolationException) {
				String n = ((ConstraintViolationException) x).getConstraintName();
				if (n != null && n.toLowerCase().contains(RESPONSE_UNIQUE)) {
					return true;
				}
			}
			String m = x.getMessage();
			if (m != null && m.toLowerCase().contains(RESPONSE_UNIQUE)) {
				return true;
			}
		}
		return false;
	}

	public ConsultEvent saveEvent(ConsultEvent e) {
		sessionFactory.getCurrentSession().save(e);
		return e;
	}

	@SuppressWarnings("unchecked")
	public List<ConsultEvent> getEvents(Consult c) {
		return sessionFactory.getCurrentSession()
		        .createQuery("from ConsultEvent e where e.consult = :c order by e.dateOccurred asc, e.id asc")
		        .setParameter("c", c).list();
	}

	/** Another non-voided consult already answered with this encounter (one note answers one consult). */
	public Consult getByResponseEncounter(Encounter e) {
		return (Consult) sessionFactory.getCurrentSession()
		        .createQuery("from Consult c where c.responseEncounter = :e and c.voided = false order by c.id")
		        .setParameter("e", e).setMaxResults(1).uniqueResult();
	}

	/**
	 * Service memberships: the non-voided values of the provider attribute type {@code attributeTypeUuid} on
	 * {@code providers} (each value = a service concept uuid; ADR 0017).
	 */
	@SuppressWarnings("unchecked")
	public List<String> getServiceMemberships(Collection<Provider> providers, String attributeTypeUuid) {
		if (providers == null || providers.isEmpty() || attributeTypeUuid == null) {
			return Collections.emptyList();
		}
		return sessionFactory.getCurrentSession()
		        .createQuery(MEMBERSHIP_HQL).setParameterList("p", providers).setParameter("t", attributeTypeUuid).list();
	}

	static final String MEMBERSHIP_HQL = "select distinct a.valueReference from ProviderAttribute a join a.attributeType t"
	        + " where a.provider in (:p) and a.voided = false and t.uuid = :t and t.retired = false";

	/**
	 * @param mine ASSIGNEE: true if the caller has providers (bound as :mine)
	 * @param services ASSIGNEE: true if the caller belongs to services (concept uuids bound as :svc)
	 */
	static String listHql(boolean count, Party party, boolean statuses, boolean mine, boolean services) {
		String who;
		if (party == Party.ASSIGNEE) {
			// the caller's own requests never appear in their inbox (nobody answers their own consult)
			String a = mine ? "c.assignee in (:mine)" : null;
			String s = services ? "(c.assignee is null and sc.uuid in (:svc))" : null;
			who = "c.requestedBy <> :me and (" + (a != null && s != null ? a + " or " + s : a != null ? a : s) + ")";
		} else if (party == Party.REQUESTER) {
			who = "c.requestedBy = :me";
		} else {
			who = "c.patient = :who";
		}
		// the inbox is a work queue (oldest first); the other lists show the newest first
		String order = party == Party.ASSIGNEE ? " order by c.dateRequested asc, c.id asc"
		        : " order by c.dateRequested desc, c.id desc";
		// SEC-1504 (d): a voided patient's consults are not listed
		return (count ? "select count(c) " : "select c ") + "from Consult c join c.patient pt left join c.serviceConcept sc"
		        + " where c.voided = false and pt.voided = false and " + who + (statuses ? " and c.status in (:st)" : "") + (count ? "" : order);
	}

	private Query listQuery(boolean count, Party party, User me, Collection<Provider> mine, Collection<String> services,
	        Object patient, Collection<String> statuses) {
		boolean st = statuses != null && !statuses.isEmpty();
		boolean m = mine != null && !mine.isEmpty();
		boolean s = services != null && !services.isEmpty();
		Query q = sessionFactory.getCurrentSession().createQuery(listHql(count, party, st, m, s));
		if (party == Party.PATIENT) {
			q.setParameter("who", patient);
		} else {
			q.setParameter("me", me);
		}
		if (party == Party.ASSIGNEE) {
			if (m) {
				q.setParameterList("mine", mine);
			}
			if (s) {
				q.setParameterList("svc", services);
			}
		}
		if (st) {
			q.setParameterList("st", statuses);
		}
		return q;
	}

	/**
	 * ASSIGNEE: {@code me} + at least one of {@code mine} / {@code services} non-empty (the caller checks); REQUESTER:
	 * {@code me}; PATIENT: {@code patient}.
	 */
	@SuppressWarnings("unchecked")
	public List<Consult> list(Party party, User me, Collection<Provider> mine, Collection<String> services, Object patient,
	        Collection<String> statuses, int start, int limit) {
		Query q = listQuery(false, party, me, mine, services, patient, statuses);
		q.setFirstResult(Math.max(0, start));
		if (limit > 0) {
			q.setMaxResults(limit);
		}
		return q.list();
	}

	public long count(Party party, User me, Collection<Provider> mine, Collection<String> services, Object patient,
	        Collection<String> statuses) {
		Number n = (Number) listQuery(true, party, me, mine, services, patient, statuses).uniqueResult();
		return n == null ? 0L : n.longValue();
	}
}

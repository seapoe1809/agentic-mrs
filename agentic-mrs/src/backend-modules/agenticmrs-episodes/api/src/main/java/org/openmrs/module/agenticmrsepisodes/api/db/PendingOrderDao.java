/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.db;

import java.util.Collection;
import java.util.List;

import org.hibernate.LockOptions;
import org.hibernate.Query;
import org.openmrs.EncounterRole;
import org.openmrs.Person;
import org.openmrs.Provider;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.Visit;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.PendingOrder;
import org.openmrs.module.agenticmrsepisodes.PendingOrderEvent;

/** Hibernate DAO for agenticmrs_pending_order(_event) and the cosigner look-ups (TASK-0070). HQL only, values bound. */
public class PendingOrderDao {

	/** Which list a query serves; each is a fixed HQL fragment (no request text is concatenated). */
	public enum Party {
		COSIGNER, SUBMITTER, PATIENT
	}

	private DbSessionFactory sessionFactory;

	public void setSessionFactory(DbSessionFactory sessionFactory) {
		this.sessionFactory = sessionFactory;
	}

	public PendingOrder getByUuid(String uuid) {
		return (PendingOrder) sessionFactory.getCurrentSession().createQuery("from PendingOrder p where p.uuid = :u")
		        .setParameter("u", uuid).uniqueResult();
	}

	/** Re-reads the row with SELECT ... FOR UPDATE, so two concurrent cosign / return calls run one after the other. */
	public PendingOrder lock(PendingOrder p) {
		if (p.getId() != null) {
			sessionFactory.getCurrentSession().refresh(p, LockOptions.UPGRADE);
		}
		return p;
	}

	/** Any OpenMRS object by uuid (patient, visit, location, provider, encounter role, drug, concept ...). */
	public <T> T find(Class<T> type, String uuid) {
		if (uuid == null) {
			return null;
		}
		return type.cast(sessionFactory.getCurrentSession()
		        .createQuery("from " + type.getName() + " x where x.uuid = :u").setParameter("u", uuid).uniqueResult());
	}

	public PendingOrder save(PendingOrder p) {
		sessionFactory.getCurrentSession().saveOrUpdate(p);
		return p;
	}

	public PendingOrderEvent saveEvent(PendingOrderEvent e) {
		sessionFactory.getCurrentSession().save(e);
		return e;
	}

	@SuppressWarnings("unchecked")
	public List<PendingOrderEvent> getEvents(PendingOrder p) {
		return sessionFactory.getCurrentSession()
		        .createQuery("from PendingOrderEvent e where e.pendingOrder = :p order by e.dateOccurred asc, e.id asc")
		        .setParameter("p", p).list();
	}

	static String listHql(boolean count, Party party, boolean statuses) {
		String who;
		if (party == Party.COSIGNER) {
			who = "p.cosigner in (:who)";
		} else if (party == Party.SUBMITTER) {
			who = "p.submittedBy = :who";
		} else {
			who = "p.patient = :who";
		}
		// the cosign inbox is a work queue (oldest first); the other lists show the newest first
		String order = party == Party.COSIGNER ? " order by p.dateSubmitted asc, p.id asc"
		        : " order by p.dateSubmitted desc, p.id desc";
		return (count ? "select count(p) " : "select p ") + "from PendingOrder p where p.voided = false and " + who
		        + (statuses ? " and p.status in (:st)" : "") + (count ? "" : order);
	}

	private Query listQuery(boolean count, Party party, Object who, Collection<String> statuses) {
		boolean st = statuses != null && !statuses.isEmpty();
		Query q = sessionFactory.getCurrentSession().createQuery(listHql(count, party, st));
		if (who instanceof Collection) {
			q.setParameterList("who", (Collection<?>) who);
		} else {
			q.setParameter("who", who);
		}
		if (st) {
			q.setParameterList("st", statuses);
		}
		return q;
	}

	/**
	 * @param who COSIGNER: a non-empty collection of providers; SUBMITTER: a user; PATIENT: a patient
	 */
	@SuppressWarnings("unchecked")
	public List<PendingOrder> list(Party party, Object who, Collection<String> statuses, int start, int limit) {
		Query q = listQuery(false, party, who, statuses);
		q.setFirstResult(Math.max(0, start));
		if (limit > 0) {
			q.setMaxResults(limit);
		}
		return q.list();
	}

	public long count(Party party, Object who, Collection<String> statuses) {
		Number n = (Number) listQuery(true, party, who, statuses).uniqueResult();
		return n == null ? 0L : n.longValue();
	}

	/** Non-retired providers of a person, oldest first. */
	@SuppressWarnings("unchecked")
	public List<Provider> getProvidersOf(Person person) {
		return sessionFactory.getCurrentSession()
		        .createQuery("from Provider p where p.person = :p and p.retired = false order by p.providerId")
		        .setParameter("p", person).list();
	}

	/** Non-retired users of a person. */
	@SuppressWarnings("unchecked")
	public List<User> getUsersOf(Person person) {
		return sessionFactory.getCurrentSession()
		        .createQuery("from User u where u.person = :p and u.retired = false order by u.userId")
		        .setParameter("p", person).list();
	}

	@SuppressWarnings("unchecked")
	public List<Role> getAllRoles() {
		return sessionFactory.getCurrentSession().createQuery("from Role r").list();
	}

	/**
	 * Cosigner candidates by name prefix (lower-cased {@code prefix}), one row per matching name: providers that are
	 * not retired, whose person has a non-retired user holding one of {@code roleA} AND one of {@code roleB} (role
	 * names; null = no condition, e.g. the privilege comes from the Authenticated role). Ordered by family then given
	 * name. The caller de-duplicates and re-checks each user's privileges.
	 *
	 * @param byFamily true = family name prefix; false = given name prefix
	 */
	@SuppressWarnings("unchecked")
	public List<Provider> searchCosignerCandidates(String prefix, boolean byFamily, Collection<String> roleA,
	        Collection<String> roleB, int max) {
		Query q = sessionFactory.getCurrentSession().createQuery(candidateHql(byFamily, roleA != null, roleB != null));
		q.setParameter("q", prefix + "%");
		if (roleA != null) {
			q.setParameterList("ra", roleA);
		}
		if (roleB != null) {
			q.setParameterList("rb", roleB);
		}
		q.setMaxResults(max);
		return q.list();
	}

	static String candidateHql(boolean byFamily, boolean roleA, boolean roleB) {
		return "select p from Provider p join p.person per join per.names n, User u"
		        + " where p.retired = false and n.voided = false and u.person = per and u.retired = false"
		        + (byFamily ? " and lower(n.familyName) like :q" : " and lower(n.givenName) like :q")
		        + (roleA ? " and exists (select ra.role from User ua join ua.roles ra where ua = u and ra.role in (:ra))" : "")
		        + (roleB ? " and exists (select rb.role from User ub join ub.roles rb where ub = u and rb.role in (:rb))" : "")
		        + " order by n.familyName, n.givenName, p.providerId";
	}

	/** A non-retired encounter role by exact name (TASK-0071: "Supervising provider" when its GP is blank). */
	public EncounterRole getEncounterRoleByName(String name) {
		return (EncounterRole) sessionFactory.getCurrentSession()
		        .createQuery("from EncounterRole r where r.name = :n and r.retired = false order by r.encounterRoleId")
		        .setParameter("n", name).setMaxResults(1).uniqueResult();
	}

	/** Providers on the visit's encounters, newest encounter first (the default cosigner = the visit's doctor). */
	@SuppressWarnings("unchecked")
	public List<Provider> getVisitProviders(Visit visit) {
		return sessionFactory.getCurrentSession()
		        .createQuery("select ep.provider from EncounterProvider ep join ep.encounter e where e.visit = :v"
		                + " and e.voided = false and ep.voided = false order by e.encounterDatetime desc, e.encounterId desc")
		        .setParameter("v", visit).setMaxResults(50).list();
	}
}

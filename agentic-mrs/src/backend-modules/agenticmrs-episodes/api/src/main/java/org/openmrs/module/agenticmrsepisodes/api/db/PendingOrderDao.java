/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.db;

import java.util.Collection;
import java.util.Date;
import java.util.List;

import org.hibernate.LockOptions;
import org.hibernate.Query;
import org.hibernate.SQLQuery;
import org.hibernate.type.StandardBasicTypes;
import org.openmrs.Encounter;
import org.openmrs.EncounterRole;
import org.openmrs.Person;
import org.openmrs.Provider;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.Visit;
import org.openmrs.api.db.hibernate.DbSession;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.PendingOrder;
import org.openmrs.module.agenticmrsepisodes.PendingOrderEvent;

/**
 * Hibernate DAO for agenticmrs_pending_order(_event) and the cosigner look-ups (TASK-0070). HQL with bound values, plus
 * one fixed native SELECT on core's user_property (BUG-0311, {@link #USER_PROPERTY_SQL}).
 */
public class PendingOrderDao {

	/** Which list a query serves; each is a fixed HQL fragment (no request text is concatenated). */
	public enum Party {
		COSIGNER, SUBMITTER, PATIENT
	}

	private DbSessionFactory sessionFactory;

	public void setSessionFactory(DbSessionFactory sessionFactory) {
		this.sessionFactory = sessionFactory;
	}

	/** Fixed text, values bound; (user_id, property) is the primary key, so at most one row. */
	static final String USER_PROPERTY_SQL = "select property_value from user_property where user_id = :u and property = :k";

	/**
	 * BUG-0311: one user property as it is in the database now. The User held by a signed-in session
	 * ({@code Context.getAuthenticatedUser()}) is the copy loaded at sign-in, so a property changed or cleared in another
	 * session is not on it. This SELECT bypasses that copy, the Hibernate session and the second-level cache; it does not
	 * need Get Users (UserService.getUser does) and does not touch the session's UserContext. The synchronized query
	 * space makes Hibernate flush pending user_property writes of this transaction first (read your own write).
	 *
	 * @return the value, or null if the user has no such property (or the user is not saved yet)
	 */
	public String getUserPropertyValue(User user, String key) {
		if (user == null || user.getUserId() == null || key == null) {
			return null;
		}
		SQLQuery<?> q = sessionFactory.getCurrentSession().createSQLQuery(USER_PROPERTY_SQL);
		q.addScalar("property_value", StandardBasicTypes.STRING);
		q.addSynchronizedQuerySpace("user_property");
		q.setParameter("u", user.getUserId());
		q.setParameter("k", key);
		Object v = q.uniqueResult();
		return v == null ? null : v.toString();
	}

	/**
	 * BUG-0311: the user as it is in the database now, attached to this request's Hibernate session, for writing a user
	 * property. Saving the session's sign-in copy instead would update the users row and the user_property rows from a
	 * stale snapshot (values changed in another session are then overwritten, or the row update finds no row). get() +
	 * refresh() also covers a second-level-cache hit and the case where the sign-in copy itself is attached. The
	 * session's own copy is not changed (reads go through {@link #getUserPropertyValue}).
	 *
	 * @return the fresh user, or {@code user} itself when it has no id or no row (nothing to refresh)
	 */
	public User getFreshUser(User user) {
		if (user == null || user.getUserId() == null) {
			return user;
		}
		DbSession s = sessionFactory.getCurrentSession();
		User fresh = (User) s.get(User.class, user.getUserId());
		if (fresh == null) {
			return user;
		}
		s.refresh(fresh);
		return fresh;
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

	/** BUG-0419: whether the submitter already sent {@code p} (a returned request) again. */
	public boolean hasResend(PendingOrder p) {
		Number n = (Number) sessionFactory.getCurrentSession()
		        .createQuery("select count(q) from PendingOrder q where q.voided = false and q.previousPendingOrder = :p")
		        .setParameter("p", p).uniqueResult();
		return n != null && n.longValue() > 0;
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

	/**
	 * BUG-0402: rows of a voided patient are not listed or counted (nobody can act on them); the rows stay and come back
	 * when the patient is unvoided. Exception: a patient voided by a core MERGE (a person_merge_log row names them as the
	 * loser). Core's mergePatients moves encounters and orders to the winner but not this module's rows, so hiding them
	 * would silently lose an order that was never placed. They stay listed until BUG-0403 moves them at merge time.
	 */
	static final String PATIENT_LISTED = "(pt.voided = false or exists (select ml.personMergeLogId from PersonMergeLog ml"
	        + " where ml.loser.personId = pt.patientId))";

	/**
	 * BUG-0419: a returned request that was sent again is done for the sender, whatever became of the newer one (same
	 * rule as {@link #hasResend}). The row stays: by uuid, in the patient list and in the history.
	 */
	static final String NOT_REPLACED = "not (p.status = 'RETURNED' and exists (select q.id from PendingOrder q"
	        + " where q.voided = false and q.previousPendingOrder = p))";

	/** The patient is fetched with the row, so the list does not run one SELECT per patient. */
	static String listHql(boolean count, Party party, boolean statuses) {
		String who;
		if (party == Party.COSIGNER) {
			who = "p.cosigner in (:who)";
		} else if (party == Party.SUBMITTER) {
			who = "p.submittedBy = :who and " + NOT_REPLACED;
		} else {
			who = "p.patient = :who";
		}
		// the cosign inbox is a work queue (oldest first); the other lists show the newest first
		String order = party == Party.COSIGNER ? " order by p.dateSubmitted asc, p.id asc"
		        : " order by p.dateSubmitted desc, p.id desc";
		return (count ? "select count(p) from PendingOrder p join p.patient pt"
		        : "select p from PendingOrder p join fetch p.patient pt") + " where p.voided = false and " + PATIENT_LISTED
		        + " and " + who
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
	// ── TASK-0083: "Signed under my supervision" ──────────────────────────────────────────────────────────────

	/**
	 * Fixed HQL, values bound: non-voided encounters of non-voided patients, encounter date-time &gt;= :since, that carry
	 * a non-voided encounter provider in role :role whose provider is one of :mine. Newest first (date-time, then id).
	 * EXISTS keeps one row per encounter even when the caller is on it twice.
	 */
	static String supervisedHql(boolean count) {
		return (count ? "select count(e) " : "select e ") + "from Encounter e where e.voided = false"
		        + " and e.patient.voided = false and e.encounterDatetime >= :since"
		        + " and exists (select ep.encounterProviderId from EncounterProvider ep where ep.encounter = e"
		        + " and ep.voided = false and ep.encounterRole = :role and ep.provider in (:mine))"
		        + (count ? "" : " order by e.encounterDatetime desc, e.encounterId desc");
	}

	private Query supervisedQuery(boolean count, Collection<Provider> mine, EncounterRole role, Date since) {
		return sessionFactory.getCurrentSession().createQuery(supervisedHql(count)).setParameterList("mine", mine)
		        .setParameter("role", role).setParameter("since", since);
	}

	/** @param mine non-empty */
	@SuppressWarnings("unchecked")
	public List<Encounter> listSupervisedEncounters(Collection<Provider> mine, EncounterRole role, Date since, int start,
	        int limit) {
		Query q = supervisedQuery(false, mine, role, since);
		q.setFirstResult(Math.max(0, start));
		q.setMaxResults(Math.max(1, limit));
		return q.list();
	}

	/** @param mine non-empty */
	public long countSupervisedEncounters(Collection<Provider> mine, EncounterRole role, Date since) {
		Number n = (Number) supervisedQuery(true, mine, role, since).uniqueResult();
		return n == null ? 0L : n.longValue();
	}
}

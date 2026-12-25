/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.db;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Date;
import java.util.List;

import org.hibernate.FlushMode;
import org.hibernate.LockOptions;
import org.hibernate.SessionFactory;
import org.hibernate.SQLQuery;
import org.hibernate.StatelessSession;
import org.hibernate.Transaction;
import org.hibernate.proxy.HibernateProxy;
import org.hibernate.query.NativeQuery;
import org.hibernate.type.StandardBasicTypes;
import org.openmrs.DrugOrder;
import org.openmrs.Encounter;
import org.openmrs.Obs;
import org.openmrs.Order;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.api.db.hibernate.DbSessionFactory;

/**
 * Queries of the medication administration record (TASK-0074, ADR 0018). Fixed HQL / SQL text, values bound; no
 * request text is concatenated. The dose records are read with a LOCKING read in the save path
 * ({@link #RECORDS_SQL} + {@code for update}) after the order row is locked: under InnoDB REPEATABLE READ a plain
 * read would use the transaction's earlier snapshot and miss a dose committed by a concurrent save that held the lock.
 * <p>
 * 1.7.3 (SEC-1580/1581): every query on the caller's session is FlushMode MANUAL (set on the query, restored by
 * Hibernate after it), so a read in the guard path never auto-flushes the REST-converted objects of the request; the
 * stored state of an encounter being saved is read on a SEPARATE connection ({@link #savedEncounter}).
 */
public class MarDao {

	private DbSessionFactory sessionFactory;

	public void setSessionFactory(DbSessionFactory sessionFactory) {
		this.sessionFactory = sessionFactory;
	}

	/**
	 * One row per (dose group, wanted member): group id, order id, encounter uuid, actual time, member, values. SEC-1551:
	 * a record counts only inside a non-voided encounter of the Medication administration type ({@code :et}) of the
	 * order's patient ({@code :pid} = encounter patient = group person = member person); an obs of the group concept
	 * pinned to the order from any other encounter or person is not a record, nor is a member in another encounter.
	 */
	static final String RECORDS_SQL = "select g.obs_id as gid, g.order_id as oid, e.uuid as euuid, g.obs_datetime as actual,"
	        + " g.creator as creator, m.concept_id as qid, m.value_coded as coded, m.value_datetime as dt"
	        + " from obs g join encounter e on e.encounter_id = g.encounter_id"
	        + " left join obs m on m.obs_group_id = g.obs_id and m.voided = 0 and m.concept_id in (:qs)"
	        + " and m.person_id = g.person_id and m.encounter_id = g.encounter_id"
	        + " where g.order_id in (:os) and g.concept_id = :gc and g.voided = 0 and e.voided = 0"
	        + " and e.encounter_type = :et and e.patient_id = :pid and g.person_id = :pid"
	        + " order by g.obs_datetime, g.obs_id";

	static final String LOCK_SUFFIX = " for update";

	static final String ENCOUNTER_UUID_SQL = "select count(*) as n from encounter where uuid = :u";

	static final String ACTIVE_DRUG_ORDERS_HQL = "from DrugOrder o where o.patient = :p and o.voided = false"
	        + " and o.action <> :dc and o.dateActivated <= :now and (o.dateStopped is null or o.dateStopped > :now)"
	        + " and (o.autoExpireDate is null or o.autoExpireDate > :now) order by o.dateActivated, o.orderId";

	static final String RECENT_DRUG_ORDERS_HQL = "from DrugOrder o where o.patient = :p and o.voided = false"
	        + " and o.action <> :dc and o.dateActivated <= :now and (o.dateStopped is null or o.dateStopped > :since)"
	        + " and (o.autoExpireDate is null or o.autoExpireDate > :since) order by o.dateActivated, o.orderId";

	static final String DRUG_ORDER_BY_ID_HQL = "from DrugOrder o where o.orderId = :id";

	static final String LATEST_OBS_HQL = "from Obs o where o.person = :p and o.concept.uuid = :c and o.voided = false"
	        + " and o.obsDatetime <= :d order by o.obsDatetime desc, o.obsId desc";

	static final String ADT_HQL = "select e from Encounter e join e.visit v where e.voided = false and v.voided = false"
	        + " and v.stopDatetime is null and e.encounterType.uuid in (:types)"
	        + " order by v.visitId, e.encounterDatetime desc, e.encounterId desc";

	/** A raw record row (see {@link #RECORDS_SQL}). */
	public static class RecordRow {

		public Integer groupId, orderId, creator, questionId, coded;

		public String encounterUuid;

		public Date actual, datetime;
	}

	/** Any OpenMRS object by uuid. */
	public <T> T find(Class<T> type, String uuid) {
		if (uuid == null) {
			return null;
		}
		return type.cast(sessionFactory.getCurrentSession().createQuery("from " + type.getName() + " x where x.uuid = :u")
		        .setHibernateFlushMode(FlushMode.MANUAL).setParameter("u", uuid).uniqueResult());
	}

	/** ADR 0014 retry: is there already an encounter (voided or not) with this uuid in the database? */
	public boolean encounterUuidExists(String uuid) {
		if (uuid == null) {
			return false;
		}
		SQLQuery<?> q = sql(ENCOUNTER_UUID_SQL);
		q.addScalar("n", StandardBasicTypes.LONG);
		q.setParameter("u", uuid);
		Object n = q.uniqueResult();
		return n instanceof Number && ((Number) n).longValue() > 0;
	}

	/**
	 * The drug order by uuid, re-read with SELECT ... FOR UPDATE (fresh, and locked until the transaction ends), so two
	 * concurrent dose saves of the same order run one after the other (R2). Null when not a drug order. Only in the new
	 * dose path ({@code MarService.enforceNewDose}: the transaction that also runs core's save); refresh never flushes,
	 * and a new dose request cannot change an order (orders in a dose record are refused).
	 */
	public DrugOrder lockDrugOrder(String uuid) {
		DrugOrder o = find(DrugOrder.class, uuid);
		if (o != null && o.getOrderId() != null) {
			sessionFactory.getCurrentSession().refresh(o, LockOptions.UPGRADE);
		}
		return o;
	}

	/**
	 * Dose records of the orders (all of one patient): non-voided groups of {@code groupConceptId} in non-voided
	 * Medication administration encounters ({@code encounterTypeId}) of that patient, with the members
	 * {@code questionIds} (outcome, scheduled time).
	 *
	 * @param lock true in the save path (a locking read: sees rows committed after this transaction's snapshot)
	 */
	@SuppressWarnings("unchecked")
	public List<RecordRow> records(Collection<Integer> orderIds, Integer groupConceptId, Collection<Integer> questionIds,
	        Integer encounterTypeId, Integer patientId, boolean lock) {
		List<RecordRow> out = new ArrayList<RecordRow>();
		if (orderIds == null || orderIds.isEmpty() || groupConceptId == null || encounterTypeId == null
		        || patientId == null) {
			return out;
		}
		SQLQuery<?> q = sql(recordsSql(lock));
		q.addScalar("gid", StandardBasicTypes.INTEGER);
		q.addScalar("oid", StandardBasicTypes.INTEGER);
		q.addScalar("euuid", StandardBasicTypes.STRING);
		q.addScalar("actual", StandardBasicTypes.TIMESTAMP);
		q.addScalar("creator", StandardBasicTypes.INTEGER);
		q.addScalar("qid", StandardBasicTypes.INTEGER);
		q.addScalar("coded", StandardBasicTypes.INTEGER);
		q.addScalar("dt", StandardBasicTypes.TIMESTAMP);
		q.addSynchronizedQuerySpace("obs");
		q.setParameterList("os", orderIds);
		q.setParameter("gc", groupConceptId);
		q.setParameterList("qs", questionIds);
		q.setParameter("et", encounterTypeId);
		q.setParameter("pid", patientId);
		for (Object[] r : (List<Object[]>) q.list()) {
			RecordRow row = new RecordRow();
			row.groupId = (Integer) r[0];
			row.orderId = (Integer) r[1];
			row.encounterUuid = (String) r[2];
			row.actual = (Date) r[3];
			row.creator = (Integer) r[4];
			row.questionId = (Integer) r[5];
			row.coded = (Integer) r[6];
			row.datetime = (Date) r[7];
			out.add(row);
		}
		return out;
	}

	static String recordsSql(boolean lock) {
		return RECORDS_SQL + (lock ? LOCK_SUFFIX : "");
	}

	@SuppressWarnings("unchecked")
	public List<DrugOrder> getActiveDrugOrders(Patient patient, Date now) {
		return sessionFactory.getCurrentSession().createQuery(ACTIVE_DRUG_ORDERS_HQL).setHibernateFlushMode(FlushMode.MANUAL)
		        .setParameter("p", patient).setParameter("dc", Order.Action.DISCONTINUE).setParameter("now", now).list();
	}

	/**
	 * BUG-0352: drug orders of the patient (not voided, not a DISCONTINUE action, started by {@code now}) that are
	 * active now OR stopped / expired after {@code since}: the due list and the same-drug warning also see an order
	 * that was stopped or revised a short time ago. Read only, FlushMode MANUAL (never flushes the caller's session).
	 */
	@SuppressWarnings("unchecked")
	public List<DrugOrder> getDrugOrdersSince(Patient patient, Date since, Date now) {
		return sessionFactory.getCurrentSession().createQuery(RECENT_DRUG_ORDERS_HQL).setHibernateFlushMode(FlushMode.MANUAL)
		        .setParameter("p", patient).setParameter("dc", Order.Action.DISCONTINUE).setParameter("now", now)
		        .setParameter("since", since).list();
	}

	/**
	 * BUG-0352: the order this one revised or renewed ({@code Order.previousOrder}) when it is a drug order, else null.
	 * Read by id with a fresh query (a lazy association may hold an {@code Order} proxy that is not a DrugOrder),
	 * FlushMode MANUAL; never locks, never flushes.
	 */
	public DrugOrder previousDrugOrder(Order child) {
		Order p = child == null ? null : child.getPreviousOrder();
		if (p == null || p.getOrderId() == null) {
			return null;
		}
		// BUG-0365: an earlier order already loaded in this session is used as is (no query). Only a real DrugOrder, or
		// an initialised proxy of one, qualifies; anything else is read by id below, as before.
		Object loaded = p;
		if (p instanceof HibernateProxy) {
			org.hibernate.proxy.LazyInitializer li = ((HibernateProxy) p).getHibernateLazyInitializer();
			loaded = li.isUninitialized() ? null : li.getImplementation();
		}
		if (loaded instanceof DrugOrder) {
			return (DrugOrder) loaded;
		}
		Object o = sessionFactory.getCurrentSession().createQuery(DRUG_ORDER_BY_ID_HQL)
		        .setHibernateFlushMode(FlushMode.MANUAL).setParameter("id", p.getOrderId()).uniqueResult();
		return o instanceof DrugOrder ? (DrugOrder) o : null;
	}

	/** The newest non-voided obs of a concept for the person at or before {@code at} (e.g. weight), or null. */
	public Obs latestObs(Person person, String conceptUuid, Date at) {
		return (Obs) sessionFactory.getCurrentSession().createQuery(LATEST_OBS_HQL).setHibernateFlushMode(FlushMode.MANUAL)
		        .setParameter("p", person).setParameter("c", conceptUuid).setParameter("d", at).setMaxResults(1)
		        .uniqueResult();
	}

	/** ADT encounters (types) of active visits, newest first per visit (the caller keeps the first per visit). */
	@SuppressWarnings("unchecked")
	public List<Encounter> adtEncountersOfActiveVisits(Collection<String> typeUuids, int max) {
		if (typeUuids == null || typeUuids.isEmpty()) {
			return new ArrayList<Encounter>();
		}
		return sessionFactory.getCurrentSession().createQuery(ADT_HQL).setParameterList("types", typeUuids)
		        .setMaxResults(max).list();
	}

	// ── SEC-1552: the persisted state of an encounter being saved (compared with the incoming object) ─────────────

	static final String SAVED_ENCOUNTER_SQL = "select et.uuid as type_uuid, e.encounter_datetime as dt, e.patient_id as pid,"
	        + " e.visit_id as vid, e.location_id as lid, e.form_id as fid, e.voided as voided"
	        + " from encounter e join encounter_type et on et.encounter_type_id = e.encounter_type"
	        + " where e.encounter_id = :id";

	static final String SAVED_OBS_SQL = "select obs_id as id from obs where encounter_id = :id and voided = 0";

	static final String SAVED_PROVIDERS_SQL = "select encounter_provider_id as id, provider_id as pid,"
	        + " encounter_role_id as rid from encounter_provider where encounter_id = :id and voided = 0";

	/** The row as stored (before this save), read without flushing the session's pending changes. */
	public static class SavedEncounter {

		public String typeUuid;

		public Date datetime;

		public Integer patientId, visitId, locationId, formId;

		public boolean voided;

		/** Non-voided obs ids. */
		public java.util.Set<Integer> obsIds = new java.util.HashSet<Integer>();

		/** Non-voided encounter providers as "id:provider:role". */
		public java.util.Set<String> providers = new java.util.HashSet<String>();
	}

	/** Reads the stored row through one connection (the separate one, or the caller's session in MANUAL mode). */
	interface Reader {

		List<Object[]> rows(String sql, String[] scalars, org.hibernate.type.Type[] types, Integer id);
	}

	static final String[] ENC_SCALARS = { "type_uuid", "dt", "pid", "vid", "lid", "fid", "voided" };

	static final org.hibernate.type.Type[] ENC_TYPES = { StandardBasicTypes.STRING, StandardBasicTypes.TIMESTAMP,
	        StandardBasicTypes.INTEGER, StandardBasicTypes.INTEGER, StandardBasicTypes.INTEGER, StandardBasicTypes.INTEGER,
	        StandardBasicTypes.BOOLEAN };

	static final String[] OBS_SCALARS = { "id" };

	static final org.hibernate.type.Type[] OBS_TYPES = { StandardBasicTypes.INTEGER };

	static final String[] PROVIDER_SCALARS = { "id", "pid", "rid" };

	static final org.hibernate.type.Type[] PROVIDER_TYPES = { StandardBasicTypes.INTEGER, StandardBasicTypes.INTEGER,
	        StandardBasicTypes.INTEGER };

	/**
	 * The stored state of encounter {@code id} (null = no row), as it is BEFORE this save. SEC-1580/1581: read on a
	 * SEPARATE connection ({@link SessionFactory#openStatelessSession()}, its own transaction, rolled back: read only),
	 * so the caller's session is never flushed, committed or touched, and its dirty objects (the incoming change) are
	 * compared with the committed row. A row not visible there but having an id (created earlier in the caller's own
	 * open transaction) is read on the caller's session with FlushMode MANUAL on each query (restored after it).
	 *
	 * @param details also the obs ids and providers (only needed for a dose record)
	 */
	public SavedEncounter savedEncounter(Integer id, boolean details) {
		if (id == null) {
			return null;
		}
		SavedEncounter s = readSeparately(id, details);
		return s != null ? s : read(id, details, new Reader() {

			@Override
			@SuppressWarnings("unchecked")
			public List<Object[]> rows(String text, String[] scalars, org.hibernate.type.Type[] types, Integer key) {
				SQLQuery<?> q = sql(text);
				for (int i = 0; i < scalars.length; i++) {
					q.addScalar(scalars[i], types[i]);
				}
				q.setParameter("id", key);
				return rowsOf((List<Object>) q.list());
			}
		});
	}

	/** The committed row, on a stateless session with its own connection and transaction (never the caller's). */
	SavedEncounter readSeparately(Integer id, boolean details) {
		StatelessSession ss = sessionFactory.getHibernateSessionFactory().openStatelessSession();
		Transaction tx = null;
		try {
			tx = ss.beginTransaction();
			final StatelessSession session = ss;
			SavedEncounter s = read(id, details, new Reader() {

				@Override
				@SuppressWarnings("unchecked")
				public List<Object[]> rows(String text, String[] scalars, org.hibernate.type.Type[] types, Integer key) {
					NativeQuery<?> q = session.createNativeQuery(text);
					for (int i = 0; i < scalars.length; i++) {
						q.addScalar(scalars[i], types[i]);
					}
					q.setParameter("id", key);
					return rowsOf((List<Object>) q.list());
				}
			});
			return s;
		}
		finally {
			try {
				if (tx != null && tx.isActive()) {
					tx.rollback(); // read only: nothing to commit
				}
			}
			finally {
				ss.close();
			}
		}
	}

	/** One-column queries return the values themselves: wrap them as rows. */
	static List<Object[]> rowsOf(List<Object> raw) {
		List<Object[]> out = new ArrayList<Object[]>();
		for (Object r : raw) {
			out.add(r instanceof Object[] ? (Object[]) r : new Object[] { r });
		}
		return out;
	}

	static SavedEncounter read(Integer id, boolean details, Reader reader) {
		List<Object[]> rows = reader.rows(SAVED_ENCOUNTER_SQL, ENC_SCALARS, ENC_TYPES, id);
		if (rows.isEmpty()) {
			return null;
		}
		Object[] r = rows.get(0);
		SavedEncounter s = new SavedEncounter();
		s.typeUuid = (String) r[0];
		s.datetime = (Date) r[1];
		s.patientId = (Integer) r[2];
		s.visitId = (Integer) r[3];
		s.locationId = (Integer) r[4];
		s.formId = (Integer) r[5];
		s.voided = Boolean.TRUE.equals(r[6]);
		if (details) {
			for (Object[] x : reader.rows(SAVED_OBS_SQL, OBS_SCALARS, OBS_TYPES, id)) {
				s.obsIds.add((Integer) x[0]);
			}
			for (Object[] x : reader.rows(SAVED_PROVIDERS_SQL, PROVIDER_SCALARS, PROVIDER_TYPES, id)) {
				s.providers.add(x[0] + ":" + x[1] + ":" + x[2]);
			}
		}
		return s;
	}

	private SQLQuery<?> sql(String text) {
		SQLQuery<?> q = sessionFactory.getCurrentSession().createSQLQuery(text);
		q.setHibernateFlushMode(FlushMode.MANUAL);
		return q;
	}

	/** No auto-flush of the dose being validated: only the nonce table is touched (query space + MANUAL). */
	private SQLQuery<?> nonceSql(String text) {
		SQLQuery<?> q = sql(text);
		q.addSynchronizedQuerySpace("agenticmrs_label_token_nonce");
		return q;
	}

	// ── SEC-1553: one-use nonces of signed label tokens ─────────────────────────────────────────────────────────

	static final String NONCE_PURGE_SQL = "delete from agenticmrs_label_token_nonce where date_used < :before";

	static final String NONCE_INSERT_SQL = "insert into agenticmrs_label_token_nonce (nonce, user_id, issued_at, date_used)"
	        + " values (:n, :u, :iat, :now)";

	static final String NONCE_COUNT_SQL = "select count(*) as n from agenticmrs_label_token_nonce where nonce = :n";

	/**
	 * Records a nonce as used; false if it was used before (a replay). Rows older than {@code purgeBefore} are deleted
	 * first. The insert is in the dose save's transaction, so a save refused later (400) frees the nonce again.
	 */
	public boolean useNonce(String nonce, Integer userId, Date issuedAt, Date now, Date purgeBefore) {
		SQLQuery<?> purge = nonceSql(NONCE_PURGE_SQL);
		purge.setParameter("before", purgeBefore);
		purge.executeUpdate();
		SQLQuery<?> c = nonceSql(NONCE_COUNT_SQL + LOCK_SUFFIX);
		c.addScalar("n", StandardBasicTypes.LONG);
		c.setParameter("n", nonce);
		Object n = c.uniqueResult();
		if (n instanceof Number && ((Number) n).longValue() > 0) {
			return false;
		}
		SQLQuery<?> ins = nonceSql(NONCE_INSERT_SQL);
		ins.setParameter("n", nonce);
		ins.setParameter("u", userId);
		ins.setParameter("iat", issuedAt);
		ins.setParameter("now", now);
		try {
			ins.executeUpdate(); // unique key agenticmrs_label_token_nonce_uq: a concurrent replay fails here
		}
		catch (org.hibernate.exception.ConstraintViolationException e) {
			return false;
		}
		return true;
	}

	/** Non-retired providers of a person, oldest first. */
	@SuppressWarnings("unchecked")
	public List<Provider> getProvidersOf(Person person) {
		return sessionFactory.getCurrentSession()
		        .createQuery("from Provider p where p.person = :p and p.retired = false order by p.providerId")
		        .setHibernateFlushMode(FlushMode.MANUAL).setParameter("p", person).list();
	}

	/** Non-retired users of a person. */
	@SuppressWarnings("unchecked")
	public List<User> getUsersOf(Person person) {
		return sessionFactory.getCurrentSession()
		        .createQuery("from User u where u.person = :p and u.retired = false order by u.userId")
		        .setHibernateFlushMode(FlushMode.MANUAL).setParameter("p", person).list();
	}

	public User getUser(Integer userId) {
		return userId == null ? null : (User) sessionFactory.getCurrentSession().get(User.class, userId);
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.db;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import org.hibernate.Query;
import org.openmrs.Concept;
import org.openmrs.DrugOrder;
import org.openmrs.Location;
import org.openmrs.Order;
import org.openmrs.Person;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.api.db.hibernate.HibernateUtil;
import org.openmrs.module.agenticmrsepisodes.OrderAck;

/** Hibernate DAO for agenticmrs_order_ack and the pending-order reads (TASK-0065). HQL only; every value is bound. */
public class OrderAckDao {

	/** Orders that are finished at the fulfiller are not pending. */
	public static final List<Order.FulfillerStatus> DONE = Collections
	        .unmodifiableList(Arrays.asList(Order.FulfillerStatus.COMPLETED, Order.FulfillerStatus.DECLINED));

	private DbSessionFactory sessionFactory;

	public void setSessionFactory(DbSessionFactory sessionFactory) {
		this.sessionFactory = sessionFactory;
	}

	public OrderAck getByUuid(String uuid) {
		return (OrderAck) sessionFactory.getCurrentSession().createQuery("from OrderAck a where a.uuid = :uuid")
		        .setParameter("uuid", uuid).uniqueResult();
	}

	/** The active row for (order, user, scope), if any (unique key agenticmrs_order_ack_active). */
	public OrderAck getActive(Order order, User user, String scope) {
		return (OrderAck) sessionFactory.getCurrentSession()
		        .createQuery("from OrderAck a where a.order = :o and a.acknowledgedBy = :u and a.scope = :s and a.voided = false")
		        .setParameter("o", order).setParameter("u", user).setParameter("s", scope).setMaxResults(1).uniqueResult();
	}

	@SuppressWarnings("unchecked")
	public List<OrderAck> getByOrder(Order order, boolean includeVoided) {
		return sessionFactory.getCurrentSession()
		        .createQuery("from OrderAck a where " + (includeVoided ? "" : "a.voided = false and ")
		                + "a.order = :o order by a.dateAcknowledged desc, a.id desc")
		        .setParameter("o", order).list();
	}

	/** The person's first non-retired provider (the acknowledging user's own record; never request input). */
	public Provider getProviderOf(Person person) {
		return (Provider) sessionFactory.getCurrentSession()
		        .createQuery("from Provider p where p.person = :p and p.retired = false order by p.providerId")
		        .setParameter("p", person).setMaxResults(1).uniqueResult();
	}

	public OrderAck save(OrderAck ack) {
		sessionFactory.getCurrentSession().saveOrUpdate(ack);
		return ack;
	}

	/**
	 * Pending orders for one scope, oldest first, paged in the database.
	 *
	 * @param javaClassNames order type java classes to include; null = any order type (nurse)
	 * @param extraOrderTypeUuids more order types to include (clerk follow-up types); null / empty = none
	 * @param locations location set (the location and its descendants); null = no location filter
	 * @param byActiveVisit true = the patient has an active visit at one of the locations (nurse); false = the order's
	 *            encounter is at one of the locations
	 */
	@SuppressWarnings("unchecked")
	public List<Order> getPending(String scope, Collection<String> javaClassNames, Collection<String> extraOrderTypeUuids,
	        Collection<Location> locations, boolean byActiveVisit, Date now, int startIndex, int limit) {
		Query q = pendingQuery(false, scope, javaClassNames, extraOrderTypeUuids, locations, byActiveVisit, now);
		q.setFirstResult(Math.max(0, startIndex));
		if (limit > 0) {
			q.setMaxResults(limit);
		}
		return q.list();
	}

	/**
	 * Loads what the list shows of the page's drug orders (drug, dose units, route, frequency, duration units and the
	 * names of those concepts) in two statements for the whole page, instead of one or more per order (TASK-0089 H7). The
	 * orders are already in the session, so their references are filled in place; nothing is changed or returned.
	 */
	@SuppressWarnings("unchecked")
	public void fetchDosing(List<Order> page) {
		List<Integer> ids = new ArrayList<Integer>();
		for (Order o : page) {
			if (HibernateUtil.getRealObjectFromProxy(o) instanceof DrugOrder) {
				ids.add(o.getOrderId());
			}
		}
		if (ids.isEmpty()) {
			return;
		}
		List<DrugOrder> orders = sessionFactory.getCurrentSession().createQuery(DOSING_HQL).setParameterList("ids", ids)
		        .list();
		Set<Integer> concepts = new HashSet<Integer>();
		for (DrugOrder d : orders) {
			addId(concepts, d.getDoseUnits());
			addId(concepts, d.getRoute());
			addId(concepts, d.getDurationUnits());
			addId(concepts, d.getFrequency() == null ? null : d.getFrequency().getConcept());
		}
		if (!concepts.isEmpty()) {
			sessionFactory.getCurrentSession().createQuery(CONCEPT_NAMES_HQL).setParameterList("ids", concepts).list();
		}
	}

	static final String DOSING_HQL = "select d from DrugOrder d left join fetch d.drug left join fetch d.doseUnits"
	        + " left join fetch d.route left join fetch d.durationUnits left join fetch d.frequency f"
	        + " left join fetch f.concept where d.orderId in (:ids)";

	static final String CONCEPT_NAMES_HQL = "select distinct c from Concept c left join fetch c.names where c.conceptId in (:ids)";

	private static void addId(Set<Integer> ids, Concept c) {
		if (c != null) {
			ids.add(c.getConceptId());
		}
	}

	public long countPending(String scope, Collection<String> javaClassNames, Collection<String> extraOrderTypeUuids,
	        Collection<Location> locations, boolean byActiveVisit, Date now) {
		Number n = (Number) pendingQuery(true, scope, javaClassNames, extraOrderTypeUuids, locations, byActiveVisit, now)
		        .uniqueResult();
		return n == null ? 0L : n.longValue();
	}

	private Query pendingQuery(boolean count, String scope, Collection<String> javaClassNames,
	        Collection<String> extraOrderTypeUuids, Collection<Location> locations, boolean byActiveVisit, Date now) {
		boolean classes = javaClassNames != null;
		boolean extra = extraOrderTypeUuids != null && !extraOrderTypeUuids.isEmpty();
		boolean locs = locations != null && !locations.isEmpty();
		Query q = sessionFactory.getCurrentSession()
		        .createQuery(pendingHql(count, classes, extra, locs, byActiveVisit))
		        .setParameter("scope", scope).setParameter("now", now)
		        .setParameter("dc", Order.Action.DISCONTINUE).setParameterList("done", DONE);
		if (classes) {
			// an empty list would be invalid SQL: bind a value no order type has
			q.setParameterList("classes", javaClassNames.isEmpty() ? Collections.singletonList("-") : javaClassNames);
		}
		if (extra) {
			q.setParameterList("types", extraOrderTypeUuids);
		}
		if (locs) {
			q.setParameterList("locs", locations);
		}
		return q;
	}

	/** Fixed fragments only (no request value is concatenated); every value is a bound parameter. */
	static String pendingHql(boolean count, boolean classes, boolean extraTypes, boolean locations,
	        boolean byActiveVisit) {
		String typeFilter = "";
		if (classes && extraTypes) {
			typeFilter = " and (ot.javaClassName in (:classes) or ot.uuid in (:types))";
		} else if (classes) {
			typeFilter = " and ot.javaClassName in (:classes)";
		} else if (extraTypes) {
			typeFilter = " and ot.uuid in (:types)";
		}
		String locationFilter = "";
		if (locations) {
			locationFilter = byActiveVisit
			        ? " and exists (select v.id from Visit v where v.patient = o.patient and v.voided = false"
			                + " and v.stopDatetime is null and v.location in (:locs))"
			        : " and e.location in (:locs)";
		}
		return (count ? "select count(o) " : "select o ") + "from Order o join o.orderType ot left join o.encounter e "
		        + "where o.voided = false and o.patient.voided = false and o.action <> :dc and o.dateStopped is null"
		        + " and o.dateActivated <= :now and (o.autoExpireDate is null or o.autoExpireDate > :now)"
		        + " and (o.fulfillerStatus is null or o.fulfillerStatus not in (:done))" + typeFilter + locationFilter
		        + " and not exists (select a.id from OrderAck a where a.order = o and a.scope = :scope and a.voided = false)"
		        + (count ? "" : " order by o.dateActivated asc, o.orderId asc");
	}
}

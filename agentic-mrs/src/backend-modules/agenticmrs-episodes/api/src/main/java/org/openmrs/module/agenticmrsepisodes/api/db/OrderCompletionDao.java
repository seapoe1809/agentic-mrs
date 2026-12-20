/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.db;

import org.hibernate.LockOptions;
import org.hibernate.Query;
import org.openmrs.Order;
import org.openmrs.Person;
import org.openmrs.Provider;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.OrderCompletionEvent;

/**
 * Hibernate DAO for agenticmrs_order_completion_event and the order's fulfiller fields (TASK-0073, BUG-0330). Fixed
 * HQL, bound values only.
 * <p>
 * Concurrency: the service first locks the order row ({@link #lockOrder}, SELECT ... FOR UPDATE), then reads events
 * with a LOCKING read ({@code locking = true}). Under InnoDB REPEATABLE READ a plain read after waiting for the lock
 * would use the transaction's earlier snapshot and miss an event a concurrent Mark done / Undo just committed.
 */
public class OrderCompletionDao {

	static final String LATEST_HQL = "from OrderCompletionEvent e where e.order = :o and e.voided = false"
	        + " order by e.dateOccurred desc, e.id desc";

	static final String BY_UUID_HQL = "from OrderCompletionEvent e where e.uuid = :u";

	static final String UNDO_OF_HQL = "from OrderCompletionEvent e where e.reverses = :c and e.voided = false";

	private DbSessionFactory sessionFactory;

	public void setSessionFactory(DbSessionFactory sessionFactory) {
		this.sessionFactory = sessionFactory;
	}

	/** Any order (any subclass) by uuid, re-read with SELECT ... FOR UPDATE; null when unknown. */
	public Order lockOrder(String uuid) {
		Order o = (Order) sessionFactory.getCurrentSession().createQuery("from Order o where o.uuid = :u")
		        .setParameter("u", uuid).uniqueResult();
		if (o != null && o.getOrderId() != null) {
			sessionFactory.getCurrentSession().refresh(o, LockOptions.UPGRADE);
		}
		return o;
	}

	/** Any order by uuid, plain read (GET). */
	public Order getOrder(String uuid) {
		return (Order) sessionFactory.getCurrentSession().createQuery("from Order o where o.uuid = :u")
		        .setParameter("u", uuid).uniqueResult();
	}

	public OrderCompletionEvent getByUuid(String uuid, boolean locking) {
		Query q = sessionFactory.getCurrentSession().createQuery(BY_UUID_HQL).setParameter("u", uuid);
		if (locking) {
			q.setLockOptions(LockOptions.UPGRADE);
		}
		return (OrderCompletionEvent) q.uniqueResult();
	}

	/** The newest non-voided event of the order, or null. */
	public OrderCompletionEvent getLatest(Order order, boolean locking) {
		Query q = sessionFactory.getCurrentSession().createQuery(LATEST_HQL).setParameter("o", order).setMaxResults(1);
		if (locking) {
			q.setLockOptions(LockOptions.UPGRADE);
		}
		return (OrderCompletionEvent) q.uniqueResult();
	}

	/** The non-voided UNDONE row that reverses this completion, or null (unique key on reverses_event_id). */
	public OrderCompletionEvent getUndoOf(OrderCompletionEvent completion, boolean locking) {
		Query q = sessionFactory.getCurrentSession().createQuery(UNDO_OF_HQL).setParameter("c", completion)
		        .setMaxResults(1);
		if (locking) {
			q.setLockOptions(LockOptions.UPGRADE);
		}
		return (OrderCompletionEvent) q.uniqueResult();
	}

	/** The person's first non-retired provider (the acting user's own record; never request input). */
	public Provider getProviderOf(Person person) {
		return (Provider) sessionFactory.getCurrentSession()
		        .createQuery("from Provider p where p.person = :p and p.retired = false order by p.providerId")
		        .setParameter("p", person).setMaxResults(1).uniqueResult();
	}

	/**
	 * Writes the event and the order's fulfiller fields in the caller's transaction, then flushes so a constraint
	 * violation (uuid, reverses_event_id) surfaces inside the service call. The order is already persistent and was
	 * changed in memory only on {@code fulfillerStatus} / {@code fulfillerComment}: the same Hibernate path as core's
	 * {@code OrderServiceImpl.updateOrderFulfillerStatus} ({@code saveOrderInternal} -> {@code dao.saveOrder} for an
	 * existing order), and both fields are on core's ImmutableOrderInterceptor mutable list.
	 */
	public OrderCompletionEvent save(OrderCompletionEvent event, Order order) {
		sessionFactory.getCurrentSession().saveOrUpdate(order);
		sessionFactory.getCurrentSession().saveOrUpdate(event);
		sessionFactory.getCurrentSession().flush();
		return event;
	}
}

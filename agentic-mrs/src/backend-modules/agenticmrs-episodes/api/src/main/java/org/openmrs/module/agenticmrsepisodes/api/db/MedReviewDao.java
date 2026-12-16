/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.db;

import java.util.List;

import org.hibernate.Query;
import org.openmrs.Patient;
import org.openmrs.Visit;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.MedReview;

/** Hibernate DAO for agenticmrs_med_review (+ items by cascade). HQL only; parameters bound. */
public class MedReviewDao {

	private DbSessionFactory sessionFactory;

	public void setSessionFactory(DbSessionFactory sessionFactory) {
		this.sessionFactory = sessionFactory;
	}

	public MedReview getByUuid(String uuid) {
		return (MedReview) sessionFactory.getCurrentSession().createQuery("from MedReview r where r.uuid = :uuid")
		        .setParameter("uuid", uuid).uniqueResult();
	}

	@SuppressWarnings("unchecked")
	public List<MedReview> getReviews(Patient patient, Visit visit, boolean includeVoided, int startIndex, int limit) {
		Query q = query(false, patient, visit, includeVoided);
		q.setFirstResult(Math.max(0, startIndex));
		if (limit > 0) {
			q.setMaxResults(limit);
		}
		return q.list();
	}

	public long countReviews(Patient patient, Visit visit, boolean includeVoided) {
		Number n = (Number) query(true, patient, visit, includeVoided).uniqueResult();
		return n == null ? 0L : n.longValue();
	}

	private Query query(boolean count, Patient patient, Visit visit, boolean includeVoided) {
		Query q = sessionFactory.getCurrentSession().createQuery(reviewHql(count, visit != null, includeVoided))
		        .setParameter("p", patient);
		if (visit != null) {
			q.setParameter("v", visit);
		}
		return q;
	}

	public MedReview save(MedReview review) {
		sessionFactory.getCurrentSession().saveOrUpdate(review);
		return review;
	}

	/** Fixed fragments only (no user input is concatenated). */
	static String reviewHql(boolean count, boolean withVisit, boolean includeVoided) {
		return (count ? "select count(r) " : "") + "from MedReview r where r.patient = :p"
		        + (withVisit ? " and r.visit = :v" : "") + (includeVoided ? "" : " and r.voided = false")
		        + (count ? "" : " order by r.dateReviewed desc, r.id desc");
	}
}

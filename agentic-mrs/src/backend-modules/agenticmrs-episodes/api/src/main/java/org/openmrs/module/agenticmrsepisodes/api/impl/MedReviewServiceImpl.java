/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import java.util.Arrays;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import org.openmrs.DrugOrder;
import org.openmrs.Order;
import org.openmrs.Patient;
import org.openmrs.User;
import org.openmrs.Visit;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.impl.BaseOpenmrsService;
import org.openmrs.module.agenticmrsepisodes.MedReview;
import org.openmrs.module.agenticmrsepisodes.MedReviewItem;
import org.openmrs.module.agenticmrsepisodes.api.MedReviewService;
import org.openmrs.module.agenticmrsepisodes.api.db.MedReviewDao;

public class MedReviewServiceImpl extends BaseOpenmrsService implements MedReviewService {

	private MedReviewDao dao;

	public void setDao(MedReviewDao dao) {
		this.dao = dao;
	}

	// protected seams so unit tests run without a Context
	protected User currentUser() {
		return Context.getAuthenticatedUser();
	}

	protected Date now() {
		return new Date();
	}

	@Override
	public MedReview getReviewByUuid(String uuid) {
		return dao.getByUuid(uuid);
	}

	@Override
	public List<MedReview> getReviews(Patient patient, Visit visit, boolean includeVoided, int startIndex, int limit) {
		return dao.getReviews(patient, visit, includeVoided, startIndex, limit);
	}

	@Override
	public long countReviews(Patient patient, Visit visit, boolean includeVoided) {
		return dao.countReviews(patient, visit, includeVoided);
	}

	/** null/blank = null; trimmed; longer than max = ValidationException naming the field. */
	static String text(String value, int max, String field) {
		if (value == null || value.trim().isEmpty()) {
			return null;
		}
		String v = value.trim();
		if (v.length() > max) {
			throw new ValidationException(field + " is longer than " + max + " characters");
		}
		return v;
	}

	/** Upper-cased member of allowed; null/blank = null when optional, else ValidationException. */
	static String code(String value, String[] allowed, String field, boolean required) {
		if (value == null || value.trim().isEmpty()) {
			if (required) {
				throw new ValidationException(field + " is required (one of " + Arrays.toString(allowed) + ")");
			}
			return null;
		}
		String v = value.trim().toUpperCase().replace(' ', '_');
		for (String a : allowed) {
			if (a.equals(v)) {
				return v;
			}
		}
		throw new ValidationException(field + " must be one of " + Arrays.toString(allowed));
	}

	static boolean samePatient(Patient a, Patient b) {
		if (a == null || b == null) {
			return false;
		}
		if (a == b) {
			return true;
		}
		if (a.getUuid() != null && a.getUuid().equals(b.getUuid())) {
			return true;
		}
		return a.getPatientId() != null && a.getPatientId().equals(b.getPatientId());
	}

	/** Checks and normalises one line in place; index is 1-based for messages. */
	static void checkItem(MedReviewItem item, Patient patient, int index, Set<String> ordersSeen) {
		String at = "items[" + index + "].";
		item.setStatus(code(item.getStatus(), MedReviewItem.STATUSES, at + "status", true));
		item.setSource(code(item.getSource(), MedReviewItem.SOURCES, at + "source", false));
		item.setMedicineName(text(item.getMedicineName(), MedReviewItem.TEXT_MAX, at + "medicineName"));
		item.setDoseText(text(item.getDoseText(), MedReviewItem.TEXT_MAX, at + "doseText"));
		item.setPrescriber(text(item.getPrescriber(), MedReviewItem.TEXT_MAX, at + "prescriber"));
		item.setNote(text(item.getNote(), MedReviewItem.NOTE_MAX, at + "note"));
		Order order = item.getOrder();
		if (order != null) {
			if (item.getDrug() != null || item.getConcept() != null || item.getMedicineName() != null
			        || item.getPrescriber() != null) {
				throw new ValidationException(at + "an order line takes no drug, concept, medicineName or prescriber "
				        + "(those are for outside medicines)");
			}
			if (!(order instanceof DrugOrder) && !isDrugOrderType(order)) {
				throw new ValidationException(at + "order is not a drug order");
			}
			if (Boolean.TRUE.equals(order.getVoided())) {
				throw new ValidationException(at + "order is voided");
			}
			if (!samePatient(order.getPatient(), patient)) {
				throw new ValidationException(at + "order belongs to another patient");
			}
			String key = order.getUuid() != null ? order.getUuid() : String.valueOf(order.getOrderId());
			if (!ordersSeen.add(key)) {
				throw new ValidationException(at + "order appears twice in this review");
			}
		} else if (item.getDrug() == null && item.getConcept() == null && item.getMedicineName() == null) {
			throw new ValidationException(at + "needs an order, or for an outside medicine a drug, concept or medicineName");
		}
	}

	/** Hibernate proxies of a DrugOrder are not instanceof DrugOrder; fall back to the order type's java class. */
	static boolean isDrugOrderType(Order order) {
		return order.getOrderType() != null && order.getOrderType().getJavaClassName() != null
		        && order.getOrderType().getJavaClassName().equals(DrugOrder.class.getName());
	}

	@Override
	public MedReview saveReview(MedReview review) {
		if (review == null) {
			throw new ValidationException("review is required");
		}
		if (review.getId() != null) {
			throw new ValidationException("a saved review is not edited; save a new review (or void this one and save a new one)");
		}
		User user = currentUser();
		if (user == null) {
			throw new APIAuthenticationException("not logged in");
		}
		Patient patient = review.getPatient();
		if (patient == null) {
			throw new ValidationException("patient is required");
		}
		if (Boolean.TRUE.equals(patient.getVoided())) {
			throw new ValidationException("patient is voided");
		}
		if (review.getVisit() != null) {
			if (Boolean.TRUE.equals(review.getVisit().getVoided())) {
				throw new ValidationException("visit is voided");
			}
			if (!samePatient(review.getVisit().getPatient(), patient)) {
				throw new ValidationException("visit belongs to another patient");
			}
		}
		if (review.getEncounter() != null) {
			if (Boolean.TRUE.equals(review.getEncounter().getVoided())) {
				throw new ValidationException("encounter is voided");
			}
			if (!samePatient(review.getEncounter().getPatient(), patient)) {
				throw new ValidationException("encounter belongs to another patient");
			}
			if (review.getVisit() != null && review.getEncounter().getVisit() != null
			        && !review.getEncounter().getVisit().equals(review.getVisit())) {
				throw new ValidationException("encounter is not part of this visit");
			}
		}
		review.setNote(text(review.getNote(), MedReview.NOTE_MAX, "note"));
		Set<String> ordersSeen = new HashSet<String>();
		int i = 0;
		for (MedReviewItem item : review.getItems()) {
			checkItem(item, patient, ++i, ordersSeen);
			item.setReview(review);
		}
		review.setReviewedBy(user);
		review.setDateReviewed(now());
		return dao.save(review);
	}

	@Override
	public MedReview voidReview(MedReview review, String reason) {
		if (review == null || Boolean.TRUE.equals(review.getVoided())) {
			return review;
		}
		String r = reason == null || reason.trim().isEmpty() ? "voided" : reason.trim();
		if (r.length() > 255) {
			r = r.substring(0, 255);
		}
		User user = currentUser();
		Date when = now();
		review.setVoided(true);
		review.setVoidedBy(user);
		review.setDateVoided(when);
		review.setVoidReason(r);
		for (MedReviewItem item : review.getItems()) {
			if (!Boolean.TRUE.equals(item.getVoided())) {
				item.setVoided(true);
				item.setVoidedBy(user);
				item.setDateVoided(when);
				item.setVoidReason(r);
			}
		}
		return dao.save(review);
	}
}

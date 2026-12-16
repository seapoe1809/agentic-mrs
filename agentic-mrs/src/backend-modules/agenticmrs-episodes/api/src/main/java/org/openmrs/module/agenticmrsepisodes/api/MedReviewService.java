/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api;

import java.util.List;

import org.openmrs.Patient;
import org.openmrs.Visit;
import org.openmrs.annotation.Authorized;
import org.openmrs.api.OpenmrsService;
import org.openmrs.module.agenticmrsepisodes.MedReview;
import org.springframework.transaction.annotation.Transactional;

/**
 * Medicine reconciliation at a visit (TASK-0041 item 5, ADR 0009 amendment 2026-12-10b). View = "Get Orders" (who may
 * see the medicine list); record = "Get Orders" + "Add Observations" (patient-reported information, no order change);
 * void = "Edit Observations". Existing core privileges only.
 */
// SEC[P2|AUTHZ|SEC-1001]: medicine reconciliation uses generic core privileges (view Get Orders, record Get Orders + Add Observations, void Edit Observations) with no patient / care-team scope, and in this distro the Registration Clerk and "Uses Patient Summary" roles hold all three, so front desk and lab staff can record and void reviews; dedicated "View/Record Medication Reconciliation" privileges need the roles/privileges decision (owner)
@Transactional
public interface MedReviewService extends OpenmrsService {

	@Transactional(readOnly = true)
	@Authorized({ "Get Orders" })
	MedReview getReviewByUuid(String uuid);

	/**
	 * Reviews of a patient, newest first (date_reviewed desc).
	 *
	 * @param visit only this visit; null = all visits
	 */
	@Transactional(readOnly = true)
	@Authorized({ "Get Orders" })
	List<MedReview> getReviews(Patient patient, Visit visit, boolean includeVoided, int startIndex, int limit);

	/** Row count for {@link #getReviews} (same filters). */
	@Transactional(readOnly = true)
	@Authorized({ "Get Orders" })
	long countReviews(Patient patient, Visit visit, boolean includeVoided);

	/**
	 * Saves a NEW review as the logged-in user, now (reviewedBy and dateReviewed are always set here). Validates the
	 * links (visit / encounter / orders belong to the patient), each line's status / source / lengths, one line per
	 * order. Existing reviews are not edited.
	 */
	@Authorized(value = { "Get Orders", "Add Observations" }, requireAll = true)
	MedReview saveReview(MedReview review);

	/** Voids the review and its lines. Already voided = no-op. */
	@Authorized({ "Edit Observations" })
	MedReview voidReview(MedReview review, String reason);
}

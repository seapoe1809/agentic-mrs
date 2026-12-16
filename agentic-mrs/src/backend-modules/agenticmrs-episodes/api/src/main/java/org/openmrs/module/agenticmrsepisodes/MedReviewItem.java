/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes;

import javax.persistence.Column;
import javax.persistence.Entity;
import javax.persistence.GeneratedValue;
import javax.persistence.GenerationType;
import javax.persistence.Id;
import javax.persistence.JoinColumn;
import javax.persistence.ManyToOne;
import javax.persistence.Table;

import org.openmrs.BaseOpenmrsData;
import org.openmrs.Concept;
import org.openmrs.Drug;
import org.openmrs.Order;

/**
 * One medicine line of a {@link MedReview} (FHIR R4 MedicationStatement semantics): either an order placed here
 * ({@link #order}) or an outside medicine (another doctor, OTC, AYUSH: {@link #drug}, {@link #concept} and/or
 * {@link #medicineName}), with what the patient actually does ({@link #status}, {@link #doseText}), who said so
 * ({@link #source}, FHIR informationSource) and a note. Outside medicines are never orders and never reach dispensing.
 * PHI.
 */
@Entity
@Table(name = "agenticmrs_med_review_item")
public class MedReviewItem extends BaseOpenmrsData {

	/** FHIR MedicationStatement.status mapping: active, stopped / not-taken, active + different dosage, unknown. */
	public static final String[] STATUSES = { "TAKING", "NOT_TAKING", "TAKING_DIFFERENTLY", "UNKNOWN" };

	/** FHIR MedicationStatement.informationSource kinds (patient, RelatedPerson, pharmacy / other record). */
	public static final String[] SOURCES = { "PATIENT", "CARER", "PHARMACY_RECORD", "OTHER" };

	public static final int TEXT_MAX = 255;

	public static final int NOTE_MAX = 1024;

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	@Column(name = "med_review_item_id")
	private Integer id;

	@ManyToOne(optional = false)
	@JoinColumn(name = "med_review_id", nullable = false)
	private MedReview review;

	@ManyToOne
	@JoinColumn(name = "order_id")
	private Order order;

	@ManyToOne
	@JoinColumn(name = "drug_id")
	private Drug drug;

	@ManyToOne
	@JoinColumn(name = "concept_id")
	private Concept concept;

	@Column(name = "medicine_name", length = TEXT_MAX)
	private String medicineName;

	@Column(name = "dose_text", length = TEXT_MAX)
	private String doseText;

	@Column(name = "prescriber", length = TEXT_MAX)
	private String prescriber;

	@Column(name = "status", nullable = false, length = 30)
	private String status;

	@Column(name = "source", length = 30)
	private String source;

	@Column(name = "note", length = NOTE_MAX)
	private String note;

	@Override
	public Integer getId() {
		return id;
	}

	@Override
	public void setId(Integer id) {
		this.id = id;
	}

	public MedReview getReview() {
		return review;
	}

	public void setReview(MedReview review) {
		this.review = review;
	}

	public Order getOrder() {
		return order;
	}

	public void setOrder(Order order) {
		this.order = order;
	}

	public Drug getDrug() {
		return drug;
	}

	public void setDrug(Drug drug) {
		this.drug = drug;
	}

	public Concept getConcept() {
		return concept;
	}

	public void setConcept(Concept concept) {
		this.concept = concept;
	}

	public String getMedicineName() {
		return medicineName;
	}

	public void setMedicineName(String medicineName) {
		this.medicineName = medicineName;
	}

	public String getDoseText() {
		return doseText;
	}

	public void setDoseText(String doseText) {
		this.doseText = doseText;
	}

	public String getPrescriber() {
		return prescriber;
	}

	public void setPrescriber(String prescriber) {
		this.prescriber = prescriber;
	}

	public String getStatus() {
		return status;
	}

	public void setStatus(String status) {
		this.status = status;
	}

	public String getSource() {
		return source;
	}

	public void setSource(String source) {
		this.source = source;
	}

	public String getNote() {
		return note;
	}

	public void setNote(String note) {
		this.note = note;
	}

	/** True for a medicine not ordered here (no order link). */
	public boolean isOutside() {
		return order == null;
	}
}

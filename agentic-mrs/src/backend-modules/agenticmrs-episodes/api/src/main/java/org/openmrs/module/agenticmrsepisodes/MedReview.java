/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes;

import java.util.ArrayList;
import java.util.Date;
import java.util.List;

import javax.persistence.CascadeType;
import javax.persistence.Column;
import javax.persistence.Entity;
import javax.persistence.GeneratedValue;
import javax.persistence.GenerationType;
import javax.persistence.Id;
import javax.persistence.JoinColumn;
import javax.persistence.ManyToOne;
import javax.persistence.OneToMany;
import javax.persistence.OrderBy;
import javax.persistence.Table;

import org.openmrs.BaseOpenmrsData;
import org.openmrs.Encounter;
import org.openmrs.Patient;
import org.openmrs.User;
import org.openmrs.Visit;

/**
 * "Medicines reviewed" stamp of a medicine reconciliation (TASK-0041 item 5, ADR 0009 amendment 2026-12-10b; TJC
 * NPSG.03.06.01, WHO High 5s "Assuring medication accuracy at transitions in care"): who reviewed the patient's medicine
 * list, when, at which visit, with one {@link MedReviewItem} per medicine (FHIR MedicationStatement semantics; fhir2 here
 * has no MedicationStatement). Reviews are not edited: a correction is a new review, or void + new. PHI.
 */
@Entity
@Table(name = "agenticmrs_med_review")
public class MedReview extends BaseOpenmrsData {

	public static final int NOTE_MAX = 1024;

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	@Column(name = "med_review_id")
	private Integer id;

	@ManyToOne(optional = false)
	@JoinColumn(name = "patient_id", nullable = false)
	private Patient patient;

	@ManyToOne
	@JoinColumn(name = "visit_id")
	private Visit visit;

	@ManyToOne
	@JoinColumn(name = "encounter_id")
	private Encounter encounter;

	@ManyToOne(optional = false)
	@JoinColumn(name = "reviewed_by", nullable = false)
	private User reviewedBy;

	@Column(name = "date_reviewed", nullable = false)
	private Date dateReviewed;

	@Column(name = "note", length = NOTE_MAX)
	private String note;

	@OneToMany(mappedBy = "review", cascade = CascadeType.ALL)
	@OrderBy("id")
	private List<MedReviewItem> items = new ArrayList<MedReviewItem>();

	@Override
	public Integer getId() {
		return id;
	}

	@Override
	public void setId(Integer id) {
		this.id = id;
	}

	public Patient getPatient() {
		return patient;
	}

	public void setPatient(Patient patient) {
		this.patient = patient;
	}

	public Visit getVisit() {
		return visit;
	}

	public void setVisit(Visit visit) {
		this.visit = visit;
	}

	public Encounter getEncounter() {
		return encounter;
	}

	public void setEncounter(Encounter encounter) {
		this.encounter = encounter;
	}

	public User getReviewedBy() {
		return reviewedBy;
	}

	public void setReviewedBy(User reviewedBy) {
		this.reviewedBy = reviewedBy;
	}

	public Date getDateReviewed() {
		return dateReviewed;
	}

	public void setDateReviewed(Date dateReviewed) {
		this.dateReviewed = dateReviewed;
	}

	public String getNote() {
		return note;
	}

	public void setNote(String note) {
		this.note = note;
	}

	public List<MedReviewItem> getItems() {
		return items;
	}

	public void setItems(List<MedReviewItem> items) {
		this.items = items;
	}

	/** Adds a line and sets its back reference. */
	public void addItem(MedReviewItem item) {
		item.setReview(this);
		items.add(item);
	}
}

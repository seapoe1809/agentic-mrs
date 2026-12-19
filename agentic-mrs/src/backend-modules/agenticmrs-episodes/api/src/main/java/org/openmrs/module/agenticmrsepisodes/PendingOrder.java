/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes;

import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.List;

import javax.persistence.Column;
import javax.persistence.Entity;
import javax.persistence.GeneratedValue;
import javax.persistence.GenerationType;
import javax.persistence.Id;
import javax.persistence.JoinColumn;
import javax.persistence.ManyToOne;
import javax.persistence.Table;

import org.openmrs.BaseOpenmrsData;
import org.openmrs.Encounter;
import org.openmrs.Location;
import org.openmrs.Patient;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.Visit;

/**
 * An order basket waiting for a cosign (TASK-0070, PERSONAS.md §5, mode {@code hold_until_cosigned}). It is NOT an
 * OpenMRS Order: nothing reaches the lab, pharmacy or the active order list until the named cosigner (or a holder of
 * "AgenticMRS: Cosign Any Order") cosigns it; then the server creates the real order encounter in the same transaction
 * and links it here ({@link #cosignedEncounter}, {@link #createdOrders}).
 * <p>
 * {@link #basketJson} is the exact encounter payload the phone would have POSTed to /encounter (orders with care
 * setting and dosing), as submitted. If the cosigner edits it, the basket actually ordered is
 * {@link #cosignedBasketJson} and {@link #changesJson} is the diff. Every transition is also a row in
 * {@link PendingOrderEvent} (append only).
 * <p>
 * PHI: patient, clinical content of the basket, free-text note and return reason.
 */
@Entity
@Table(name = "agenticmrs_pending_order")
public class PendingOrder extends BaseOpenmrsData {

	public static final String PENDING = "PENDING";

	public static final String COSIGNED = "COSIGNED";

	public static final String RETURNED = "RETURNED";

	public static final String WITHDRAWN = "WITHDRAWN";

	public static final List<String> STATUSES = Collections
	        .unmodifiableList(Arrays.asList(PENDING, COSIGNED, RETURNED, WITHDRAWN));

	public static final int TEXT_MAX = 1024;

	/** Largest basket accepted (characters of JSON). */
	public static final int BASKET_MAX = 65536;

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	@Column(name = "pending_order_id")
	private Integer id;

	@ManyToOne(optional = false)
	@JoinColumn(name = "patient_id", nullable = false)
	private Patient patient;

	@ManyToOne
	@JoinColumn(name = "visit_id")
	private Visit visit;

	@ManyToOne
	@JoinColumn(name = "location_id")
	private Location location;

	@ManyToOne(optional = false)
	@JoinColumn(name = "submitted_by", nullable = false)
	private User submittedBy;

	@ManyToOne(optional = false)
	@JoinColumn(name = "submitter_provider_id", nullable = false)
	private Provider submitterProvider;

	/** The named cosigner (chosen by the submitter, eligible at submit time). */
	@ManyToOne(optional = false)
	@JoinColumn(name = "cosigner_provider_id", nullable = false)
	private Provider cosigner;

	@Column(name = "status", nullable = false, length = 20)
	private String status = PENDING;

	@Column(name = "basket_json", nullable = false, length = 16777215)
	private String basketJson;

	@Column(name = "cosigned_basket_json", length = 16777215)
	private String cosignedBasketJson;

	@Column(name = "changes_json", length = 65535)
	private String changesJson;

	@Column(name = "note", length = TEXT_MAX)
	private String note;

	@Column(name = "date_submitted", nullable = false)
	private Date dateSubmitted;

	/** When it was cosigned, returned or withdrawn. */
	@Column(name = "date_decided")
	private Date dateDecided;

	@ManyToOne
	@JoinColumn(name = "decided_by")
	private User decidedBy;

	/** The provider who cosigned or returned (the named cosigner, or an admin's own provider). */
	@ManyToOne
	@JoinColumn(name = "decided_provider_id")
	private Provider decidedProvider;

	@Column(name = "return_reason", length = TEXT_MAX)
	private String returnReason;

	@ManyToOne
	@JoinColumn(name = "cosigned_encounter_id")
	private Encounter cosignedEncounter;

	/** JSON array of the uuids of the orders created at cosign. */
	@Column(name = "created_orders", length = 65535)
	private String createdOrders;

	/** A resubmission after a return points at the returned row. */
	@ManyToOne
	@JoinColumn(name = "previous_pending_order_id")
	private PendingOrder previousPendingOrder;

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

	public Location getLocation() {
		return location;
	}

	public void setLocation(Location location) {
		this.location = location;
	}

	public User getSubmittedBy() {
		return submittedBy;
	}

	public void setSubmittedBy(User submittedBy) {
		this.submittedBy = submittedBy;
	}

	public Provider getSubmitterProvider() {
		return submitterProvider;
	}

	public void setSubmitterProvider(Provider submitterProvider) {
		this.submitterProvider = submitterProvider;
	}

	public Provider getCosigner() {
		return cosigner;
	}

	public void setCosigner(Provider cosigner) {
		this.cosigner = cosigner;
	}

	public String getStatus() {
		return status;
	}

	public void setStatus(String status) {
		this.status = status;
	}

	public String getBasketJson() {
		return basketJson;
	}

	public void setBasketJson(String basketJson) {
		this.basketJson = basketJson;
	}

	public String getCosignedBasketJson() {
		return cosignedBasketJson;
	}

	public void setCosignedBasketJson(String cosignedBasketJson) {
		this.cosignedBasketJson = cosignedBasketJson;
	}

	public String getChangesJson() {
		return changesJson;
	}

	public void setChangesJson(String changesJson) {
		this.changesJson = changesJson;
	}

	public String getNote() {
		return note;
	}

	public void setNote(String note) {
		this.note = note;
	}

	public Date getDateSubmitted() {
		return dateSubmitted;
	}

	public void setDateSubmitted(Date dateSubmitted) {
		this.dateSubmitted = dateSubmitted;
	}

	public Date getDateDecided() {
		return dateDecided;
	}

	public void setDateDecided(Date dateDecided) {
		this.dateDecided = dateDecided;
	}

	public User getDecidedBy() {
		return decidedBy;
	}

	public void setDecidedBy(User decidedBy) {
		this.decidedBy = decidedBy;
	}

	public Provider getDecidedProvider() {
		return decidedProvider;
	}

	public void setDecidedProvider(Provider decidedProvider) {
		this.decidedProvider = decidedProvider;
	}

	public String getReturnReason() {
		return returnReason;
	}

	public void setReturnReason(String returnReason) {
		this.returnReason = returnReason;
	}

	public Encounter getCosignedEncounter() {
		return cosignedEncounter;
	}

	public void setCosignedEncounter(Encounter cosignedEncounter) {
		this.cosignedEncounter = cosignedEncounter;
	}

	public String getCreatedOrders() {
		return createdOrders;
	}

	public void setCreatedOrders(String createdOrders) {
		this.createdOrders = createdOrders;
	}

	public PendingOrder getPreviousPendingOrder() {
		return previousPendingOrder;
	}

	public void setPreviousPendingOrder(PendingOrder previousPendingOrder) {
		this.previousPendingOrder = previousPendingOrder;
	}
}

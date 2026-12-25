/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.credentialing;

import java.util.Date;

import javax.persistence.Column;
import javax.persistence.Entity;
import javax.persistence.GeneratedValue;
import javax.persistence.GenerationType;
import javax.persistence.Id;
import javax.persistence.JoinColumn;
import javax.persistence.ManyToOne;
import javax.persistence.Table;
import javax.persistence.Temporal;
import javax.persistence.TemporalType;

import org.openmrs.BaseOpenmrsData;
import org.openmrs.Provider;

/**
 * A credentialing application of a staff member (TASK-0077): {@link #kind} hospital_privileges | payer_enrolment |
 * initial_credentialing | recredentialing (knowledgebase application_kinds), {@link #status} draft | submitted |
 * in_review | approved | denied | withdrawn, {@link #nextDueOn} = the next recredentialing / renewal date (alerts).
 * Classification PII. Void only.
 */
@Entity
@Table(name = "agenticmrs_credential_application")
public class CredentialApplication extends BaseOpenmrsData {

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	@Column(name = "credential_application_id")
	private Integer id;

	@ManyToOne(optional = false)
	@JoinColumn(name = "provider_id", nullable = false)
	private Provider provider;

	@Column(name = "kind", nullable = false, length = 50)
	private String kind;

	@Column(name = "organisation", length = 255)
	private String organisation;

	@Temporal(TemporalType.DATE)
	@Column(name = "submitted_on")
	private Date submittedOn;

	@Column(name = "status", nullable = false, length = 20)
	private String status;

	@Temporal(TemporalType.DATE)
	@Column(name = "decision_on")
	private Date decisionOn;

	@Temporal(TemporalType.DATE)
	@Column(name = "next_due_on")
	private Date nextDueOn;

	@Column(name = "notes", length = 2048)
	private String notes;

	@Override
	public Integer getId() {
		return id;
	}

	@Override
	public void setId(Integer id) {
		this.id = id;
	}

	public Provider getProvider() {
		return provider;
	}

	public void setProvider(Provider provider) {
		this.provider = provider;
	}

	public String getKind() {
		return kind;
	}

	public void setKind(String kind) {
		this.kind = kind;
	}

	public String getOrganisation() {
		return organisation;
	}

	public void setOrganisation(String organisation) {
		this.organisation = organisation;
	}

	public Date getSubmittedOn() {
		return submittedOn;
	}

	public void setSubmittedOn(Date submittedOn) {
		this.submittedOn = submittedOn;
	}

	public String getStatus() {
		return status;
	}

	public void setStatus(String status) {
		this.status = status;
	}

	public Date getDecisionOn() {
		return decisionOn;
	}

	public void setDecisionOn(Date decisionOn) {
		this.decisionOn = decisionOn;
	}

	public Date getNextDueOn() {
		return nextDueOn;
	}

	public void setNextDueOn(Date nextDueOn) {
		this.nextDueOn = nextDueOn;
	}

	public String getNotes() {
		return notes;
	}

	public void setNotes(String notes) {
		this.notes = notes;
	}
}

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
 * A professional reference of a staff member (TASK-0077): the referee's name, role / organisation, email, phone and
 * relationship, when it was requested (the user sent the {@code mailto:} mail from their own mail app and confirmed) and
 * received; {@link #status} not_requested | requested | received | declined. The letters are
 * {@link CredentialDocument}s with this reference as owner. Classification PII (referee contact details). Void only.
 */
@Entity
@Table(name = "agenticmrs_credential_reference")
public class CredentialReference extends BaseOpenmrsData {

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	@Column(name = "credential_reference_id")
	private Integer id;

	@ManyToOne(optional = false)
	@JoinColumn(name = "provider_id", nullable = false)
	private Provider provider;

	@Column(name = "referee_name", nullable = false, length = 255)
	private String refereeName;

	@Column(name = "referee_role", length = 255)
	private String refereeRole;

	@Column(name = "referee_email", length = 255)
	private String refereeEmail;

	@Column(name = "referee_phone", length = 50)
	private String refereePhone;

	@Column(name = "relationship", length = 255)
	private String relationship;

	@Temporal(TemporalType.DATE)
	@Column(name = "requested_on")
	private Date requestedOn;

	@Temporal(TemporalType.DATE)
	@Column(name = "received_on")
	private Date receivedOn;

	@Column(name = "status", nullable = false, length = 20)
	private String status;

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

	public String getRefereeName() {
		return refereeName;
	}

	public void setRefereeName(String refereeName) {
		this.refereeName = refereeName;
	}

	public String getRefereeRole() {
		return refereeRole;
	}

	public void setRefereeRole(String refereeRole) {
		this.refereeRole = refereeRole;
	}

	public String getRefereeEmail() {
		return refereeEmail;
	}

	public void setRefereeEmail(String refereeEmail) {
		this.refereeEmail = refereeEmail;
	}

	public String getRefereePhone() {
		return refereePhone;
	}

	public void setRefereePhone(String refereePhone) {
		this.refereePhone = refereePhone;
	}

	public String getRelationship() {
		return relationship;
	}

	public void setRelationship(String relationship) {
		this.relationship = relationship;
	}

	public Date getRequestedOn() {
		return requestedOn;
	}

	public void setRequestedOn(Date requestedOn) {
		this.requestedOn = requestedOn;
	}

	public Date getReceivedOn() {
		return receivedOn;
	}

	public void setReceivedOn(Date receivedOn) {
		this.receivedOn = receivedOn;
	}

	public String getStatus() {
		return status;
	}

	public void setStatus(String status) {
		this.status = status;
	}

	public String getNotes() {
		return notes;
	}

	public void setNotes(String notes) {
		this.notes = notes;
	}
}

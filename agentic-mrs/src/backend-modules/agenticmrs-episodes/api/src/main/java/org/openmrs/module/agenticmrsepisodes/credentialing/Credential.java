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
import org.openmrs.User;

/**
 * One credential of a staff member (TASK-0077, ADR 0019): a licence / registration, DEA or state controlled-substance
 * registration, board certification, NPI, malpractice insurance, BLS / ACLS, hospital privileges or other ({@link #type}
 * = an id of knowledgebase credentialing/credential-types.json). {@link #status} is the stored status (active | pending |
 * expired | suspended | revoked); the nightly task and every read treat an active / pending record past
 * {@link #expiresOn} as expired. {@link #deaSchedules} = comma list of 2, 2N, 3, 3N, 4, 5 (DEA / state CSR types only).
 * {@link #verifiedBy} is always the signed-in user who set {@link #verifiedOn}. Void only, never deleted.
 * <p>
 * Classification PII (staff, not patients): number, authority, dates, notes.
 */
// SEC[P2|PHI-AT-REST|SEC-1770]: staff licence / DEA numbers, dates and notes (PII) are stored in clear in agenticmrs_credential* and readable by any DB / backup reader; no column or backup encryption, no retention rule. Encrypt at rest (DB / volume) and set a retention policy before production (owner: setup + security)
@Entity
@Table(name = "agenticmrs_credential")
public class Credential extends BaseOpenmrsData {

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	@Column(name = "credential_id")
	private Integer id;

	@ManyToOne(optional = false)
	@JoinColumn(name = "provider_id", nullable = false)
	private Provider provider;

	@Column(name = "credential_type", nullable = false, length = 50)
	private String type;

	@Column(name = "number", length = 64)
	private String number;

	@Column(name = "issuing_authority", length = 255)
	private String issuingAuthority;

	@Column(name = "jurisdiction", length = 100)
	private String jurisdiction;

	@Temporal(TemporalType.DATE)
	@Column(name = "issued_on")
	private Date issuedOn;

	@Temporal(TemporalType.DATE)
	@Column(name = "expires_on")
	private Date expiresOn;

	@Column(name = "status", nullable = false, length = 20)
	private String status;

	@Temporal(TemporalType.DATE)
	@Column(name = "verified_on")
	private Date verifiedOn;

	@ManyToOne
	@JoinColumn(name = "verified_by")
	private User verifiedBy;

	@Column(name = "verification_method", length = 30)
	private String verificationMethod;

	@Column(name = "dea_schedules", length = 64)
	private String deaSchedules;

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

	public String getType() {
		return type;
	}

	public void setType(String type) {
		this.type = type;
	}

	public String getNumber() {
		return number;
	}

	public void setNumber(String number) {
		this.number = number;
	}

	public String getIssuingAuthority() {
		return issuingAuthority;
	}

	public void setIssuingAuthority(String issuingAuthority) {
		this.issuingAuthority = issuingAuthority;
	}

	public String getJurisdiction() {
		return jurisdiction;
	}

	public void setJurisdiction(String jurisdiction) {
		this.jurisdiction = jurisdiction;
	}

	public Date getIssuedOn() {
		return issuedOn;
	}

	public void setIssuedOn(Date issuedOn) {
		this.issuedOn = issuedOn;
	}

	public Date getExpiresOn() {
		return expiresOn;
	}

	public void setExpiresOn(Date expiresOn) {
		this.expiresOn = expiresOn;
	}

	public String getStatus() {
		return status;
	}

	public void setStatus(String status) {
		this.status = status;
	}

	public Date getVerifiedOn() {
		return verifiedOn;
	}

	public void setVerifiedOn(Date verifiedOn) {
		this.verifiedOn = verifiedOn;
	}

	public User getVerifiedBy() {
		return verifiedBy;
	}

	public void setVerifiedBy(User verifiedBy) {
		this.verifiedBy = verifiedBy;
	}

	public String getVerificationMethod() {
		return verificationMethod;
	}

	public void setVerificationMethod(String verificationMethod) {
		this.verificationMethod = verificationMethod;
	}

	public String getDeaSchedules() {
		return deaSchedules;
	}

	public void setDeaSchedules(String deaSchedules) {
		this.deaSchedules = deaSchedules;
	}

	public String getNotes() {
		return notes;
	}

	public void setNotes(String notes) {
		this.notes = notes;
	}
}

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

import org.openmrs.Provider;
import org.openmrs.User;

/**
 * SEC-1780 (1.8.2): one append-only change of one field of a credentialing record (credential, application,
 * reference or document): which field, the value before and after, who changed it and when, and the action (create,
 * update, void, requested, received, extraction, expiry). Written in the same transaction as the change; never
 * updated or deleted by the module (no setters after construction, the DAO only inserts). Classification PII (it holds
 * earlier licence numbers, dates and referee details).
 */
@Entity
@Table(name = "agenticmrs_credential_history")
public class CredentialHistory {

	public static final int VALUE_MAX = 4000;

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	@Column(name = "credential_history_id")
	private Integer id;

	@Column(name = "record_kind", nullable = false, length = 20, updatable = false)
	private String recordKind;

	@Column(name = "record_uuid", nullable = false, length = 38, updatable = false)
	private String recordUuid;

	@ManyToOne(optional = false)
	@JoinColumn(name = "provider_id", nullable = false, updatable = false)
	private Provider provider;

	@Column(name = "action", nullable = false, length = 20, updatable = false)
	private String action;

	@Column(name = "field", nullable = false, length = 50, updatable = false)
	private String field;

	@Column(name = "old_value", length = VALUE_MAX, updatable = false)
	private String oldValue;

	@Column(name = "new_value", length = VALUE_MAX, updatable = false)
	private String newValue;

	@ManyToOne
	@JoinColumn(name = "changed_by", updatable = false)
	private User changedBy;

	@Temporal(TemporalType.TIMESTAMP)
	@Column(name = "changed_at", nullable = false, updatable = false)
	private Date changedAt;

	@Column(name = "uuid", nullable = false, unique = true, length = 38, updatable = false)
	private String uuid;

	protected CredentialHistory() {
		// Hibernate
	}

	public CredentialHistory(String recordKind, String recordUuid, Provider provider, String action, String field,
	    String oldValue, String newValue, User changedBy, Date changedAt) {
		this.recordKind = recordKind;
		this.recordUuid = recordUuid;
		this.provider = provider;
		this.action = action;
		this.field = field;
		this.oldValue = clip(oldValue);
		this.newValue = clip(newValue);
		this.changedBy = changedBy;
		this.changedAt = changedAt;
		this.uuid = java.util.UUID.randomUUID().toString();
	}

	static String clip(String v) {
		return v == null || v.length() <= VALUE_MAX ? v : v.substring(0, VALUE_MAX - 1) + "\u2026";
	}

	public Integer getId() {
		return id;
	}

	public String getRecordKind() {
		return recordKind;
	}

	public String getRecordUuid() {
		return recordUuid;
	}

	public Provider getProvider() {
		return provider;
	}

	public String getAction() {
		return action;
	}

	public String getField() {
		return field;
	}

	public String getOldValue() {
		return oldValue;
	}

	public String getNewValue() {
		return newValue;
	}

	public User getChangedBy() {
		return changedBy;
	}

	public Date getChangedAt() {
		return changedAt;
	}

	public String getUuid() {
		return uuid;
	}
}

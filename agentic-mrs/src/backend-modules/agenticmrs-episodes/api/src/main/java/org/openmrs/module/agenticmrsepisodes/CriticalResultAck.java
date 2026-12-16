/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes;

import java.util.Date;

import javax.persistence.Column;
import javax.persistence.Entity;
import javax.persistence.GeneratedValue;
import javax.persistence.GenerationType;
import javax.persistence.Id;
import javax.persistence.JoinColumn;
import javax.persistence.ManyToOne;
import javax.persistence.Table;

import org.openmrs.BaseOpenmrsData;
import org.openmrs.Obs;
import org.openmrs.User;

/**
 * Close-the-loop acknowledgement of one critical result (an obs whose core interpretation is critical) by one user
 * (TASK-0039 item 5, ADR 0009 amendment 2026-12-09; TJC NPSG.02.03.01 "documentation is required"). One row per
 * (obs, user); undo = void, acknowledging again re-activates the same row. PHI: it says who acted on which patient's
 * critical result, and {@link #note} is clinical free text.
 */
@Entity
@Table(name = "agenticmrs_critical_result_ack")
public class CriticalResultAck extends BaseOpenmrsData {

	/** Allowed values of {@link #action} (documentation categories, not clinical logic). */
	public static final String[] ACTIONS = { "REVIEWED", "ACTION_TAKEN", "PATIENT_INFORMED", "NO_ACTION_NEEDED" };

	public static final String DEFAULT_ACTION = "REVIEWED";

	public static final int NOTE_MAX = 1024;

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	@Column(name = "critical_result_ack_id")
	private Integer id;

	@ManyToOne(optional = false)
	@JoinColumn(name = "obs_id", nullable = false)
	private Obs obs;

	@ManyToOne(optional = false)
	@JoinColumn(name = "acknowledged_by", nullable = false)
	private User acknowledgedBy;

	@Column(name = "date_acknowledged", nullable = false)
	private Date dateAcknowledged;

	@Column(name = "action", nullable = false, length = 50)
	private String action;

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

	public Obs getObs() {
		return obs;
	}

	public void setObs(Obs obs) {
		this.obs = obs;
	}

	public User getAcknowledgedBy() {
		return acknowledgedBy;
	}

	public void setAcknowledgedBy(User acknowledgedBy) {
		this.acknowledgedBy = acknowledgedBy;
	}

	public Date getDateAcknowledged() {
		return dateAcknowledged;
	}

	public void setDateAcknowledged(Date dateAcknowledged) {
		this.dateAcknowledged = dateAcknowledged;
	}

	public String getAction() {
		return action;
	}

	public void setAction(String action) {
		this.action = action;
	}

	public String getNote() {
		return note;
	}

	public void setNote(String note) {
		this.note = note;
	}
}

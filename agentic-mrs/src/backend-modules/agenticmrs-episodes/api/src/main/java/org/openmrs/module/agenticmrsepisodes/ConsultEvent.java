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

import org.openmrs.BaseOpenmrsObject;
import org.openmrs.Provider;
import org.openmrs.User;

/**
 * One transition of a {@link Consult} (TASK-0072, ADR 0017): REQUESTED, ACCEPTED, DECLINED, ANSWERED, CLOSED,
 * WITHDRAWN; who, as which provider, when, and a detail (decline / withdraw reason, or the response encounter uuid).
 * Append only: the service never updates or deletes a row, and there is no void.
 */
@Entity
@Table(name = "agenticmrs_consult_event")
public class ConsultEvent extends BaseOpenmrsObject {

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	@Column(name = "consult_event_id")
	private Integer id;

	@ManyToOne(optional = false)
	@JoinColumn(name = "consult_id", nullable = false)
	private Consult consult;

	/** One of {@link Consult#STATUSES} (the status the transition led to). */
	@Column(name = "action", nullable = false, length = 20)
	private String action;

	@ManyToOne(optional = false)
	@JoinColumn(name = "user_id", nullable = false)
	private User user;

	@ManyToOne
	@JoinColumn(name = "provider_id")
	private Provider provider;

	@Column(name = "date_occurred", nullable = false)
	private Date dateOccurred;

	@Column(name = "detail", length = 65535)
	private String detail;

	@Override
	public Integer getId() {
		return id;
	}

	@Override
	public void setId(Integer id) {
		this.id = id;
	}

	public Consult getConsult() {
		return consult;
	}

	public void setConsult(Consult consult) {
		this.consult = consult;
	}

	public String getAction() {
		return action;
	}

	public void setAction(String action) {
		this.action = action;
	}

	public User getUser() {
		return user;
	}

	public void setUser(User user) {
		this.user = user;
	}

	public Provider getProvider() {
		return provider;
	}

	public void setProvider(Provider provider) {
		this.provider = provider;
	}

	public Date getDateOccurred() {
		return dateOccurred;
	}

	public void setDateOccurred(Date dateOccurred) {
		this.dateOccurred = dateOccurred;
	}

	public String getDetail() {
		return detail;
	}

	public void setDetail(String detail) {
		this.detail = detail;
	}
}

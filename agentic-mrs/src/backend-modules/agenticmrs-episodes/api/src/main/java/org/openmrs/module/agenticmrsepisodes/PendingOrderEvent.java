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
 * One transition of a {@link PendingOrder} (TASK-0070, PERSONAS.md §5 step 6): SUBMITTED, EDITED, COSIGNED, RETURNED,
 * WITHDRAWN; who, as which provider, when, and a detail (return / withdraw reason, or the edit diff as JSON). Append
 * only: the service never updates or deletes a row, and there is no void.
 */
@Entity
@Table(name = "agenticmrs_pending_order_event")
public class PendingOrderEvent extends BaseOpenmrsObject {

	public static final String SUBMITTED = "SUBMITTED";

	public static final String EDITED = "EDITED";

	public static final String COSIGNED = "COSIGNED";

	public static final String RETURNED = "RETURNED";

	public static final String WITHDRAWN = "WITHDRAWN";

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	@Column(name = "pending_order_event_id")
	private Integer id;

	@ManyToOne(optional = false)
	@JoinColumn(name = "pending_order_id", nullable = false)
	private PendingOrder pendingOrder;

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

	public PendingOrder getPendingOrder() {
		return pendingOrder;
	}

	public void setPendingOrder(PendingOrder pendingOrder) {
		this.pendingOrder = pendingOrder;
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

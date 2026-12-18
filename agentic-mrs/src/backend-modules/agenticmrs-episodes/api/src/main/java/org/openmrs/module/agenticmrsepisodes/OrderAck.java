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
import org.openmrs.Order;
import org.openmrs.Provider;
import org.openmrs.User;

/**
 * "I saw this order and will act on it" (TASK-0065, PERSONAS.md §7, button {@code order.acknowledge}). One row per
 * acknowledgement of one order by one user in one scope (nurse = order seen, pharmacist = medicine order verified, lab =
 * request received, clerk = referral / follow-up ready to book). The order itself is never changed.
 * <p>
 * Undo = void. Re-acknowledging after an undo writes a NEW row, so the void stays in the audit trail. At most one active
 * row per (order, user, scope) is enforced by the database: {@link #activeKey} is TRUE on the active row and NULL on
 * voided rows, and the unique key {@code agenticmrs_order_ack_active} covers (order_id, acknowledged_by, scope,
 * active_key); NULLs never collide in a MariaDB/MySQL unique index.
 * <p>
 * PHI: it says who acted on which patient's order, and {@link #note} is free text.
 */
@Entity
@Table(name = "agenticmrs_order_ack")
public class OrderAck extends BaseOpenmrsData {

	public static final String SCOPE_NURSE = "nurse";

	public static final String SCOPE_PHARMACIST = "pharmacist";

	public static final String SCOPE_LAB = "lab";

	public static final String SCOPE_CLERK = "clerk";

	/** Allowed scope keys (persona acknowledge_scope, PERSONAS.md §7). */
	public static final List<String> SCOPES = Collections
	        .unmodifiableList(Arrays.asList(SCOPE_NURSE, SCOPE_PHARMACIST, SCOPE_LAB, SCOPE_CLERK));

	public static final int NOTE_MAX = 1024;

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	@Column(name = "order_ack_id")
	private Integer id;

	@ManyToOne(optional = false)
	@JoinColumn(name = "order_id", nullable = false)
	private Order order;

	@ManyToOne(optional = false)
	@JoinColumn(name = "acknowledged_by", nullable = false)
	private User acknowledgedBy;

	/** The acknowledging user's provider record at the time, if they have one (display and audit; may be null). */
	@ManyToOne
	@JoinColumn(name = "provider_id")
	private Provider provider;

	@Column(name = "scope", nullable = false, length = 20)
	private String scope;

	@Column(name = "date_acknowledged", nullable = false)
	private Date dateAcknowledged;

	@Column(name = "note", length = NOTE_MAX)
	private String note;

	/** TRUE while active, NULL once voided (see the class comment). Never FALSE. */
	@Column(name = "active_key")
	private Boolean activeKey = Boolean.TRUE;

	@Override
	public Integer getId() {
		return id;
	}

	@Override
	public void setId(Integer id) {
		this.id = id;
	}

	public Order getOrder() {
		return order;
	}

	public void setOrder(Order order) {
		this.order = order;
	}

	public User getAcknowledgedBy() {
		return acknowledgedBy;
	}

	public void setAcknowledgedBy(User acknowledgedBy) {
		this.acknowledgedBy = acknowledgedBy;
	}

	public Provider getProvider() {
		return provider;
	}

	public void setProvider(Provider provider) {
		this.provider = provider;
	}

	public String getScope() {
		return scope;
	}

	public void setScope(String scope) {
		this.scope = scope;
	}

	public Date getDateAcknowledged() {
		return dateAcknowledged;
	}

	public void setDateAcknowledged(Date dateAcknowledged) {
		this.dateAcknowledged = dateAcknowledged;
	}

	public String getNote() {
		return note;
	}

	public void setNote(String note) {
		this.note = note;
	}

	public Boolean getActiveKey() {
		return activeKey;
	}

	public void setActiveKey(Boolean activeKey) {
		this.activeKey = activeKey;
	}
}

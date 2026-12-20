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
import javax.persistence.EnumType;
import javax.persistence.Enumerated;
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
 * One "Mark done" step on an order (TASK-0073, BUG-0330): {@link #ACTION_COMPLETED} (the fulfiller status was set to
 * COMPLETED) or {@link #ACTION_UNDONE} (the exact earlier status and comment were restored, null included). Who
 * ({@link #user}, {@link #provider}), when ({@link #dateOccurred}, server time), the order's fulfiller status and
 * comment before ({@code previous*}) and after ({@code new*}) the step, and for an undo the completion it reverses
 * ({@link #reverses}; unique, so a completion is undone at most once).
 * <p>
 * Append only: the service writes a new row per step and never updates or voids one. {@code voided} (BaseOpenmrsData)
 * is there only for a data correction by an administrator; voided rows are ignored by every read. The row uuid is the
 * client's uuid for a completion (ADR 0014 duplicate-safe retry).
 * <p>
 * PHI-adjacent: it says who acted on which patient's order, and the comments are free text (classification PHI).
 */
@Entity
@Table(name = "agenticmrs_order_completion_event")
public class OrderCompletionEvent extends BaseOpenmrsData {

	public static final String ACTION_COMPLETED = "COMPLETED";

	public static final String ACTION_UNDONE = "UNDONE";

	/** Same as orders.fulfiller_comment. */
	public static final int COMMENT_MAX = 1024;

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	@Column(name = "order_completion_event_id")
	private Integer id;

	@ManyToOne(optional = false)
	@JoinColumn(name = "order_id", nullable = false)
	private Order order;

	@Column(name = "action", nullable = false, length = 20)
	private String action;

	@ManyToOne(optional = false)
	@JoinColumn(name = "user_id", nullable = false)
	private User user;

	/** The acting user's own provider record at the time, if any (display and audit; may be null). */
	@ManyToOne
	@JoinColumn(name = "provider_id")
	private Provider provider;

	@Column(name = "date_occurred", nullable = false)
	private Date dateOccurred;

	@Enumerated(EnumType.STRING)
	@Column(name = "previous_status", length = 50)
	private Order.FulfillerStatus previousStatus;

	@Column(name = "previous_comment", length = COMMENT_MAX)
	private String previousComment;

	@Enumerated(EnumType.STRING)
	@Column(name = "new_status", length = 50)
	private Order.FulfillerStatus newStatus;

	@Column(name = "new_comment", length = COMMENT_MAX)
	private String newComment;

	/** For an UNDONE row: the COMPLETED row it reverses. Null for COMPLETED rows. */
	@ManyToOne
	@JoinColumn(name = "reverses_event_id")
	private OrderCompletionEvent reverses;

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

	public Order.FulfillerStatus getPreviousStatus() {
		return previousStatus;
	}

	public void setPreviousStatus(Order.FulfillerStatus previousStatus) {
		this.previousStatus = previousStatus;
	}

	public String getPreviousComment() {
		return previousComment;
	}

	public void setPreviousComment(String previousComment) {
		this.previousComment = previousComment;
	}

	public Order.FulfillerStatus getNewStatus() {
		return newStatus;
	}

	public void setNewStatus(Order.FulfillerStatus newStatus) {
		this.newStatus = newStatus;
	}

	public String getNewComment() {
		return newComment;
	}

	public void setNewComment(String newComment) {
		this.newComment = newComment;
	}

	public OrderCompletionEvent getReverses() {
		return reverses;
	}

	public void setReverses(OrderCompletionEvent reverses) {
		this.reverses = reverses;
	}
}

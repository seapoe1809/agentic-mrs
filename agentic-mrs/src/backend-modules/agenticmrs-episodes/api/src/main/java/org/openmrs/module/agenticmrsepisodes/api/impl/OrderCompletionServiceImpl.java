/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import java.util.Date;

import org.openmrs.DrugOrder;
import org.openmrs.Order;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.impl.BaseOpenmrsService;
import org.openmrs.module.agenticmrsepisodes.OrderCompletionEvent;
import org.openmrs.module.agenticmrsepisodes.api.OrderCompletionService;
import org.openmrs.module.agenticmrsepisodes.api.db.OrderCompletionDao;

/** See {@link OrderCompletionService}. Every write runs under the order row lock (SELECT ... FOR UPDATE). */
// SEC[P3|AUDIT|SEC-1561]: agenticmrs_order_completion_event rows are append-only by code only (no tamper evidence: a DB writer can edit them), GET /completion reads are not audited, and fulfiller changes through stock REST /order/{uuid}/fulfillerdetails (still open to Edit Orders holders, SEC-1521) write no event, so the trail is complete only for Mark done / Undo through this module; undo refuses when the order changed since (changedSince). Hash-chain or DB-level append-only grants before production, and route the phone's lab / pharmacy fulfiller writes through an audited path (owner: schema + security)
public class OrderCompletionServiceImpl extends BaseOpenmrsService implements OrderCompletionService {

	public static final String CODE_INVALID = "agenticmrs.orderComplete.invalid";

	public static final String CODE_DRUG_ORDER = "agenticmrs.orderComplete.drugOrder";

	public static final String CODE_NOT_ACTIVE = "agenticmrs.orderComplete.notActive";

	public static final String CODE_ALREADY_DONE = "agenticmrs.orderComplete.alreadyDone";

	public static final String CODE_NOTHING_TO_UNDO = "agenticmrs.orderComplete.nothingToUndo";

	public static final String CODE_CHANGED_SINCE = "agenticmrs.orderComplete.changedSince";

	private OrderCompletionDao dao;

	public void setDao(OrderCompletionDao dao) {
		this.dao = dao;
	}

	// ── seams (overridden in tests) ────────────────────────────────────────────────────────────────────────────

	protected User currentUser() {
		return Context.getAuthenticatedUser();
	}

	protected Date now() {
		return new Date();
	}

	protected boolean hasPrivilege(String privilege) {
		return Context.hasPrivilege(privilege);
	}

	// ── checks ─────────────────────────────────────────────────────────────────────────────────────────────────

	/** Same check as the @Authorized annotation, repeated (a caller that bypasses the AOP proxy is still refused). */
	protected void requireAll(String... privileges) {
		for (String p : privileges) {
			if (!hasPrivilege(p)) {
				throw new APIAuthenticationException("Privilege required: " + p);
			}
		}
	}

	static ValidationException fail(String code, String message) {
		return SupervisorServiceImpl.failure(code, message);
	}

	static boolean isDrugOrder(Order o) {
		return o instanceof DrugOrder || OrderAckServiceImpl.isKind(o, DrugOrder.class);
	}

	/** Active now: not voided, not a DISCONTINUE order, activated, not stopped, not expired. */
	static boolean isActive(Order o, Date now) {
		return !Boolean.TRUE.equals(o.getVoided()) && o.getAction() != Order.Action.DISCONTINUE
		        && o.getDateActivated() != null && !o.getDateActivated().after(now)
		        && (o.getDateStopped() == null || o.getDateStopped().after(now))
		        && (o.getAutoExpireDate() == null || o.getAutoExpireDate().after(now));
	}

	/** The shared rules of complete and undo (the order is already locked). */
	void checkOrder(Order o, Date now) {
		if (isDrugOrder(o)) {
			throw fail(CODE_DRUG_ORDER, "Medicine orders are finished by the pharmacy (dispense), not with Mark done.");
		}
		if (Boolean.TRUE.equals(o.getVoided())) {
			throw fail(CODE_NOT_ACTIVE, "This order was removed (voided).");
		}
		if (o.getPatient() == null || Boolean.TRUE.equals(o.getPatient().getVoided())) {
			throw fail(CODE_NOT_ACTIVE, "This patient's record was removed (voided).");
		}
		if (!isActive(o, now)) {
			throw fail(CODE_NOT_ACTIVE, "This order is no longer active (stopped or expired).");
		}
	}

	static String normaliseComment(String comment) {
		if (comment == null || comment.trim().isEmpty()) {
			return null;
		}
		String c = comment.trim();
		if (c.length() > OrderCompletionEvent.COMMENT_MAX) {
			throw fail(CODE_INVALID, "The comment is longer than " + OrderCompletionEvent.COMMENT_MAX + " characters.");
		}
		return c;
	}

	static boolean sameUser(User a, User b) {
		return PendingOrderServiceImpl.sameUser(a, b);
	}

	static boolean sameId(Integer a, Integer b, Object x, Object y) {
		return a != null && b != null ? a.equals(b) : x == y;
	}

	static boolean equal(Object a, Object b) {
		return a == null ? b == null : a.equals(b);
	}

	Provider providerOf(User user) {
		return user == null || user.getPerson() == null ? null : dao.getProviderOf(user.getPerson());
	}

	User me() {
		User me = currentUser();
		if (me == null) {
			throw new APIAuthenticationException("not logged in");
		}
		return me;
	}

	Order lock(String orderUuid) {
		Order o = orderUuid == null ? null : dao.lockOrder(orderUuid);
		if (o == null) {
			throw fail(CODE_INVALID, "Unknown order " + orderUuid + ".");
		}
		return o;
	}

	// ── reads ──────────────────────────────────────────────────────────────────────────────────────────────────

	@Override
	public Order getOrderByUuid(String uuid) {
		requireAll(PRIV_GET_ORDERS);
		return uuid == null ? null : dao.getOrder(uuid);
	}

	@Override
	public OrderCompletionEvent getLatest(Order order) {
		requireAll(PRIV_GET_ORDERS);
		return order == null ? null : dao.getLatest(order, false);
	}

	@Override
	public boolean canUndo(OrderCompletionEvent c) {
		requireAll(PRIV_GET_ORDERS);
		if (c == null || !OrderCompletionEvent.ACTION_COMPLETED.equals(c.getAction()) || !hasPrivilege(PRIV_EDIT_ORDERS)) {
			return false;
		}
		User me = currentUser();
		return me != null && mayUndo(c, me, now());
	}

	/** Own completion within {@link #UNDO_HOURS} hours, or the admin privilege. */
	boolean mayUndo(OrderCompletionEvent c, User me, Date now) {
		if (hasPrivilege(PRIV_UNDO_ANY)) {
			return true;
		}
		return sameUser(c.getUser(), me) && c.getDateOccurred() != null
		        && now.getTime() - c.getDateOccurred().getTime() <= UNDO_HOURS * 3600000L;
	}

	// ── writes ─────────────────────────────────────────────────────────────────────────────────────────────────

	@Override
	public OrderCompletionEvent complete(String orderUuid, String comment, String clientUuid) {
		requireAll(PRIV_EDIT_ORDERS, PRIV_GET_ORDERS);
		User me = me();
		String text = normaliseComment(comment);
		String uuid = clientUuid == null || clientUuid.trim().isEmpty() ? null : clientUuid.trim();
		if (uuid != null && !ConsultServiceImpl.isUuid(uuid)) {
			throw fail(CODE_INVALID, "uuid must be a UUID (8-4-4-4-12 hex digits).");
		}
		Order o = lock(orderUuid);
		if (uuid != null) {
			OrderCompletionEvent byUuid = dao.getByUuid(uuid, true);
			if (byUuid != null) {
				if (OrderCompletionEvent.ACTION_COMPLETED.equals(byUuid.getAction()) && byUuid.getOrder() != null
				        && sameId(byUuid.getOrder().getOrderId(), o.getOrderId(), byUuid.getOrder(), o)
				        && sameUser(byUuid.getUser(), me)) {
					return byUuid; // ADR 0014 retry of the same tap: nothing written
				}
				throw fail(CODE_INVALID, "uuid " + uuid + " is already used by another record.");
			}
		}
		Date now = now();
		checkOrder(o, now);
		if (o.getFulfillerStatus() == Order.FulfillerStatus.COMPLETED) {
			throw fail(CODE_ALREADY_DONE, "This order is already marked done.");
		}
		OrderCompletionEvent e = new OrderCompletionEvent();
		if (uuid != null) {
			e.setUuid(uuid);
		}
		e.setOrder(o);
		e.setAction(OrderCompletionEvent.ACTION_COMPLETED);
		e.setUser(me);
		e.setProvider(providerOf(me));
		e.setDateOccurred(now);
		e.setPreviousStatus(o.getFulfillerStatus());
		e.setPreviousComment(o.getFulfillerComment());
		e.setNewStatus(Order.FulfillerStatus.COMPLETED);
		e.setNewComment(text);
		o.setFulfillerStatus(Order.FulfillerStatus.COMPLETED);
		o.setFulfillerComment(text);
		return dao.save(e, o);
	}

	@Override
	public OrderCompletionEvent undo(String orderUuid, String eventUuid) {
		requireAll(PRIV_EDIT_ORDERS, PRIV_GET_ORDERS);
		User me = me();
		String named = eventUuid == null || eventUuid.trim().isEmpty() ? null : eventUuid.trim();
		Order o = lock(orderUuid);
		Date now = now();
		checkOrder(o, now);
		OrderCompletionEvent latest = dao.getLatest(o, true);
		OrderCompletionEvent target;
		if (named != null) {
			target = dao.getByUuid(named, true);
			if (target == null || Boolean.TRUE.equals(target.getVoided()) || target.getOrder() == null
			        || !sameId(target.getOrder().getOrderId(), o.getOrderId(), target.getOrder(), o)
			        || !OrderCompletionEvent.ACTION_COMPLETED.equals(target.getAction())) {
				throw fail(CODE_INVALID, "event " + named + " is not a Mark done of this order.");
			}
			OrderCompletionEvent done = dao.getUndoOf(target, true);
			if (done != null) {
				return done; // repeat of an undo that went through: nothing written
			}
			if (latest != target && (latest == null || !equal(latest.getId(), target.getId()))) {
				throw fail(CODE_CHANGED_SINCE, "This order was changed after that Mark done; it cannot be undone.");
			}
		} else {
			if (latest == null) {
				throw fail(CODE_NOTHING_TO_UNDO, "There is no Mark done to undo on this order.");
			}
			if (OrderCompletionEvent.ACTION_UNDONE.equals(latest.getAction())) {
				return latest; // already undone: nothing written
			}
			target = latest;
		}
		if (!mayUndo(target, me, now)) {
			throw new APIAuthenticationException("Only the person who marked it done can undo it, within " + UNDO_HOURS
			        + " hours (privilege " + PRIV_UNDO_ANY + " for anyone else's or older).");
		}
		if (o.getFulfillerStatus() != target.getNewStatus() || !equal(o.getFulfillerComment(), target.getNewComment())) {
			throw fail(CODE_CHANGED_SINCE, "This order's status was changed after it was marked done (now "
			        + (o.getFulfillerStatus() == null ? "no status" : o.getFulfillerStatus().name())
			        + "); it was not undone.");
		}
		OrderCompletionEvent e = new OrderCompletionEvent();
		e.setOrder(o);
		e.setAction(OrderCompletionEvent.ACTION_UNDONE);
		e.setUser(me);
		e.setProvider(providerOf(me));
		e.setDateOccurred(now);
		e.setPreviousStatus(o.getFulfillerStatus());
		e.setPreviousComment(o.getFulfillerComment());
		e.setNewStatus(target.getPreviousStatus());
		e.setNewComment(target.getPreviousComment());
		e.setReverses(target);
		// the exact earlier values, null included (core's updateOrderFulfillerStatus would skip a null)
		o.setFulfillerStatus(target.getPreviousStatus());
		o.setFulfillerComment(target.getPreviousComment());
		return dao.save(e, o);
	}
}

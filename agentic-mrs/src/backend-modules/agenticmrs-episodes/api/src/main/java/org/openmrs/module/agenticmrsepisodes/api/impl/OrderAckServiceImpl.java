/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.List;

import org.openmrs.DrugOrder;
import org.openmrs.Location;
import org.openmrs.Order;
import org.openmrs.Provider;
import org.openmrs.ReferralOrder;
import org.openmrs.TestOrder;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.impl.BaseOpenmrsService;
import org.openmrs.module.agenticmrsepisodes.OrderAck;
import org.openmrs.module.agenticmrsepisodes.api.OrderAckService;
import org.openmrs.module.agenticmrsepisodes.api.db.OrderAckDao;

public class OrderAckServiceImpl extends BaseOpenmrsService implements OrderAckService {

	public static final String DRUG_ORDER_CLASS = DrugOrder.class.getName();

	public static final String TEST_ORDER_CLASS = TestOrder.class.getName();

	public static final String REFERRAL_ORDER_CLASS = ReferralOrder.class.getName();

	private OrderAckDao dao;

	public void setDao(OrderAckDao dao) {
		this.dao = dao;
	}

	// ── protected seams so unit tests run without a Context ────────────────────────────────────────────────────

	protected User currentUser() {
		return Context.getAuthenticatedUser();
	}

	protected Date now() {
		return new Date();
	}

	protected boolean hasPrivilege(String privilege) {
		return Context.hasPrivilege(privilege);
	}

	/** The signed-in user's own first non-retired provider (queried by the user's person, no proxy privilege). */
	protected Provider providerOf(User user) {
		return user == null || user.getPerson() == null ? null : dao.getProviderOf(user.getPerson());
	}

	protected String clerkTypesProperty() {
		try {
			Context.addProxyPrivilege("Get Global Properties");
			return Context.getAdministrationService().getGlobalProperty(GP_CLERK_ORDER_TYPES);
		}
		finally {
			Context.removeProxyPrivilege("Get Global Properties");
		}
	}

	// ── checks ─────────────────────────────────────────────────────────────────────────────────────────────────

	/** Same check as the @Authorized annotation, repeated here (defence in depth; the REST layer turns it into 403). */
	protected void requireAll(String... privileges) {
		for (String p : privileges) {
			if (!hasPrivilege(p)) {
				throw new APIAuthenticationException("Privilege required: " + p);
			}
		}
	}

	protected void requireRead() {
		requireAll(PRIV_GET_ORDERS);
	}

	protected void requireAcknowledge() {
		requireAll(PRIV_GET_ORDERS, PRIV_ACKNOWLEDGE);
	}

	/** nurse | pharmacist | lab | clerk (case-insensitive); anything else = validation error. */
	public static String normaliseScope(String scope) {
		String s = scope == null ? "" : scope.trim().toLowerCase();
		if (!OrderAck.SCOPES.contains(s)) {
			throw new ValidationException("scope must be one of " + OrderAck.SCOPES);
		}
		return s;
	}

	static String normaliseNote(String note) {
		if (note == null || note.trim().isEmpty()) {
			return null;
		}
		String n = note.trim();
		if (n.length() > OrderAck.NOTE_MAX) {
			throw new ValidationException("note is longer than " + OrderAck.NOTE_MAX + " characters");
		}
		return n;
	}

	/** Comma-separated uuids; blanks dropped. */
	static List<String> parseUuids(String property) {
		List<String> out = new ArrayList<String>();
		if (property != null) {
			for (String p : property.split(",")) {
				String t = p.trim();
				if (!t.isEmpty() && !out.contains(t)) {
					out.add(t);
				}
			}
		}
		return out;
	}

	static String javaClassOf(Order order) {
		return order.getOrderType() == null ? null : order.getOrderType().getJavaClassName();
	}

	static boolean isKind(Order order, Class<? extends Order> kind) {
		String c = javaClassOf(order);
		return kind.getName().equals(c) || (c == null && kind.isInstance(order));
	}

	/** Does the order belong to this scope's list? nurse = any order type. */
	boolean fitsScope(Order order, String scope) {
		if (OrderAck.SCOPE_PHARMACIST.equals(scope)) {
			return isKind(order, DrugOrder.class);
		}
		if (OrderAck.SCOPE_LAB.equals(scope)) {
			return isKind(order, TestOrder.class);
		}
		if (OrderAck.SCOPE_CLERK.equals(scope)) {
			return isKind(order, ReferralOrder.class) || (order.getOrderType() != null
			        && parseUuids(clerkTypesProperty()).contains(order.getOrderType().getUuid()));
		}
		return true;
	}

	static String scopeWhat(String scope) {
		if (OrderAck.SCOPE_PHARMACIST.equals(scope)) {
			return "drug orders";
		}
		if (OrderAck.SCOPE_LAB.equals(scope)) {
			return "test orders";
		}
		return "referral or follow-up orders";
	}

	// ── service ────────────────────────────────────────────────────────────────────────────────────────────────

	@Override
	public OrderAck getAckByUuid(String uuid) {
		requireRead();
		return dao.getByUuid(uuid);
	}

	@Override
	public List<OrderAck> getAcksByOrder(Order order, boolean includeVoided) {
		requireRead();
		return order == null ? Collections.<OrderAck> emptyList() : dao.getByOrder(order, includeVoided);
	}

	@Override
	public OrderAck acknowledge(Order order, String scope, String note, String clientUuid) {
		requireAcknowledge();
		if (order == null) {
			throw new ValidationException("order is required");
		}
		if (Boolean.TRUE.equals(order.getVoided())) {
			throw new ValidationException("cannot acknowledge a voided order");
		}
		// SEC[P2|AUTHZ|SEC-1372]: the scope is chosen by the caller, so any holder of "AgenticMRS: Acknowledge Orders" can acknowledge in any scope (e.g. a nurse can record a "pharmacist" verification that Dispense will trust); bind each scope to the user's persona / role (or one privilege per scope) when cycle 2 roles land Confirmed live on roles v8 by security 2026-12-19 (SEC-REVIEW-2026-12-19b): nurse and lab tech hold the privilege and pass it for scope=pharmacist (only the order-kind check answers 400 on a test order), so a nurse can record a "pharmacist" verification on any drug order; P2 kept. (owner: schema + setup)
		String s = normaliseScope(scope);
		if (!fitsScope(order, s)) {
			throw new ValidationException("the " + s + " scope acknowledges " + scopeWhat(s) + " only");
		}
		String n = normaliseNote(note);
		User user = currentUser();
		if (user == null) {
			throw new APIAuthenticationException("not logged in");
		}
		String uuid = clientUuid == null || clientUuid.trim().isEmpty() ? null : clientUuid.trim();
		if (uuid != null) {
			OrderAck byUuid = dao.getByUuid(uuid);
			if (byUuid != null) {
				if (sameKey(byUuid, order, user, s)) {
					return byUuid; // ADR 0014 retry of the same tap: same row, nothing written
				}
				throw new ValidationException("uuid " + uuid + " is already used by another record");
			}
		}
		OrderAck active = dao.getActive(order, user, s);
		if (active != null) {
			return active; // idempotent per (order, user, scope): the first acknowledgement is kept
		}
		OrderAck ack = new OrderAck();
		if (uuid != null) {
			ack.setUuid(uuid);
		}
		ack.setOrder(order);
		ack.setAcknowledgedBy(user);
		ack.setProvider(providerOf(user));
		ack.setScope(s);
		ack.setDateAcknowledged(now());
		ack.setNote(n);
		ack.setActiveKey(Boolean.TRUE);
		return dao.save(ack); // only the ack row is written; the order is never saved here
	}

	static boolean sameKey(OrderAck a, Order order, User user, String scope) {
		return a.getOrder() != null && a.getAcknowledgedBy() != null && scope.equals(a.getScope())
		        && sameId(a.getOrder().getOrderId(), order.getOrderId(), a.getOrder(), order)
		        && sameId(a.getAcknowledgedBy().getUserId(), user.getUserId(), a.getAcknowledgedBy(), user);
	}

	private static boolean sameId(Integer a, Integer b, Object x, Object y) {
		return a != null && b != null ? a.equals(b) : x == y;
	}

	@Override
	public OrderAck voidAck(OrderAck ack, String reason) {
		requireAcknowledge();
		if (ack == null) {
			throw new ValidationException("acknowledgement is required");
		}
		if (Boolean.TRUE.equals(ack.getVoided())) {
			return ack;
		}
		User user = currentUser();
		if (user == null || ack.getAcknowledgedBy() == null
		        || !sameId(ack.getAcknowledgedBy().getUserId(), user.getUserId(), ack.getAcknowledgedBy(), user)) {
			throw new APIAuthenticationException("only the user who acknowledged can undo it");
		}
		ack.setVoided(true);
		ack.setVoidedBy(user);
		ack.setDateVoided(now());
		ack.setVoidReason(reason == null || reason.trim().isEmpty() ? "undone" : reason.trim());
		ack.setActiveKey(null); // frees the (order, user, scope) slot for a later re-acknowledgement (new row)
		return dao.save(ack);
	}

	/** Order type java classes of one scope; null = any order type (nurse). */
	List<String> classesFor(String scope) {
		if (OrderAck.SCOPE_PHARMACIST.equals(scope)) {
			return Collections.singletonList(DRUG_ORDER_CLASS);
		}
		if (OrderAck.SCOPE_LAB.equals(scope)) {
			return Collections.singletonList(TEST_ORDER_CLASS);
		}
		if (OrderAck.SCOPE_CLERK.equals(scope)) {
			return Collections.singletonList(REFERRAL_ORDER_CLASS);
		}
		return null; // nurse: any order type
	}

	List<String> extraTypesFor(String scope) {
		return OrderAck.SCOPE_CLERK.equals(scope) ? parseUuids(clerkTypesProperty()) : null;
	}

	List<Location> locationsFor(String scope, Location location) {
		if (OrderAck.SCOPE_NURSE.equals(scope) && location == null) {
			throw new ValidationException("location is required for the nurse scope (the ward or clinic of the list)");
		}
		return CriticalResultAckServiceImpl.locationsUnder(location);
	}

	// SEC[P2|PHI-ACCESS|SEC-1370]: the pending list returns orders (patient name, order details) across ALL patients for the given scope; the location is chosen by the caller and is not checked against the user's own locations / care team, and the pharmacist / lab / clerk lists are hospital-wide when no location is sent. Scope the list to the user's assigned locations (and persona) before production Confirmed live on roles v8 (SEC-REVIEW-2026-12-19b): nurse and lab tech read the clinic-wide pharmacist list (19 drug orders), the pharmacist reads the nurse list of any location they name; this is cross-patient listing that core Get Orders does not give, so P2 kept. (owner: schema + security)
	@Override
	public List<Order> getPendingOrders(String scope, Location location, int startIndex, int limit) {
		requireAcknowledge();
		String s = normaliseScope(scope);
		List<Location> locs = locationsFor(s, location);
		int size = limit <= 0 ? 50 : Math.min(limit, MAX_PAGE);
		List<Order> page = dao.getPending(s, classesFor(s), extraTypesFor(s), locs, OrderAck.SCOPE_NURSE.equals(s), now(),
		    Math.max(0, startIndex), size);
		dao.fetchDosing(page);
		return page;
	}

	@Override
	public long countPendingOrders(String scope, Location location) {
		requireAcknowledge();
		String s = normaliseScope(scope);
		List<Location> locs = locationsFor(s, location);
		return dao.countPending(s, classesFor(s), extraTypesFor(s), locs, OrderAck.SCOPE_NURSE.equals(s), now());
	}
}

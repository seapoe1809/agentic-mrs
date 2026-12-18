/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api;

import java.util.List;

import org.openmrs.Location;
import org.openmrs.Order;
import org.openmrs.annotation.Authorized;
import org.openmrs.api.OpenmrsService;
import org.openmrs.module.agenticmrsepisodes.OrderAck;
import org.springframework.transaction.annotation.Transactional;

/**
 * Order acknowledgement (TASK-0065, PERSONAS.md §7). Reads need "Get Orders". Writes and the pending (Tasks) list need
 * "Get Orders" AND "AgenticMRS: Acknowledge Orders" (declared in config.xml, assigned to no role by this module). The
 * implementation checks the same privileges again itself, so a caller that bypasses the AOP proxy is still refused.
 * Nothing here changes an order.
 */
@Transactional
public interface OrderAckService extends OpenmrsService {

	String PRIV_ACKNOWLEDGE = "AgenticMRS: Acknowledge Orders";

	String PRIV_GET_ORDERS = "Get Orders";

	/** Extra order type uuids for the clerk scope (follow-up orders), comma-separated; ReferralOrder types always count. */
	String GP_CLERK_ORDER_TYPES = "agenticmrsepisodes.orderAck.clerkOrderTypeUuids";

	int MAX_PAGE = 200;

	@Transactional(readOnly = true)
	@Authorized({ PRIV_GET_ORDERS })
	OrderAck getAckByUuid(String uuid);

	@Transactional(readOnly = true)
	@Authorized({ PRIV_GET_ORDERS })
	List<OrderAck> getAcksByOrder(Order order, boolean includeVoided);

	/**
	 * Acknowledges an order as the signed-in user, now, in one scope. Duplicate-safe (ADR 0014):
	 * <ul>
	 * <li>a row with {@code clientUuid} already exists for the same order, user and scope: it is returned unchanged
	 * (voided or not); for anything else the uuid is refused (400);</li>
	 * <li>an active row for (order, user, scope) exists: it is returned unchanged;</li>
	 * <li>otherwise a new row is written with {@code clientUuid} (null = server uuid).</li>
	 * </ul>
	 *
	 * @param scope nurse | pharmacist | lab | clerk; the order must fit it (drug order, test order, referral /
	 *            follow-up order; nurse = any)
	 * @param note optional, at most {@link OrderAck#NOTE_MAX} characters
	 */
	@Authorized(value = { PRIV_GET_ORDERS, PRIV_ACKNOWLEDGE }, requireAll = true)
	OrderAck acknowledge(Order order, String scope, String note, String clientUuid);

	/** Undo: voids the ack (only the user who acknowledged). Already voided = no-op. */
	@Authorized(value = { PRIV_GET_ORDERS, PRIV_ACKNOWLEDGE }, requireAll = true)
	OrderAck voidAck(OrderAck ack, String reason);

	/**
	 * Active orders that nobody has acknowledged yet in this scope (the Tasks list), oldest first, one page.
	 *
	 * @param scope nurse (any order type; location required: patients with an active visit at the location or below),
	 *            pharmacist (drug orders), lab (test orders), clerk (referral orders + {@link #GP_CLERK_ORDER_TYPES});
	 *            for these three an optional location filters on the order's encounter location (or below)
	 */
	@Transactional(readOnly = true)
	@Authorized(value = { PRIV_GET_ORDERS, PRIV_ACKNOWLEDGE }, requireAll = true)
	List<Order> getPendingOrders(String scope, Location location, int startIndex, int limit);

	@Transactional(readOnly = true)
	@Authorized(value = { PRIV_GET_ORDERS, PRIV_ACKNOWLEDGE }, requireAll = true)
	long countPendingOrders(String scope, Location location);
}

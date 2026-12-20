/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api;

import org.openmrs.Order;
import org.openmrs.annotation.Authorized;
import org.openmrs.api.OpenmrsService;
import org.openmrs.module.agenticmrsepisodes.OrderCompletionEvent;
import org.springframework.transaction.annotation.Transactional;

/**
 * "Mark done" on a non-drug order and its Undo (TASK-0073, BUG-0330): REST {@code /agenticmrs/order/{uuid}/complete},
 * {@code /undo-complete}, {@code /completion}.
 * <p>
 * Why not core: {@code OrderService.updateOrderFulfillerStatus} sets status / comment only when the argument is
 * non-null, so it can never return an order to "no status". This service sets both fields on the persistent Order and
 * saves through Hibernate in the same transaction (see {@code OrderCompletionDao#save}). That is safe because a null
 * fulfiller status is the state of every new order (orders.fulfiller_status is nullable; no core validator, service or
 * interceptor reads or requires it: OrderValidator never touches it, ImmutableOrderInterceptor lists fulfillerStatus and
 * fulfillerComment as mutable, and OrderServiceImpl only writes it in updateOrderFulfillerStatus), so restoring null is
 * restoring a state core itself creates.
 * <p>
 * Rules (server-side, every caller): Edit Orders + Get Orders; the order is not a drug order (dispensing is the
 * pharmacy's, SEC-1521 for this path), is active (not voided, not discontinued / stopped / expired, activated) and its
 * patient is not voided. Undo: only the user who marked it done, within {@link #UNDO_HOURS} hours, or a holder of
 * {@link #PRIV_UNDO_ANY} (admin; declared by the module, assigned to no role); only the latest step, and only while
 * the order still shows what the completion set (a later lab / pharmacy change is never overwritten).
 */
@Transactional
public interface OrderCompletionService extends OpenmrsService {

	String PRIV_EDIT_ORDERS = "Edit Orders";

	String PRIV_GET_ORDERS = "Get Orders";

	/** Undo someone else's Mark done, or one older than {@link #UNDO_HOURS} (admin). */
	String PRIV_UNDO_ANY = "AgenticMRS: Undo Any Order Completion";

	int UNDO_HOURS = 24;

	@Transactional(readOnly = true)
	@Authorized({ PRIV_GET_ORDERS })
	Order getOrderByUuid(String uuid);

	/** The newest non-voided step on the order (who / when for "Done by"), or null. */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_GET_ORDERS })
	OrderCompletionEvent getLatest(Order order);

	/** True if the signed-in user may undo this completion now (own + within 24 h, or the admin privilege). */
	@Transactional(readOnly = true)
	@Authorized({ PRIV_GET_ORDERS })
	boolean canUndo(OrderCompletionEvent completion);

	/**
	 * Mark done: fulfiller status COMPLETED, comment = {@code comment} (null / blank clears an earlier comment; it is
	 * kept in the event and comes back on Undo). Duplicate-safe: a {@code clientUuid} already used by this user's
	 * completion of this order returns that event unchanged; used for anything else = 400. An order already COMPLETED =
	 * 400.
	 *
	 * @param orderUuid the order; it is re-read with SELECT ... FOR UPDATE here (unknown = 400; the REST layer answers
	 *            404 first)
	 */
	@Authorized(value = { PRIV_EDIT_ORDERS, PRIV_GET_ORDERS }, requireAll = true)
	OrderCompletionEvent complete(String orderUuid, String comment, String clientUuid);

	/**
	 * Undo: restores the exact earlier status and comment (null included) of the latest completion. {@code eventUuid}
	 * (optional) names the completion to undo; it must be the latest step. Repeating an undo returns the existing UNDONE
	 * event (idempotent).
	 */
	@Authorized(value = { PRIV_EDIT_ORDERS, PRIV_GET_ORDERS }, requireAll = true)
	OrderCompletionEvent undo(String orderUuid, String eventUuid);
}

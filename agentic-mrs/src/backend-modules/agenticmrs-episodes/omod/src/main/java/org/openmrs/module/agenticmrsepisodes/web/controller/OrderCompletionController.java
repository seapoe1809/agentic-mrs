/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

import org.openmrs.Order;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.APIException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.OrderCompletionEvent;
import org.openmrs.module.agenticmrsepisodes.api.OrderCompletionService;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.RestConstants;
import org.openmrs.module.webservices.rest.web.response.ConversionException;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ObjectNotFoundException;
import org.openmrs.module.webservices.rest.web.v1_0.controller.BaseRestController;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.ResponseBody;

/**
 * Mark done / Undo on a non-drug order (TASK-0073, BUG-0330): {@code /ws/rest/v1/agenticmrs/order/{uuid}/...}
 * <ul>
 * <li>{@code POST /complete} {"uuid"?: client v4 uuid, "comment"?: text ≤ 1024}</li>
 * <li>{@code POST /undo-complete} {"event"?: uuid of the Mark done to undo}</li>
 * <li>{@code GET /completion}: the latest step (who / when, for the "Done by" line)</li>
 * </ul>
 * All three answer the same body (see {@link #rep}). 400 = rule / validation ({@code error.globalErrors[0].code}
 * {@code agenticmrs.orderComplete.*}), 403 = privilege or not your Mark done, 401 = not signed in, 404 = unknown
 * order. Contract: harness/board/BUG-0330.md.
 */
@Controller
@RequestMapping(value = "/rest/" + RestConstants.VERSION_1 + "/agenticmrs/order")
public class OrderCompletionController extends BaseRestController {

	@RequestMapping(value = "/{uuid}/complete", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject complete(@PathVariable("uuid") String uuid, @RequestBody(required = false) SimpleObject body) {
		SimpleObject b = body == null ? new SimpleObject() : body;
		MySettingsController.onlyFields(b, "uuid", "comment");
		String clientUuid = ConsultController.clientUuid(b.get("uuid"));
		String comment = ConsultController.text(b.get("comment"), "comment");
		Order o = load(uuid);
		try {
			return rep(o, service().complete(o.getUuid(), comment, clientUuid));
		}
		catch (APIAuthenticationException | ValidationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	@RequestMapping(value = "/{uuid}/undo-complete", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject undo(@PathVariable("uuid") String uuid, @RequestBody(required = false) SimpleObject body) {
		SimpleObject b = body == null ? new SimpleObject() : body;
		MySettingsController.onlyFields(b, "event");
		String event = ConsultController.clientUuid(b.get("event"));
		Order o = load(uuid);
		try {
			return rep(o, service().undo(o.getUuid(), event));
		}
		catch (APIAuthenticationException | ValidationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	@RequestMapping(value = "/{uuid}/completion", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject completion(@PathVariable("uuid") String uuid) {
		Order o = load(uuid);
		return rep(o, service().getLatest(o));
	}

	// ── representation ────────────────────────────────────────────────────────────────────────────────────────

	/**
	 * {order, fulfillerStatus, fulfillerComment, done, event: {uuid, action, user{uuid, display, provider}, date,
	 * previousStatus, previousComment, status, comment, reverses} | null, canUndo}. {@code done} = the latest step is a
	 * Mark done and the order still reads COMPLETED (show "Done by {event.user.display} · {event.date}").
	 */
	SimpleObject rep(Order o, OrderCompletionEvent e) {
		SimpleObject r = new SimpleObject();
		r.add("order", o.getUuid());
		r.add("fulfillerStatus", o.getFulfillerStatus() == null ? null : o.getFulfillerStatus().name());
		r.add("fulfillerComment", o.getFulfillerComment());
		boolean done = e != null && OrderCompletionEvent.ACTION_COMPLETED.equals(e.getAction())
		        && o.getFulfillerStatus() == Order.FulfillerStatus.COMPLETED;
		r.add("done", done);
		r.add("event", e == null ? null : eventRep(e));
		r.add("canUndo", done && service().canUndo(e));
		return r;
	}

	static SimpleObject eventRep(OrderCompletionEvent e) {
		SimpleObject r = new SimpleObject();
		r.add("uuid", e.getUuid());
		r.add("action", e.getAction());
		r.add("user", PendingOrderController.userRep(e.getUser(), e.getProvider()));
		r.add("date", PendingOrderController.date(e.getDateOccurred()));
		r.add("previousStatus", e.getPreviousStatus() == null ? null : e.getPreviousStatus().name());
		r.add("previousComment", e.getPreviousComment());
		r.add("status", e.getNewStatus() == null ? null : e.getNewStatus().name());
		r.add("comment", e.getNewComment());
		r.add("reverses", e.getReverses() == null ? null : e.getReverses().getUuid());
		return r;
	}

	Order load(String uuid) {
		String u = ConsultController.ref(uuid, "uuid");
		Order o = u == null ? null : service().getOrderByUuid(u);
		if (o == null) {
			throw new ObjectNotFoundException();
		}
		return o;
	}

	// ── seams (overridden in tests) ───────────────────────────────────────────────────────────────────────────

	protected OrderCompletionService service() {
		return Context.getService(OrderCompletionService.class);
	}

	// ── error bodies: same envelope as AgenticmrsRestController (no stack trace, BUG-0021) ─────────────────────

	@Override
	@ExceptionHandler(APIAuthenticationException.class)
	@ResponseBody
	public SimpleObject apiAuthenticationExceptionHandler(Exception ex, HttpServletRequest request,
	        HttpServletResponse response) throws Exception {
		return AgenticmrsRestController.clean(super.apiAuthenticationExceptionHandler(ex, request, response));
	}

	@Override
	@ExceptionHandler(Exception.class)
	@ResponseBody
	public SimpleObject handleException(Exception ex, HttpServletRequest request, HttpServletResponse response)
	        throws Exception {
		return AgenticmrsRestController.clean(super.handleException(ex, request, response));
	}

	@Override
	@ExceptionHandler(ValidationException.class)
	@ResponseBody
	public SimpleObject validationExceptionHandler(ValidationException ex, HttpServletRequest request,
	        HttpServletResponse response) {
		return AgenticmrsRestController.clean(super.validationExceptionHandler(ex, request, response));
	}

	@Override
	@ExceptionHandler(ConversionException.class)
	@ResponseBody
	public SimpleObject conversionExceptionHandler(ConversionException ex, HttpServletRequest request,
	        HttpServletResponse response) {
		return AgenticmrsRestController.clean(super.conversionExceptionHandler(ex, request, response));
	}

	@Override
	@ExceptionHandler(HttpMessageNotReadableException.class)
	@ResponseBody
	public SimpleObject httpMessageNotReadableExceptionHandler(HttpMessageNotReadableException ex,
	        HttpServletRequest request, HttpServletResponse response) {
		return AgenticmrsRestController.clean(super.httpMessageNotReadableExceptionHandler(ex, request, response));
	}
}

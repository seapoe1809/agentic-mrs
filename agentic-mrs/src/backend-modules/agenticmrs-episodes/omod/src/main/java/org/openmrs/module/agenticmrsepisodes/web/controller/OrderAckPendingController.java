/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import java.util.ArrayList;
import java.util.List;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

import org.openmrs.Concept;
import org.openmrs.DrugOrder;
import org.openmrs.Location;
import org.openmrs.Order;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.APIException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.db.hibernate.HibernateUtil;
import org.openmrs.module.agenticmrsepisodes.api.OrderAckService;
import org.openmrs.module.agenticmrsepisodes.api.impl.OrderAckServiceImpl;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.ConversionUtil;
import org.openmrs.module.webservices.rest.web.RestConstants;
import org.openmrs.module.webservices.rest.web.representation.CustomRepresentation;
import org.openmrs.module.webservices.rest.web.response.ConversionException;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.v1_0.controller.BaseRestController;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseBody;

/**
 * Tasks list for order acknowledgement (TASK-0065): {@code GET /ws/rest/v1/agenticmrs/orderack/pending?scope=&location=
 * &startIndex=&limit=}. Active orders that nobody has acknowledged yet in the scope, oldest first. Response:
 * {@code {"scope","location","totalCount","startIndex","limit","results":[order rep]}}. Needs Get Orders and
 * AgenticMRS: Acknowledge Orders (403 without, 401 when not signed in). Read only: nothing is written.
 * <p>
 * 1.9.6 (TASK-0089 H7): a drug order also carries its dosing exactly as stored (null when not given), so the list can
 * show what is being acknowledged. Nothing is worked out here: the client decides how to word it.
 * <p>
 * The literal path wins over the {resource}/{uuid} pattern of {@link AgenticmrsRestController}.
 */
@Controller
@RequestMapping(value = "/rest/" + RestConstants.VERSION_1 + "/agenticmrs/orderack/pending")
public class OrderAckPendingController extends BaseRestController {

	private static final String COMMON = "uuid,display,orderNumber,orderType:(uuid,display),action,urgency,dateActivated,"
	        + "scheduledDate,instructions,concept:(uuid,display),orderer:(uuid,display,person:(display)),"
	        + "encounter:(uuid,location:(uuid,display)),patient:(uuid,display)";

	/** Fields every order type has (drug, test, referral): safe for one custom representation across types. */
	static final String ORDER_REP = "(" + COMMON + ")";

	/** Drug orders only: other order types do not have these properties. Same shapes as GET /order. */
	static final String DRUG_ORDER_REP = "(" + COMMON + ",drug:(uuid,display),drugNonCoded,dosingType,dose,"
	        + "doseUnits:(uuid,display,names:(name,conceptNameType,locale,voided)),route:(uuid,display),"
	        + "frequency:(uuid,display),duration,durationUnits:(uuid,display),asNeeded,asNeededCondition,dosingInstructions)";

	static final int DEFAULT_LIMIT = 50;

	@RequestMapping(method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject pending(@RequestParam(value = "scope", required = false) String scope,
	        @RequestParam(value = "location", required = false) String locationUuid,
	        @RequestParam(value = "startIndex", required = false) Integer startIndex,
	        @RequestParam(value = "limit", required = false) Integer limit) {
		String s;
		try {
			s = OrderAckServiceImpl.normaliseScope(scope);
		}
		catch (ValidationException e) {
			throw new IllegalRequestException(e.getMessage());
		}
		Location location = null;
		if (locationUuid != null && !locationUuid.trim().isEmpty()) {
			location = findLocation(locationUuid.trim());
			if (location == null) {
				throw new IllegalRequestException("unknown location " + locationUuid.trim());
			}
		}
		int start = startIndex == null ? 0 : Math.max(0, startIndex);
		int size = limit == null || limit <= 0 ? DEFAULT_LIMIT : Math.min(limit, OrderAckService.MAX_PAGE);
		List<Order> orders;
		long total;
		try {
			orders = service().getPendingOrders(s, location, start, size);
			total = service().countPendingOrders(s, location);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
		List<Object> rows = new ArrayList<Object>();
		for (Order o : orders) {
			rows.add(represent(o));
		}
		SimpleObject out = new SimpleObject();
		out.add("scope", s);
		out.add("location", location == null ? null : location.getUuid());
		out.add("totalCount", total);
		out.add("startIndex", start);
		out.add("limit", size);
		out.add("results", rows);
		return out;
	}

	// ── seams (overridden in tests) ───────────────────────────────────────────────────────────────────────────

	protected OrderAckService service() {
		return Context.getService(OrderAckService.class);
	}

	protected Location findLocation(String uuid) {
		return Context.getLocationService().getLocationByUuid(uuid);
	}

	protected Object represent(Order order) {
		Order real = HibernateUtil.getRealObjectFromProxy(order);
		String rep = repFor(real);
		try {
			return ConversionUtil.convertToRepresentation(real, new CustomRepresentation(rep));
		}
		catch (ConversionException e) {
			if (!(real instanceof DrugOrder)) {
				throw e;
			}
			// core's display text fails on a structured order with no unit, route or frequency (NullPointerException), and
			// that one order would take the whole list down: same row, with the concept name as its display
			SimpleObject row = (SimpleObject) ConversionUtil.convertToRepresentation(real,
			    new CustomRepresentation(rep.replace("(uuid,display,orderNumber", "(uuid,orderNumber")));
			Concept concept = real.getConcept();
			row.put("display", concept == null || concept.getName() == null ? null : concept.getName().getName());
			return row;
		}
	}

	static String repFor(Order order) {
		return order instanceof DrugOrder ? DRUG_ORDER_REP : ORDER_REP;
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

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

import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.Notice;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.OrderingStatus;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.RestConstants;
import org.openmrs.module.webservices.rest.web.v1_0.controller.BaseRestController;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.ResponseBody;

/**
 * TASK-0085 (ADR 0022): {@code GET /ws/rest/v1/agenticmrs/ordering/status}, the signed-in user's own ordering state
 * (any signed-in user, no credential privilege; only their own provider record is read):
 * {@code {canOrder, state: active | not_credentialed | deactivated | noProvider, reason, changedAt, provider: {uuid,
 * display} | null, notices: [{code: licenceExpired | licenceExpiring | deaExpired | deaExpiring, date}]}}. Notices
 * never block; the server guard is the authority on every save. 401 when not signed in.
 */
// SEC[P4|AUTHZ|SEC-1825]: the status is computed per request (no cache) and read by the phone only on screen open; a block set while the form is open shows only on Sign (the server refuses with the guard code). Acceptable for dev; revisit with push / SSE (owner: schema)
@Controller
@RequestMapping(value = "/rest/" + RestConstants.VERSION_1 + "/agenticmrs/ordering")
public class OrderingStatusController extends BaseRestController {

	@RequestMapping(value = "/status", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject status() {
		return rep(service().getMyOrderingStatus());
	}

	static SimpleObject rep(OrderingStatus s) {
		SimpleObject r = new SimpleObject();
		r.add("canOrder", s.canOrder);
		r.add("state", s.state);
		r.add("reason", s.reason);
		r.add("changedAt", PendingOrderController.date(s.changedAt));
		r.add("provider", CredentialingController.providerRef(s.provider));
		List<SimpleObject> notices = new ArrayList<SimpleObject>();
		for (Notice n : s.notices) {
			SimpleObject o = new SimpleObject();
			o.add("code", n.code);
			o.add("date", n.date == null ? null : n.date.toString());
			notices.add(o);
		}
		r.add("notices", notices);
		return r;
	}

	// ── seam (overridden in tests) ────────────────────────────────────────────────────────────────────────────

	protected CredentialingService service() {
		return Context.getService(CredentialingService.class);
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
}

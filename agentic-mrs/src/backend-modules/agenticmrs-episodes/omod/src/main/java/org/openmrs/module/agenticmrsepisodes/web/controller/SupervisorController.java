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

import org.openmrs.EncounterRole;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.APIException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService.MySupervisor;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.RestConstants;
import org.openmrs.module.webservices.rest.web.response.ConversionException;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.v1_0.controller.BaseRestController;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseBody;

/**
 * Supervising doctor for mid-level providers (TASK-0071, PERSONAS.md §6, ADR 0016):
 * <ul>
 * <li>{@code GET /ws/rest/v1/agenticmrs/supervisor/candidates?q=&limit=}: eligible supervising doctors (picker)</li>
 * <li>{@code GET /ws/rest/v1/agenticmrs/me/supervisor}: the signed-in user's current supervisor</li>
 * <li>{@code POST /ws/rest/v1/agenticmrs/me/supervisor} {@code {"supervisor":"<provider uuid>" | null}}: set / clear</li>
 * </ul>
 * "me" only: there is no user uuid in any request. Contract: harness/board/TASK-0071.md. Literal paths win over the
 * {resource}/{uuid} patterns of {@link AgenticmrsRestController}. 400 = validation, 401 = not signed in, 403 = no
 * privilege.
 */
@Controller
@RequestMapping(value = "/rest/" + RestConstants.VERSION_1 + "/agenticmrs")
public class SupervisorController extends BaseRestController {

	@RequestMapping(value = "/supervisor/candidates", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject candidates(@RequestParam(value = "q", required = false) String q,
	        @RequestParam(value = "limit", required = false) Integer limit) {
		List<Provider> found;
		try {
			found = service().searchCandidates(q, limit == null ? PendingOrderService.MAX_COSIGNERS : limit);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
		List<Object> out = new ArrayList<Object>();
		for (Provider p : found) {
			out.add(row(p));
		}
		SimpleObject r = new SimpleObject();
		r.add("results", out);
		return r;
	}

	@RequestMapping(value = "/me/supervisor", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject getMine() {
		return mine(service().getMySupervisor());
	}

	@RequestMapping(value = "/me/supervisor", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject setMine(@RequestBody SimpleObject body) {
		MySettingsController.onlyFields(body, "supervisor");
		if (!body.containsKey("supervisor")) {
			throw new IllegalRequestException("supervisor is required (a provider uuid, or null to clear)");
		}
		String uuid = PendingOrderController.str(body.get("supervisor"));
		try {
			return mine(service().setMySupervisor(uuid));
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	// ── representation ────────────────────────────────────────────────────────────────────────────────────────

	SimpleObject mine(MySupervisor m) {
		SimpleObject r = new SimpleObject();
		r.add("supervisor", m.getProvider() == null ? null : row(m.getProvider()));
		r.add("reason", m.getReason());
		r.add("required", m.isRequired());
		EncounterRole role = service().getSupervisorEncounterRole();
		r.add("encounterRole", role == null ? null : PendingOrderController.ref(role.getUuid(), role.getName()));
		return r;
	}

	/** Same row shape as the cosigner picker (GET /pendingorder/cosigners), so the phone reuses its combobox. */
	SimpleObject row(Provider p) {
		SimpleObject r = new SimpleObject();
		r.add("uuid", p.getUuid());
		r.add("display", PendingOrderController.providerName(p));
		Person person = p.getPerson();
		PersonName n = person == null ? null : person.getPersonName();
		r.add("familyName", n == null ? null : n.getFamilyName());
		r.add("givenName", n == null ? null : n.getGivenName());
		r.add("person", person == null ? null : PendingOrderController.ref(person.getUuid(), n == null ? null : n.getFullName()));
		r.add("identifier", p.getIdentifier());
		r.add("label", service().roleLabel(p));
		return r;
	}

	// ── seam (overridden in tests) ────────────────────────────────────────────────────────────────────────────

	protected SupervisorService service() {
		return Context.getService(SupervisorService.class);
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

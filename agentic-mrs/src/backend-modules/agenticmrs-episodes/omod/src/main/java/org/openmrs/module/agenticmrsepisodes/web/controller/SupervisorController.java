/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import java.util.ArrayList;
import java.util.Date;
import java.util.List;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

import org.openmrs.DrugOrder;
import org.openmrs.Encounter;
import org.openmrs.EncounterProvider;
import org.openmrs.EncounterRole;
import org.openmrs.Location;
import org.openmrs.Obs;
import org.openmrs.Order;
import org.openmrs.Patient;
import org.openmrs.PatientIdentifier;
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
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService.SupervisedEncounter;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService.SupervisedPage;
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
 * <li>{@code GET /ws/rest/v1/agenticmrs/supervisor/signed?since=&startIndex=&limit=}: TASK-0083 "Signed under my
 * supervision", the signed-in doctor's own supervised encounters (orders, notes), newest first, read only,
 * {@code Cache-Control: no-store}; contract: harness/board/TASK-0083.md</li>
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

	// ── TASK-0083: signed under my supervision ────────────────────────────────────────────────────────────────

	@RequestMapping(value = "/supervisor/signed", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject signed(@RequestParam(value = "since", required = false) String since,
	        @RequestParam(value = "startIndex", required = false) Integer startIndex,
	        @RequestParam(value = "limit", required = false) Integer limit, HttpServletRequest request,
	        HttpServletResponse response) {
		if (request != null) {
			for (String p : request.getParameterMap().keySet()) {
				if (!"since".equals(p) && !"startIndex".equals(p) && !"limit".equals(p) && !"v".equals(p)) {
					// only the caller's own supervision: no supervisor= / provider= / patient= filter exists
					throw new IllegalRequestException("unknown parameter " + p + " (allowed: since, startIndex, limit)");
				}
			}
		}
		Date from = PendingOrderController.blank(since) ? null : MarController.time(since, "since");
		SupervisedPage page;
		try {
			page = service().getSignedUnderMySupervision(from, startIndex == null ? 0 : startIndex,
			    limit == null ? 0 : limit);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
		if (response != null) {
			response.setHeader("Cache-Control", "no-store");
			response.setHeader("Pragma", "no-cache");
		}
		List<Object> out = new ArrayList<Object>();
		for (SupervisedEncounter s : page.getResults()) {
			out.add(signedRow(s));
		}
		SimpleObject r = new SimpleObject();
		r.add("results", out);
		r.add("totalCount", page.getTotalCount());
		r.add("startIndex", page.getStartIndex());
		r.add("limit", page.getLimit());
		r.add("since", MarController.iso(page.getSince()));
		r.add("configured", page.isConfigured());
		return r;
	}

	/** One supervised encounter; no obs values or note text (the phone opens the chart for the content). */
	static SimpleObject signedRow(SupervisedEncounter s) {
		Encounter e = s.getEncounter();
		List<Object> orders = new ArrayList<Object>();
		if (e.getOrders() != null) {
			for (Order o : e.getOrders()) {
				if (o == null || Boolean.TRUE.equals(o.getVoided())) {
					continue;
				}
				SimpleObject or = new SimpleObject();
				or.add("uuid", o.getUuid());
				or.add("display", orderDisplay(o));
				or.add("orderNumber", o.getOrderNumber());
				or.add("action", o.getAction() == null ? null : o.getAction().name());
				or.add("orderType", o.getOrderType() == null ? null
				        : PendingOrderController.ref(o.getOrderType().getUuid(), o.getOrderType().getName()));
				or.add("dateActivated", MarController.iso(o.getDateActivated()));
				orders.add(or);
			}
		}
		int obs = 0;
		for (Obs o : e.getObsAtTopLevel(false)) {
			if (o != null) {
				obs++;
			}
		}
		List<Object> signedBy = new ArrayList<Object>();
		for (EncounterProvider ep : s.getSignedBy()) {
			SimpleObject p = PendingOrderController.providerRef(ep.getProvider());
			EncounterRole er = ep.getEncounterRole();
			p.add("encounterRole", er == null ? null : PendingOrderController.ref(er.getUuid(), er.getName()));
			signedBy.add(p);
		}
		String kind = !orders.isEmpty() && s.isNote() ? "orderAndNote"
		        : !orders.isEmpty() ? "order" : s.isNote() ? "note" : "other";
		SimpleObject r = new SimpleObject();
		r.add("uuid", e.getUuid());
		r.add("encounterDatetime", MarController.iso(e.getEncounterDatetime()));
		r.add("encounterType", e.getEncounterType() == null ? null
		        : PendingOrderController.ref(e.getEncounterType().getUuid(), e.getEncounterType().getName()));
		r.add("kind", kind);
		r.add("patient", patientRef(e.getPatient()));
		r.add("visit", e.getVisit() == null ? null : PendingOrderController.ref(e.getVisit().getUuid(), null));
		Location l = e.getLocation();
		r.add("location", l == null ? null : PendingOrderController.ref(l.getUuid(), l.getName()));
		r.add("signedBy", signedBy);
		r.add("orders", orders);
		r.add("obsCount", obs);
		return r;
	}

	static SimpleObject patientRef(Patient p) {
		if (p == null) {
			return null;
		}
		SimpleObject r = PendingOrderController.ref(p.getUuid(), PendingOrderController.personName(p));
		PatientIdentifier id = p.getPatientIdentifier();
		r.add("identifier", id == null ? null : id.getIdentifier());
		return r;
	}

	/** Drug name for drug orders, else the concept's name; null when neither is readable. */
	static String orderDisplay(Order o) {
		if (o instanceof DrugOrder && ((DrugOrder) o).getDrug() != null && ((DrugOrder) o).getDrug().getName() != null) {
			return ((DrugOrder) o).getDrug().getName();
		}
		if (o instanceof DrugOrder && ((DrugOrder) o).getDrugNonCoded() != null) {
			return ((DrugOrder) o).getDrugNonCoded();
		}
		try {
			return o.getConcept() == null || o.getConcept().getName() == null ? null : o.getConcept().getName().getName();
		}
		catch (RuntimeException e) {
			return null; // no locale context (unit tests) or a concept without names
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

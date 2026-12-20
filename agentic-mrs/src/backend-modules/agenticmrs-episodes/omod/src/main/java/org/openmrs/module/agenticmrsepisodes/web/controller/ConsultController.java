/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

import org.openmrs.Concept;
import org.openmrs.ConceptName;
import org.openmrs.Encounter;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.APIException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.Consult;
import org.openmrs.module.agenticmrsepisodes.ConsultEvent;
import org.openmrs.module.agenticmrsepisodes.api.ConsultService;
import org.openmrs.module.agenticmrsepisodes.api.impl.ConsultServiceImpl;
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
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseBody;

/**
 * Internal consults (TASK-0072, PERSONAS.md §9, ADR 0017): {@code /ws/rest/v1/agenticmrs/consult}.
 * <ul>
 * <li>{@code POST} {"uuid"?, "patient", "visit"?, "service" | "consultant", "question", "urgency"?, "context"?}</li>
 * <li>{@code GET ?assignee=me | ?requester=me | ?patient=<uuid>} (+ status=REQUESTED,ACCEPTED, startIndex, limit)</li>
 * <li>{@code GET /{uuid}} (with the event trail)</li>
 * <li>{@code POST /{uuid}/accept}, {@code /decline} {"reason"}, {@code /answer} {"encounter", "close"?},
 * {@code /close}, {@code /withdraw} {"reason"?}</li>
 * <li>{@code GET /consultants?q=} and {@code GET /services}</li>
 * </ul>
 * Every reference is a uuid STRING (an object such as {"uuid": ..} is refused, SEC-1483 rule). The contract is in
 * harness/board/TASK-0072.md. 400 = validation, 403 = privilege / wrong user (signed in), 401 = not signed in,
 * 404 = unknown consult.
 */
@Controller
@RequestMapping(value = "/rest/" + RestConstants.VERSION_1 + "/agenticmrs/consult")
public class ConsultController extends BaseRestController {

	static final int DEFAULT_LIMIT = 50;

	/** A uuid (also CIEL style, "1234AAAA...") and nothing else. */
	static final Pattern REF = Pattern.compile("^[0-9A-Za-z-]{1,38}$");

	// ── request / list ────────────────────────────────────────────────────────────────────────────────────────

	@RequestMapping(method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject request(@RequestBody SimpleObject body) {
		MySettingsController.onlyFields(body, "uuid", "patient", "visit", "service", "consultant", "question", "urgency",
		    "context");
		try {
			Consult c = service().request(clientUuid(body.get("uuid")), ref(body.get("patient"), "patient"),
			    ref(body.get("visit"), "visit"), ref(body.get("service"), "service"),
			    ref(body.get("consultant"), "consultant"), text(body.get("question"), "question"),
			    text(body.get("urgency"), "urgency"), text(body.get("context"), "context"));
			return rep(c, true);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	@RequestMapping(method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject list(@RequestParam(value = "assignee", required = false) String assignee,
	        @RequestParam(value = "requester", required = false) String requester,
	        @RequestParam(value = "patient", required = false) String patientUuid,
	        @RequestParam(value = "status", required = false) String status,
	        @RequestParam(value = "startIndex", required = false) Integer startIndex,
	        @RequestParam(value = "limit", required = false) Integer limit) {
		boolean a = !PendingOrderController.blank(assignee);
		boolean r = !PendingOrderController.blank(requester);
		boolean p = !PendingOrderController.blank(patientUuid);
		if ((a ? 1 : 0) + (r ? 1 : 0) + (p ? 1 : 0) != 1) {
			throw new IllegalRequestException("give exactly one of assignee=me, requester=me or patient=<uuid>");
		}
		List<String> statuses = PendingOrderController.blank(status) ? null : Arrays.asList(status.split(","));
		int start = startIndex == null ? 0 : Math.max(0, startIndex);
		int size = limit == null || limit <= 0 ? DEFAULT_LIMIT : Math.min(limit, ConsultService.MAX_PAGE);
		List<Consult> rows;
		long total;
		try {
			if (a) {
				PendingOrderController.requireMe(assignee, "assignee");
				rows = service().getForMeAsAssignee(statuses, start, size);
				total = service().countForMeAsAssignee(statuses);
			} else if (r) {
				PendingOrderController.requireMe(requester, "requester");
				rows = service().getForMeAsRequester(statuses, start, size);
				total = service().countForMeAsRequester(statuses);
			} else {
				String pu = ref(patientUuid, "patient");
				Patient patient = findPatient(pu);
				if (patient == null) {
					throw new IllegalRequestException("unknown patient " + pu);
				}
				rows = service().getForPatient(patient, statuses, start, size);
				total = service().countForPatient(patient, statuses);
			}
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
		List<Object> out = new ArrayList<Object>();
		for (Consult c : rows) {
			out.add(rep(c, false));
		}
		SimpleObject res = new SimpleObject();
		res.add("results", out);
		res.add("totalCount", total);
		res.add("startIndex", start);
		res.add("limit", size);
		return res;
	}

	// ── pickers ───────────────────────────────────────────────────────────────────────────────────────────────

	@RequestMapping(value = "/consultants", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject consultants(@RequestParam(value = "q", required = false) String q,
	        @RequestParam(value = "limit", required = false) Integer limit) {
		List<Provider> found;
		try {
			found = service().searchConsultants(q, limit == null ? ConsultService.MAX_CONSULTANTS : limit);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
		List<Object> out = new ArrayList<Object>();
		for (Provider p : found) {
			out.add(consultantRep(p));
		}
		SimpleObject r = new SimpleObject();
		r.add("results", out);
		return r;
	}

	@RequestMapping(value = "/services", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject services() {
		List<Concept> services = service().getServices();
		Set<String> mine = new HashSet<String>(service().getMyServiceUuids());
		List<Object> out = new ArrayList<Object>();
		for (Concept c : services) {
			SimpleObject so = new SimpleObject();
			so.add("uuid", c.getUuid());
			so.add("display", conceptName(c));
			so.add("member", mine.contains(c.getUuid()));
			out.add(so);
		}
		SimpleObject r = new SimpleObject();
		r.add("results", out);
		r.add("configured", !services.isEmpty());
		return r;
	}

	// ── one consult ───────────────────────────────────────────────────────────────────────────────────────────

	@RequestMapping(value = "/{uuid}", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject get(@PathVariable("uuid") String uuid) {
		return rep(load(uuid), true);
	}

	@RequestMapping(value = "/{uuid}/accept", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject accept(@PathVariable("uuid") String uuid, @RequestBody(required = false) SimpleObject body) {
		MySettingsController.onlyFields(body == null ? new SimpleObject() : body);
		Consult c = load(uuid);
		try {
			return rep(service().accept(c), true);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	@RequestMapping(value = "/{uuid}/decline", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject decline(@PathVariable("uuid") String uuid, @RequestBody(required = false) SimpleObject body) {
		SimpleObject b = body == null ? new SimpleObject() : body;
		MySettingsController.onlyFields(b, "reason");
		Consult c = load(uuid);
		try {
			return rep(service().decline(c, text(b.get("reason"), "reason")), true);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	@RequestMapping(value = "/{uuid}/answer", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject answer(@PathVariable("uuid") String uuid, @RequestBody(required = false) SimpleObject body) {
		SimpleObject b = body == null ? new SimpleObject() : body;
		MySettingsController.onlyFields(b, "encounter", "close");
		Object close = b.get("close");
		if (close != null && !(close instanceof Boolean)) {
			throw new IllegalRequestException("close must be true or false");
		}
		Consult c = load(uuid);
		try {
			return rep(service().answer(c, ref(b.get("encounter"), "encounter"), Boolean.TRUE.equals(close)), true);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	@RequestMapping(value = "/{uuid}/close", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject close(@PathVariable("uuid") String uuid, @RequestBody(required = false) SimpleObject body) {
		MySettingsController.onlyFields(body == null ? new SimpleObject() : body);
		Consult c = load(uuid);
		try {
			return rep(service().close(c), true);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	@RequestMapping(value = "/{uuid}/withdraw", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject withdraw(@PathVariable("uuid") String uuid, @RequestBody(required = false) SimpleObject body) {
		SimpleObject b = body == null ? new SimpleObject() : body;
		MySettingsController.onlyFields(b, "reason");
		Consult c = load(uuid);
		try {
			return rep(service().withdraw(c, text(b.get("reason"), "reason")), true);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	// ── representation ────────────────────────────────────────────────────────────────────────────────────────

	SimpleObject rep(Consult c, boolean full) {
		SimpleObject r = new SimpleObject();
		r.add("uuid", c.getUuid());
		r.add("status", c.getStatus());
		r.add("urgency", c.getUrgency());
		r.add("patient", c.getPatient() == null ? null
		        : PendingOrderController.ref(c.getPatient().getUuid(), PendingOrderController.personName(c.getPatient())));
		r.add("visit", c.getVisit() == null ? null : PendingOrderController.ref(c.getVisit().getUuid(), null));
		r.add("requester", PendingOrderController.userRep(c.getRequestedBy(), c.getRequesterProvider()));
		Concept s = c.getServiceConcept();
		r.add("service", s == null ? null : PendingOrderController.ref(s.getUuid(), conceptName(s)));
		r.add("consultant", PendingOrderController.providerRef(c.getConsultant()));
		r.add("assignee", PendingOrderController.providerRef(c.getAssignee()));
		r.add("question", c.getQuestion());
		r.add("context", c.getContextNote());
		r.add("dateRequested", PendingOrderController.date(c.getDateRequested()));
		r.add("dateAccepted", PendingOrderController.date(c.getDateAccepted()));
		r.add("acceptedBy", PendingOrderController.userRep(c.getAcceptedBy(), null));
		r.add("declineReason", c.getDeclineReason());
		r.add("dateAnswered", PendingOrderController.date(c.getDateAnswered()));
		r.add("answeredBy", PendingOrderController.userRep(c.getAnsweredBy(), null));
		r.add("responseEncounter", responseEncounterRep(c.getResponseEncounter()));
		r.add("dateClosed", PendingOrderController.date(c.getDateClosed()));
		r.add("closedBy", PendingOrderController.userRep(c.getClosedBy(), null));
		r.add("allowedActions", service().allowedActions(c));
		if (full) {
			List<Object> events = new ArrayList<Object>();
			for (ConsultEvent e : service().getEvents(c)) {
				SimpleObject so = new SimpleObject();
				so.add("action", e.getAction());
				so.add("user", PendingOrderController.userRep(e.getUser(), null));
				so.add("provider", PendingOrderController.providerRef(e.getProvider()));
				so.add("date", PendingOrderController.date(e.getDateOccurred()));
				so.add("detail", e.getDetail());
				events.add(so);
			}
			r.add("events", events);
		}
		return r;
	}

	/** The linked note: its uuid and its creator (the author the answer check requires, SEC-1503). */
	static SimpleObject responseEncounterRep(Encounter e) {
		if (e == null) {
			return null;
		}
		SimpleObject r = PendingOrderController.ref(e.getUuid(), null);
		r.add("creator", PendingOrderController.userRep(e.getCreator(), null));
		return r;
	}

	SimpleObject consultantRep(Provider p) {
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

	/** Seam: the short name ("Clinical pharmacy"), else the dictionary name (tests run without a Context locale). */
	protected String conceptName(Concept c) {
		if (c == null) {
			return null;
		}
		ConceptName shortName = c.getShortNameInLocale(Context.getLocale());
		if (shortName != null && shortName.getName() != null) {
			return shortName.getName();
		}
		return c.getName() != null ? c.getName().getName() : c.getDisplayString();
	}

	// ── helpers ───────────────────────────────────────────────────────────────────────────────────────────────

	/** A reference: a uuid string only; objects, numbers and other shapes = 400. Blank = null. */
	static String ref(Object o, String what) {
		if (o == null) {
			return null;
		}
		if (!(o instanceof String)) {
			throw new IllegalRequestException(what + " must be a uuid string");
		}
		String s = ((String) o).trim();
		if (s.isEmpty()) {
			return null;
		}
		if (!REF.matcher(s).matches()) {
			throw new IllegalRequestException(what + " must be a uuid string");
		}
		return s;
	}

	/** The client-minted consult uuid (ADR 0014): a real UUID, 8-4-4-4-12 hex digits (SEC-1504 b). Blank = null. */
	static String clientUuid(Object o) {
		String s = ref(o, "uuid");
		if (s != null && !ConsultServiceImpl.isUuid(s)) {
			throw new IllegalRequestException("uuid must be a UUID (8-4-4-4-12 hex digits)");
		}
		return s;
	}

	static String text(Object o, String what) {
		if (o == null) {
			return null;
		}
		if (!(o instanceof String)) {
			throw new IllegalRequestException(what + " must be text");
		}
		return (String) o;
	}

	Consult load(String uuid) {
		String u = ref(uuid, "uuid");
		Consult c = u == null ? null : service().getByUuid(u);
		if (c == null || Boolean.TRUE.equals(c.getVoided())) {
			throw new ObjectNotFoundException();
		}
		return c;
	}

	// ── seams (overridden in tests) ───────────────────────────────────────────────────────────────────────────

	protected ConsultService service() {
		return Context.getService(ConsultService.class);
	}

	protected Patient findPatient(String uuid) {
		return Context.getPatientService().getPatientByUuid(uuid);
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

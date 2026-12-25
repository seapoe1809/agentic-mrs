/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

import org.openmrs.Concept;
import org.openmrs.ConceptName;
import org.openmrs.DrugOrder;
import org.openmrs.Location;
import org.openmrs.OpenmrsObject;
import org.openmrs.Patient;
import org.openmrs.PatientIdentifier;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.APIException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.api.MarService;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarDue;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarSchedule;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.RestConstants;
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
 * Medicines due (TASK-0074, ADR 0018): {@code GET /ws/rest/v1/agenticmrs/mar?patient=<uuid>} (one patient's due list)
 * or {@code ?location=<uuid>} (the ward: counts per patient), with optional {@code from} / {@code to} (ISO 8601;
 * default now - max(12 h, knowledgebase late_entry_max_hours) .. now +12 h, BUG-0356; at most 72 h). Read only: doses are recorded with plain {@code POST /encounter}
 * (type Medication administration), checked by the module's save guard. Contract: harness/board/TASK-0074.md. 400 =
 * validation, 401 = not signed in, 403 = privilege, 404 = unknown patient / location.
 */
@Controller
@RequestMapping(value = "/rest/" + RestConstants.VERSION_1 + "/agenticmrs/mar")
public class MarController extends BaseRestController {

	static final long DEFAULT_AHEAD = MarService.DEFAULT_AHEAD_HOURS * 3600000L;

	// SEC[P3|PHI-ACCESS|SEC-1532]: the ward list returns names, identifiers and medicines of every patient whose newest ADT encounter is at the location (and its children) to anyone with Get Orders + Get Observations + Get Patients; no ward / team scoping (same exposure as the stock order and obs REST, but aggregated per ward). Scope to the user's work locations before production (owner: schema + security)
	@RequestMapping(method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject due(@RequestParam(value = "patient", required = false) String patientUuid,
	        @RequestParam(value = "location", required = false) String locationUuid,
	        @RequestParam(value = "from", required = false) String fromText,
	        @RequestParam(value = "to", required = false) String toText) {
		boolean p = !PendingOrderController.blank(patientUuid), l = !PendingOrderController.blank(locationUuid);
		if (p == l) {
			throw new IllegalRequestException("give exactly one of patient=<uuid> or location=<uuid>");
		}
		Date now = now();
		// BUG-0356: without from, look back at least late_entry_max_hours, so a slot nobody recorded stays Overdue /
		// Not recorded (proposal §5.3) on the patient list, the ward list and the Tasks counts alike
		Date from = PendingOrderController.blank(fromText)
		        ? new Date(now.getTime() - MarService.defaultLookbackMillis(service().getConfig()))
		        : time(fromText, "from");
		Date to = PendingOrderController.blank(toText) ? new Date(now.getTime() + DEFAULT_AHEAD) : time(toText, "to");
		if (!to.after(from)) {
			throw new IllegalRequestException("to must be after from");
		}
		if (to.getTime() - from.getTime() > MarService.MAX_PERIOD_HOURS * 3600000L) {
			throw new IllegalRequestException("the period is at most " + MarService.MAX_PERIOD_HOURS + " hours");
		}
		try {
			if (p) {
				String u = ConsultController.ref(patientUuid, "patient");
				Patient patient = findPatient(u);
				if (patient == null || Boolean.TRUE.equals(patient.getVoided())) {
					throw new org.openmrs.module.webservices.rest.web.response.ObjectNotFoundException();
				}
				return patientRep(service().getDueForPatient(patient, from, to));
			}
			String u = ConsultController.ref(locationUuid, "location");
			Location location = findLocation(u);
			if (location == null) {
				throw new org.openmrs.module.webservices.rest.web.response.ObjectNotFoundException();
			}
			List<MarDue.PatientList> lists = service().getDueForLocation(location, from, to);
			SimpleObject r = new SimpleObject();
			r.add("location", location.getUuid());
			r.add("from", iso(from));
			r.add("to", iso(to));
			r.add("now", iso(now));
			boolean configured = lists.isEmpty() ? service().getConfig() != null : lists.get(0).configured;
			r.add("configured", configured);
			List<Object> rows = new ArrayList<Object>();
			for (MarDue.PatientList pl : lists) {
				SimpleObject row = new SimpleObject();
				row.add("patient", patientRef(pl.patient));
				row.add("counts", pl.counts());
				row.add("highAlert", pl.flag(true));
				row.add("timeCritical", pl.flag(false));
				row.add("warnings", new ArrayList<String>(pl.warnings));
				rows.add(row);
			}
			r.add("results", rows);
			return r;
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (ValidationException e) {
			throw new IllegalRequestException(e.getMessage());
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	static Date time(String text, String what) {
		String s = text.trim();
		try {
			return Date.from(OffsetDateTime.parse(s).toInstant());
		}
		catch (DateTimeParseException e) {
			try {
				return Date.from(OffsetDateTime.parse(s, DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSSZ")).toInstant());
			}
			catch (DateTimeParseException e2) {
				try {
					return Date.from(Instant.parse(s));
				}
				catch (DateTimeParseException e3) {
					throw new IllegalRequestException(what + " must be an ISO 8601 date-time with a zone");
				}
			}
		}
	}

	static String iso(Date d) {
		return d == null ? null : DateTimeFormatter.ISO_INSTANT.format(d.toInstant());
	}

	// ── representations ───────────────────────────────────────────────────────────────────────────────────────

	static SimpleObject patientRep(MarDue.PatientList pl) {
		SimpleObject r = new SimpleObject();
		r.add("patient", pl.patient.getUuid());
		r.add("configured", pl.configured);
		r.add("from", iso(pl.from));
		r.add("to", iso(pl.to));
		r.add("now", iso(pl.now));
		r.add("secondCheckMode", pl.secondCheckMode);
		r.add("warnings", new ArrayList<String>(pl.warnings));
		r.add("counts", pl.counts());
		List<Object> items = new ArrayList<Object>();
		for (MarDue.Item i : pl.items) {
			items.add(itemRep(i));
		}
		r.add("results", items);
		return r;
	}

	static SimpleObject itemRep(MarDue.Item i) {
		DrugOrder o = i.order;
		SimpleObject r = new SimpleObject();
		r.add("order", o.getUuid());
		r.add("orderNumber", o.getOrderNumber());
		SimpleObject drug = null;
		if (o.getDrug() != null) {
			drug = new SimpleObject();
			drug.add("uuid", o.getDrug().getUuid());
			drug.add("display", o.getDrug().getName());
			drug.add("strength", o.getDrug().getStrength());
			drug.add("dosageForm", ref(o.getDrug().getDosageForm()));
		}
		r.add("drug", drug);
		r.add("concept", ref(o.getConcept()));
		r.add("dose", o.getDose());
		r.add("doseUnits", ref(o.getDoseUnits()));
		r.add("route", ref(o.getRoute()));
		r.add("frequency", o.getFrequency() == null ? null : ref(o.getFrequency().getConcept(), o.getFrequency()));
		r.add("asNeeded", Boolean.TRUE.equals(o.getAsNeeded()));
		r.add("asNeededCondition", o.getAsNeededCondition());
		r.add("dosingInstructions", o.getDosingInstructions());
		r.add("dateActivated", iso(o.getDateActivated()));
		r.add("effectiveStartDate", iso(o.getEffectiveStartDate()));
		r.add("effectiveStopDate", iso(o.getEffectiveStopDate()));
		r.add("kind", i.plan.kind.name());
		r.add("scheduleKey", i.plan.key);
		r.add("intervalHours", i.plan.intervalHours);
		r.add("windowMinutes", i.plan.windowMinutes);
		r.add("timeCritical", i.plan.timeCritical);
		r.add("highAlert", i.highAlert);
		r.add("highAlertClasses", new ArrayList<String>(i.highAlertClasses));
		r.add("allergyMatch", i.allergyMatch);
		r.add("warnings", new ArrayList<String>(i.warnings));
		if (i.prn != null) {
			SimpleObject prn = new SimpleObject();
			prn.add("last", recordRep(i.prn.last));
			prn.add("givenLast24h", i.prn.givenLast24h);
			prn.add("maxPer24h", i.prn.maxPer24h == 0 ? null : i.prn.maxPer24h);
			prn.add("nextAllowedAt", iso(i.prn.nextAllowedAt));
			prn.add("limitReached", i.prn.limitReached);
			r.add("prn", prn);
		} else {
			r.add("prn", null);
		}
		List<Object> slots = new ArrayList<Object>();
		for (MarSchedule.Slot s : i.slots) {
			SimpleObject so = new SimpleObject();
			so.add("scheduled", iso(s.scheduled));
			so.add("windowStart", iso(s.windowStart));
			so.add("windowEnd", iso(s.windowEnd));
			so.add("status", s.status);
			so.add("notRecorded", s.notRecorded);
			so.add("record", recordRep(s.record));
			// BUG-0360: the order the slot belongs to (an earlier order of the chain for a missed slot carried over)
			so.add("order", s.orderUuid != null ? s.orderUuid : i.order.getUuid());
			so.add("earlierOrder", s.earlierOrder);
			// BUG-0361: the dose of the order the slot belongs to (the earlier order's for a carried slot): the phone
			// shows and sends it; the save checks a carried slot against the earlier order's dose
			DrugOrder so0 = s.sourceOrder != null ? s.sourceOrder : o;
			so.add("orderNumber", s.orderNumber != null ? s.orderNumber : so0.getOrderNumber());
			so.add("dose", so0.getDose());
			so.add("doseUnits", ref(so0.getDoseUnits()));
			so.add("route", ref(so0.getRoute()));
			slots.add(so);
		}
		r.add("slots", slots);
		List<Object> recs = new ArrayList<Object>();
		for (MarSchedule.Record x : i.records) {
			recs.add(recordRep(x));
		}
		r.add("records", recs);
		return r;
	}

	static SimpleObject recordRep(MarSchedule.Record x) {
		if (x == null) {
			return null;
		}
		SimpleObject r = new SimpleObject();
		r.add("uuid", x.uuid);
		r.add("outcome", x.outcome);
		r.add("actual", iso(x.actual));
		r.add("scheduled", iso(x.scheduled));
		r.add("by", x.by);
		r.add("order", x.orderUuid); // BUG-0352: the order it was saved on
		r.add("earlierOrder", x.earlierOrder); // saved on an earlier order of this order's chain (Renew / Change dose)
		return r;
	}

	static SimpleObject patientRef(Patient p) {
		SimpleObject r = new SimpleObject();
		r.add("uuid", p.getUuid());
		r.add("display", p.getPersonName() == null ? null : p.getPersonName().getFullName());
		PatientIdentifier id = p.getPatientIdentifier();
		r.add("identifier", id == null ? null : id.getIdentifier());
		return r;
	}

	static SimpleObject ref(Concept c) {
		return ref(c, c);
	}

	static SimpleObject ref(Concept c, OpenmrsObject uuidOf) {
		if (c == null || uuidOf == null) {
			return null;
		}
		SimpleObject r = new SimpleObject();
		r.add("uuid", uuidOf.getUuid());
		r.add("display", display(c));
		return r;
	}

	static String display(Concept c) {
		try {
			if (c.getName() != null) {
				return c.getName().getName();
			}
		}
		catch (RuntimeException e) {
			// no user context (tests): first name below
		}
		if (c.getNames() != null) {
			for (ConceptName n : c.getNames()) {
				return n.getName();
			}
		}
		return null;
	}

	// ── seams (overridden in tests) ───────────────────────────────────────────────────────────────────────────

	protected MarService service() {
		return Context.getService(MarService.class);
	}

	protected Patient findPatient(String uuid) {
		return Context.getPatientService().getPatientByUuid(uuid);
	}

	protected Location findLocation(String uuid) {
		return Context.getLocationService().getLocationByUuid(uuid);
	}

	protected Date now() {
		return new Date();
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

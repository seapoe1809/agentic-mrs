/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.resource;

import java.util.Collections;
import java.util.List;

import org.openmrs.Location;
import org.openmrs.Obs;
import org.openmrs.Patient;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.APIException;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.CriticalResult;
import org.openmrs.module.agenticmrsepisodes.api.CriticalResultAckService;
import org.openmrs.module.webservices.rest.web.RequestContext;
import org.openmrs.module.webservices.rest.web.RestConstants;
import org.openmrs.module.webservices.rest.web.annotation.PropertyGetter;
import org.openmrs.module.webservices.rest.web.annotation.Resource;
import org.openmrs.module.webservices.rest.web.representation.CustomRepresentation;
import org.openmrs.module.webservices.rest.web.representation.Representation;
import org.openmrs.module.webservices.rest.web.resource.api.PageableResult;
import org.openmrs.module.webservices.rest.web.resource.impl.AlreadyPaged;
import org.openmrs.module.webservices.rest.web.resource.impl.DelegatingCrudResource;
import org.openmrs.module.webservices.rest.web.resource.impl.DelegatingResourceDescription;
import org.openmrs.module.webservices.rest.web.resource.impl.NeedsPaging;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ResourceDoesNotSupportOperationException;
import org.openmrs.module.webservices.rest.web.response.ResponseException;

/**
 * REST (read-only): /ws/rest/v1/agenticmrs/criticalresult (TASK-0039 item 5). Without patient (TASK-0040): every
 * patient, ?location=&status=|unacknowledged=&windowHours=, paged in the DB (limit default 50, totalCount=true).
 * ?patient=&status=&windowHours= lists the
 * patient's critical results (default: unacknowledged, last 72 h via global property; windowHours=0 = no age limit);
 * GET /{obsUuid} = one. ?category=laboratory (TASK-0043) on both lists = lab results only (concept class Test /
 * LabSet or a Test Order result; vital signs and BMI left out); category=all or absent = everything. A later normal result never closes a critical; it is returned as laterObs context.
 */
@Resource(name = RestConstants.VERSION_1 + "/agenticmrs/criticalresult", supportedClass = CriticalResult.class,
        supportedOpenmrsVersions = { "2.0.* - 9.*" })
public class CriticalResultResource extends DelegatingCrudResource<CriticalResult> {

	static final String OBS_REP = "(uuid,display,concept:(uuid,display),value,obsDatetime,interpretation,encounter:(uuid))";

	static final String LATER_REP = "(uuid,display,value,obsDatetime,interpretation)";

	static final String ACK_REP = "(uuid,acknowledgedBy:" + CriticalResultAckResource.USER_REP
	        + ",dateAcknowledged,action,note)";

	/** Person rep: display = the person's name (TASK-0040). */
	static final String PATIENT_REP = "(uuid,display)";

	static final int DEFAULT_LIMIT = 50;

	protected CriticalResultAckService service() {
		return Context.getService(CriticalResultAckService.class);
	}

	@Override
	public CriticalResult getByUniqueId(String uuid) {
		Obs o = findObs(uuid);
		return o == null ? null : service().getCriticalResult(o);
	}

	@Override
	public CriticalResult newDelegate() {
		throw new ResourceDoesNotSupportOperationException("read-only; acknowledge with agenticmrs/criticalresultack");
	}

	@Override
	public CriticalResult save(CriticalResult delegate) {
		throw new ResourceDoesNotSupportOperationException("read-only; acknowledge with agenticmrs/criticalresultack");
	}

	@Override
	protected void delete(CriticalResult delegate, String reason, RequestContext context) throws ResponseException {
		throw new ResourceDoesNotSupportOperationException("read-only");
	}

	@Override
	public void purge(CriticalResult delegate, RequestContext context) throws ResponseException {
		throw new ResourceDoesNotSupportOperationException("read-only");
	}

	@Override
	public DelegatingResourceDescription getRepresentationDescription(Representation rep) {
		DelegatingResourceDescription d = new DelegatingResourceDescription();
		d.addProperty("uuid");
		d.addProperty("display");
		d.addProperty("patient", new CustomRepresentation(PATIENT_REP));
		d.addProperty("obs", new CustomRepresentation(OBS_REP));
		d.addProperty("interpretation");
		d.addProperty("acknowledged");
		d.addProperty("acknowledgements", new CustomRepresentation(ACK_REP));
		d.addProperty("laterObs", new CustomRepresentation(LATER_REP));
		d.addSelfLink();
		return d;
	}

	@PropertyGetter("display")
	public String getDisplayString(CriticalResult r) {
		String name = r.getObs().getConcept() != null && r.getObs().getConcept().getName() != null
		        ? r.getObs().getConcept().getName().getName() : "Result";
		return name + " critical";
	}

	@PropertyGetter("interpretation")
	public String getInterpretation(CriticalResult r) {
		return r.getObs().getInterpretation() == null ? null : r.getObs().getInterpretation().name();
	}

	// SEC[P2|AUDIT|SEC-0964]: reads of a patient's critical results (PHI) are not written to an access audit log; add with W-20 (audit log) before production
	@Override
	protected PageableResult doSearch(RequestContext context) {
		String status = statusParam(context.getParameter("status"), context.getParameter("unacknowledged"));
		String patient = context.getParameter("patient");
		if (patient == null || patient.trim().isEmpty()) {
			Page p = searchAcross(context.getStartIndex(), context.getLimit(),
			    "true".equalsIgnoreCase(context.getParameter("totalCount")), context.getParameter("location"), status,
			    context.getParameter("windowHours"), context.getParameter("category"));
			return new AlreadyPaged<CriticalResult>(context, p.rows, p.more, p.total);
		}
		return new NeedsPaging<CriticalResult>(
		        search(patient, status, context.getParameter("windowHours"), context.getParameter("category")), context);
	}

	/** GET with no search parameter (only limit/startIndex/v/totalCount) = the cross-patient list with its defaults. */
	@Override
	protected PageableResult doGetAll(RequestContext context) throws ResponseException {
		return doSearch(context);
	}

	/**
	 * status wins; else unacknowledged=true -> "unacknowledged", unacknowledged=false -> "all"; else null (= the
	 * service default, unacknowledged).
	 */
	static String statusParam(String status, String unacknowledged) {
		if (status != null && !status.trim().isEmpty()) {
			return status;
		}
		if (unacknowledged == null || unacknowledged.trim().isEmpty()) {
			return null;
		}
		String u = unacknowledged.trim().toLowerCase();
		if ("true".equals(u)) {
			return "unacknowledged";
		}
		if ("false".equals(u)) {
			return "all";
		}
		throw new IllegalRequestException("unacknowledged must be true or false");
	}

	// SEC[P2|AUDIT|SEC-0982]: the cross-patient critical list (PHI of many patients in one read) is not written to an access audit log; add with W-20 (audit log) before production
	/** No patient: every patient, optional location (incl. child locations), paged in the database (TASK-0040). */
	static final class Page {

		final List<CriticalResult> rows;

		final boolean more;

		final Long total;

		Page(List<CriticalResult> rows, boolean more, Long total) {
			this.rows = rows;
			this.more = more;
			this.total = total;
		}
	}

	Page searchAcross(Integer startIndex, Integer pageSize, boolean withTotal, String locationUuid, String status,
	        String windowHours) {
		return searchAcross(startIndex, pageSize, withTotal, locationUuid, status, windowHours, null);
	}

	/** category: null / "all" or "laboratory" (TASK-0043: lab results only, no vital signs / BMI); else 400. */
	Page searchAcross(Integer startIndex, Integer pageSize, boolean withTotal, String locationUuid, String status,
	        String windowHours, String category) {
		Integer hours = parseHours(windowHours);
		Location location = null;
		if (locationUuid != null && !locationUuid.trim().isEmpty()) {
			location = findLocation(locationUuid.trim());
			if (location == null) {
				throw new IllegalRequestException("unknown location");
			}
		}
		int start = startIndex == null ? 0 : Math.max(0, startIndex);
		int limit = pageSize == null || pageSize <= 0 ? DEFAULT_LIMIT : pageSize;
		try {
			List<CriticalResult> page = service().getCriticalResultsAcrossPatients(location, hours, status, category,
			    start, limit + 1);
			boolean more = page.size() > limit;
			if (more) {
				page = page.subList(0, limit);
			}
			Long total = withTotal ? service().countCriticalResultsAcrossPatients(location, hours, status, category)
			        : null;
			return new Page(page, more, total);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	List<CriticalResult> search(String patientUuid, String status, String windowHours) {
		return search(patientUuid, status, windowHours, null);
	}

	List<CriticalResult> search(String patientUuid, String status, String windowHours, String category) {
		if (patientUuid == null || patientUuid.trim().isEmpty()) {
			throw new IllegalRequestException("patient is required");
		}
		Integer hours = parseHours(windowHours);
		Patient p = findPatient(patientUuid);
		if (p == null) {
			return Collections.<CriticalResult> emptyList();
		}
		try {
			return service().getCriticalResults(p, hours, status, category);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	static Integer parseHours(String windowHours) {
		if (windowHours == null || windowHours.trim().isEmpty()) {
			return null;
		}
		try {
			int h = Integer.parseInt(windowHours.trim());
			if (h < 0) {
				throw new IllegalRequestException("windowHours must be 0 (no limit) or more");
			}
			return h;
		}
		catch (NumberFormatException e) {
			throw new IllegalRequestException("windowHours must be a whole number of hours");
		}
	}

	protected Obs findObs(String uuid) {
		return Context.getObsService().getObsByUuid(uuid);
	}

	protected Location findLocation(String uuid) {
		return Context.getLocationService().getLocationByUuid(uuid);
	}

	protected Patient findPatient(String uuid) {
		return Context.getPatientService().getPatientByUuid(uuid);
	}
}

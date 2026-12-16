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

import org.openmrs.Obs;
import org.openmrs.Patient;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.APIException;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.CriticalResultAck;
import org.openmrs.module.agenticmrsepisodes.api.CriticalResultAckService;
import org.openmrs.module.webservices.rest.web.RequestContext;
import org.openmrs.module.webservices.rest.web.RestConstants;
import org.openmrs.module.webservices.rest.web.annotation.PropertyGetter;
import org.openmrs.module.webservices.rest.web.annotation.Resource;
import org.openmrs.module.webservices.rest.web.representation.CustomRepresentation;
import org.openmrs.module.webservices.rest.web.representation.FullRepresentation;
import org.openmrs.module.webservices.rest.web.representation.Representation;
import org.openmrs.module.webservices.rest.web.resource.impl.DataDelegatingCrudResource;
import org.openmrs.module.webservices.rest.web.resource.impl.DelegatingResourceDescription;
import org.openmrs.module.webservices.rest.web.resource.impl.NeedsPaging;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ResourceDoesNotSupportOperationException;
import org.openmrs.module.webservices.rest.web.response.ResponseException;

/**
 * REST: /ws/rest/v1/agenticmrs/criticalresultack (TASK-0039 item 5, ADR 0009 amendment 2026-12-09).
 * POST {"obs","action","note"} acknowledges as the logged-in user (idempotent per obs + user); POST /{uuid}
 * {"action","note"} edits own ack; DELETE voids (undo, own ack only); search ?obs= or ?patient= (+ includeAll=true).
 */
@Resource(name = RestConstants.VERSION_1 + "/agenticmrs/criticalresultack", supportedClass = CriticalResultAck.class,
        supportedOpenmrsVersions = { "2.0.* - 9.*" })
public class CriticalResultAckResource extends DataDelegatingCrudResource<CriticalResultAck> {

	static final String OBS_REP = "(uuid,display,obsDatetime)";

	/** The acknowledger with the person name (TASK-0040 / BUG-0049: user display is the login). */
	static final String USER_REP = "(uuid,display,person:(uuid,display))";

	protected CriticalResultAckService service() {
		return Context.getService(CriticalResultAckService.class);
	}

	@Override
	public CriticalResultAck getByUniqueId(String uuid) {
		return service().getAckByUuid(uuid);
	}

	@Override
	public CriticalResultAck newDelegate() {
		return new CriticalResultAck();
	}

	@Override
	public CriticalResultAck save(CriticalResultAck delegate) {
		try {
			if (delegate.getId() == null) {
				return service().acknowledge(delegate.getObs(), delegate.getAction(), delegate.getNote());
			}
			return service().updateAck(delegate);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	@Override
	protected void delete(CriticalResultAck delegate, String reason, RequestContext context) throws ResponseException {
		service().voidAck(delegate, reason);
	}

	@Override
	public void purge(CriticalResultAck delegate, RequestContext context) throws ResponseException {
		throw new ResourceDoesNotSupportOperationException("purge is not supported; DELETE undoes (voids) the acknowledgement");
	}

	@Override
	public DelegatingResourceDescription getRepresentationDescription(Representation rep) {
		DelegatingResourceDescription d = new DelegatingResourceDescription();
		d.addProperty("uuid");
		d.addProperty("display");
		d.addProperty("obs", new CustomRepresentation(OBS_REP));
		d.addProperty("acknowledgedBy", new CustomRepresentation(USER_REP));
		d.addProperty("dateAcknowledged");
		d.addProperty("action");
		d.addProperty("note");
		d.addProperty("voided");
		if (rep instanceof FullRepresentation) {
			d.addProperty("auditInfo");
		}
		d.addSelfLink();
		return d;
	}

	@Override
	public DelegatingResourceDescription getCreatableProperties() {
		DelegatingResourceDescription d = new DelegatingResourceDescription();
		d.addRequiredProperty("obs");
		d.addProperty("action");
		d.addProperty("note");
		return d;
	}

	@Override
	public DelegatingResourceDescription getUpdatableProperties() {
		DelegatingResourceDescription d = new DelegatingResourceDescription();
		d.addProperty("action");
		d.addProperty("note");
		return d;
	}

	@PropertyGetter("display")
	public String getDisplayString(CriticalResultAck ack) {
		return "Critical result acknowledged";
	}

	// SEC[P2|AUDIT|SEC-0963]: reads of a patient's critical-result acknowledgements (PHI, incl. free-text notes) are not written to an access audit log; add with W-20 (audit log) before production
	@Override
	protected NeedsPaging<CriticalResultAck> doSearch(RequestContext context) {
		return new NeedsPaging<CriticalResultAck>(search(context.getParameter("obs"), context.getParameter("patient"),
		    Boolean.TRUE.equals(context.getIncludeAll())), context);
	}

	List<CriticalResultAck> search(String obsUuid, String patientUuid, boolean includeVoided) {
		if (obsUuid != null) {
			Obs o = findObs(obsUuid);
			return o == null ? Collections.<CriticalResultAck> emptyList() : service().getAcksByObs(o, includeVoided);
		}
		if (patientUuid != null) {
			Patient p = findPatient(patientUuid);
			return p == null ? Collections.<CriticalResultAck> emptyList() : service().getAcksByPatient(p, includeVoided);
		}
		throw new IllegalRequestException("obs or patient is required");
	}

	protected Obs findObs(String uuid) {
		return Context.getObsService().getObsByUuid(uuid);
	}

	protected Patient findPatient(String uuid) {
		return Context.getPatientService().getPatientByUuid(uuid);
	}
}

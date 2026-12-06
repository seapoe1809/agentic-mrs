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

import org.openmrs.Encounter;
import org.openmrs.Patient;
import org.openmrs.PatientProgram;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.APIException;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.EpisodeEncounter;
import org.openmrs.module.agenticmrsepisodes.api.EpisodeEncounterService;
import org.openmrs.module.webservices.rest.web.RequestContext;
import org.openmrs.module.webservices.rest.web.RestConstants;
import org.openmrs.module.webservices.rest.web.annotation.PropertyGetter;
import org.openmrs.module.webservices.rest.web.annotation.Resource;
import org.openmrs.module.webservices.rest.web.representation.CustomRepresentation;
import org.openmrs.module.webservices.rest.web.representation.DefaultRepresentation;
import org.openmrs.module.webservices.rest.web.representation.FullRepresentation;
import org.openmrs.module.webservices.rest.web.representation.RefRepresentation;
import org.openmrs.module.webservices.rest.web.representation.Representation;
import org.openmrs.module.webservices.rest.web.resource.impl.DataDelegatingCrudResource;
import org.openmrs.module.webservices.rest.web.resource.impl.DelegatingResourceDescription;
import org.openmrs.module.webservices.rest.web.resource.impl.NeedsPaging;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ResourceDoesNotSupportOperationException;
import org.openmrs.module.webservices.rest.web.response.ResponseException;

/**
 * REST: /ws/rest/v1/agenticmrs/episodeencounter (TASK-0031, ADR 0009). Search by patient, episode (programenrollment
 * uuid) or encounter. Create {"episode","encounter"} is idempotent; DELETE voids; purge is not supported.
 */
@Resource(name = RestConstants.VERSION_1 + "/agenticmrs/episodeencounter", supportedClass = EpisodeEncounter.class,
        supportedOpenmrsVersions = { "2.0.* - 9.*" })
public class EpisodeEncounterResource extends DataDelegatingCrudResource<EpisodeEncounter> {

	private EpisodeEncounterService service() {
		return Context.getService(EpisodeEncounterService.class);
	}

	@Override
	public EpisodeEncounter getByUniqueId(String uuid) {
		return service().getByUuid(uuid);
	}

	@Override
	public EpisodeEncounter newDelegate() {
		return new EpisodeEncounter();
	}

	@Override
	public EpisodeEncounter save(EpisodeEncounter delegate) {
		try {
			return service().saveEpisodeEncounter(delegate);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			// BUG-0021: a rule failure is a 400 with the plain message in the REST error envelope, not a serialized exception
			throw new IllegalRequestException(e.getMessage());
		}
	}

	@Override
	protected void delete(EpisodeEncounter delegate, String reason, RequestContext context) throws ResponseException {
		service().voidEpisodeEncounter(delegate, reason);
	}

	@Override
	public void purge(EpisodeEncounter delegate, RequestContext context) throws ResponseException {
		throw new ResourceDoesNotSupportOperationException("purge is not supported; DELETE voids the link");
	}

	@Override
	public DelegatingResourceDescription getRepresentationDescription(Representation rep) {
		DelegatingResourceDescription d = new DelegatingResourceDescription();
		if (rep instanceof RefRepresentation) {
			// BUG-0021: search results (?patient= / ?episode= / ?encounter=) default to REF; include the refs the phone groups by
			d.addProperty("uuid");
			d.addProperty("display");
			d.addProperty("episode", Representation.REF);
			d.addProperty("encounter", new CustomRepresentation("(uuid,display,encounterDatetime)"));
			d.addSelfLink();
			return d;
		}
		if (rep instanceof DefaultRepresentation) {
			d.addProperty("uuid");
			d.addProperty("display");
			d.addProperty("episode", Representation.REF);
			d.addProperty("encounter", new CustomRepresentation("(uuid,display,encounterDatetime)"));
			d.addProperty("voided");
			d.addSelfLink();
			d.addLink("full", ".?v=" + RestConstants.REPRESENTATION_FULL);
			return d;
		}
		if (rep instanceof FullRepresentation) {
			d.addProperty("uuid");
			d.addProperty("display");
			d.addProperty("episode", Representation.DEFAULT);
			d.addProperty("encounter", Representation.DEFAULT);
			d.addProperty("voided");
			d.addProperty("auditInfo");
			d.addSelfLink();
			return d;
		}
		return null;
	}

	@Override
	public DelegatingResourceDescription getCreatableProperties() {
		DelegatingResourceDescription d = new DelegatingResourceDescription();
		d.addRequiredProperty("episode");
		d.addRequiredProperty("encounter");
		return d;
	}

	@PropertyGetter("display")
	public String getDisplayString(EpisodeEncounter link) {
		String program = link.getEpisode() != null && link.getEpisode().getProgram() != null
		        ? link.getEpisode().getProgram().getName() : "Episode";
		return program + " - encounter";
	}

	// SEC[P2|AUDIT|SEC-0762]: reads of a patient's episode links (PHI) are not written to an access audit log; add with W-20 (audit log) before production
	@Override
	protected NeedsPaging<EpisodeEncounter> doSearch(RequestContext context) {
		String patientUuid = context.getParameter("patient");
		String episodeUuid = context.getParameter("episode");
		String encounterUuid = context.getParameter("encounter");
		List<EpisodeEncounter> result;
		if (episodeUuid != null) {
			PatientProgram pp = Context.getProgramWorkflowService().getPatientProgramByUuid(episodeUuid);
			result = pp == null ? Collections.<EpisodeEncounter> emptyList() : service().getByEpisode(pp);
		} else if (encounterUuid != null) {
			Encounter enc = Context.getEncounterService().getEncounterByUuid(encounterUuid);
			result = enc == null ? Collections.<EpisodeEncounter> emptyList() : service().getByEncounter(enc);
		} else if (patientUuid != null) {
			Patient p = Context.getPatientService().getPatientByUuid(patientUuid);
			result = p == null ? Collections.<EpisodeEncounter> emptyList() : service().getByPatient(p);
		} else {
			throw new IllegalRequestException("one of patient, episode or encounter is required");
		}
		return new NeedsPaging<EpisodeEncounter>(result, context);
	}
}

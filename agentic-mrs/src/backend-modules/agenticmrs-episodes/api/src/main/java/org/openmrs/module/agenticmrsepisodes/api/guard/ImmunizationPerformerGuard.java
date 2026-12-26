/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.guard;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;

import org.aopalliance.intercept.MethodInterceptor;
import org.aopalliance.intercept.MethodInvocation;
import org.apache.commons.lang3.StringUtils;
import org.openmrs.Encounter;
import org.openmrs.EncounterRole;
import org.openmrs.Provider;
import org.openmrs.Visit;
import org.openmrs.api.APIException;
import org.openmrs.api.context.Context;
import org.openmrs.util.PrivilegeConstants;
import org.springframework.aop.support.StaticMethodMatcherPointcutAdvisor;
import org.springframework.util.ClassUtils;

/**
 * BUG-0047: rejects a FHIR Immunization create that fhir2 would half-write.
 * <p>
 * fhir2 4.3.0 {@code FhirImmunizationServiceImpl.create} is not transactional: it saves the Immunizations encounter and
 * the obs group, then renders the result with {@code ImmunizationObsGroupHelper.getAdministeringProvider}, which throws
 * 422 when the encounter has no provider in the role of GP {@value #GP_ROLE} ("Clinician"). The rows stay, and every
 * later read/search of that patient's immunizations answers 422. This advisor runs before {@code create} and answers
 * 422 with nothing written when:
 * <ul>
 * <li>there is no performer, or the performer has no actor reference;</li>
 * <li>the actor does not resolve to an existing, non-retired provider (fhir2 would silently drop it);</li>
 * <li>the visit already holds an Immunizations encounter (GP {@value #GP_TYPE}) with no Clinician: fhir2 reuses that
 * encounter without adding the performer, so the new obs would be poisoned too (repair:
 * docs/schema/tools/repair_immunization_groups.py).</li>
 * </ul>
 * BUG-0047 reopened: fhir2 picks the visit's newest Immunizations encounter by encounterDatetime even when it is
 * <em>voided</em>. The guard hides voided Immunizations encounters from the visit's in-memory encounter set while fhir2
 * runs (inverse mapping, nothing written) and restores them afterwards, so fhir2 reuses a live one or creates a new one
 * with the performer as Clinician. (A pre-created fresh encounter does not work: core stores whole seconds, and on a tie
 * fhir2 keeps the first encounter in load order, i.e. the voided one.)
 * More than one performer is left to fhir2 (it already rejects that before saving). No compile-time dependency on fhir2:
 * the pointcut matches by interface name and the resource is read reflectively, so the module still loads without fhir2.
 * Picked up by fhir2's {@code @EnableAspectJAutoProxy} auto-proxy creator (every Advisor bean in the context applies).
 */
public class ImmunizationPerformerGuard extends StaticMethodMatcherPointcutAdvisor implements MethodInterceptor {

	static final String SERVICE_INTERFACE = "org.openmrs.module.fhir2.api.FhirImmunizationService";

	static final String GP_ROLE = "fhir2.administeringEncounterRoleUuid";

	static final String GP_TYPE = "fhir2.immunizationsEncounterTypeUuid";

	static final String UNPROCESSABLE = "ca.uhn.fhir.rest.server.exceptions.UnprocessableEntityException";

	public ImmunizationPerformerGuard() {
		setAdvice(this);
		setOrder(0);
	}

	@Override
	public boolean matches(Method method, Class<?> targetClass) {
		if (!"create".equals(method.getName()) || method.getParameterCount() != 1 || targetClass == null) {
			return false;
		}
		for (Class<?> i : ClassUtils.getAllInterfacesForClassAsSet(targetClass)) {
			if (SERVICE_INTERFACE.equals(i.getName())) {
				return true;
			}
		}
		return false;
	}

	@Override
	public Object invoke(MethodInvocation invocation) throws Throwable {
		Object[] args = invocation.getArguments();
		if (args.length != 1 || args[0] == null) {
			return invocation.proceed();
		}
		Plan plan = evaluate(args[0]);
		if (plan.problem != null) {
			throw unprocessable(args[0].getClass().getClassLoader(), plan.problem);
		}
		if (plan.hidden.isEmpty()) {
			return invocation.proceed();
		}
		// fhir2 would reuse a voided Immunizations encounter: hide those from the visit's in-memory encounter set while
		// fhir2 runs (Visit.encounters is mappedBy="visit", no cascade/orphanRemoval, so nothing is written to the DB),
		// then put them back. fhir2 then reuses a live encounter (which has a Clinician) or creates a new one with the
		// performer as Clinician.
		plan.visit.getEncounters().removeAll(plan.hidden);
		try {
			return invocation.proceed();
		}
		finally {
			plan.visit.getEncounters().addAll(plan.hidden);
		}
	}

	/** What to do before fhir2 runs: reject (problem), hide voided Immunizations encounters, or nothing. */
	static final class Plan {

		String problem;

		List<Encounter> hidden = new ArrayList<>();

		Visit visit;

		static Plan reject(String problem) {
			Plan p = new Plan();
			p.problem = problem;
			return p;
		}
	}

	/** @return null when fhir2 can save and read the immunization back, else the 422 reason */
	String check(Object immunization) throws ReflectiveOperationException {
		return evaluate(immunization).problem;
	}

	/** Context-free checks first, then provider/visit lookups; never writes. */
	Plan evaluate(Object immunization) throws ReflectiveOperationException {
		List<?> performers = (List<?>) call(immunization, "getPerformer");
		if (performers == null || performers.isEmpty()) {
			return Plan.reject("BUG-0047: an Immunization needs exactly one performer (actor: Practitioner/<provider uuid>); nothing was saved.");
		}
		if (performers.size() > 1) {
			return new Plan(); // fhir2 rejects this itself before saving
		}
		Object performer = performers.get(0);
		if (performer == null || !Boolean.TRUE.equals(call(performer, "hasActor"))) {
			return Plan.reject("BUG-0047: the Immunization performer has no actor (Practitioner/<provider uuid>); nothing was saved.");
		}
		String providerUuid = idPart(call(performer, "getActor"));
		String visitUuid = Boolean.TRUE.equals(call(immunization, "hasEncounter")) ? idPart(call(immunization, "getEncounter"))
		        : null;
		Context.addProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
		Context.addProxyPrivilege(PrivilegeConstants.GET_VISITS);
		Context.addProxyPrivilege(PrivilegeConstants.GET_ENCOUNTERS);
		Context.addProxyPrivilege(PrivilegeConstants.GET_ENCOUNTER_ROLES);
		try {
			Provider provider = StringUtils.isBlank(providerUuid) ? null
			        : Context.getProviderService().getProviderByUuid(providerUuid);
			if (provider == null || Boolean.TRUE.equals(provider.getRetired())) {
				return Plan.reject("BUG-0047: the Immunization performer '" + providerUuid
				        + "' is not an active provider (use Practitioner/<provider uuid>); nothing was saved.");
			}
			Visit visit = StringUtils.isBlank(visitUuid) ? null : Context.getVisitService().getVisitByUuid(visitUuid);
			String typeUuid = Context.getAdministrationService().getGlobalProperty(GP_TYPE);
			String roleUuid = Context.getAdministrationService().getGlobalProperty(GP_ROLE);
			EncounterRole role = StringUtils.isBlank(roleUuid) ? null
			        : Context.getEncounterService().getEncounterRoleByUuid(roleUuid);
			if (visit == null || role == null || StringUtils.isBlank(typeUuid) || visit.getEncounters() == null) {
				return new Plan(); // fhir2 answers these cases itself before saving
			}
			// fhir2 4.3.0 reuses max(encounterDatetime) of this type from visit.getEncounters(), voided or not; ties go to
			// the first in iteration order (loaded "encounter_datetime desc, encounter_id desc"), so a voided one can win.
			Plan plan = new Plan();
			plan.visit = visit;
			for (Encounter e : visit.getEncounters()) {
				if (e.getEncounterType() == null || !typeUuid.equals(e.getEncounterType().getUuid())) {
					continue;
				}
				if (e.getVoided()) {
					plan.hidden.add(e);
				} else if (e.getProvidersByRole(role).isEmpty()) {
					return Plan.reject("BUG-0047: visit " + visitUuid + " already has Immunizations encounter " + e.getUuid()
					        + " without a '" + role.getName() + "' provider; fhir2 would reuse it and the immunization could "
					        + "not be read back. Ask your clinic admin to repair it; nothing was saved.");
				}
			}
			return plan;
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
			Context.removeProxyPrivilege(PrivilegeConstants.GET_VISITS);
			Context.removeProxyPrivilege(PrivilegeConstants.GET_ENCOUNTERS);
			Context.removeProxyPrivilege(PrivilegeConstants.GET_ENCOUNTER_ROLES);
		}
	}

	private static String idPart(Object reference) throws ReflectiveOperationException {
		if (reference == null) {
			return null;
		}
		Object id = call(reference, "getReferenceElement");
		return id == null ? null : (String) call(id, "getIdPart");
	}

	private static Object call(Object target, String method) throws ReflectiveOperationException {
		return target.getClass().getMethod(method).invoke(target);
	}

	static RuntimeException unprocessable(ClassLoader loader, String message) {
		try {
			Class<?> c = Class.forName(UNPROCESSABLE, true, loader);
			return (RuntimeException) c.getConstructor(String.class).newInstance(message);
		}
		catch (ReflectiveOperationException | ClassCastException | LinkageError e) {
			return new APIException(message);
		}
	}
}

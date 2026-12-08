/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.validator;

import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import org.apache.commons.lang3.StringUtils;
import org.hibernate.Session;
import org.openmrs.GlobalProperty;
import org.openmrs.PatientProgram;
import org.openmrs.annotation.Handler;
import org.openmrs.api.context.Context;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.util.PrivilegeConstants;
import org.springframework.validation.Errors;
import org.springframework.validation.ObjectError;
import org.springframework.validation.Validator;

/**
 * BUG-0017 / BUG-0018 (TASK-0031 H1, H3): at most one OPEN (dateCompleted null, not voided) enrollment per patient for
 * the programs listed in global property {@value #GP_PROGRAMS} ("Episode of care" and the care-plan programs by default).
 * Runs alongside core's PatientProgramValidator on every save (REST, desktop, FHIR), so a stale phone sheet or another
 * client cannot open a second one; REST answers 400. Only programs in the list are affected. A save is checked when it
 * would make a row open that is not open in the database yet: a new enrollment, or (BUG-0026) an existing one being
 * re-opened (dateCompleted cleared) or un-voided. Editing an already-open row or ending a row is never blocked (so
 * legacy duplicates can still be edited and ended).
 */
@Handler(supports = { PatientProgram.class }, order = 60)
public class SingleOpenEnrollmentValidator implements Validator {

	public static final String GP_PROGRAMS = "agenticmrsepisodes.singleOpenProgramUuids";

	public static final String DEFAULT_PROGRAMS = "b6a91e34-324c-4a29-b525-438fc91530c9,"
	        + "45c64aec-068c-472c-b023-0182ef898c0a,d15aba8b-07e5-41a1-a3ff-f920549481fb";

	static final String ERROR_CODE = "agenticmrsepisodes.error.openEnrollmentExists";

	@Override
	public boolean supports(Class<?> clazz) {
		return PatientProgram.class.isAssignableFrom(clazz);
	}

	@Override
	public void validate(Object target, Errors errors) {
		if (!(target instanceof PatientProgram)) {
			return;
		}
		PatientProgram pp = (PatientProgram) target;
		// Only a save that makes a row open is checked; edits of already-open rows and ends pass (see class doc).
		// Core may run the validator chain more than once on the same Errors; report the rule once.
		for (ObjectError e : errors.getGlobalErrors()) {
			if (ERROR_CODE.equals(e.getCode())) {
				return;
			}
		}
		if (Boolean.TRUE.equals(pp.getVoided()) || pp.getDateCompleted() != null
		        || pp.getPatient() == null || pp.getProgram() == null || pp.getPatient().getPatientId() == null) {
			return;
		}
		Context.addProxyPrivilege(PrivilegeConstants.GET_GLOBAL_PROPERTIES);
		Context.addProxyPrivilege(PrivilegeConstants.GET_PATIENT_PROGRAMS);
		try {
			Set<String> uuids = programUuids(Context.getAdministrationService().getGlobalPropertyObject(GP_PROGRAMS));
			if (!uuids.contains(pp.getProgram().getUuid())) {
				return;
			}
			if (pp.getPatientProgramId() != null && isOpenInDatabase(pp.getPatientProgramId())) {
				return; // already open before this save: plain edit, allowed
			}
			List<PatientProgram> existing = Context.getProgramWorkflowService().getPatientPrograms(pp.getPatient(),
			    pp.getProgram(), null, null, null, null, false);
			for (PatientProgram other : existing) {
				if (other != pp && !Boolean.TRUE.equals(other.getVoided()) && other.getDateCompleted() == null
				        && !other.getUuid().equals(pp.getUuid())) {
					errors.reject(ERROR_CODE, new Object[] { pp.getProgram().getName() },
					    "This patient already has an open " + pp.getProgram().getName()
					            + ". End or complete it before starting a new one.");
					return;
				}
			}
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.GET_GLOBAL_PROPERTIES);
			Context.removeProxyPrivilege(PrivilegeConstants.GET_PATIENT_PROGRAMS);
		}
	}

	/**
	 * BUG-0027: program uuids the rule applies to. GP row missing → {@link #DEFAULT_PROGRAMS} (rule on). GP row present
	 * → its value only, so a null, blank or comma-only value (core/REST stores an empty value as null) means no rule.
	 */
	static Set<String> programUuids(GlobalProperty gp) {
		String value = gp == null ? DEFAULT_PROGRAMS : gp.getPropertyValue();
		Set<String> uuids = new HashSet<String>();
		for (String u : Arrays.asList(StringUtils.defaultString(value).split(","))) {
			if (StringUtils.isNotBlank(u)) {
				uuids.add(u.trim());
			}
		}
		return uuids;
	}

	/**
	 * Committed state of the row, read on a separate session/connection: the current session's object already carries
	 * the edit (and may have been auto-flushed), so it cannot tell a re-open from an edit. A row not committed yet (created
	 * earlier in this transaction) counts as not open, so it is checked like a new one.
	 */
	private boolean isOpenInDatabase(final Integer patientProgramId) {
		List<DbSessionFactory> factories = Context.getRegisteredComponents(DbSessionFactory.class);
		if (factories.isEmpty()) {
			return false;
		}
		Session session = factories.get(0).getHibernateSessionFactory().openSession();
		try {
			return session.doReturningWork(connection -> {
				try (PreparedStatement ps = connection.prepareStatement(
				    "select date_completed, voided from patient_program where patient_program_id = ?")) {
					ps.setInt(1, patientProgramId);
					try (ResultSet rs = ps.executeQuery()) {
						return rs.next() && rs.getTimestamp(1) == null && !rs.getBoolean(2);
					}
				}
			});
		}
		finally {
			session.close();
		}
	}
}

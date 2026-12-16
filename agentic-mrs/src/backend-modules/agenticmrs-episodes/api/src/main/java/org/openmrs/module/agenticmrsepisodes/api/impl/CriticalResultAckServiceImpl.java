/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.openmrs.Location;
import org.openmrs.Obs;
import org.openmrs.Patient;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.impl.BaseOpenmrsService;
import org.openmrs.module.agenticmrsepisodes.CriticalResult;
import org.openmrs.module.agenticmrsepisodes.CriticalResultAck;
import org.openmrs.module.agenticmrsepisodes.api.CriticalResultAckService;
import org.openmrs.module.agenticmrsepisodes.api.db.CriticalResultAckDao;

public class CriticalResultAckServiceImpl extends BaseOpenmrsService implements CriticalResultAckService {

	/** Core interpretations that mean "critical" (FHIR HH / LL / AA). Same set the phone treats as critical. */
	public static final List<Obs.Interpretation> CRITICAL = Collections.unmodifiableList(Arrays.asList(
	    Obs.Interpretation.CRITICALLY_HIGH, Obs.Interpretation.CRITICALLY_LOW, Obs.Interpretation.CRITICALLY_ABNORMAL));

	public static final String STATUS_UNACKNOWLEDGED = "unacknowledged";

	public static final String STATUS_ACKNOWLEDGED = "acknowledged";

	public static final String STATUS_ALL = "all";

	/** Category filter (TASK-0043): every critical obs. */
	public static final String CATEGORY_ALL = "all";

	/** Category filter (TASK-0043): laboratory results only (no vital signs / BMI). */
	public static final String CATEGORY_LABORATORY = "laboratory";

	private CriticalResultAckDao dao;

	public void setDao(CriticalResultAckDao dao) {
		this.dao = dao;
	}

	// protected seams so unit tests run without a Context
	protected User currentUser() {
		return Context.getAuthenticatedUser();
	}

	protected Date now() {
		return new Date();
	}

	protected String windowHoursProperty() {
		try {
			Context.addProxyPrivilege("Get Global Properties");
			return Context.getAdministrationService().getGlobalProperty(GP_WINDOW_HOURS);
		}
		finally {
			Context.removeProxyPrivilege("Get Global Properties");
		}
	}

	protected void revert(CriticalResultAck ack) {
		if (ack.getId() != null) {
			Context.refreshEntity(ack);
		}
	}

	public static boolean isCritical(Obs obs) {
		return obs != null && obs.getInterpretation() != null && CRITICAL.contains(obs.getInterpretation());
	}

	/** null/blank = REVIEWED; otherwise must be one of CriticalResultAck.ACTIONS (case-insensitive). */
	static String normaliseAction(String action) {
		if (action == null || action.trim().isEmpty()) {
			return CriticalResultAck.DEFAULT_ACTION;
		}
		String a = action.trim().toUpperCase();
		for (String allowed : CriticalResultAck.ACTIONS) {
			if (allowed.equals(a)) {
				return a;
			}
		}
		throw new ValidationException("action must be one of " + Arrays.toString(CriticalResultAck.ACTIONS));
	}

	static String normaliseNote(String note) {
		if (note == null || note.trim().isEmpty()) {
			return null;
		}
		String n = note.trim();
		if (n.length() > CriticalResultAck.NOTE_MAX) {
			throw new ValidationException("note is longer than " + CriticalResultAck.NOTE_MAX + " characters");
		}
		return n;
	}

	/** windowHours: explicit value wins; else the global property; unparsable or negative = 72. 0 = no limit. */
	static int resolveWindowHours(Integer requested, String property) {
		if (requested != null) {
			if (requested < 0) {
				throw new ValidationException("windowHours must be 0 (no limit) or more");
			}
			return requested;
		}
		if (property != null) {
			try {
				int h = Integer.parseInt(property.trim());
				if (h >= 0) {
					return h;
				}
			}
			catch (NumberFormatException e) {
				// fall through to the default
			}
		}
		return DEFAULT_WINDOW_HOURS;
	}

	static String normaliseStatus(String status) {
		if (status == null || status.trim().isEmpty()) {
			return STATUS_UNACKNOWLEDGED;
		}
		String s = status.trim().toLowerCase();
		if (STATUS_UNACKNOWLEDGED.equals(s) || STATUS_ACKNOWLEDGED.equals(s) || STATUS_ALL.equals(s)) {
			return s;
		}
		throw new ValidationException("status must be unacknowledged, acknowledged or all");
	}

	@Override
	public CriticalResultAck getAckByUuid(String uuid) {
		return dao.getByUuid(uuid);
	}

	@Override
	public List<CriticalResultAck> getAcksByObs(Obs obs, boolean includeVoided) {
		return dao.getByObs(obs, includeVoided);
	}

	@Override
	public List<CriticalResultAck> getAcksByPatient(Patient patient, boolean includeVoided) {
		return dao.getByPerson(patient, includeVoided);
	}

	@Override
	public CriticalResultAck acknowledge(Obs obs, String action, String note) {
		if (obs == null) {
			throw new ValidationException("obs is required");
		}
		if (Boolean.TRUE.equals(obs.getVoided())) {
			throw new ValidationException("cannot acknowledge a voided result");
		}
		if (!isCritical(obs)) {
			throw new ValidationException("this result is not flagged critical");
		}
		String a = normaliseAction(action);
		String n = normaliseNote(note);
		User user = currentUser();
		if (user == null) {
			throw new APIAuthenticationException("not logged in");
		}
		CriticalResultAck existing = dao.getByObsAndUser(obs, user);
		if (existing != null) {
			if (!Boolean.TRUE.equals(existing.getVoided())) {
				return existing; // idempotent: first acknowledgement (time, action, note) is kept
			}
			existing.setVoided(false);
			existing.setVoidedBy(null);
			existing.setDateVoided(null);
			existing.setVoidReason(null);
			existing.setDateAcknowledged(now());
			existing.setAction(a);
			existing.setNote(n);
			existing.setChangedBy(user);
			existing.setDateChanged(now());
			return dao.save(existing);
		}
		CriticalResultAck ack = new CriticalResultAck();
		ack.setObs(obs);
		ack.setAcknowledgedBy(user);
		ack.setDateAcknowledged(now());
		ack.setAction(a);
		ack.setNote(n);
		return dao.save(ack);
	}

	private void requireAcknowledger(CriticalResultAck ack, String what) {
		User user = currentUser();
		if (user == null || ack.getAcknowledgedBy() == null || !ack.getAcknowledgedBy().getUserId().equals(user.getUserId())) {
			revert(ack);
			throw new APIAuthenticationException("only the user who acknowledged can " + what + " it");
		}
	}

	@Override
	public CriticalResultAck updateAck(CriticalResultAck ack) {
		if (ack.getId() == null) {
			return acknowledge(ack.getObs(), ack.getAction(), ack.getNote());
		}
		requireAcknowledger(ack, "edit");
		if (Boolean.TRUE.equals(ack.getVoided())) {
			revert(ack);
			throw new ValidationException("this acknowledgement was undone; acknowledge again instead");
		}
		try {
			ack.setAction(normaliseAction(ack.getAction()));
			ack.setNote(normaliseNote(ack.getNote()));
		}
		catch (ValidationException e) {
			revert(ack);
			throw e;
		}
		ack.setChangedBy(currentUser());
		ack.setDateChanged(now());
		return dao.save(ack);
	}

	@Override
	public CriticalResultAck voidAck(CriticalResultAck ack, String reason) {
		if (Boolean.TRUE.equals(ack.getVoided())) {
			return ack;
		}
		requireAcknowledger(ack, "undo");
		ack.setVoided(true);
		ack.setVoidedBy(currentUser());
		ack.setDateVoided(now());
		ack.setVoidReason(reason == null || reason.trim().isEmpty() ? "undone" : reason.trim());
		return dao.save(ack);
	}

	@Override
	public List<CriticalResult> getCriticalResults(Patient patient, Integer windowHours, String status) {
		return getCriticalResults(patient, windowHours, status, null);
	}

	@Override
	public List<CriticalResult> getCriticalResults(Patient patient, Integer windowHours, String status, String category) {
		String s = normaliseStatus(status);
		boolean lab = labOnly(category);
		int hours = resolveWindowHours(windowHours, windowHours == null ? windowHoursProperty() : null);
		Date since = hours == 0 ? null : new Date(now().getTime() - hours * 3600000L);
		List<Obs> obs = dao.getCriticalObs(patient, CRITICAL, since, lab);
		return build(obs, s);
	}

	@Override
	public List<CriticalResult> getCriticalResultsAcrossPatients(Location location, Integer windowHours, String status,
	        int startIndex, int limit) {
		return getCriticalResultsAcrossPatients(location, windowHours, status, null, startIndex, limit);
	}

	@Override
	public List<CriticalResult> getCriticalResultsAcrossPatients(Location location, Integer windowHours, String status,
	        String category, int startIndex, int limit) {
		String s = normaliseStatus(status);
		boolean lab = labOnly(category);
		List<Obs> obs = dao.getCriticalObsAcross(CRITICAL, since(windowHours), locationsUnder(location), s, lab,
		    Math.max(0, startIndex), limit);
		return build(obs, s);
	}

	@Override
	public long countCriticalResultsAcrossPatients(Location location, Integer windowHours, String status) {
		return countCriticalResultsAcrossPatients(location, windowHours, status, null);
	}

	@Override
	public long countCriticalResultsAcrossPatients(Location location, Integer windowHours, String status,
	        String category) {
		String s = normaliseStatus(status);
		boolean lab = labOnly(category);
		return dao.countCriticalObsAcross(CRITICAL, since(windowHours), locationsUnder(location), s, lab);
	}

	/** null / blank / "all" = false; "laboratory" = true (case-insensitive); anything else = validation error. */
	public static boolean labOnly(String category) {
		if (category == null || category.trim().isEmpty()) {
			return false;
		}
		String c = category.trim().toLowerCase();
		if (CATEGORY_LABORATORY.equals(c)) {
			return true;
		}
		if (CATEGORY_ALL.equals(c)) {
			return false;
		}
		throw new ValidationException("category must be laboratory or all");
	}

	/** Start of the window (null = no age limit), from the request or the global property. */
	Date since(Integer windowHours) {
		int hours = resolveWindowHours(windowHours, windowHours == null ? windowHoursProperty() : null);
		return hours == 0 ? null : new Date(now().getTime() - hours * 3600000L);
	}

	/** The location and all its descendants (retired included: old obs keep their location); null = no filter. */
	static List<Location> locationsUnder(Location location) {
		if (location == null) {
			return null;
		}
		List<Location> out = new ArrayList<Location>();
		out.add(location);
		Set<Location> desc = location.getDescendantLocations(true);
		if (desc != null) {
			for (Location l : desc) {
				if (!out.contains(l)) {
					out.add(l);
				}
			}
		}
		return out;
	}

	@Override
	public CriticalResult getCriticalResult(Obs obs) {
		if (obs == null || Boolean.TRUE.equals(obs.getVoided()) || !isCritical(obs)) {
			return null;
		}
		List<CriticalResult> one = build(Collections.singletonList(obs), STATUS_ALL);
		return one.isEmpty() ? null : one.get(0);
	}

	/** Attach active acks, filter by status, then add the newest later result of the same concept (one query per concept). */
	List<CriticalResult> build(List<Obs> obs, String status) {
		Map<Obs, List<CriticalResultAck>> acks = new LinkedHashMap<Obs, List<CriticalResultAck>>();
		for (Obs o : obs) {
			acks.put(o, new ArrayList<CriticalResultAck>());
		}
		for (CriticalResultAck a : dao.getActiveByObs(obs)) {
			List<CriticalResultAck> l = acks.get(a.getObs());
			if (l != null) {
				l.add(a);
			}
		}
		List<CriticalResult> out = new ArrayList<CriticalResult>();
		Map<String, Obs> newest = new HashMap<String, Obs>(); // key: person + concept (rows may span patients)
		for (Map.Entry<Obs, List<CriticalResultAck>> e : acks.entrySet()) {
			CriticalResult r = new CriticalResult(e.getKey(), e.getValue());
			boolean ack = r.getAcknowledged();
			if ((STATUS_UNACKNOWLEDGED.equals(status) && ack) || (STATUS_ACKNOWLEDGED.equals(status) && !ack)) {
				continue;
			}
			Obs o = e.getKey();
			if (o.getConcept() != null && o.getPerson() != null) {
				String key = newestKey(o);
				if (!newest.containsKey(key)) {
					newest.put(key, dao.getNewestObs(o.getPerson(), o.getConcept()));
				}
				r.setLaterObs(laterThan(o, newest.get(key)));
			}
			out.add(r);
		}
		return out;
	}

	static String newestKey(Obs o) {
		Object p = o.getPerson().getId() != null ? o.getPerson().getId() : System.identityHashCode(o.getPerson());
		Object c = o.getConcept().getId() != null ? o.getConcept().getId() : System.identityHashCode(o.getConcept());
		return p + ":" + c;
	}

	/** The newest obs of the concept, if it is a different obs taken after the critical one; else null. */
	static Obs laterThan(Obs critical, Obs newestOfConcept) {
		if (newestOfConcept == null || newestOfConcept == critical
		        || (critical.getUuid() != null && critical.getUuid().equals(newestOfConcept.getUuid()))) {
			return null;
		}
		Date c = critical.getObsDatetime();
		Date n = newestOfConcept.getObsDatetime();
		return c != null && n != null && n.after(c) ? newestOfConcept : null;
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.Date;
import java.util.HashSet;
import java.util.List;

import org.junit.Before;
import org.junit.Test;
import org.openmrs.Concept;
import org.openmrs.Location;
import org.openmrs.Obs;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.CriticalResult;
import org.openmrs.module.agenticmrsepisodes.CriticalResultAck;
import org.openmrs.module.agenticmrsepisodes.api.db.CriticalResultAckDao;

/** TASK-0040: critical results across patients (Today tile): filters passed to the DB, later result per patient. */
public class CriticalResultAcrossPatientsTest {

	private static final long H = 3600000L;

	private final Date now = new Date(1_800_000_000_000L);

	private final List<Obs> page = new ArrayList<Obs>();

	private final List<Obs> newest = new ArrayList<Obs>();

	private final List<String> calls = new ArrayList<String>();

	private String gp;

	private CriticalResultAckServiceImpl service;

	private final Concept potassium = new Concept(100);

	private Obs obs(int id, Person p, Obs.Interpretation interp, long hoursAgo) {
		Obs o = new Obs(id);
		o.setPerson(p);
		o.setConcept(potassium);
		o.setInterpretation(interp);
		o.setObsDatetime(new Date(now.getTime() - hoursAgo * H));
		o.setVoided(false);
		return o;
	}

	@Before
	public void setUp() {
		service = new CriticalResultAckServiceImpl() {

			@Override
			protected Date now() {
				return now;
			}

			@Override
			protected String windowHoursProperty() {
				return gp;
			}
		};
		service.setDao(new CriticalResultAckDao() {

			@Override
			public List<Obs> getCriticalObsAcross(Collection<Obs.Interpretation> interps, Date since,
			        Collection<Location> locs, String status, boolean labOnly, int startIndex, int limit) {
				calls.add("list:" + (since == null ? "none" : (now.getTime() - since.getTime()) / H + "h") + ":"
				        + (locs == null ? "any" : locs.size()) + ":" + status + (labOnly ? ":lab" : "") + ":" + startIndex
				        + ":" + limit);
				return new ArrayList<Obs>(page);
			}

			@Override
			public long countCriticalObsAcross(Collection<Obs.Interpretation> interps, Date since,
			        Collection<Location> locs, String status, boolean labOnly) {
				calls.add("count:" + status + (labOnly ? ":lab" : ""));
				return 42L;
			}

			@Override
			public List<CriticalResultAck> getActiveByObs(Collection<Obs> obs) {
				return Collections.emptyList();
			}

			@Override
			public Obs getNewestObs(Person p, Concept c) {
				calls.add("newest:" + p.getId());
				Obs best = null;
				for (Obs o : newest) {
					if (o.getPerson() == p && (best == null || o.getObsDatetime().after(best.getObsDatetime()))) {
						best = o;
					}
				}
				return best;
			}
		});
	}

	@Test
	public void defaults_windowFromProperty_statusUnacknowledged_noLocation() {
		service.getCriticalResultsAcrossPatients(null, null, null, 0, 51);
		gp = "24";
		service.getCriticalResultsAcrossPatients(null, null, "all", 50, 11);
		service.getCriticalResultsAcrossPatients(null, 0, "acknowledged", -3, 5);
		assertEquals(42L, service.countCriticalResultsAcrossPatients(null, 72, null));
		assertEquals("[list:72h:any:unacknowledged:0:51, list:24h:any:all:50:11, list:none:any:acknowledged:0:5, "
		        + "count:unacknowledged]", calls.toString());
	}

	@Test
	public void category_laboratory_isPassedToDb_allOrBlankIsNoFilter() {
		service.getCriticalResultsAcrossPatients(null, 72, null, "laboratory", 0, 11);
		service.getCriticalResultsAcrossPatients(null, 72, null, " Laboratory ", 0, 11);
		service.getCriticalResultsAcrossPatients(null, 72, null, "all", 0, 11);
		service.getCriticalResultsAcrossPatients(null, 72, null, "", 0, 11);
		assertEquals(42L, service.countCriticalResultsAcrossPatients(null, 72, "all", "laboratory"));
		assertEquals("[list:72h:any:unacknowledged:lab:0:11, list:72h:any:unacknowledged:lab:0:11, "
		        + "list:72h:any:unacknowledged:0:11, list:72h:any:unacknowledged:0:11, count:all:lab]", calls.toString());
	}

	@Test
	public void category_unknown_isValidationError() {
		for (String bad : new String[] { "vital-signs", "lab", "labs" }) {
			try {
				service.getCriticalResultsAcrossPatients(null, 72, null, bad, 0, 10);
				fail("expected error for " + bad);
			}
			catch (ValidationException expected) {
				// ok
			}
		}
		try {
			service.countCriticalResultsAcrossPatients(null, 72, null, "x");
			fail();
		}
		catch (ValidationException expected) {
			// ok
		}
	}

	@Test
	public void badStatusOrWindow_isValidationError() {
		for (Object[] bad : new Object[][] { { null, "open" }, { -1, null } }) {
			try {
				service.getCriticalResultsAcrossPatients(null, (Integer) bad[0], (String) bad[1], 0, 10);
				fail();
			}
			catch (ValidationException expected) {
				// ok
			}
		}
	}

	@Test
	public void laterObs_isPerPatient_notAcrossPatients() {
		Patient a = new Patient(1);
		Patient b = new Patient(2);
		Obs ka = obs(10, a, Obs.Interpretation.CRITICALLY_HIGH, 5);
		Obs kb = obs(11, b, Obs.Interpretation.CRITICALLY_HIGH, 4);
		Obs repeatA = obs(12, a, Obs.Interpretation.NORMAL, 1);
		page.add(kb);
		page.add(ka);
		newest.add(ka);
		newest.add(kb);
		newest.add(repeatA);
		List<CriticalResult> rows = service.getCriticalResultsAcrossPatients(null, null, null, 0, 10);
		assertEquals(2, rows.size());
		assertSame(b, rows.get(0).getPatient());
		assertNull(rows.get(0).getLaterObs()); // A's repeat must not close/annotate B's critical
		assertSame(repeatA, rows.get(1).getLaterObs());
		assertTrue(calls.contains("newest:1") && calls.contains("newest:2"));
	}

	@Test
	public void locationsUnder_includesDescendants() {
		Location hospital = new Location(4);
		Location opd = new Location(5);
		Location ward = new Location(6);
		Location bed = new Location(9);
		hospital.setChildLocations(new HashSet<Location>(java.util.Arrays.asList(opd, ward)));
		ward.setChildLocations(new HashSet<Location>(Collections.singletonList(bed)));
		opd.setChildLocations(new HashSet<Location>());
		bed.setChildLocations(new HashSet<Location>());
		List<Location> all = CriticalResultAckServiceImpl.locationsUnder(hospital);
		assertEquals(hospital, all.get(0));
		assertEquals(new HashSet<Location>(java.util.Arrays.asList(hospital, opd, ward, bed)), new HashSet<Location>(all));
		assertEquals(1, CriticalResultAckServiceImpl.locationsUnder(opd).size());
		assertNull(CriticalResultAckServiceImpl.locationsUnder(null));
	}
}

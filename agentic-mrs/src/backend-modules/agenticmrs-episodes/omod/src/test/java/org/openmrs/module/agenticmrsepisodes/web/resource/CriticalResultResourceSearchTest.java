/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.resource;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;


import org.junit.Test;
import org.openmrs.Location;
import org.openmrs.Obs;
import org.openmrs.Patient;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.CriticalResult;
import org.openmrs.module.agenticmrsepisodes.CriticalResultAck;
import org.openmrs.module.agenticmrsepisodes.api.CriticalResultAckService;
import org.openmrs.module.agenticmrsepisodes.api.impl.CriticalResultAckServiceImpl;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;

/** TASK-0039 item 5: REST parameter handling for criticalresult and criticalresultack searches. */
public class CriticalResultResourceSearchTest {

	private final List<String> calls = new ArrayList<String>();

	private final CriticalResultAckService stub = new CriticalResultAckServiceImpl() {

		@Override
		public List<CriticalResult> getCriticalResults(Patient patient, Integer windowHours, String status,
		        String category) {
			calls.add("results:" + windowHours + ":" + status + (category == null ? "" : ":" + category));
			labOnly(category); // same validation as the real service
			if ("bad".equals(status)) {
				throw new ValidationException("status must be unacknowledged, acknowledged or all");
			}
			return Collections.emptyList();
		}

		@Override
		public List<CriticalResult> getCriticalResultsAcrossPatients(Location location, Integer windowHours,
		        String status, String category, int startIndex, int limit) {
			calls.add("across:" + (location == null ? "any" : location.getUuid()) + ":" + windowHours + ":" + status + ":"
			        + (category == null ? "" : category + ":") + startIndex + ":" + limit);
			labOnly(category);
			List<CriticalResult> out = new ArrayList<CriticalResult>();
			for (int i = 0; i < Math.min(limit, rowsInDb); i++) {
				out.add(new CriticalResult(new Obs(i + 1), null));
			}
			return out;
		}

		@Override
		public long countCriticalResultsAcrossPatients(Location location, Integer windowHours, String status,
		        String category) {
			calls.add("count" + (category == null ? "" : ":" + category));
			return rowsInDb;
		}

		@Override
		public List<CriticalResultAck> getAcksByObs(Obs obs, boolean includeVoided) {
			calls.add("obs:" + includeVoided);
			return Collections.emptyList();
		}

		@Override
		public List<CriticalResultAck> getAcksByPatient(Patient patient, boolean includeVoided) {
			calls.add("patient:" + includeVoided);
			return Collections.emptyList();
		}
	};

	private final CriticalResultResource results = new CriticalResultResource() {

		@Override
		protected CriticalResultAckService service() {
			return stub;
		}

		@Override
		protected Patient findPatient(String uuid) {
			return "missing".equals(uuid) ? null : new Patient(1);
		}

		@Override
		protected Location findLocation(String uuid) {
			if ("missing".equals(uuid)) {
				return null;
			}
			Location l = new Location(5);
			l.setUuid(uuid);
			return l;
		}
	};

	private int rowsInDb = 3;


	private final CriticalResultAckResource acks = new CriticalResultAckResource() {

		@Override
		protected CriticalResultAckService service() {
			return stub;
		}

		@Override
		protected Patient findPatient(String uuid) {
			return new Patient(1);
		}

		@Override
		protected Obs findObs(String uuid) {
			return new Obs(1);
		}
	};

	@Test
	public void results_passWindowAndStatus() {
		results.search("p", null, null);
		results.search("p", "all", "0");
		results.search("p", "acknowledged", " 24 ");
		assertEquals("[results:null:null, results:0:all, results:24:acknowledged]", calls.toString());
	}

	@Test
	public void results_badInputIs400() {
		for (String[] bad : new String[][] { { null, null, null }, { "p", null, "-1" }, { "p", null, "3.5" },
		        { "p", "bad", null } }) {
			try {
				results.search(bad[0], bad[1], bad[2]);
				fail("expected 400 for " + java.util.Arrays.toString(bad));
			}
			catch (IllegalRequestException expected) {
				// ok
			}
		}
	}

	@Test
	public void results_unknownPatientIsEmpty() {
		assertTrue(results.search("missing", null, null).isEmpty());
		assertNull(CriticalResultResource.parseHours(""));
	}

	@Test
	public void acks_searchByObsOrPatient() {
		acks.search("o", null, false);
		acks.search(null, "p", true);
		assertEquals("[obs:false, patient:true]", calls.toString());
		try {
			acks.search(null, null, false);
			fail();
		}
		catch (IllegalRequestException expected) {
			// ok
		}
	}

	@Test
	public void statusParam_unacknowledgedAlias() {
		assertNull(CriticalResultResource.statusParam(null, null));
		assertEquals("unacknowledged", CriticalResultResource.statusParam(null, "TRUE"));
		assertEquals("all", CriticalResultResource.statusParam("", "false"));
		assertEquals("acknowledged", CriticalResultResource.statusParam("acknowledged", "true")); // status wins
		try {
			CriticalResultResource.statusParam(null, "yes");
			fail();
		}
		catch (IllegalRequestException expected) {
			// ok
		}
	}

	@Test
	public void across_pagesInDb_withMoreFlagAndOptionalTotal() {
		CriticalResultResource.Page r = results.searchAcross(0, 2, true, "loc-1", "unacknowledged", "72");
		assertEquals(2, r.rows.size());
		assertTrue(r.more);
		assertEquals(Long.valueOf(3), r.total);
		CriticalResultResource.Page r2 = results.searchAcross(2, null, false, null, null, null);
		assertEquals(3, r2.rows.size()); // limit + 1 asked; only 3 exist
		assertFalse(r2.more);
		assertNull(r2.total);
		assertEquals("[across:loc-1:72:unacknowledged:0:3, count, across:any:null:null:2:51]", calls.toString());
	}

	@Test
	public void across_badInputIs400() {
		for (String[] bad : new String[][] { { "missing", null }, { null, "-2" } }) {
			try {
				results.searchAcross(null, null, false, bad[0], null, bad[1]);
				fail("expected 400 for " + java.util.Arrays.toString(bad));
			}
			catch (IllegalRequestException expected) {
				// ok
			}
		}
	}

	@Test
	public void category_laboratory_passedThrough_badCategoryIs400() {
		CriticalResultResource.Page r = results.searchAcross(0, 50, true, null, null, null, "laboratory");
		assertEquals(3, r.rows.size());
		results.search("p", null, null, "laboratory");
		assertEquals("[across:any:null:null:laboratory:0:51, count:laboratory, results:null:null:laboratory]",
		    calls.toString());
		try {
			results.searchAcross(0, 50, false, null, null, null, "vitals");
			fail("expected 400");
		}
		catch (IllegalRequestException expected) {
			// ok
		}
		try {
			results.search("p", null, null, "vitals");
			fail("expected 400");
		}
		catch (IllegalRequestException expected) {
			// ok
		}
	}

	@Test
	public void reps_carryPatientAndAcknowledgerPersonName() {
		assertEquals("(uuid,display,person:(uuid,display))", CriticalResultAckResource.USER_REP);
		assertTrue(CriticalResultResource.ACK_REP.contains("acknowledgedBy:(uuid,display,person:(uuid,display))"));
		assertTrue(results.getRepresentationDescription(null).getProperties().containsKey("patient"));
		assertTrue(acks.getRepresentationDescription(null).getProperties().containsKey("acknowledgedBy"));
	}
}

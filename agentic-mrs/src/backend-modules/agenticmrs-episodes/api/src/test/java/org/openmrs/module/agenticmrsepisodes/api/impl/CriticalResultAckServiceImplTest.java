/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Date;
import java.util.List;

import org.junit.Before;
import org.junit.Test;
import org.openmrs.Concept;
import org.openmrs.Obs;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.CriticalResult;
import org.openmrs.module.agenticmrsepisodes.CriticalResultAck;
import org.openmrs.module.agenticmrsepisodes.api.db.CriticalResultAckDao;

/** TASK-0039 item 5: idempotent acknowledge per obs + user, undo, window, status filter, later result as context. */
public class CriticalResultAckServiceImplTest {

	private static final long H = 3600000L;

	private final Date now = new Date(1_800_000_000_000L);

	private final List<CriticalResultAck> rows = new ArrayList<CriticalResultAck>();

	private final List<Obs> obsInDb = new ArrayList<Obs>();

	private User user = user(1);

	private String gp = null;

	private Date lastSince;

	private int saves;

	private final Patient patient = new Patient(7);

	private final Concept potassium = new Concept(100);

	private CriticalResultAckServiceImpl service;

	private static User user(int id) {
		User u = new User(id);
		return u;
	}

	private Obs obs(int id, Obs.Interpretation interp, long hoursAgo) {
		Obs o = new Obs(id);
		o.setPerson(patient);
		o.setConcept(potassium);
		o.setInterpretation(interp);
		o.setObsDatetime(new Date(now.getTime() - hoursAgo * H));
		o.setVoided(false);
		obsInDb.add(o);
		return o;
	}

	@Before
	public void setUp() {
		service = new CriticalResultAckServiceImpl() {

			@Override
			protected User currentUser() {
				return user;
			}

			@Override
			protected Date now() {
				return now;
			}

			@Override
			protected String windowHoursProperty() {
				return gp;
			}

			@Override
			protected void revert(CriticalResultAck ack) {
			}
		};
		service.setDao(new CriticalResultAckDao() {

			@Override
			public CriticalResultAck getByObsAndUser(Obs o, User u) {
				for (CriticalResultAck a : rows) {
					if (a.getObs() == o && a.getAcknowledgedBy().getUserId().equals(u.getUserId())) {
						return a;
					}
				}
				return null;
			}

			@Override
			public CriticalResultAck save(CriticalResultAck ack) {
				saves++;
				if (ack.getId() == null) {
					ack.setId(rows.size() + 1);
					rows.add(ack);
				}
				return ack;
			}

			@Override
			public List<CriticalResultAck> getActiveByObs(Collection<Obs> obs) {
				List<CriticalResultAck> out = new ArrayList<CriticalResultAck>();
				for (CriticalResultAck a : rows) {
					if (!Boolean.TRUE.equals(a.getVoided()) && obs.contains(a.getObs())) {
						out.add(a);
					}
				}
				return out;
			}

			@Override
			public List<Obs> getCriticalObs(Person p, Collection<Obs.Interpretation> interps, Date since,
			        boolean labOnly) {
				lastSince = since;
				List<Obs> out = new ArrayList<Obs>();
				for (int i = obsInDb.size() - 1; i >= 0; i--) { // newest first (added oldest first)
					Obs o = obsInDb.get(i);
					if (interps.contains(o.getInterpretation()) && (since == null || !o.getObsDatetime().before(since))) {
						out.add(o);
					}
				}
				return out;
			}

			@Override
			public Obs getNewestObs(Person p, Concept c) {
				Obs newest = null;
				for (Obs o : obsInDb) {
					if (newest == null || o.getObsDatetime().after(newest.getObsDatetime())) {
						newest = o;
					}
				}
				return newest;
			}
		});
	}

	@Test
	public void acknowledge_isIdempotentPerObsAndUser() {
		Obs k = obs(1, Obs.Interpretation.CRITICALLY_HIGH, 2);
		CriticalResultAck first = service.acknowledge(k, null, "Rang ward");
		CriticalResultAck again = service.acknowledge(k, "PATIENT_INFORMED", "other");
		assertSame(first, again);
		assertEquals(1, rows.size());
		assertEquals("REVIEWED", again.getAction());
		assertEquals("Rang ward", again.getNote());
		assertEquals(now, again.getDateAcknowledged());
		assertEquals(1, saves);
	}

	@Test
	public void acknowledge_secondUserGetsOwnRow() {
		Obs k = obs(1, Obs.Interpretation.CRITICALLY_LOW, 2);
		service.acknowledge(k, null, null);
		user = user(2);
		service.acknowledge(k, "action_taken", null);
		assertEquals(2, rows.size());
		assertEquals("ACTION_TAKEN", rows.get(1).getAction());
	}

	@Test
	public void acknowledge_afterUndo_reactivatesSameRow() {
		Obs k = obs(1, Obs.Interpretation.CRITICALLY_HIGH, 2);
		CriticalResultAck a = service.acknowledge(k, null, null);
		service.voidAck(a, null);
		assertTrue(a.getVoided());
		assertEquals("undone", a.getVoidReason());
		CriticalResultAck b = service.acknowledge(k, "NO_ACTION_NEEDED", "haemolysed, repeat normal");
		assertSame(a, b);
		assertFalse(b.getVoided());
		assertNull(b.getVoidReason());
		assertEquals("NO_ACTION_NEEDED", b.getAction());
		assertEquals(1, rows.size());
	}

	@Test
	public void acknowledge_rejectsNonCriticalVoidedBadActionLongNote() {
		expectInvalid(obs(1, Obs.Interpretation.HIGH, 1), null, null);
		Obs v = obs(2, Obs.Interpretation.CRITICALLY_HIGH, 1);
		v.setVoided(true);
		expectInvalid(v, null, null);
		Obs k = obs(3, Obs.Interpretation.CRITICALLY_HIGH, 1);
		expectInvalid(k, "SIGNED", null);
		StringBuilder longNote = new StringBuilder();
		for (int i = 0; i < 1025; i++) {
			longNote.append('x');
		}
		expectInvalid(k, null, longNote.toString());
		expectInvalid(null, null, null);
		assertEquals(0, rows.size());
	}

	private void expectInvalid(Obs o, String action, String note) {
		try {
			service.acknowledge(o, action, note);
			fail("expected ValidationException");
		}
		catch (ValidationException expected) {
			// ok
		}
	}

	@Test
	public void editAndUndo_onlyByAcknowledger() {
		Obs k = obs(1, Obs.Interpretation.CRITICALLY_HIGH, 1);
		CriticalResultAck a = service.acknowledge(k, null, null);
		user = user(2);
		a.setNote("not mine");
		try {
			service.updateAck(a);
			fail("expected APIAuthenticationException");
		}
		catch (APIAuthenticationException expected) {
			// ok
		}
		try {
			service.voidAck(a, "x");
			fail("expected APIAuthenticationException");
		}
		catch (APIAuthenticationException expected) {
			// ok
		}
		user = user(1);
		a.setAction("patient_informed");
		a.setNote("  Told by phone  ");
		service.updateAck(a);
		assertEquals("PATIENT_INFORMED", a.getAction());
		assertEquals("Told by phone", a.getNote());
		assertNotNull(a.getDateChanged());
	}

	@Test
	public void list_defaultsToUnacknowledged_in72hWindow_laterNormalDoesNotClose() {
		Obs old = obs(1, Obs.Interpretation.CRITICALLY_HIGH, 80); // outside 72 h
		Obs k1 = obs(2, Obs.Interpretation.CRITICALLY_HIGH, 3);
		Obs k2 = obs(3, Obs.Interpretation.CRITICALLY_HIGH, 2);
		Obs normal = obs(4, Obs.Interpretation.NORMAL, 1); // later normal repeat
		service.acknowledge(k1, null, null);

		List<CriticalResult> open = service.getCriticalResults(patient, null, null);
		assertEquals(new Date(now.getTime() - 72 * H), lastSince);
		assertEquals(1, open.size());
		assertSame(k2, open.get(0).getObs());
		assertFalse(open.get(0).getAcknowledged());
		assertSame(normal, open.get(0).getLaterObs());

		List<CriticalResult> acked = service.getCriticalResults(patient, null, "acknowledged");
		assertEquals(1, acked.size());
		assertSame(k1, acked.get(0).getObs());
		assertEquals(1, acked.get(0).getAcknowledgements().size());

		List<CriticalResult> all = service.getCriticalResults(patient, 0, "all");
		assertNull(lastSince);
		assertEquals(3, all.size());
		assertSame(old, all.get(2).getObs());
	}

	@Test
	public void window_fromGlobalProperty_orRequest() {
		obs(1, Obs.Interpretation.CRITICALLY_LOW, 30);
		gp = "24";
		assertEquals(0, service.getCriticalResults(patient, null, null).size());
		assertEquals(1, service.getCriticalResults(patient, 48, null).size());
		gp = "junk";
		assertEquals(1, service.getCriticalResults(patient, null, null).size());
	}

	@Test
	public void resolveAndNormalise() {
		assertEquals(72, CriticalResultAckServiceImpl.resolveWindowHours(null, null));
		assertEquals(72, CriticalResultAckServiceImpl.resolveWindowHours(null, "-5"));
		assertEquals(12, CriticalResultAckServiceImpl.resolveWindowHours(null, " 12 "));
		assertEquals(0, CriticalResultAckServiceImpl.resolveWindowHours(0, "12"));
		assertEquals("unacknowledged", CriticalResultAckServiceImpl.normaliseStatus(null));
		assertEquals("all", CriticalResultAckServiceImpl.normaliseStatus("ALL"));
		try {
			CriticalResultAckServiceImpl.normaliseStatus("open");
			fail();
		}
		catch (ValidationException expected) {
			// ok
		}
		try {
			CriticalResultAckServiceImpl.resolveWindowHours(-1, null);
			fail();
		}
		catch (ValidationException expected) {
			// ok
		}
	}

	@Test
	public void single_returnsNullForNonCritical_andLaterOnlyWhenAfter() {
		Obs n = obs(1, Obs.Interpretation.NORMAL, 5);
		assertNull(service.getCriticalResult(n));
		Obs k = obs(2, Obs.Interpretation.CRITICALLY_ABNORMAL, 4);
		CriticalResult r = service.getCriticalResult(k);
		assertNotNull(r);
		assertNull(r.getLaterObs()); // k is the newest
		assertNull(CriticalResultAckServiceImpl.laterThan(k, n)); // older obs is not "later"
	}
}

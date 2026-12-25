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
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;
import static org.openmrs.module.agenticmrsepisodes.api.impl.MarFixture.d;
import static org.openmrs.module.agenticmrsepisodes.api.impl.MarFixture.find;

import java.util.ArrayList;
import java.util.Date;
import java.util.List;

import org.junit.Test;
import org.openmrs.DrugOrder;
import org.openmrs.Encounter;
import org.openmrs.Obs;
import org.openmrs.Order;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.api.MarService;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConcepts;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarDue;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarSchedule;

/**
 * BUG-0365 (SEC-1592): the revision chain follows a previousOrder link only when the newer order's action is REVISE or
 * RENEW (the phone sends REVISE for Renew and Change dose; stock O3 sends RENEW / REVISE). A NEW order that names a
 * previousOrder starts its own chain: it inherits no doses and no missed slots. SEC-1593: the stored label records the
 * order the photo was taken for. Real MarServiceImpl with the real knowledgebase rules, synthetic data only. Rules are
 * DRAFT (harness/board/DEFERRED.md 2026-12-24 BUG-0365).
 */
public class MarChainActionTest {

	final MarFixture f = new MarFixture();

	static void expect(String code, Runnable r) {
		try {
			r.run();
			fail("expected " + code);
		}
		catch (ValidationException e) {
			assertEquals(e.getMessage(), code, e.getErrors().getGlobalError().getCode());
		}
	}

	static String warnings(Encounter e) {
		Obs w = find(e, MarConcepts.WARNINGS);
		return w == null ? "" : w.getValueText();
	}

	/** A new order of the same drug that names {@code old} as previousOrder and stops it a moment before. */
	DrugOrder link(DrugOrder old, int id, String at, Order.Action action) {
		DrugOrder n = f.order(id, old.getDrug().getName(), old.getDrug().getStrength(), null, null, at);
		n.setDrug(old.getDrug());
		n.setConcept(old.getConcept());
		n.setAsNeeded(old.getAsNeeded());
		n.setFrequency(old.getFrequency());
		n.setAction(action);
		n.setPreviousOrder(old);
		old.setDateStopped(new Date(d(at).getTime() - 1000L));
		return n;
	}

	DrugOrder prn(int id, String activated) {
		DrugOrder o = f.order(id, "Paracetamol 500 mg tablet", "500mg", "Every four hours", 6d, activated);
		o.setAsNeeded(true);
		return o;
	}

	static MarDue.Item item(MarDue.PatientList l, DrugOrder o) {
		for (MarDue.Item i : l.items) {
			if (i.order == o) {
				return i;
			}
		}
		throw new AssertionError("no item for " + o.getUuid());
	}

	static int earlierSlots(MarDue.Item i) {
		int n = 0;
		for (MarSchedule.Slot s : i.slots) {
			n += s.earlierOrder ? 1 : 0;
		}
		return n;
	}

	MarDue.PatientList due() {
		return f.svc.getDueForPatient(f.patient, new Date(f.now.getTime() - 24 * 3600000L),
		    new Date(f.now.getTime() + 2 * 3600000L));
	}

	// ── the walk ───────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void only_revise_and_renew_links_are_followed() {
		for (Order.Action a : Order.Action.values()) {
			MarFixture g = new MarFixture();
			DrugOrder old = g.order(700, "Amlodipine 5 mg tablet", "5mg", "Twice daily", 2d, "2026-12-18T09:00");
			DrugOrder n = g.order(701, "Amlodipine 5 mg tablet", "5mg", "Twice daily", 2d, "2026-12-19T07:00");
			n.setDrug(old.getDrug());
			n.setConcept(old.getConcept());
			n.setAction(a);
			n.setPreviousOrder(old);
			old.setDateStopped(d("2026-12-19T06:59"));
			boolean revision = a == Order.Action.REVISE || a == Order.Action.RENEW;
			assertEquals(a.name(), revision ? 2 : 1, g.svc.lineage(n, g.now).size());
			assertEquals(a.name() + ": no read for a link that is not followed", revision,
			    g.calls.contains("previous order-701"));
		}
		DrugOrder plain = f.order(702, "Amlodipine 5 mg tablet", "5mg", "Twice daily", 2d, "2026-12-19T07:00");
		plain.setAction(null);
		plain.setPreviousOrder(f.order(703, "Amlodipine 5 mg tablet", "5mg", "Twice daily", 2d, "2026-12-18T07:00"));
		assertEquals("no action = not a revision", 1, f.svc.lineage(plain, f.now).size());
	}

	@Test
	public void a_new_link_in_the_middle_ends_the_chain() {
		DrugOrder first = f.order(710, "Amlodipine 5 mg tablet", "5mg", "Twice daily", 2d, "2026-12-18T09:00");
		DrugOrder second = link(first, 711, "2026-12-19T06:00", Order.Action.NEW);
		DrugOrder third = link(second, 712, "2026-12-19T07:00", Order.Action.RENEW);
		DrugOrder fourth = link(third, 713, "2026-12-19T08:00", Order.Action.REVISE);
		List<DrugOrder> l = f.svc.lineage(fourth, f.now);
		List<String> ids = new ArrayList<String>();
		for (DrugOrder o : l) {
			ids.add(o.getUuid());
		}
		assertEquals("REVISE -> RENEW -> (NEW stops)", java.util.Arrays.asList("order-713", "order-712", "order-711"), ids);
	}

	// ── a NEW order with a previousOrder inherits nothing ──────────────────────────────────────────────────────

	@Test
	public void a_new_order_naming_a_previous_order_does_not_inherit_prn_doses() {
		DrugOrder old = prn(720, "2026-12-18T09:00");
		f.record(old, MarConcepts.GIVEN, "2026-12-19T08:00", null, 11);
		DrugOrder fresh = link(old, 721, "2026-12-19T08:05", Order.Action.NEW);
		f.now = d("2026-12-19T08:15");
		MarDue.PatientList l = f.svc.getDueForPatient(f.patient, d("2026-12-19T00:00"), d("2026-12-19T20:00"));
		MarDue.Item i = item(l, fresh);
		assertEquals("no chain: the as-needed state starts fresh", 0, i.prn.givenLast24h);
		assertNull("no last dose carried", i.prn.last);
		for (MarSchedule.Record r : i.records) {
			assertFalse("no earlier order's record on the item", r.earlierOrder);
		}
		// the stopped same-drug dose is still flagged, as for Stop + Order again
		assertTrue(i.warnings.toString(), i.warnings.contains("SAME_DRUG_OTHER_ORDER"));
		Encounter e = f.text(f.dose(fresh, MarConcepts.GIVEN, "2026-12-19T08:15", null), MarConcepts.GIVEN_FOR, "Headache");
		f.svc.checkSave(e);
		assertTrue(warnings(e), warnings(e).contains("SAME_DRUG_OTHER_ORDER"));
	}

	@Test
	public void renew_and_change_dose_still_inherit_prn_doses() {
		for (Order.Action a : new Order.Action[] { Order.Action.REVISE, Order.Action.RENEW }) {
			MarFixture g = new MarFixture();
			DrugOrder old = g.order(730, "Paracetamol 500 mg tablet", "500mg", "Every four hours", 6d, "2026-12-18T09:00");
			old.setAsNeeded(true);
			g.record(old, MarConcepts.GIVEN, "2026-12-19T08:00", null, 11);
			DrugOrder n = g.order(731, "Paracetamol 500 mg tablet", "500mg", "Every four hours", 6d, "2026-12-19T08:05");
			n.setDrug(old.getDrug());
			n.setConcept(old.getConcept());
			n.setAsNeeded(true);
			n.setAction(a);
			n.setPreviousOrder(old);
			old.setDateStopped(d("2026-12-19T08:04"));
			MarDue.Item i = item(g.svc.getDueForPatient(g.patient, d("2026-12-19T00:00"), d("2026-12-19T20:00")), n);
			assertEquals(a.name(), 1, i.prn.givenLast24h);
			assertTrue(a.name(), i.prn.last.earlierOrder);
			Encounter e = g.text(g.dose(n, MarConcepts.GIVEN, "2026-12-19T08:10", null), MarConcepts.GIVEN_FOR, "Headache");
			try {
				g.svc.checkSave(e);
				fail(a.name() + ": too soon across the renewal");
			}
			catch (ValidationException x) {
				assertEquals(a.name(), MarService.CODE_TOO_SOON, x.getErrors().getGlobalError().getCode());
			}
		}
	}

	@Test
	public void a_new_order_naming_a_previous_order_does_not_inherit_missed_slots() {
		DrugOrder old = f.order(740, "Paracetamol 500 mg tablet", "500mg", "Every hour", 24d, "2026-12-19T11:33");
		f.now = d("2026-12-19T14:05");
		DrugOrder fresh = link(old, 741, "2026-12-19T14:03", Order.Action.NEW);
		MarDue.Item i = item(due(), fresh);
		assertEquals("no earlier order's slot on a NEW order", 0, earlierSlots(i));
		for (MarSchedule.Slot s : i.slots) {
			assertFalse("only its own slots: " + s.scheduled, s.scheduled.before(d("2026-12-19T14:03")));
			assertNull(s.orderUuid);
		}
		// a late Not given for the earlier order's 12:00 slot named on the NEW order is not taken
		Encounter ng = f.coded(f.dose(fresh, MarConcepts.NOT_GIVEN, "2026-12-19T14:05", "2026-12-19T12:00"),
		    MarConcepts.REASON_NOT_GIVEN, MarConcepts.NG_OTHER);
		f.text(ng, MarConcepts.NOTE, "missed during the ward round");
		try {
			f.svc.checkSave(ng);
			fail("a slot of the earlier order cannot be recorded through a NEW order");
		}
		catch (ValidationException expected) {
			assertFalse(expected.getMessage(), expected.getMessage().contains("earlier order"));
		}
	}

	@Test
	public void renew_and_change_dose_still_carry_missed_slots() {
		for (Order.Action a : new Order.Action[] { Order.Action.REVISE, Order.Action.RENEW }) {
			MarFixture g = new MarFixture();
			DrugOrder old = g.order(750, "Paracetamol 500 mg tablet", "500mg", "Every hour", 24d, "2026-12-19T11:33");
			g.now = d("2026-12-19T14:05");
			DrugOrder n = g.order(751, "Paracetamol 500 mg tablet", "500mg", null, null, "2026-12-19T14:03");
			n.setDrug(old.getDrug());
			n.setConcept(old.getConcept());
			n.setFrequency(old.getFrequency());
			n.setAction(a);
			n.setPreviousOrder(old);
			old.setDateStopped(d("2026-12-19T14:02"));
			MarDue.Item i = item(g.svc.getDueForPatient(g.patient, new Date(g.now.getTime() - 24 * 3600000L),
			    new Date(g.now.getTime() + 2 * 3600000L)), n);
			assertEquals(a.name() + ": 12:00 and 13:00 carried", 2, earlierSlots(i));
		}
	}

	// ── SEC-1593: the stored label names the order the photo was taken for ─────────────────────────────────────

	@Test
	public void the_stored_label_records_the_order_the_photo_was_taken_for() {
		DrugOrder ins = f.order(760, "Insulin regular 100 units/mL injection", "100 units/mL", "Thrice daily", 3d,
		    "2026-12-18T09:00");
		ins.setRoute(f.sc);
		Encounter e = f.dose(ins, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		f.text(e, MarConcepts.LABEL_EXTRACTED, f.signed(ins, MarServiceImplTest.INSULIN_LABEL));
		f.svc.checkSave(e);
		assertEquals(MarConcepts.LABEL_MATCH, find(e, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
		String stored = find(e, MarConcepts.LABEL_EXTRACTED).getValueText();
		assertTrue(stored, stored.contains("\"takenForOrder\":\"order-760\""));
		assertTrue("still the canonical label first: " + stored, stored.startsWith("{\"drug_name\""));
		assertFalse(stored, stored.contains("token"));
	}
}

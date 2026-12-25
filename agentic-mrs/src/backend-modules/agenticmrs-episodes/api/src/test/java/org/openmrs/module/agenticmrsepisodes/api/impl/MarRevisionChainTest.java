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
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;
import static org.openmrs.module.agenticmrsepisodes.api.impl.MarFixture.d;
import static org.openmrs.module.agenticmrsepisodes.api.impl.MarFixture.find;

import java.util.ArrayList;
import java.util.Arrays;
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
 * BUG-0352 (doses across a renewal / change of dose / stop + order again) and BUG-0356 (the default look-back of the
 * due list) on the real MarServiceImpl with the real knowledgebase rules. Synthetic data only. Rules are DRAFT
 * (harness/board/DEFERRED.md 2026-12-23), awaiting the owner's clinical sign-off.
 */
public class MarRevisionChainTest {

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

	/** Renew / Change dose as the phone does it: a new order (REVISE or RENEW) that stops the old one a moment before. */
	DrugOrder revise(DrugOrder old, int id, String at, Order.Action action) {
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

	DrugOrder prnParacetamol(int id, String activated) {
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

	static List<String> statuses(MarDue.Item i) {
		List<String> out = new ArrayList<String>();
		for (MarSchedule.Slot s : i.slots) {
			out.add(s.status);
		}
		return out;
	}

	// ── BUG-0352 case 1: as needed ─────────────────────────────────────────────────────────────────────────────

	@Test
	public void renew_after_a_prn_dose_refuses_a_second_given_inside_the_interval() {
		DrugOrder old = prnParacetamol(300, "2026-12-18T09:00");
		f.record(old, MarConcepts.GIVEN, "2026-12-19T08:00", null, 11);
		DrugOrder renewed = revise(old, 301, "2026-12-19T08:05", Order.Action.REVISE);
		Encounter e = f.text(f.dose(renewed, MarConcepts.GIVEN, "2026-12-19T08:10", null), MarConcepts.GIVEN_FOR,
		    "Headache");
		try {
			f.svc.checkSave(e);
			fail("too soon across the renewal");
		}
		catch (ValidationException x) {
			assertEquals(MarService.CODE_TOO_SOON, x.getErrors().getGlobalError().getCode());
			assertTrue(x.getMessage(), x.getMessage().contains("Next allowed from 19 Dec 12:00"));
			assertTrue("names the earlier order: " + x.getMessage(), x.getMessage().contains("on the earlier order"));
		}
		assertTrue("the chain is read through previousOrder", f.calls.contains("previous order-301"));
		// the due list carries the as-needed state on: last dose, next allowed time, 24 h count
		MarDue.PatientList l = f.svc.getDueForPatient(f.patient, d("2026-12-19T00:00"), d("2026-12-19T20:00"));
		assertEquals("the stopped order leaves the list (R1)", 1, l.items.size());
		MarDue.Item i = item(l, renewed);
		assertEquals(d("2026-12-19T12:00"), i.prn.nextAllowedAt);
		assertEquals(1, i.prn.givenLast24h);
		assertEquals("Ravi Nurse", i.prn.last.by);
		assertTrue("prn.last is marked as the earlier order's", i.prn.last.earlierOrder);
		assertEquals(old.getUuid(), i.prn.last.orderUuid);
		assertTrue(i.records.get(0).earlierOrder);
		assertFalse("its own chain is not 'another order'", i.warnings.contains("SAME_DRUG_OTHER_ORDER"));
		// after the interval the renewed order is given as usual
		f.now = d("2026-12-19T12:05");
		Encounter later = f.text(f.dose(renewed, MarConcepts.GIVEN, "2026-12-19T12:05", null), MarConcepts.GIVEN_FOR,
		    "Headache");
		f.svc.checkSave(later);
		assertFalse(warnings(later).contains("SAME_DRUG_OTHER_ORDER"));
	}

	@Test
	public void renew_keeps_the_prn_24h_count() {
		DrugOrder old = f.order(310, "Ondansetron 4 mg tablet", "4mg", "Every six hours", 4d, "2026-12-18T09:00");
		old.setAsNeeded(true);
		for (String t : new String[] { "2026-12-18T13:00", "2026-12-18T19:00", "2026-12-19T01:00", "2026-12-19T06:30" }) {
			f.record(old, MarConcepts.GIVEN, t, null, 11);
		}
		DrugOrder renewed = revise(old, 311, "2026-12-19T07:00", Order.Action.RENEW);
		f.now = d("2026-12-19T12:35");
		Encounter e = f.text(f.dose(renewed, MarConcepts.GIVEN, "2026-12-19T12:35", null), MarConcepts.GIVEN_FOR,
		    "Nausea");
		try {
			f.svc.checkSave(e);
			fail("24 h limit across the renewal");
		}
		catch (ValidationException x) {
			assertEquals(MarService.CODE_PRN_LIMIT, x.getErrors().getGlobalError().getCode());
			assertTrue(x.getMessage(), x.getMessage().contains("counting the earlier order"));
		}
	}

	// ── BUG-0352 case 2: scheduled ─────────────────────────────────────────────────────────────────────────────

	@Test
	public void renew_after_a_scheduled_dose_the_slot_reads_given_and_a_second_given_is_refused() {
		DrugOrder old = f.order(320, "Amlodipine 5 mg tablet", "5mg", "Twice daily", 2d, "2026-12-18T09:00");
		f.record(old, MarConcepts.GIVEN, "2026-12-19T07:15", "2026-12-19T08:00", 11);
		DrugOrder renewed = revise(old, 321, "2026-12-19T07:20", Order.Action.REVISE);
		f.now = d("2026-12-19T07:25");
		MarDue.PatientList l = f.svc.getDueForPatient(f.patient, d("2026-12-19T00:00"), d("2026-12-19T23:59"));
		MarDue.Item i = item(l, renewed);
		assertEquals(Arrays.asList(MarSchedule.GIVEN, MarSchedule.LATER), statuses(i));
		assertEquals("the record of the earlier order fills the slot", MarSchedule.GIVEN, i.slots.get(0).record.outcome);
		assertTrue(i.slots.get(0).record.earlierOrder);
		assertEquals(old.getUuid(), i.slots.get(0).record.orderUuid);
		assertEquals(Integer.valueOf(0), l.counts().get(MarSchedule.DUE_NOW));
		assertEquals(1, i.records.size());
		Encounter again = f.dose(renewed, MarConcepts.GIVEN, "2026-12-19T07:25", "2026-12-19T08:00");
		expect(MarService.CODE_DUPLICATE, () -> f.svc.checkSave(again));
		Encounter notGiven = f.coded(f.dose(renewed, MarConcepts.NOT_GIVEN, "2026-12-19T07:25", "2026-12-19T08:00"),
		    MarConcepts.REASON_NOT_GIVEN, MarConcepts.NOT_GIVEN_REASONS.iterator().next());
		f.text(notGiven, MarConcepts.NOTE, "note");
		expect(MarService.CODE_DUPLICATE, () -> f.svc.checkSave(notGiven));
		// control: without the previousOrder link the slot would read due now (the 1.7.5 behaviour)
		renewed.setPreviousOrder(null);
		MarDue.PatientList unlinked = f.svc.getDueForPatient(f.patient, d("2026-12-19T00:00"), d("2026-12-19T23:59"));
		assertEquals(MarSchedule.DUE_NOW, item(unlinked, renewed).slots.get(0).status);
	}

	@Test
	public void change_dose_after_a_dose_counts_the_dose_through_two_revisions() {
		DrugOrder first = f.order(330, "Amlodipine 5 mg tablet", "5mg", "Twice daily", 2d, "2026-12-18T09:00");
		f.record(first, MarConcepts.GIVEN, "2026-12-19T07:15", "2026-12-19T08:00", 11);
		DrugOrder renewed = revise(first, 331, "2026-12-19T07:18", Order.Action.RENEW);
		DrugOrder changed = revise(renewed, 332, "2026-12-19T07:20", Order.Action.REVISE);
		changed.setDose(2d); // Change dose: 2 tablets
		f.now = d("2026-12-19T07:25");
		MarDue.PatientList l = f.svc.getDueForPatient(f.patient, d("2026-12-19T00:00"), d("2026-12-19T23:59"));
		assertEquals(1, l.items.size());
		assertEquals(Arrays.asList(MarSchedule.GIVEN, MarSchedule.LATER), statuses(item(l, changed)));
		Encounter e = f.numeric(f.dose(changed, MarConcepts.GIVEN, "2026-12-19T07:25", "2026-12-19T08:00"),
		    MarConcepts.DOSE_GIVEN, 2d);
		expect(MarService.CODE_DUPLICATE, () -> f.svc.checkSave(e));
		// the evening dose of the new dose is not blocked: the chain only adds the earlier doses
		f.now = d("2026-12-19T20:05");
		Encounter evening = f.numeric(f.dose(changed, MarConcepts.GIVEN, "2026-12-19T20:05", "2026-12-19T20:00"),
		    MarConcepts.DOSE_GIVEN, 2d);
		f.svc.checkSave(evening);
		assertEquals(MarConcepts.ON_TIME, find(evening, MarConcepts.TIMING).getValueCoded().getUuid());
	}

	@Test
	public void the_minimum_interval_applies_across_the_chain() {
		DrugOrder old = f.order(340, "Paracetamol 500 mg tablet", "500mg", "Every four hours", 6d, "2026-12-18T09:00");
		f.record(old, MarConcepts.GIVEN, "2026-12-19T07:50", "2026-12-19T06:00", 11); // late 06:00 dose
		DrugOrder changed = revise(old, 341, "2026-12-19T08:30", Order.Action.REVISE);
		f.now = d("2026-12-19T09:00");
		// 10:00 slot opens at 08:00 (half the 4 h interval); 09:00 is only 70 min after the 07:50 dose
		Encounter e = f.text(f.dose(changed, MarConcepts.GIVEN, "2026-12-19T09:00", "2026-12-19T10:00"),
		    MarConcepts.TIMING_REASON, "early");
		expect(MarService.CODE_TOO_SOON, () -> f.svc.checkSave(e));
	}

	// ── BUG-0352: stop + order again (no previousOrder link) ───────────────────────────────────────────────────

	@Test
	public void stop_and_order_again_warns_same_drug_other_order_but_does_not_refuse() {
		DrugOrder old = prnParacetamol(350, "2026-12-18T09:00");
		f.record(old, MarConcepts.GIVEN, "2026-12-19T06:00", null, 11);
		old.setDateStopped(d("2026-12-19T07:00")); // Stop (a DISCONTINUE row, not returned by the order query)
		DrugOrder again = prnParacetamol(351, "2026-12-19T07:05"); // Order again: action NEW, no previousOrder
		again.setConcept(old.getConcept());
		again.setDrug(old.getDrug());
		Encounter e = f.text(f.dose(again, MarConcepts.GIVEN, "2026-12-19T08:10", null), MarConcepts.GIVEN_FOR,
		    "Headache");
		f.svc.checkSave(e);
		assertTrue(warnings(e), warnings(e).contains("SAME_DRUG_OTHER_ORDER"));
		MarDue.PatientList l = f.svc.getDueForPatient(f.patient, d("2026-12-19T00:00"), d("2026-12-19T20:00"));
		assertTrue(item(l, again).warnings.contains("SAME_DRUG_OTHER_ORDER"));
		assertEquals("no chain: the as-needed state starts fresh", 0, item(l, again).prn.givenLast24h);
	}

	@Test
	public void a_stopped_same_drug_order_without_a_recent_dose_is_no_warning() {
		DrugOrder old = prnParacetamol(360, "2026-12-18T09:00");
		f.record(old, MarConcepts.GIVEN, "2026-12-18T07:00", null, 11); // more than 24 h before the new dose
		old.setDateStopped(d("2026-12-19T07:00"));
		DrugOrder again = prnParacetamol(361, "2026-12-19T07:05");
		again.setConcept(old.getConcept());
		Encounter e = f.text(f.dose(again, MarConcepts.GIVEN, "2026-12-19T08:10", null), MarConcepts.GIVEN_FOR,
		    "Headache");
		f.svc.checkSave(e);
		assertFalse(warnings(e).contains("SAME_DRUG_OTHER_ORDER"));
	}

	// ── BUG-0352: the walk is bounded ──────────────────────────────────────────────────────────────────────────

	@Test
	public void the_chain_walk_is_bounded_by_depth_window_loops_and_drug() {
		DrugOrder o = f.order(400, "Amlodipine 5 mg tablet", "5mg", "Twice daily", 2d, "2026-12-15T09:00");
		for (int k = 1; k <= 12; k++) {
			o = revise(o, 400 + k, String.format("2026-12-18T%02d:00", k), Order.Action.REVISE);
		}
		assertEquals("self + CHAIN_MAX_DEPTH", 1 + MarService.CHAIN_MAX_DEPTH, f.svc.lineage(o, f.now).size());
		// a loop ends the walk
		DrugOrder a = f.order(420, "Amlodipine 5 mg tablet", "5mg", "Twice daily", 2d, "2026-12-19T06:00");
		DrugOrder b = revise(a, 421, "2026-12-19T07:00", Order.Action.REVISE);
		a.setPreviousOrder(b);
		assertEquals(2, f.svc.lineage(b, f.now).size());
		// an order that ended more than 72 h ago is not followed
		DrugOrder ancient = f.order(430, "Amlodipine 5 mg tablet", "5mg", "Twice daily", 2d, "2026-12-10T06:00");
		DrugOrder next = revise(ancient, 431, "2026-12-15T06:00", Order.Action.REVISE);
		assertEquals(1, f.svc.lineage(next, f.now).size());
		// another drug concept is not the same medicine
		DrugOrder other = f.order(440, "Metformin 500 mg tablet", "500mg", "Twice daily", 2d, "2026-12-18T06:00");
		DrugOrder linked = f.order(441, "Amlodipine 5 mg tablet", "5mg", "Twice daily", 2d, "2026-12-19T06:00");
		linked.setPreviousOrder(other);
		other.setDateStopped(d("2026-12-19T05:59"));
		assertEquals(1, f.svc.lineage(linked, f.now).size());
	}

	// ── BUG-0356: the default look-back ────────────────────────────────────────────────────────────────────────

	@Test
	public void without_from_a_20_hour_old_missed_slot_stays_overdue_not_recorded() {
		DrugOrder o = f.order(500, "Amlodipine 5 mg tablet", "5mg", "Twice daily", 2d, "2026-12-18T06:00");
		f.now = d("2026-12-19T04:00"); // the 18 Dec 08:00 dose is 20 h old, never recorded
		long back = MarService.defaultLookbackMillis(f.svc.getConfig());
		assertEquals("late_entry_max_hours from the knowledgebase", MarFixture.CONFIG.lateEntryMaxHours * 3600000L, back);
		Date from = new Date(f.now.getTime() - back), to = new Date(f.now.getTime() + 12 * 3600000L);
		MarDue.PatientList l = f.svc.getDueForPatient(f.patient, from, to);
		MarSchedule.Slot first = item(l, o).slots.get(0);
		assertEquals(d("2026-12-18T08:00"), first.scheduled);
		assertEquals(MarSchedule.OVERDUE, first.status);
		assertTrue("the next slot has come: Not recorded (proposal §5.3)", first.notRecorded);
		assertEquals(Integer.valueOf(2), l.counts().get(MarSchedule.OVERDUE));
		// the 1.7.5 default (12 h back) lost it
		MarDue.PatientList old = f.svc.getDueForPatient(f.patient, new Date(f.now.getTime() - 12 * 3600000L), to);
		assertEquals(d("2026-12-18T20:00"), item(old, o).slots.get(0).scheduled);
	}

	@Test
	public void default_lookback_bounds() {
		assertEquals("no rules loaded: 12 h", 12 * 3600000L, MarService.defaultLookbackMillis(null));
		org.openmrs.module.agenticmrsepisodes.api.mar.MarConfig c = new org.openmrs.module.agenticmrsepisodes.api.mar.MarConfig();
		c.lateEntryMaxHours = 6;
		assertEquals("never under 12 h", 12 * 3600000L, MarService.defaultLookbackMillis(c));
		c.lateEntryMaxHours = 72;
		assertEquals("period stays within 72 h with the 12 h look-ahead", 60 * 3600000L,
		    MarService.defaultLookbackMillis(c));
	}
}

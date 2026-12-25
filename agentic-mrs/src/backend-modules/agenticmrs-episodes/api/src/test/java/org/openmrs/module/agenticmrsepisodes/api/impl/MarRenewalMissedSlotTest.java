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
import org.openmrs.OrderFrequency;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.api.MarService;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConcepts;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarDue;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarSchedule;

/**
 * BUG-0360: a renewal (or change of dose) must not drop the earlier order's missed, unrecorded doses, and they must
 * stay recordable (late Given / Not given / Held, stored on the earlier order). Real MarServiceImpl with the real
 * knowledgebase rules, synthetic data only. Rules are DRAFT (harness/board/DEFERRED.md 2026-12-23 BUG-0360).
 */
public class MarRenewalMissedSlotTest {

	final MarFixture f = new MarFixture();

	static String code(ValidationException e) {
		return e.getErrors().getGlobalError().getCode();
	}

	static ValidationException expect(String code, Runnable r) {
		try {
			r.run();
			fail("expected " + code);
			return null;
		}
		catch (ValidationException e) {
			assertEquals(e.getMessage(), code, code(e));
			return e;
		}
	}

	static String warnings(Encounter e) {
		Obs w = find(e, MarConcepts.WARNINGS);
		return w == null ? "" : w.getValueText();
	}

	/** Every obs of the dose names this order (complete() sets obs.order on the group and each member). */
	static void storedOn(Encounter e, DrugOrder o) {
		Obs g = MarFixture.group(e);
		assertEquals(o.getUuid(), g.getOrder().getUuid());
		for (Obs m : g.getGroupMembers(true)) {
			assertEquals(m.getConcept().getUuid(), o.getUuid(), m.getOrder().getUuid());
		}
	}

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

	/** The VERIFY34 P6 case: every hour, activated 150 min before the renewal, nothing recorded. */
	DrugOrder hourly(int id) {
		DrugOrder o = f.order(id, "Paracetamol 500 mg tablet", "500mg", "Every hour", 24d, "2026-12-19T11:33");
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
			out.add(s.status + (s.notRecorded ? "/nr" : "") + (s.earlierOrder ? "/earlier" : ""));
		}
		return out;
	}

	MarDue.PatientList due() {
		return f.svc.getDueForPatient(f.patient, new Date(f.now.getTime() - 24 * 3600000L),
		    new Date(f.now.getTime() + 2 * 3600000L));
	}

	Encounter notGiven(DrugOrder named, String actual, String sched) {
		Encounter e = f.coded(f.dose(named, MarConcepts.NOT_GIVEN, actual, sched), MarConcepts.REASON_NOT_GIVEN,
		    MarConcepts.NG_OTHER);
		return f.text(e, MarConcepts.NOTE, "missed during the ward round");
	}

	// ── the due list ───────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void renew_keeps_the_missed_slots_overdue_not_recorded_on_the_renewed_item() {
		DrugOrder old = hourly(600);
		f.now = d("2026-12-19T14:05");
		MarDue.PatientList before = due();
		assertEquals(Arrays.asList("overdue/nr", "overdue/nr", "due_now", "due_soon", "later"),
		    statuses(item(before, old)));
		DrugOrder renewed = revise(old, 601, "2026-12-19T14:03", Order.Action.RENEW);
		MarDue.PatientList after = due();
		assertEquals("the stopped order leaves the list", 1, after.items.size());
		MarDue.Item i = item(after, renewed);
		// BUG-0364: the 14:00 slot was still in its window at 14:03, so it is the renewed order's own slot
		assertEquals(Arrays.asList("overdue/nr/earlier", "overdue/nr/earlier", "due_now", "due_soon", "later"),
		    statuses(i));
		assertEquals(d("2026-12-19T12:00"), i.slots.get(0).scheduled);
		assertEquals(d("2026-12-19T15:00"), i.slots.get(3).scheduled);
		for (int k = 0; k < 2; k++) {
			assertEquals(old.getUuid(), i.slots.get(k).orderUuid);
		}
		assertEquals(null, i.slots.get(2).orderUuid);
		assertTrue(i.slots.get(2).openAtRenewal);
		assertEquals(null, i.slots.get(3).orderUuid);
		assertEquals("same counts as before the renewal", before.counts().get(MarSchedule.OVERDUE),
		    after.counts().get(MarSchedule.OVERDUE));
		assertEquals(Integer.valueOf(2), after.counts().get(MarSchedule.OVERDUE));
		assertEquals(Integer.valueOf(1), after.counts().get(MarSchedule.DUE_NOW));
	}

	@Test
	public void recorded_slots_and_slots_after_the_renewal_are_not_carried() {
		DrugOrder old = hourly(610);
		f.record(old, MarConcepts.GIVEN, "2026-12-19T12:05", "2026-12-19T12:00", 11);
		f.record(old, MarConcepts.HELD, "2026-12-19T14:00", "2026-12-19T14:00", 11);
		DrugOrder changed = revise(old, 611, "2026-12-19T14:03", Order.Action.REVISE);
		OrderFrequency q2h = new OrderFrequency(); // Change: every two hours (slots 14:00, 16:00 ...)
		q2h.setConcept(f.concept("freq-611", "Every two hours"));
		q2h.setFrequencyPerDay(12d);
		changed.setFrequency(q2h);
		f.now = d("2026-12-19T14:05");
		MarDue.Item i = item(due(), changed);
		List<Date> times = new ArrayList<Date>();
		for (MarSchedule.Slot s : i.slots) {
			times.add(s.scheduled);
			assertTrue("no record on a carried slot", !s.earlierOrder || s.record == null);
		}
		// BUG-0364: 14:00 (held, still in its window at 14:03) is the changed order's slot and reads held
		assertEquals("only the empty 13:00 slot carries; nothing of the old order at or after 14:03",
		    Arrays.asList(d("2026-12-19T13:00"), d("2026-12-19T14:00"), d("2026-12-19T16:00")), times);
		assertTrue(i.slots.get(0).earlierOrder);
		assertFalse(i.slots.get(1).earlierOrder);
		assertTrue(i.slots.get(1).openAtRenewal);
		assertEquals(MarSchedule.HELD, i.slots.get(1).status);
		// the old order's 15:00 (after the renewal) is not a dose time of anything
		Encounter e = notGiven(changed, "2026-12-19T14:05", "2026-12-19T15:00");
		expect(MarService.CODE_INVALID, () -> f.svc.checkSave(e));
	}

	@Test
	public void the_look_back_is_at_most_late_entry_max_hours_and_prn_items_carry_nothing() {
		DrugOrder old = f.order(620, "Paracetamol 500 mg tablet", "500mg", "Every hour", 24d, "2026-12-18T09:00");
		DrugOrder renewed = revise(old, 621, "2026-12-19T14:03", Order.Action.RENEW);
		f.now = d("2026-12-19T14:05");
		MarDue.PatientList l = f.svc.getDueForPatient(f.patient, d("2026-12-18T00:00"), d("2026-12-19T16:00"));
		MarSchedule.Slot first = item(l, renewed).slots.get(0);
		assertTrue(first.earlierOrder);
		assertEquals("late_entry_max_hours (24 h) back from now", d("2026-12-18T15:00"), first.scheduled);
		// an as-needed renewal: the phone sends no dose time for as-needed items, so nothing is carried there
		DrugOrder prnOld = f.order(630, "Ondansetron 4 mg tablet", "4mg", "Every hour", 24d, "2026-12-19T11:33");
		DrugOrder prnNew = revise(prnOld, 631, "2026-12-19T14:03", Order.Action.REVISE);
		prnNew.setAsNeeded(true);
		assertTrue(item(due(), prnNew).slots.isEmpty());
	}

	// ── recording a carried slot ───────────────────────────────────────────────────────────────────────────────

	@Test
	public void not_given_sent_on_the_renewed_order_is_stored_on_the_earlier_order() {
		DrugOrder old = hourly(640);
		DrugOrder renewed = revise(old, 641, "2026-12-19T14:03", Order.Action.RENEW);
		f.now = d("2026-12-19T14:05");
		Encounter e = notGiven(renewed, "2026-12-19T14:05", "2026-12-19T13:00"); // the current phone's body
		f.svc.checkSave(e);
		storedOn(e, old);
		assertTrue(warnings(e), warnings(e).contains("SLOT_OF_RENEWED_ORDER"));
		assertTrue("the active order of the chain is locked", f.calls.contains("lock " + renewed.getUuid()));
		// once recorded it leaves Overdue (the chain record fills it)
		f.record(old, MarConcepts.NOT_GIVEN, "2026-12-19T14:05", "2026-12-19T13:00", 11);
		MarDue.Item i = item(due(), renewed);
		assertEquals(Arrays.asList("overdue/nr/earlier", "due_now", "due_soon", "later"), statuses(i)); // BUG-0364
		assertEquals(d("2026-12-19T12:00"), i.slots.get(0).scheduled);
	}

	@Test
	public void held_and_not_given_sent_on_the_earlier_order_itself_are_accepted() {
		DrugOrder old = hourly(650);
		DrugOrder renewed = revise(old, 651, "2026-12-19T14:03", Order.Action.RENEW);
		f.now = d("2026-12-19T14:05");
		Encounter e = notGiven(old, "2026-12-19T14:05", "2026-12-19T12:00"); // a phone that sends slots[].order
		f.svc.checkSave(e);
		storedOn(e, old);
		assertTrue("the successor is found and locked", f.calls.contains("lock " + renewed.getUuid()));
		Encounter held = f.coded(f.dose(old, MarConcepts.HELD, "2026-12-19T14:05", "2026-12-19T13:00"),
		    MarConcepts.REASON_NOT_GIVEN, MarConcepts.HELD_REASONS.iterator().next());
		f.text(held, MarConcepts.NOTE, "held");
		f.svc.checkSave(held);
		storedOn(held, old);
	}

	@Test
	public void a_late_given_entry_for_a_dose_given_before_the_renewal_is_accepted() {
		DrugOrder old = hourly(660);
		DrugOrder renewed = revise(old, 661, "2026-12-19T14:03", Order.Action.RENEW);
		f.now = d("2026-12-19T14:05");
		Encounter e = f.dose(renewed, MarConcepts.GIVEN, "2026-12-19T13:02", "2026-12-19T13:00");
		f.svc.checkSave(e);
		storedOn(e, old);
		assertEquals(MarConcepts.ON_TIME, find(e, MarConcepts.TIMING).getValueCoded().getUuid());
		assertTrue(warnings(e), warnings(e).contains("RECORDED_LATE"));
	}

	@Test
	public void a_given_after_the_renewal_for_an_earlier_slot_is_refused() {
		DrugOrder old = hourly(670);
		DrugOrder renewed = revise(old, 671, "2026-12-19T14:03", Order.Action.RENEW);
		f.now = d("2026-12-19T14:05");
		Encounter e = f.text(f.dose(renewed, MarConcepts.GIVEN, "2026-12-19T14:05", "2026-12-19T13:00"),
		    MarConcepts.TIMING_REASON, "late");
		ValidationException x = expect(MarService.CODE_ORDER_NOT_ACTIVE, () -> f.svc.checkSave(e));
		assertTrue(x.getMessage(), x.getMessage().contains("belongs to the earlier order, which was renewed or changed at 19 Dec 14:02"));
	}

	@Test
	public void every_chain_check_still_applies_duplicate_and_interval() {
		DrugOrder old = hourly(680);
		f.record(old, MarConcepts.GIVEN, "2026-12-19T13:05", "2026-12-19T13:00", 11);
		DrugOrder renewed = revise(old, 681, "2026-12-19T14:03", Order.Action.RENEW);
		f.now = d("2026-12-19T14:05");
		// the 13:00 slot was given: Given and Not given again are duplicates
		expect(MarService.CODE_DUPLICATE,
		    () -> f.svc.checkSave(f.dose(renewed, MarConcepts.GIVEN, "2026-12-19T13:10", "2026-12-19T13:00")));
		expect(MarService.CODE_DUPLICATE,
		    () -> f.svc.checkSave(notGiven(renewed, "2026-12-19T14:05", "2026-12-19T13:00")));
		// 12:00 given late at 13:20 is 15 min after the 13:05 Given: too soon (half the 1 h interval)
		Encounter late = f.text(f.dose(renewed, MarConcepts.GIVEN, "2026-12-19T13:20", "2026-12-19T12:00"),
		    MarConcepts.TIMING_REASON, "late");
		expect(MarService.CODE_TOO_SOON, () -> f.svc.checkSave(late));
	}

	@Test
	public void change_dose_a_late_entry_checks_the_dose_of_the_order_active_at_that_time() {
		DrugOrder old = hourly(690);
		DrugOrder changed = revise(old, 691, "2026-12-19T14:03", Order.Action.REVISE);
		changed.setDose(2d); // Change dose: 2 tablets from 14:03
		f.now = d("2026-12-19T14:05");
		Encounter two = f.numeric(f.dose(changed, MarConcepts.GIVEN, "2026-12-19T13:05", "2026-12-19T13:00"),
		    MarConcepts.DOSE_GIVEN, 2d);
		ValidationException x = expect(MarService.CODE_DOSE, () -> f.svc.checkSave(two));
		assertTrue(x.getMessage(), x.getMessage().contains("dose of the earlier order (1 Tablet")); // BUG-0361 words
		Encounter one = f.dose(changed, MarConcepts.GIVEN, "2026-12-19T13:05", "2026-12-19T13:00");
		f.svc.checkSave(one);
		storedOn(one, old);
		// the changed order's own slots keep the new dose
		f.now = d("2026-12-19T15:05");
		Encounter own = f.numeric(f.dose(changed, MarConcepts.GIVEN, "2026-12-19T15:05", "2026-12-19T15:00"),
		    MarConcepts.DOSE_GIVEN, 2d);
		f.svc.checkSave(own);
		storedOn(own, changed);
		assertFalse(warnings(own).contains("SLOT_OF_RENEWED_ORDER"));
	}

	// ── bounds ─────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void bounds_late_entry_window_voided_earlier_order_and_no_successor() {
		DrugOrder old = f.order(700, "Paracetamol 500 mg tablet", "500mg", "Every hour", 24d, "2026-12-18T09:00");
		DrugOrder renewed = revise(old, 701, "2026-12-19T14:03", Order.Action.RENEW);
		f.now = d("2026-12-19T14:05");
		// more than late_entry_max_hours (24 h) ago
		expect(MarService.CODE_TIME,
		    () -> f.svc.checkSave(notGiven(renewed, "2026-12-19T14:05", "2026-12-18T12:00")));
		// an earlier order entered in error: its slots are neither listed nor recordable
		old.setVoided(true);
		for (MarSchedule.Slot s : item(due(), renewed).slots) {
			assertFalse(s.earlierOrder);
		}
		expect(MarService.CODE_INVALID,
		    () -> f.svc.checkSave(notGiven(renewed, "2026-12-19T14:05", "2026-12-19T13:00")));
		// stopped without a successor: R1 stands
		DrugOrder stopped = hourly(710);
		stopped.setDateStopped(d("2026-12-19T14:00"));
		expect(MarService.CODE_ORDER_NOT_ACTIVE,
		    () -> f.svc.checkSave(notGiven(stopped, "2026-12-19T14:05", "2026-12-19T13:00")));
	}
}

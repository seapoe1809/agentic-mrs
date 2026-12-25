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

import java.util.Date;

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
 * BUG-0364: a slot of the earlier order that is still in its window when the doctor renews or changes the order
 * belongs to the new order (its dose and checks; listed once, as its own), so the nurse can give it on time. Slots
 * whose window had closed stay carried (BUG-0360 / 0361). The outcome no longer depends on the minute the doctor
 * signs. Real MarServiceImpl with the real knowledgebase rules, synthetic data only. DRAFT rules (ADR 0018
 * amendment 2026-12-23 d, DEFERRED 2026-12-23 BUG-0364).
 */
public class MarOpenSlotAtRenewalTest {

	final MarFixture f = new MarFixture();

	static ValidationException expect(String code, Runnable r) {
		try {
			r.run();
			fail("expected " + code);
			return null;
		}
		catch (ValidationException e) {
			assertEquals(e.getMessage(), code, e.getErrors().getGlobalError().getCode());
			return e;
		}
	}

	static String warnings(Encounter e) {
		Obs w = find(e, MarConcepts.WARNINGS);
		return w == null ? "" : w.getValueText();
	}

	static void storedOn(Encounter e, DrugOrder o) {
		Obs g = MarFixture.group(e);
		assertEquals(o.getUuid(), g.getOrder().getUuid());
		for (Obs m : g.getGroupMembers(true)) {
			assertEquals(m.getConcept().getUuid(), o.getUuid(), m.getOrder().getUuid());
		}
	}

	/** Every hour (slots on the hour, window +/-30 min) from 11:33, nothing recorded. */
	DrugOrder hourly(int id) {
		DrugOrder o = f.order(id, "Paracetamol 500 mg tablet", "500mg", "Every hour", 24d, "2026-12-19T11:33");
		MarCarriedSlotDoseTest.orderNumber(o, "ORD-" + id);
		return o;
	}

	DrugOrder revise(DrugOrder old, int id, String at, Order.Action action) {
		DrugOrder n = f.order(id, old.getDrug().getName(), old.getDrug().getStrength(), null, null, at);
		MarCarriedSlotDoseTest.orderNumber(n, "ORD-" + id);
		n.setDrug(old.getDrug());
		n.setConcept(old.getConcept());
		n.setAsNeeded(old.getAsNeeded());
		n.setFrequency(old.getFrequency());
		n.setAction(action);
		n.setPreviousOrder(old);
		old.setDateStopped(new Date(d(at).getTime() - 1000L));
		return n;
	}

	static OrderFrequency frequency(MarFixture f, String key, String name, double perDay) {
		OrderFrequency q = new OrderFrequency();
		q.setConcept(f.concept(key, name));
		q.setFrequencyPerDay(perDay);
		return q;
	}

	MarDue.Item item(DrugOrder o) {
		MarDue.PatientList l = f.svc.getDueForPatient(f.patient, new Date(f.now.getTime() - 24 * 3600000L),
		    new Date(f.now.getTime() + 2 * 3600000L));
		for (MarDue.Item i : l.items) {
			if (i.order == o) {
				return i;
			}
		}
		throw new AssertionError("no item for " + o.getUuid());
	}

	static MarSchedule.Slot slot(MarDue.Item i, String at) {
		for (MarSchedule.Slot s : i.slots) {
			if (s.scheduled.equals(d(at))) {
				return s;
			}
		}
		return null;
	}

	Encounter notGiven(DrugOrder named, String actual, String sched) {
		Encounter e = f.coded(f.dose(named, MarConcepts.NOT_GIVEN, actual, sched), MarConcepts.REASON_NOT_GIVEN,
		    MarConcepts.NG_OTHER);
		return f.text(e, MarConcepts.NOTE, "missed");
	}

	// ── Renew after the dose time, window still open ──────────────────────────────────────────────────────────

	@Test
	public void renew_after_the_dose_time_the_open_slot_is_the_new_orders_and_an_on_time_given_is_stored_on_it() {
		DrugOrder old = hourly(900);
		DrugOrder renewed = revise(old, 901, "2026-12-19T14:03", Order.Action.RENEW);
		f.now = d("2026-12-19T14:04");
		MarSchedule.Slot s = slot(item(renewed), "2026-12-19T14:00");
		assertEquals(MarSchedule.DUE_NOW, s.status);
		assertFalse("not carried", s.earlierOrder);
		assertNull("REST order = the item's order (the renewed one)", s.orderUuid);
		assertNull("REST dose = the item's dose", s.sourceOrder);
		assertTrue(s.openAtRenewal);
		assertEquals("12:00 and 13:00 (closed windows) stay carried", 2, carried(item(renewed)));
		// the phone (bundle 399877b39c3b): obs.order = slots[].order = the renewed order, dose = the slot's dose
		Encounter e = f.dose(renewed, MarConcepts.GIVEN, "2026-12-19T14:04", "2026-12-19T14:00");
		f.svc.checkSave(e);
		storedOn(e, renewed);
		assertEquals(MarConcepts.ON_TIME, find(e, MarConcepts.TIMING).getValueCoded().getUuid());
		assertTrue(warnings(e), warnings(e).contains("SLOT_OPEN_AT_RENEWAL"));
		assertFalse(warnings(e), warnings(e).contains("SLOT_OF_RENEWED_ORDER"));
		// once saved, the slot reads given on the renewed item (one slot, no duplicate)
		f.record(renewed, MarConcepts.GIVEN, "2026-12-19T14:04", "2026-12-19T14:00", 11);
		f.now = d("2026-12-19T14:10");
		MarDue.Item after = item(renewed);
		assertEquals(MarSchedule.GIVEN, slot(after, "2026-12-19T14:00").status);
		assertEquals(1, count(after, "2026-12-19T14:00"));
	}

	@Test
	public void a_body_naming_the_earlier_order_for_the_open_slot_is_stored_on_the_new_order() {
		DrugOrder old = hourly(905);
		DrugOrder renewed = revise(old, 906, "2026-12-19T14:03", Order.Action.RENEW);
		f.now = d("2026-12-19T14:05");
		Encounter e = f.dose(old, MarConcepts.GIVEN, "2026-12-19T14:05", "2026-12-19T14:00");
		f.svc.checkSave(e);
		storedOn(e, renewed);
		assertTrue("the active order is locked", f.calls.contains("lock " + renewed.getUuid()));
		Encounter ng = notGiven(old, "2026-12-19T14:05", "2026-12-19T14:00"); // after a Given: a duplicate
		f.record(renewed, MarConcepts.GIVEN, "2026-12-19T14:05", "2026-12-19T14:00", 11);
		expect(MarService.CODE_DUPLICATE, () -> f.svc.checkSave(ng));
	}

	// ── Change dose after the dose time, window still open ────────────────────────────────────────────────────

	@Test
	public void change_dose_the_open_slot_takes_the_new_dose_and_the_old_dose_is_refused() {
		DrugOrder old = hourly(910);
		DrugOrder changed = revise(old, 911, "2026-12-19T14:03", Order.Action.REVISE);
		changed.setDose(2d);
		f.now = d("2026-12-19T14:05");
		MarSchedule.Slot s = slot(item(changed), "2026-12-19T14:00");
		assertFalse(s.earlierOrder);
		assertNull("the slot shows the changed order's dose (2)", s.sourceOrder);
		Encounter one = f.dose(changed, MarConcepts.GIVEN, "2026-12-19T14:05", "2026-12-19T14:00");
		ValidationException x = expect(MarService.CODE_DOSE, () -> f.svc.checkSave(one));
		assertTrue(x.getMessage(), x.getMessage().contains("is not the ordered dose (2)"));
		Encounter two = f.numeric(f.dose(changed, MarConcepts.GIVEN, "2026-12-19T14:05", "2026-12-19T14:00"),
		    MarConcepts.DOSE_GIVEN, 2d);
		f.svc.checkSave(two);
		storedOn(two, changed);
		assertEquals(MarConcepts.ON_TIME, find(two, MarConcepts.TIMING).getValueCoded().getUuid());
		// a closed-window slot (13:00) keeps the earlier order's dose (BUG-0361)
		Encounter late = f.dose(changed, MarConcepts.GIVEN, "2026-12-19T13:05", "2026-12-19T13:00");
		f.svc.checkSave(late);
		storedOn(late, old);
	}

	@Test
	public void not_given_for_the_open_slot_is_stored_on_the_new_order() {
		DrugOrder old = hourly(915);
		DrugOrder changed = revise(old, 916, "2026-12-19T14:03", Order.Action.REVISE);
		f.now = d("2026-12-19T14:06");
		Encounter ng = notGiven(changed, "2026-12-19T14:06", "2026-12-19T14:00");
		f.svc.checkSave(ng);
		storedOn(ng, changed);
		assertTrue(warnings(ng), warnings(ng).contains("SLOT_OPEN_AT_RENEWAL"));
	}

	// ── given on the old order before the renewal ─────────────────────────────────────────────────────────────

	@Test
	public void a_dose_given_before_the_renewal_reads_given_and_a_second_given_is_refused() {
		DrugOrder old = hourly(920);
		f.record(old, MarConcepts.GIVEN, "2026-12-19T13:55", "2026-12-19T14:00", 11);
		DrugOrder renewed = revise(old, 921, "2026-12-19T14:03", Order.Action.RENEW);
		f.now = d("2026-12-19T14:05");
		MarSchedule.Slot s = slot(item(renewed), "2026-12-19T14:00");
		assertEquals(MarSchedule.GIVEN, s.status);
		assertFalse(s.earlierOrder);
		assertEquals(1, count(item(renewed), "2026-12-19T14:00"));
		for (DrugOrder named : new DrugOrder[] { renewed, old }) {
			expect(MarService.CODE_DUPLICATE,
			    () -> f.svc.checkSave(f.dose(named, MarConcepts.GIVEN, "2026-12-19T14:05", "2026-12-19T14:00")));
			expect(MarService.CODE_DUPLICATE,
			    () -> f.svc.checkSave(notGiven(named, "2026-12-19T14:05", "2026-12-19T14:00")));
		}
	}

	@Test
	public void the_minimum_interval_counts_the_earlier_orders_doses() {
		DrugOrder old = hourly(922);
		f.record(old, MarConcepts.GIVEN, "2026-12-19T14:01", "2026-12-19T13:00", 11); // 13:00 given late at 14:01
		DrugOrder renewed = revise(old, 923, "2026-12-19T14:03", Order.Action.RENEW);
		f.now = d("2026-12-19T14:05");
		// the open 14:00 slot at 14:05 is 4 min after the 14:01 Given (half of 1 h = 30 min)
		expect(MarService.CODE_TOO_SOON,
		    () -> f.svc.checkSave(f.dose(renewed, MarConcepts.GIVEN, "2026-12-19T14:05", "2026-12-19T14:00")));
	}

	@Test
	public void a_late_entry_for_a_dose_given_before_the_renewal_stays_on_the_earlier_order() {
		DrugOrder old = hourly(925);
		DrugOrder changed = revise(old, 926, "2026-12-19T14:03", Order.Action.REVISE);
		changed.setDose(2d);
		f.now = d("2026-12-19T14:10");
		// given at 14:01 under the earlier order (1 tablet), charted at 14:10: the order in force at 14:01 decides
		Encounter e = f.dose(changed, MarConcepts.GIVEN, "2026-12-19T14:01", "2026-12-19T14:00");
		f.svc.checkSave(e);
		storedOn(e, old);
		assertTrue(warnings(e), warnings(e).contains("SLOT_OF_RENEWED_ORDER"));
	}

	// ── closed window: carried as before ──────────────────────────────────────────────────────────────────────

	@Test
	public void a_slot_whose_window_closed_before_the_renewal_stays_carried() {
		DrugOrder old = hourly(930);
		DrugOrder renewed = revise(old, 931, "2026-12-19T14:35", Order.Action.RENEW); // 14:00 window ended 14:30
		f.now = d("2026-12-19T14:40");
		MarSchedule.Slot s = slot(item(renewed), "2026-12-19T14:00");
		assertTrue(s.earlierOrder);
		assertFalse(s.openAtRenewal);
		assertEquals(old.getUuid(), s.orderUuid);
		// R-8 unchanged: a Given after the renewal is refused, a late entry before it is accepted on the earlier order
		Encounter after = f.text(f.dose(renewed, MarConcepts.GIVEN, "2026-12-19T14:40", "2026-12-19T14:00"),
		    MarConcepts.TIMING_REASON, "late");
		ValidationException x = expect(MarService.CODE_ORDER_NOT_ACTIVE, () -> f.svc.checkSave(after));
		assertTrue(x.getMessage(), x.getMessage().contains("belongs to the earlier order ORD-930"));
		Encounter before = f.dose(renewed, MarConcepts.GIVEN, "2026-12-19T14:10", "2026-12-19T14:00");
		f.svc.checkSave(before);
		storedOn(before, old);
	}

	// ── the boundary: same answer at 13:59 and 14:01 ──────────────────────────────────────────────────────────

	@Test
	public void renewal_just_before_and_just_after_the_dose_time_give_the_same_answer() {
		// { renewal, now = the nurse's Given }: 13:59 (before the 14:00 dose), 14:01 and 14:29 (after it, window open)
		String[][] cases = { { "2026-12-19T13:59", "2026-12-19T14:02" }, { "2026-12-19T14:01", "2026-12-19T14:02" },
		        { "2026-12-19T14:29", "2026-12-19T14:30" } };
		for (String[] c : cases) {
			String at = c[0];
			MarFixture g = new MarFixture();
			DrugOrder old = g.order(940, "Paracetamol 500 mg tablet", "500mg", "Every hour", 24d, "2026-12-19T11:33");
			DrugOrder n = g.order(941, old.getDrug().getName(), old.getDrug().getStrength(), null, null, at);
			n.setDrug(old.getDrug());
			n.setConcept(old.getConcept());
			n.setAsNeeded(false);
			n.setFrequency(old.getFrequency());
			n.setAction(Order.Action.RENEW);
			n.setPreviousOrder(old);
			old.setDateStopped(new Date(d(at).getTime() - 1000L));
			g.now = d(c[1]);
			MarDue.PatientList l = g.svc.getDueForPatient(g.patient, new Date(g.now.getTime() - 24 * 3600000L),
			    new Date(g.now.getTime() + 2 * 3600000L));
			MarSchedule.Slot s = null;
			for (MarDue.Item i : l.items) {
				if (i.order == n) {
					s = slot(i, "2026-12-19T14:00");
					assertEquals(at, 1, count(i, "2026-12-19T14:00"));
				}
			}
			assertEquals(at, MarSchedule.DUE_NOW, s.status);
			assertFalse(at, s.earlierOrder);
			assertNull(at, s.orderUuid);
			assertNull(at, s.sourceOrder);
			Encounter e = g.dose(n, MarConcepts.GIVEN, c[1], "2026-12-19T14:00");
			g.svc.checkSave(e);
			assertEquals(at, n.getUuid(), MarFixture.group(e).getOrder().getUuid());
			assertEquals(at, MarConcepts.ON_TIME, find(e, MarConcepts.TIMING).getValueCoded().getUuid());
		}
	}

	// ── frequency change ──────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void a_frequency_change_whose_times_skip_the_open_slot_still_keeps_it_once_on_the_new_order() {
		DrugOrder old = hourly(950);
		DrugOrder changed = revise(old, 951, "2026-12-19T15:03", Order.Action.REVISE);
		changed.setFrequency(frequency(f, "freq-951", "Every two hours", 12d)); // even hours: no 15:00
		f.now = d("2026-12-19T15:05");
		MarDue.Item i = item(changed);
		MarSchedule.Slot s = slot(i, "2026-12-19T15:00");
		assertFalse(s.earlierOrder);
		assertTrue(s.openAtRenewal);
		assertEquals(1, count(i, "2026-12-19T15:00"));
		Encounter e = f.dose(changed, MarConcepts.GIVEN, "2026-12-19T15:05", "2026-12-19T15:00");
		f.svc.checkSave(e);
		storedOn(e, changed);
		assertEquals(MarConcepts.ON_TIME, find(e, MarConcepts.TIMING).getValueCoded().getUuid());
	}

	@Test
	public void an_own_slot_within_half_an_interval_covers_the_open_slot_no_duplicate() {
		// every 8 h (06, 14, 22; window +/-60) changed at 14:10 to every 3 h (12, 15, 18): 15:00 is the dose
		DrugOrder old = f.order(960, "Paracetamol 500 mg tablet", "500mg", "Every eight hours", 3d, "2026-12-19T05:00");
		MarCarriedSlotDoseTest.orderNumber(old, "ORD-960");
		DrugOrder changed = revise(old, 961, "2026-12-19T14:10", Order.Action.REVISE);
		changed.setFrequency(frequency(f, "freq-961", "Every three hours", 8d));
		f.now = d("2026-12-19T14:12");
		MarDue.Item i = item(changed);
		assertNull("14:00 is not listed (no duplicate of the 15:00 dose)", slot(i, "2026-12-19T14:00"));
		MarSchedule.Slot own = slot(i, "2026-12-19T15:00");
		assertFalse("the changed order's own 15:00 slot is the dose", own == null || own.earlierOrder || own.openAtRenewal);
		Encounter e = f.dose(changed, MarConcepts.GIVEN, "2026-12-19T14:12", "2026-12-19T14:00");
		ValidationException x = expect(MarService.CODE_ORDER_NOT_ACTIVE, () -> f.svc.checkSave(e));
		assertEquals("Not recorded. The order was renewed or changed at 19 Dec 14:09: the 19 Dec 14:00 dose is now the "
		        + "19 Dec 15:00 dose of order ORD-961. Refresh the list and record it there.",
		    x.getErrors().getGlobalError().getDefaultMessage());
		// a dose given at 14:05 under the every-8-h order can still be charted on it (late entry)
		Encounter before = f.dose(changed, MarConcepts.GIVEN, "2026-12-19T14:05", "2026-12-19T14:00");
		f.svc.checkSave(before);
		storedOn(before, old);
	}

	static int carried(MarDue.Item i) {
		int n = 0;
		for (MarSchedule.Slot s : i.slots) {
			n += s.earlierOrder ? 1 : 0;
		}
		return n;
	}

	static int count(MarDue.Item i, String at) {
		int n = 0;
		for (MarSchedule.Slot s : i.slots) {
			n += s.scheduled.equals(d(at)) ? 1 : 0;
		}
		return n;
	}
}

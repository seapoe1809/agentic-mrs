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
import static org.openmrs.module.agenticmrsepisodes.api.impl.MarFixture.d;
import static org.openmrs.module.agenticmrsepisodes.api.impl.MarFixture.find;

import java.util.Date;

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
 * BUG-0361: after Change dose, a carried slot names the earlier order's dose (the phone shows and sends it) and a
 * late Given of that dose is accepted on the earlier order; a different dose is refused in words that name the
 * earlier order's dose. BUG-0362: after a change to as needed, no earlier slot is listed and none can be recorded.
 * Real MarServiceImpl with the real knowledgebase rules, synthetic data only. DRAFT rules (DEFERRED 2026-12-23).
 */
public class MarCarriedSlotDoseTest {

	final MarFixture f = new MarFixture();

	/** Order.setOrderNumber needs a running context (core 2.x); tests set the field directly. */
	static void orderNumber(org.openmrs.Order o, String n) {
		try {
			java.lang.reflect.Field fld = org.openmrs.Order.class.getDeclaredField("orderNumber");
			fld.setAccessible(true);
			fld.set(o, n);
		}
		catch (ReflectiveOperationException e) {
			throw new IllegalStateException(e);
		}
	}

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
		assertEquals(o.getUuid(), MarFixture.group(e).getOrder().getUuid());
	}

	/** VERIFY35 C: every hour from 11:33, nothing recorded; Change dose to 2 at 14:03 (or as needed). */
	DrugOrder[] changeDose(int id, Double newDose, boolean asNeeded) {
		DrugOrder old = f.order(id, "Paracetamol 500 mg tablet", "500mg", "Every hour", 24d, "2026-12-19T11:33");
		orderNumber(old, "ORD-" + id);
		DrugOrder n = f.order(id + 1, old.getDrug().getName(), old.getDrug().getStrength(), null, null,
		    "2026-12-19T14:03");
		orderNumber(n, "ORD-" + (id + 1));
		n.setDrug(old.getDrug());
		n.setConcept(old.getConcept());
		n.setFrequency(old.getFrequency());
		n.setAsNeeded(asNeeded);
		n.setDose(newDose);
		n.setAction(Order.Action.REVISE);
		n.setPreviousOrder(old);
		old.setDateStopped(new Date(d("2026-12-19T14:03").getTime() - 1000L));
		f.now = d("2026-12-19T14:05");
		return new DrugOrder[] { old, n };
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

	Encounter notGiven(DrugOrder named, String actual, String sched) {
		Encounter e = f.coded(f.dose(named, MarConcepts.NOT_GIVEN, actual, sched), MarConcepts.REASON_NOT_GIVEN,
		    MarConcepts.NG_OTHER);
		return f.text(e, MarConcepts.NOTE, "missed");
	}

	// ── BUG-0361 ───────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void a_carried_slot_names_the_earlier_order_and_its_dose() {
		DrugOrder[] o = changeDose(800, 2d, false);
		MarDue.Item i = item(o[1]);
		int carried = 0;
		for (MarSchedule.Slot s : i.slots) {
			if (s.earlierOrder) {
				carried++;
				assertSame(o[0], s.sourceOrder);
				assertEquals("ORD-800", s.orderNumber);
				assertEquals(Double.valueOf(1d), s.sourceOrder.getDose());
				assertEquals(f.tablet, s.sourceOrder.getDoseUnits());
				assertEquals(f.oral, s.sourceOrder.getRoute());
			} else {
				assertNull("own slot: the item's order (and dose) decides", s.sourceOrder);
			}
		}
		assertTrue("12:00, 13:00, 14:00 of the earlier order are carried", carried >= 2);
	}

	@Test
	public void late_given_of_the_earlier_dose_before_the_change_is_accepted_both_shapes() {
		DrugOrder[] o = changeDose(810, 2d, false);
		// the phone with slots[].order / slots[].dose: obs.order = the earlier order, dose 1
		Encounter b = f.numeric(f.dose(o[0], MarConcepts.GIVEN, "2026-12-19T13:05", "2026-12-19T13:00"),
		    MarConcepts.DOSE_GIVEN, 1d);
		f.svc.checkSave(b);
		storedOn(b, o[0]);
		assertTrue(warnings(b), warnings(b).contains("SLOT_OF_RENEWED_ORDER"));
		// the older phone body: obs.order = the changed order, dose 1 for the 12:00 slot
		Encounter a = f.text(f.numeric(f.dose(o[1], MarConcepts.GIVEN, "2026-12-19T12:05", "2026-12-19T12:00"),
		    MarConcepts.DOSE_GIVEN, 1d), MarConcepts.TIMING_REASON, "late");
		f.svc.checkSave(a);
		storedOn(a, o[0]);
	}

	@Test
	public void the_new_dose_on_a_carried_slot_is_refused_with_the_earlier_orders_dose_in_words() {
		DrugOrder[] o = changeDose(820, 2d, false);
		for (DrugOrder named : o) {
			Encounter e = f.numeric(f.dose(named, MarConcepts.GIVEN, "2026-12-19T13:05", "2026-12-19T13:00"),
			    MarConcepts.DOSE_GIVEN, 2d);
			ValidationException x = expect(MarService.CODE_DOSE, () -> f.svc.checkSave(e));
			assertEquals(x.getMessage(), "Not recorded. The dose given (2) is not the dose of the earlier order ORD-820 "
			        + "(1 Tablet, Oral administration) for the 19 Dec 13:00 dose. This dose was due before the order was "
			        + "changed: record the earlier order's dose, or ask the prescriber.",
			    x.getErrors().getGlobalError().getDefaultMessage());
		}
	}

	@Test
	public void an_own_slot_keeps_the_ordered_dose_words() {
		DrugOrder[] o = changeDose(830, 2d, false);
		f.now = d("2026-12-19T15:05");
		Encounter e = f.numeric(f.dose(o[1], MarConcepts.GIVEN, "2026-12-19T15:05", "2026-12-19T15:00"),
		    MarConcepts.DOSE_GIVEN, 1d);
		ValidationException x = expect(MarService.CODE_DOSE, () -> f.svc.checkSave(e));
		assertTrue(x.getMessage(), x.getMessage().contains("is not the ordered dose (2). A different dose needs a new"));
	}

	@Test
	public void dose_text_in_words() {
		DrugOrder[] o = changeDose(840, 2d, false);
		assertEquals("1 Tablet, Oral administration", MarServiceImpl.doseText(o[0]));
		o[0].setRoute(null);
		o[0].setDoseUnits(null);
		o[0].setDose(null);
		assertEquals("no set dose", MarServiceImpl.doseText(o[0]));
	}

	// ── BUG-0362 ───────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void after_a_change_to_as_needed_no_earlier_slot_is_listed_or_recordable() {
		DrugOrder[] o = changeDose(850, 1d, true);
		assertTrue("the list carries nothing onto an as-needed item", item(o[1]).slots.isEmpty());
		String words = "Not recorded. The 19 Dec 13:00 dose belongs to the earlier order ORD-850, which was changed to "
		        + "as needed at 19 Dec 14:02. Missed doses of the earlier schedule are not carried to an as-needed "
		        + "order. Ask the prescriber and record it in a note.";
		// (a) obs.order = the as-needed order (VERIFY35 N), (b) obs.order = the earlier order; Not given and Given
		for (DrugOrder named : o) {
			Encounter ng = notGiven(named, "2026-12-19T14:05", "2026-12-19T13:00");
			ValidationException x = expect(MarService.CODE_ORDER_NOT_ACTIVE, () -> f.svc.checkSave(ng));
			assertEquals(words, x.getErrors().getGlobalError().getDefaultMessage());
			Encounter g = f.dose(named, MarConcepts.GIVEN, "2026-12-19T13:05", "2026-12-19T13:00");
			expect(MarService.CODE_ORDER_NOT_ACTIVE, () -> f.svc.checkSave(g));
		}
	}
}

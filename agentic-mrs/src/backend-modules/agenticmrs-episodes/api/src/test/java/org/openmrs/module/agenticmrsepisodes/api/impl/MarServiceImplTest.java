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
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;
import static org.openmrs.module.agenticmrsepisodes.api.impl.MarFixture.d;
import static org.openmrs.module.agenticmrsepisodes.api.impl.MarFixture.find;

import java.util.Arrays;
import java.util.List;
import java.util.Map;

import org.junit.Test;
import org.openmrs.DrugOrder;
import org.openmrs.Encounter;
import org.openmrs.EncounterProvider;
import org.openmrs.EncounterType;
import org.openmrs.FreeTextDosingInstructions;
import org.openmrs.Location;
import org.openmrs.Obs;
import org.openmrs.Order;
import org.openmrs.TestOrder;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.api.MarService;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConcepts;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConfig;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarDue;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarSchedule;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarTestKb;

/**
 * R1-R15 (docs/design/proposals/mar.md §5, owner decisions 2026-12-19 in TASK-0074) and the TASK-0075 label check on
 * the real MarServiceImpl with the real knowledgebase rules. Dose records are shaped as the REST conversion leaves
 * them (obs group added to the encounter, members only in the group, obs.order on the group only, patient set after
 * the obs).
 */
public class MarServiceImplTest {

	final MarFixture f = new MarFixture();

	/** Twice daily paracetamol (08:00 / 20:00, ±60 min), started yesterday. Now = 08:10. */
	final DrugOrder bd = f.order(100, "Paracetamol 500 mg tablet", "500mg", "Twice daily", 2d, "2026-12-18T09:00");

	static void expect(String code, Runnable r) {
		try {
			r.run();
			fail("expected " + code);
		}
		catch (ValidationException e) {
			assertNotNull("ValidationException without errors: " + e.getMessage(), e.getErrors());
			assertEquals(e.getMessage(), code, e.getErrors().getGlobalError().getCode());
		}
	}

	static void expect403(Runnable r) {
		try {
			r.run();
			fail("expected 403");
		}
		catch (APIAuthenticationException expected) {
			// REST: 403 for a signed-in user
		}
	}

	Encounter givenOnTime() {
		return f.dose(bd, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
	}

	static String warnings(Encounter e) {
		Obs w = find(e, MarConcepts.WARNINGS);
		return w == null ? "" : w.getValueText();
	}

	// ── scope ──────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void other_types_voided_and_daemon_saves_are_untouched() {
		Encounter vitals = givenOnTime();
		EncounterType t = new EncounterType();
		t.setUuid("67a71486-1a54-468f-ac3e-7091a9a79584");
		vitals.setEncounterType(t);
		f.privileges.clear();
		f.svc.checkSave(vitals);
		Encounter voided = givenOnTime();
		voided.setVoided(true);
		f.svc.checkSave(voided);
		f.system = true;
		f.svc.checkSave(givenOnTime());
		assertTrue(f.calls.isEmpty());
	}

	@Test
	public void happy_path_scheduled_dose_on_time() {
		Encounter e = givenOnTime();
		f.svc.checkSave(e);
		assertEquals("lock the order row first, then a LOCKING read of the doses (R2)",
		    Arrays.asList("lock order-100", "records lock=true"), f.calls.subList(0, 2));
		assertEquals(MarConcepts.ON_TIME, find(e, MarConcepts.TIMING).getValueCoded().getUuid());
		assertEquals("server routes the dose to the ordered route", f.oral, find(e, MarConcepts.ROUTE_GIVEN).getValueCoded());
		assertEquals(MarConcepts.LABEL_NOT_DONE, find(e, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
		assertNull("no warnings, no warnings obs", find(e, MarConcepts.WARNINGS));
		EncounterProvider ep = e.getEncounterProviders().iterator().next();
		assertEquals("Administered by = the signed-in provider (R12)", f.myProvider, ep.getProvider());
		assertEquals(MarConcepts.ROLE_ADMINISTERED_BY, ep.getEncounterRole().getUuid());
		for (Obs m : MarFixture.group(e).getGroupMembers()) {
			assertEquals("every member carries obs.order", bd, m.getOrder());
			assertEquals(f.patient, m.getPerson());
			assertEquals(e.getEncounterDatetime(), m.getObsDatetime());
		}
		assertTrue(f.calls.contains("allergies"));
	}

	@Test
	public void privilege_config_and_concepts_are_required() {
		f.privileges.remove(MarConcepts.PRIV_ADMINISTER);
		expect403(() -> f.svc.checkSave(givenOnTime()));
		f.privileges.add(MarConcepts.PRIV_ADMINISTER);
		f.gps.remove(MarConfig.GP);
		expect(MarService.CODE_NOT_CONFIGURED, () -> f.svc.checkSave(givenOnTime()));
		f.gps.put(MarConfig.GP, "{\"broken\":true}");
		expect(MarService.CODE_NOT_CONFIGURED, () -> f.svc.checkSave(givenOnTime()));
		f.gps.put(MarConfig.GP, MarTestKb.json(null));
		f.concepts.remove(MarConcepts.LABEL_ENGINE);
		expect(MarService.CODE_NOT_CONFIGURED, () -> f.svc.checkSave(givenOnTime()));
	}

	@Test
	public void idempotent_retry_with_the_same_client_uuid() {
		Encounter e = givenOnTime();
		f.svc.checkSave(e);
		f.existingEncounterUuids.add(e.getUuid()); // the first save went through, the reply was lost
		Encounter retry = givenOnTime();
		retry.setUuid(e.getUuid());
		expect(MarService.CODE_ALREADY_SAVED, () -> f.svc.checkSave(retry));
	}

	@Test
	public void structure_one_group_known_fields_one_order_no_orders() {
		Encounter two = givenOnTime();
		Obs g2 = new Obs();
		g2.setConcept(f.concepts.get(MarConcepts.GROUP));
		g2.setOrder(bd);
		two.addObs(g2);
		expect(MarService.CODE_INVALID, () -> f.svc.checkSave(two));
		Encounter extra = givenOnTime();
		Obs other = new Obs();
		other.setConcept(f.concept("5089AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "Weight (kg)"));
		extra.addObs(other);
		expect(MarService.CODE_INVALID, () -> f.svc.checkSave(extra));
		Encounter dup = f.text(givenOnTime(), MarConcepts.NOTE, "a");
		f.text(dup, MarConcepts.NOTE, "b");
		expect(MarService.CODE_INVALID, () -> f.svc.checkSave(dup));
		Encounter noOrder = givenOnTime();
		MarFixture.group(noOrder).setOrder(null);
		expect(MarService.CODE_INVALID, () -> f.svc.checkSave(noOrder));
		DrugOrder other2 = f.order(101, "Ibuprofen 400 mg tablet", "400mg", "Twice daily", 2d, "2026-12-18T09:00");
		Encounter mixed = givenOnTime();
		find(mixed, MarConcepts.OUTCOME).setOrder(other2);
		expect(MarService.CODE_INVALID, () -> f.svc.checkSave(mixed));
		Encounter withOrder = givenOnTime();
		withOrder.addOrder(new TestOrder());
		expect(MarService.CODE_INVALID, () -> f.svc.checkSave(withOrder));
		Encounter noOutcome = givenOnTime();
		Obs o = find(noOutcome, MarConcepts.OUTCOME);
		MarFixture.group(noOutcome).removeGroupMember(o);
		expect(MarService.CODE_INVALID, () -> f.svc.checkSave(noOutcome));
	}

	// ── R1 active order ────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void r1_active_drug_order_of_this_patient_only() {
		bd.setDateStopped(d("2026-12-19T07:00")); // stopped (core sets this field on discontinue)
		expect(MarService.CODE_ORDER_NOT_ACTIVE, () -> f.svc.checkSave(givenOnTime()));
		bd.setDateStopped(null);
		bd.setVoided(true);
		expect(MarService.CODE_ORDER_NOT_ACTIVE, () -> f.svc.checkSave(givenOnTime()));
		bd.setVoided(false);
		bd.setPatient(f.patient(2, "Zzother", "Testpatient", "10003T-1", "1990-01-01T00:00"));
		expect(MarService.CODE_ORDER_NOT_ACTIVE, () -> f.svc.checkSave(givenOnTime()));
		bd.setPatient(f.patient);
		f.objects.remove("order-100"); // not a DrugOrder (lockDrugOrder finds none)
		expect(MarService.CODE_ORDER_NOT_ACTIVE, () -> f.svc.checkSave(givenOnTime()));
		f.objects.put("order-100", bd);
		bd.setDateActivated(d("2026-12-19T08:05")); // late entry before the order started
		Encounter early = f.dose(bd, MarConcepts.NOT_GIVEN, "2026-12-19T08:00", "2026-12-19T20:00");
		f.coded(early, MarConcepts.REASON_NOT_GIVEN, MarConcepts.NG_REFUSED);
		expect(MarService.CODE_ORDER_NOT_ACTIVE, () -> f.svc.checkSave(early));
	}

	/**
	 * TASK-0078: a nurse's Request stop, cosigned by the doctor at 12:00, is a core DISCONTINUE order (the cosigning
	 * doctor as orderer, previousOrder = bd), and core sets bd's date stopped, exactly as a direct Stop does. The dose
	 * guard reads only that field (the DISCONTINUE row is not returned by the active-order query), so the 20:00 slot
	 * is no longer due and a dose for it is refused.
	 */
	@Test
	public void task0078_slots_after_a_cosigned_stop_are_no_longer_due() {
		MarDue.PatientList before = f.svc.getDueForPatient(f.patient, d("2026-12-19T00:00"), d("2026-12-20T00:00"));
		boolean due20 = false;
		for (MarDue.Item i : before.items) {
			for (MarSchedule.Slot s : i.slots) {
				due20 |= i.order == bd && s.scheduled.equals(d("2026-12-19T20:00"));
			}
		}
		assertTrue("20:00 is due before the stop", due20);
		DrugOrder stop = new DrugOrder(900); // what the cosign creates (never in the active-order list)
		stop.setAction(Order.Action.DISCONTINUE);
		stop.setPreviousOrder(bd);
		stop.setPatient(f.patient);
		stop.setDateActivated(d("2026-12-19T12:00"));
		stop.setOrderReasonNonCoded("Patient refused");
		bd.setDateStopped(d("2026-12-19T12:00")); // core's discontinue of the previous order
		MarDue.PatientList after = f.svc.getDueForPatient(f.patient, d("2026-12-19T00:00"), d("2026-12-20T00:00"));
		for (MarDue.Item i : after.items) {
			for (MarSchedule.Slot s : i.slots) {
				assertFalse("no slot after the cosigned stop: " + s.scheduled, i.order == bd
				        && !s.scheduled.before(d("2026-12-19T12:00")));
			}
		}
		f.now = d("2026-12-19T20:05");
		expect(MarService.CODE_ORDER_NOT_ACTIVE,
		    () -> f.svc.checkSave(f.dose(bd, MarConcepts.GIVEN, "2026-12-19T20:05", "2026-12-19T20:00")));
	}

	@Test
	public void visit_is_required() {
		Encounter e = givenOnTime();
		e.setVisit(null);
		expect(MarService.CODE_INVALID, () -> f.svc.checkSave(e));
	}

	// ── R2 / R3 duplicates and intervals ───────────────────────────────────────────────────────────────────────

	@Test
	public void r2_one_given_per_slot_with_who_and_when() {
		f.record(bd, MarConcepts.GIVEN, "2026-12-19T08:02", "2026-12-19T08:00", 11);
		try {
			f.svc.checkSave(givenOnTime());
			fail("duplicate");
		}
		catch (ValidationException e) {
			assertEquals(MarService.CODE_DUPLICATE, e.getErrors().getGlobalError().getCode());
			assertTrue(e.getMessage(), e.getMessage().contains("19 Dec 08:02 by Ravi Nurse"));
		}
		Encounter ng = f.dose(bd, MarConcepts.NOT_GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		f.coded(ng, MarConcepts.REASON_NOT_GIVEN, MarConcepts.NG_REFUSED);
		expect(MarService.CODE_DUPLICATE, () -> f.svc.checkSave(ng));
	}

	@Test
	public void r2_given_after_not_given_for_the_same_slot_is_allowed() {
		f.record(bd, MarConcepts.NOT_GIVEN, "2026-12-19T07:40", "2026-12-19T08:00", 11);
		f.svc.checkSave(givenOnTime());
	}

	@Test
	public void r3_minimum_interval_and_not_due_yet() {
		f.now = d("2026-12-19T15:00");
		f.record(bd, MarConcepts.GIVEN, "2026-12-19T13:00", "2026-12-19T08:00", 11); // late morning dose
		Encounter evening = f.dose(bd, MarConcepts.GIVEN, "2026-12-19T15:00", "2026-12-19T20:00");
		f.text(evening, MarConcepts.TIMING_REASON, "Going to theatre");
		expect(MarService.CODE_TOO_SOON, () -> f.svc.checkSave(evening));
		Encounter tomorrow = f.dose(bd, MarConcepts.GIVEN, "2026-12-19T13:30", "2026-12-20T08:00");
		expect(MarService.CODE_NOT_DUE, () -> f.svc.checkSave(tomorrow)); // tomorrow's 08:00 slot is not due yet
		f.now = d("2026-12-19T13:55");
		f.rows.clear();
		Encounter notDue = f.dose(bd, MarConcepts.GIVEN, "2026-12-19T13:50", "2026-12-19T20:00");
		f.text(notDue, MarConcepts.TIMING_REASON, "x");
		expect(MarService.CODE_NOT_DUE, () -> f.svc.checkSave(notDue));
	}

	@Test
	public void scheduled_dose_needs_a_real_slot() {
		expect(MarService.CODE_INVALID, () -> f.svc.checkSave(f.dose(bd, MarConcepts.GIVEN, "2026-12-19T08:10", null)));
		expect(MarService.CODE_INVALID,
		    () -> f.svc.checkSave(f.dose(bd, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T09:00")));
	}

	@Test
	public void prn_interval_indication_and_no_slot() {
		DrugOrder prn = f.order(102, "Ondansetron 4 mg tablet", "4mg", "Every six hours", 4d, "2026-12-18T09:00");
		prn.setAsNeeded(true);
		f.record(prn, MarConcepts.GIVEN, "2026-12-19T04:00", null, 11);
		Encounter e = f.dose(prn, MarConcepts.GIVEN, "2026-12-19T08:10", null);
		expect(MarService.CODE_REASON, () -> f.svc.checkSave(e)); // indication required
		f.text(e, MarConcepts.GIVEN_FOR, "Nausea");
		try {
			f.svc.checkSave(e);
			fail("too soon");
		}
		catch (ValidationException x) {
			assertEquals(MarService.CODE_TOO_SOON, x.getErrors().getGlobalError().getCode());
			assertTrue(x.getMessage(), x.getMessage().contains("Next allowed from 19 Dec 10:00"));
		}
		f.now = d("2026-12-19T10:05");
		Encounter later = f.text(f.dose(prn, MarConcepts.GIVEN, "2026-12-19T10:05", null), MarConcepts.GIVEN_FOR, "Nausea");
		f.svc.checkSave(later);
		assertNull("PRN doses have no timing", find(later, MarConcepts.TIMING));
		Encounter withSlot = f.text(f.dose(prn, MarConcepts.GIVEN, "2026-12-19T10:05", "2026-12-19T12:00"),
		    MarConcepts.GIVEN_FOR, "Nausea");
		expect(MarService.CODE_INVALID, () -> f.svc.checkSave(withSlot));
	}

	@Test
	public void stat_one_time_dose_once_only() {
		DrugOrder stat = f.order(103, "Ceftriaxone 1 g injection", "1 g", null, null, "2026-12-19T07:50");
		stat.setUrgency(Order.Urgency.STAT);
		stat.setRoute(f.iv);
		f.svc.checkSave(f.dose(stat, MarConcepts.GIVEN, "2026-12-19T08:05", null));
		f.record(stat, MarConcepts.GIVEN, "2026-12-19T08:05", null, 10);
		expect(MarService.CODE_DUPLICATE, () -> f.svc.checkSave(f.dose(stat, MarConcepts.GIVEN, "2026-12-19T08:10", null)));
	}

	// ── R5 window ──────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void r5_late_and_early_need_a_reason_and_are_stored() {
		f.now = d("2026-12-19T09:20");
		Encounter late = f.dose(bd, MarConcepts.GIVEN, "2026-12-19T09:20", "2026-12-19T08:00");
		expect(MarService.CODE_TIMING_REASON, () -> f.svc.checkSave(late));
		f.text(late, MarConcepts.TIMING_REASON, "Patient was in X-ray");
		f.svc.checkSave(late);
		assertEquals(MarConcepts.LATE, find(late, MarConcepts.TIMING).getValueCoded().getUuid());
		assertTrue(warnings(late).contains("LATE"));
		f.now = d("2026-12-19T18:30");
		Encounter early = f.dose(bd, MarConcepts.GIVEN, "2026-12-19T18:30", "2026-12-19T20:00");
		expect(MarService.CODE_TIMING_REASON, () -> f.svc.checkSave(early));
		f.text(early, MarConcepts.TIMING_REASON, "Discharge home");
		f.svc.checkSave(early);
		assertEquals(MarConcepts.EARLY, find(early, MarConcepts.TIMING).getValueCoded().getUuid());
	}

	@Test
	public void r5_late_close_to_the_next_dose_warns() {
		f.now = d("2026-12-19T15:00");
		Encounter late = f.dose(bd, MarConcepts.GIVEN, "2026-12-19T15:00", "2026-12-19T08:00");
		f.text(late, MarConcepts.TIMING_REASON, "Missed on the round");
		f.svc.checkSave(late);
		assertTrue(warnings(late), warnings(late).contains("NEXT_DOSE_SOON"));
		assertTrue(warnings(late).contains("RECORDED_LATE") == false); // recorded at the time given
	}

	@Test
	public void client_sent_timing_and_warnings_are_never_trusted() {
		f.now = d("2026-12-19T09:30");
		Encounter e = f.dose(bd, MarConcepts.GIVEN, "2026-12-19T09:30", "2026-12-19T08:00");
		f.coded(e, MarConcepts.TIMING, MarConcepts.ON_TIME);
		f.text(e, MarConcepts.WARNINGS, "NONE");
		f.coded(e, MarConcepts.LABEL_RESULT, MarConcepts.LABEL_MATCH);
		f.text(e, MarConcepts.TIMING_REASON, "Busy");
		f.svc.checkSave(e);
		assertEquals(MarConcepts.LATE, find(e, MarConcepts.TIMING).getValueCoded().getUuid());
		assertFalse(warnings(e).contains("NONE"));
		assertEquals(MarConcepts.LABEL_NOT_DONE, find(e, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
	}

	// ── R6 allergy (owner: soft stop, 3 reasons) ────────────────────────────────────────────────────────────────

	@Test
	public void r6_allergy_match_needs_one_of_three_reasons() {
		f.allergy(bd.getConcept());
		Encounter e = givenOnTime();
		expect(MarService.CODE_ALLERGY, () -> f.svc.checkSave(e));
		f.coded(e, MarConcepts.ALLERGY_OVERRIDE, MarConcepts.ALLERGY_WILL_MONITOR);
		f.svc.checkSave(e);
		assertTrue(warnings(e).contains("ALLERGY_MATCH"));
		Encounter other = f.coded(givenOnTime(), MarConcepts.ALLERGY_OVERRIDE, MarConcepts.ALLERGY_OTHER);
		expect(MarService.CODE_ALLERGY, () -> f.svc.checkSave(other));
		f.text(other, MarConcepts.ALLERGY_OVERRIDE_NOTE, "Rash only, prescriber aware");
		f.svc.checkSave(other);
		Encounter wrong = f.coded(givenOnTime(), MarConcepts.ALLERGY_OVERRIDE, MarConcepts.NG_REFUSED);
		expect(MarService.CODE_ALLERGY, () -> f.svc.checkSave(wrong));
		Encounter before = f.coded(givenOnTime(), MarConcepts.ALLERGY_OVERRIDE, MarConcepts.ALLERGY_RECEIVED_BEFORE);
		f.svc.checkSave(before);
	}

	@Test
	public void r6_allergy_class_match_and_unknown_status() {
		DrugOrder amox = f.order(104, "Amoxicillin 500 mg capsule", "500mg", "Thrice daily", 3d, "2026-12-18T09:00");
		f.allergy(f.concept("penicillin-concept", "Penicillin"));
		Encounter e = f.dose(amox, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		try {
			f.svc.checkSave(e);
			fail("class match");
		}
		catch (ValidationException x) {
			assertTrue(x.getMessage(), x.getMessage().contains("Penicillin (penicillins)"));
		}
		MarFixture g = new MarFixture();
		DrugOrder o = g.order(100, "Paracetamol 500 mg tablet", "500mg", "Twice daily", 2d, "2026-12-18T09:00");
		g.allergies = new org.openmrs.Allergies(); // status Unknown
		Encounter u = g.dose(o, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		g.svc.checkSave(u);
		assertTrue(warnings(u).contains("ALLERGIES_NOT_RECORDED"));
	}

	// ── R8 children ────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void r8_child_needs_a_recent_weight_soft_or_hard_for_high_alert() {
		f.patient.setBirthdate(d("2021-06-01T00:00")); // 5 years
		Encounter e = givenOnTime();
		expect(MarService.CODE_PAED_WEIGHT, () -> f.svc.checkSave(e));
		f.text(e, MarConcepts.OVERRIDE_REASON, "Scale broken, weight from yesterday's chart");
		f.svc.checkSave(e);
		assertTrue(warnings(e).contains("PAED_WEIGHT_MISSING"));
		f.weight(18.5, "2026-12-15T10:00");
		Encounter w = givenOnTime();
		f.svc.checkSave(w);
		assertEquals(18.5, find(w, MarConcepts.WEIGHT_USED).getValueNumeric(), 0);
		f.patient.setBirthdate(d("2026-06-01T00:00")); // infant: 7 days
		f.weight(7.2, "2026-12-10T10:00");
		Encounter old = givenOnTime();
		expect(MarService.CODE_PAED_WEIGHT, () -> f.svc.checkSave(old));
		DrugOrder insulin = f.order(105, "Insulin regular 100 units/mL injection", "100 units/mL", "Thrice daily", 3d,
		    "2026-12-18T09:00");
		insulin.setRoute(f.sc);
		Encounter hard = f.dose(insulin, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		f.text(hard, MarConcepts.OVERRIDE_REASON, "reason does not help");
		f.text(hard, MarConcepts.LABEL_EXTRACTED,
		    f.signed(insulin, "{\"drug_name\":\"Insulin regular\",\"strength\":{\"value\":100,\"unit\":\"units/mL\"}}"));
		expect(MarService.CODE_PAED_WEIGHT, () -> f.svc.checkSave(hard));
	}

	// ── R9 dose, R10 route, R11 time, R12 who ──────────────────────────────────────────────────────────────────

	@Test
	public void r9_dose_must_be_the_ordered_dose() {
		Encounter e = f.numeric(givenOnTime(), MarConcepts.DOSE_GIVEN, 2d);
		expect(MarService.CODE_DOSE, () -> f.svc.checkSave(e));
		Encounter none = givenOnTime();
		MarFixture.group(none).removeGroupMember(find(none, MarConcepts.DOSE_GIVEN));
		expect(MarService.CODE_DOSE, () -> f.svc.checkSave(none));
		bd.setDosingType(FreeTextDosingInstructions.class);
		bd.setDose(null);
		bd.setDosingInstructions("1-2 tablets as directed");
		Encounter free = f.numeric(f.dose(bd, MarConcepts.GIVEN, "2026-12-19T08:10", null), MarConcepts.DOSE_GIVEN, 2d);
		f.svc.checkSave(free);
		assertTrue(warnings(free).contains("FREE_TEXT_DOSE"));
		assertTrue(warnings(free).contains("NO_SET_TIMES"));
	}

	@Test
	public void r10_route_change_reason_and_iv_hard_stop() {
		bd.setRoute(f.im);
		Encounter toIv = f.coded(givenOnTime(), MarConcepts.ROUTE_GIVEN, "160242AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
		f.text(toIv, MarConcepts.OVERRIDE_REASON, "no IM site");
		expect(MarService.CODE_ROUTE, () -> f.svc.checkSave(toIv));
		Encounter toSc = f.coded(givenOnTime(), MarConcepts.ROUTE_GIVEN, "160245AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
		expect(MarService.CODE_ROUTE, () -> f.svc.checkSave(toSc));
		f.text(toSc, MarConcepts.OVERRIDE_REASON, "Low muscle mass");
		f.svc.checkSave(toSc);
		assertTrue(warnings(toSc).contains("ROUTE_CHANGED"));
	}

	@Test
	public void r11_time_bounds_and_recorded_late() {
		f.now = d("2026-12-19T07:00");
		expect(MarService.CODE_TIME, () -> f.svc.checkSave(givenOnTime())); // in the future
		f.now = d("2026-12-20T09:00");
		expect(MarService.CODE_TIME, () -> f.svc.checkSave(givenOnTime())); // > 24 h back
		f.now = d("2026-12-19T10:00");
		Encounter e = givenOnTime(); // given 08:10, recorded 10:00
		f.svc.checkSave(e);
		assertTrue(warnings(e).contains("RECORDED_LATE"));
	}

	@Test
	public void r12_administered_by_is_always_the_signed_in_provider() {
		Encounter someoneElse = f.provider(givenOnTime(), f.otherNurse, f.administeredBy);
		expect(MarService.CODE_WHO, () -> f.svc.checkSave(someoneElse));
		Encounter mine = f.provider(givenOnTime(), f.myProvider, f.administeredBy);
		f.svc.checkSave(mine);
		assertEquals(1, mine.getEncounterProviders().size());
		org.openmrs.EncounterRole clinician = new org.openmrs.EncounterRole();
		clinician.setUuid("a0b03050-c99b-11e0-9572-0800200c9a66");
		Encounter odd = f.provider(givenOnTime(), f.otherNurse, clinician);
		expect(MarService.CODE_WHO, () -> f.svc.checkSave(odd));
		f.providersOf.get(10).clear();
		expect(MarService.CODE_WHO, () -> f.svc.checkSave(givenOnTime()));
	}

	// ── second check modes + the AI label check (TASK-0075) ────────────────────────────────────────────────────

	DrugOrder insulin() {
		DrugOrder o = f.order(106, "Insulin regular 100 units/mL injection", "100 units/mL", "Thrice daily", 3d,
		    "2026-12-18T09:00");
		o.setRoute(f.sc);
		return o;
	}

	static final String INSULIN_LABEL = "{\"drug_name\":\"Insulin Regular (human)\",\"strength\":{\"value\":100,"
	        + "\"unit\":\"IU/mL\"},\"route\":\"subcutaneous\",\"legible\":true,\"engine\":\"medgemma\",\"model\":\"medgemma-2-4b\"}";

	@Test
	public void ai_label_default_high_alert_needs_a_label_check_before_given() {
		DrugOrder ins = insulin();
		Encounter e = f.dose(ins, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		expect(MarService.CODE_LABEL_REQUIRED, () -> f.svc.checkSave(e));
		f.text(e, MarConcepts.LABEL_EXTRACTED, f.signed(ins, INSULIN_LABEL));
		f.svc.checkSave(e);
		assertEquals(MarConcepts.LABEL_MATCH, find(e, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
		assertEquals("none", find(e, MarConcepts.LABEL_FIELDS).getValueText());
		assertEquals("medgemma / medgemma-2-4b", find(e, MarConcepts.LABEL_ENGINE).getValueText());
		assertTrue(warnings(e).contains("HIGH_ALERT"));
		assertTrue(warnings(e).contains("LABEL_MATCH"));
		String stored = find(e, MarConcepts.LABEL_EXTRACTED).getValueText();
		assertTrue("stored canonical signed label: " + stored, stored.startsWith("{\"drug_name\""));
		assertTrue("audit: nonce / iat / img stored, token not", stored.contains("\"nonce\"") && stored.contains("\"iat\"")
		        && stored.contains("\"img\"") && !stored.contains("token"));
		// optional for other drugs
		Encounter para = givenOnTime();
		f.svc.checkSave(para);
		assertEquals(MarConcepts.LABEL_NOT_DONE, find(para, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
	}

	@Test
	public void label_mismatch_soft_stop_never_trusts_a_client_match() {
		DrugOrder ins = insulin();
		Encounter e = f.dose(ins, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		f.text(e, MarConcepts.LABEL_EXTRACTED, f.signed(ins, INSULIN_LABEL.replace("100,", "1000,"))); // 10x
		f.coded(e, MarConcepts.LABEL_RESULT, MarConcepts.LABEL_MATCH); // a client "match" is ignored
		try {
			f.svc.checkSave(e);
			fail("mismatch");
		}
		catch (ValidationException x) {
			assertEquals(MarService.CODE_LABEL_MISMATCH, x.getErrors().getGlobalError().getCode());
			assertTrue(x.getMessage(), x.getMessage().contains("strength"));
		}
		f.coded(e, MarConcepts.LABEL_OVERRIDE, MarConcepts.LABEL_OVERRIDE_CHECKED);
		expect(MarService.CODE_LABEL_MISMATCH, () -> f.svc.checkSave(e)); // reason text needed too
		f.text(e, MarConcepts.LABEL_OVERRIDE_NOTE, "Photo of the outer box; vial checked by hand");
		f.svc.checkSave(e);
		assertEquals(MarConcepts.LABEL_MISMATCH, find(e, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
		assertEquals("mismatch: strength", find(e, MarConcepts.LABEL_FIELDS).getValueText());
	}

	@Test
	public void label_unreadable_needs_a_reason_and_bad_shapes_are_refused() {
		DrugOrder ins = insulin();
		Encounter e = f.dose(ins, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		f.text(e, MarConcepts.LABEL_EXTRACTED, f.signed(ins, "{\"legible\":false,\"engine\":\"medgemma\"}"));
		expect(MarService.CODE_LABEL_UNREADABLE, () -> f.svc.checkSave(e));
		f.text(e, MarConcepts.LABEL_OVERRIDE_NOTE, "Glare; checked the vial with the charge nurse");
		f.svc.checkSave(e);
		assertEquals(MarConcepts.LABEL_UNREADABLE, find(e, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
		// a signed label of a bad shape is not trusted: not_done (a high-alert Given then needs a photo or a reason)
		Encounter bad = f.dose(ins, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		f.text(bad, MarConcepts.LABEL_EXTRACTED, f.signed(ins, "{\"result\":\"match\"}"));
		expect(MarService.CODE_LABEL_REQUIRED, () -> f.svc.checkSave(bad));
	}

	@Test
	public void lasa_label_on_a_scheduled_dose_is_a_mismatch() {
		DrugOrder hz = f.order(107, "Hydralazine 25 mg tablet", "25mg", "Thrice daily", 3d, "2026-12-18T09:00");
		Encounter e = f.dose(hz, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		f.text(e, MarConcepts.LABEL_EXTRACTED, f.signed(hz, "{\"drug_name\":\"Hydroxyzine\",\"strength\":{\"value\":25,\"unit\":\"mg\"}}"));
		expect(MarService.CODE_LABEL_MISMATCH, () -> f.svc.checkSave(e));
	}

	@Test
	public void second_check_modes() {
		DrugOrder ins = insulin();
		f.gps.put(MarConfig.GP, MarTestKb.json(m -> mode(m, MarConfig.MODE_REQUIRED_FOR_HIGH_ALERT)));
		Encounter e = f.dose(ins, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		expect(MarService.CODE_SECOND_CHECK, () -> f.svc.checkSave(e));
		f.provider(e, f.otherNurse, f.secondChecker);
		f.svc.checkSave(e);
		Encounter self = f.provider(f.dose(ins, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00"), f.myProvider,
		    f.secondChecker);
		expect(MarService.CODE_SECOND_CHECK, () -> f.svc.checkSave(self));
		f.userPrivileges.get(11).clear();
		Encounter noPriv = f.provider(f.dose(ins, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00"),
		    f.otherNurse, f.secondChecker);
		expect(MarService.CODE_SECOND_CHECK, () -> f.svc.checkSave(noPriv));
		// owner decision: second check is NOT mandatory by default
		f.gps.put(MarConfig.GP, MarTestKb.json(m -> mode(m, MarConfig.MODE_OFF)));
		f.svc.checkSave(f.dose(ins, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00"));
		f.gps.put(MarConfig.GP, MarTestKb.json(m -> mode(m, MarConfig.MODE_OPTIONAL)));
		f.svc.checkSave(f.dose(ins, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00"));
	}

	@SuppressWarnings("unchecked")
	static void mode(Map<String, Object> m, String mode) {
		((Map<String, Object>) m.get("second_check")).put("mode", mode);
	}

	// ── not given / held ───────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void not_given_and_held_reasons() {
		Encounter ng = f.dose(bd, MarConcepts.NOT_GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		expect(MarService.CODE_REASON, () -> f.svc.checkSave(ng));
		f.coded(ng, MarConcepts.REASON_NOT_GIVEN, MarConcepts.HELD_PRESCRIBER); // a Held reason on Not given
		expect(MarService.CODE_REASON, () -> f.svc.checkSave(ng));
		Encounter ok = f.coded(f.dose(bd, MarConcepts.NOT_GIVEN, "2026-12-19T08:10", "2026-12-19T08:00"),
		    MarConcepts.REASON_NOT_GIVEN, MarConcepts.NG_REFUSED);
		f.svc.checkSave(ok);
		assertNull("no label / timing on a dose not given", find(ok, MarConcepts.LABEL_RESULT));
		assertNull(find(ok, MarConcepts.TIMING));
		Encounter other = f.coded(f.dose(bd, MarConcepts.HELD, "2026-12-19T08:10", "2026-12-19T08:00"),
		    MarConcepts.REASON_NOT_GIVEN, MarConcepts.HELD_OTHER);
		expect(MarService.CODE_REASON, () -> f.svc.checkSave(other));
		f.text(other, MarConcepts.NOTE, "BP 85/50, doctor informed");
		f.svc.checkSave(other);
		Encounter withDose = f.numeric(f.coded(f.dose(bd, MarConcepts.HELD, "2026-12-19T08:10", "2026-12-19T08:00"),
		    MarConcepts.REASON_NOT_GIVEN, MarConcepts.HELD_OBS_LIMITS), MarConcepts.DOSE_GIVEN, 1d);
		expect(MarService.CODE_INVALID, () -> f.svc.checkSave(withDose));
		Encounter noSlot = f.coded(f.dose(bd, MarConcepts.HELD, "2026-12-19T08:10", null), MarConcepts.REASON_NOT_GIVEN,
		    MarConcepts.HELD_OBS_LIMITS);
		expect(MarService.CODE_INVALID, () -> f.svc.checkSave(noSlot));
	}

	// ── R15 corrections ────────────────────────────────────────────────────────────────────────────────────────

	Encounter saved(Encounter e, int creatorPersonId, String created) {
		e.setEncounterId(++f.ids);
		e.setDateCreated(d(created));
		f.provider(e, f.providersOf.get(creatorPersonId).get(0), f.administeredBy);
		for (EncounterProvider ep : e.getEncounterProviders()) {
			ep.setEncounterProviderId(++f.ids);
		}
		for (Obs o : MarServiceImpl.allObs(e)) {
			o.setObsId(++f.ids);
		}
		f.store(e); // the row as the database holds it (SEC-1552 compares with this)
		return e;
	}

	@Test
	public void r15_records_are_never_edited() {
		Encounter e = saved(givenOnTime(), 10, "2026-12-19T08:10");
		f.svc.checkSave(e); // a re-save without changes (core does this) passes
		f.text(e, MarConcepts.NOTE, "edited later");
		expect(MarService.CODE_NO_EDIT, () -> f.svc.checkSave(e));
		Encounter p = saved(givenOnTime(), 10, "2026-12-19T08:10");
		f.provider(p, f.otherNurse, f.secondChecker);
		expect(MarService.CODE_NO_EDIT, () -> f.svc.checkSave(p));
		expect(MarService.CODE_NO_EDIT, () -> f.svc.refuse("restored (unvoided)"));
		f.system = true;
		f.svc.refuse("restored (unvoided)");
	}

	@Test
	public void r15_void_own_recent_with_administer_others_need_correct() {
		f.now = d("2026-12-19T08:20");
		Encounter own = saved(givenOnTime(), 10, "2026-12-19T08:10");
		f.svc.checkVoid(own, "Undone by the recorder within 10 minutes");
		expect(MarService.CODE_REASON, () -> f.svc.checkVoid(own, " "));
		Encounter others = saved(givenOnTime(), 11, "2026-12-19T08:10");
		expect403(() -> f.svc.checkVoid(others, "Entered in error"));
		f.now = d("2026-12-20T09:00");
		expect403(() -> f.svc.checkVoid(own, "Entered in error after a day"));
		f.privileges.add(MarConcepts.PRIV_CORRECT);
		f.svc.checkVoid(others, "Entered in error: wrong patient");
		f.svc.checkVoid(own, "Entered in error after a day");
	}

	// ── the mid-level supervisor rule (ADR 0016) does not apply to doses ───────────────────────────────────────

	@Test
	public void midlevel_dose_records_need_no_supervisor() {
		SupervisorServiceImpl s = new SupervisorServiceImpl() {

			@Override
			protected String globalProperty(String name) {
				return MarConcepts.ENCOUNTER_TYPE; // even if an admin lists the type as a note type by mistake
			}
		};
		assertFalse(s.needsSupervisor(givenOnTime()));
	}

	// ── the due list ───────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void due_list_for_a_patient() {
		DrugOrder prn = f.order(110, "Ondansetron 4 mg tablet", "4mg", "Every six hours", 4d, "2026-12-18T09:00");
		prn.setAsNeeded(true);
		DrugOrder stat = f.order(111, "Ceftriaxone 1 g injection", "1 g", null, null, "2026-12-19T07:50");
		stat.setUrgency(Order.Urgency.STAT);
		DrugOrder ins = insulin();
		f.record(bd, MarConcepts.GIVEN, "2026-12-19T08:05", "2026-12-19T08:00", 10);
		f.record(prn, MarConcepts.GIVEN, "2026-12-19T06:00", null, 11);
		MarDue.PatientList l = f.svc.getDueForPatient(f.patient, d("2026-12-19T00:00"), d("2026-12-19T23:59"));
		assertTrue(l.configured);
		assertEquals("ai_label", l.secondCheckMode);
		assertEquals(4, l.items.size());
		MarDue.Item b = l.items.get(0);
		assertEquals(Arrays.asList(MarSchedule.GIVEN, MarSchedule.LATER), statuses(b));
		assertEquals("Ravi Nurse", l.items.get(1).prn.last.by);
		assertEquals(d("2026-12-19T12:00"), l.items.get(1).prn.nextAllowedAt);
		assertEquals(Arrays.asList(MarSchedule.DUE_NOW), statuses(l.items.get(2))); // STAT 07:50, +30 min
		MarDue.Item i = l.items.get(3);
		assertTrue(i.highAlert);
		assertTrue(i.highAlertClasses.contains("insulin"));
		assertTrue("insulin is on the time-critical list (±30)", i.plan.timeCritical);
		assertEquals(30, i.plan.windowMinutes);
		assertEquals(Arrays.asList(MarSchedule.DUE_NOW, MarSchedule.LATER, MarSchedule.LATER), statuses(i));
		Map<String, Integer> counts = l.counts();
		assertEquals(Integer.valueOf(2), counts.get(MarSchedule.DUE_NOW));
		assertEquals(Integer.valueOf(1), counts.get(MarSchedule.PRN));
		assertTrue(l.flag(true));
		assertTrue(f.calls.contains("records lock=false"));
		assertFalse("the due list never locks or writes", f.calls.contains("records lock=true"));
	}

	static List<String> statuses(MarDue.Item i) {
		List<String> out = new java.util.ArrayList<String>();
		for (MarSchedule.Slot s : i.slots) {
			out.add(s.status);
		}
		return out;
	}

	@Test
	public void due_list_privileges_and_not_configured() {
		f.privileges.remove("Get Orders");
		expect403(() -> f.svc.getDueForPatient(f.patient, d("2026-12-19T00:00"), d("2026-12-19T23:59")));
		f.privileges.add("Get Orders");
		f.gps.remove(MarConfig.GP);
		MarDue.PatientList l = f.svc.getDueForPatient(f.patient, d("2026-12-19T00:00"), d("2026-12-19T23:59"));
		assertFalse(l.configured);
		assertTrue(l.items.isEmpty());
	}

	@Test
	public void due_list_flags_allergy_and_same_drug() {
		f.allergy(bd.getConcept());
		DrugOrder dup = f.order(112, "Paracetamol 650 mg tablet", "650mg", "Thrice daily", 3d, "2026-12-18T09:00");
		dup.setConcept(bd.getConcept());
		MarDue.PatientList l = f.svc.getDueForPatient(f.patient, d("2026-12-19T00:00"), d("2026-12-19T23:59"));
		assertTrue(l.items.get(0).allergyMatch);
		assertTrue(l.items.get(0).warnings.contains("SAME_DRUG_OTHER_ORDER"));
	}

	@Test
	public void ward_list_newest_adt_encounter_per_active_visit() {
		f.gps.put(MarService.GP_ADT_TYPES, "admission,transfer");
		f.gps.put(MarService.GP_DISCHARGE_TYPES, "discharge");
		Location bay = new Location(71);
		bay.setUuid("bay-uuid");
		f.ward.addChildLocation(bay);
		Location other = new Location(72);
		org.openmrs.Patient p2 = f.patient(2, "Zzward", "Testpatient", "10004T-2", "1970-01-01T00:00");
		org.openmrs.Patient p3 = f.patient(3, "Zzgone", "Testpatient", "10005T-3", "1970-01-01T00:00");
		f.adt.add(adt(1, f.patient, "transfer", bay)); // newest for visit 1: in a bay of the ward
		f.adt.add(adt(1, f.patient, "admission", other));
		f.adt.add(adt(2, p2, "admission", other)); // elsewhere
		f.adt.add(adt(3, p3, "discharge", f.ward)); // discharged
		f.adt.add(adt(3, p3, "admission", f.ward));
		List<MarDue.PatientList> l = f.svc.getDueForLocation(f.ward, d("2026-12-19T00:00"), d("2026-12-19T23:59"));
		assertEquals(1, l.size());
		assertEquals(f.patient, l.get(0).patient);
		f.privileges.remove("Get Patients");
		expect403(() -> f.svc.getDueForLocation(f.ward, d("2026-12-19T00:00"), d("2026-12-19T23:59")));
	}

	Encounter adt(int visitId, org.openmrs.Patient p, String type, Location at) {
		Encounter e = new Encounter();
		org.openmrs.Visit v = new org.openmrs.Visit(visitId);
		v.setPatient(p);
		e.setVisit(v);
		e.setPatient(p);
		EncounterType t = new EncounterType();
		t.setUuid(type);
		e.setEncounterType(t);
		e.setLocation(at);
		return e;
	}

	@Test
	public void the_record_conversion_from_sql_rows() {
		f.record(bd, MarConcepts.HELD, "2026-12-19T07:55", "2026-12-19T08:00", 11);
		Map<Integer, List<MarSchedule.Record>> m = f.svc.records(Arrays.asList(bd), false);
		MarSchedule.Record r = m.get(100).get(0);
		assertEquals(MarSchedule.HELD, r.outcome);
		assertEquals(d("2026-12-19T08:00"), r.scheduled);
		assertEquals("Ravi Nurse", r.by);
		assertTrue(r.uuid.startsWith("rec-"));
		assertEquals(d("2026-12-19T07:55"), r.actual);
	}

	// ── SEC-1551: a record only inside a Medication administration encounter of the order's patient ───────────

	@Test
	public void sec1551_records_are_read_only_from_this_patients_dose_encounters() {
		f.svc.checkSave(givenOnTime());
		assertEquals(1, f.recordQueries.size());
		assertEquals("encounter type = Medication administration", Integer.valueOf(74), f.recordQueries.get(0)[0]);
		assertEquals("the order's patient", f.patient.getPatientId(), f.recordQueries.get(0)[1]);
		f.objects.remove(MarConcepts.ENCOUNTER_TYPE);
		f.recordQueries.clear();
		f.svc.getDueForPatient(f.patient, d("2026-12-19T00:00"), d("2026-12-19T23:00"));
		assertTrue("no MAR type loaded = no records (never every encounter)", f.recordQueries.isEmpty());
	}

	EncounterType visitNote() {
		EncounterType t = new EncounterType();
		t.setUuid("d7151f82-c1f3-4152-a605-2f9ea7414a79");
		return t;
	}

	@Test
	public void sec1551_dose_fields_or_another_patients_order_outside_a_dose_are_refused() {
		Encounter fake = givenOnTime();
		fake.setEncounterType(visitNote()); // a Visit Note carrying a forged "Given" group
		expect(MarService.CODE_INVALID, () -> f.svc.checkEncounterSave(fake));
		// an ordinary note passes and is not a dose
		Encounter note = new Encounter();
		note.setEncounterType(visitNote());
		note.setPatient(f.patient);
		Obs plain = new Obs();
		plain.setConcept(f.oral);
		plain.setPerson(f.patient);
		note.addObs(plain);
		assertFalse(f.svc.checkEncounterSave(note));
		// pinned to another patient's order
		DrugOrder theirs = f.order(130, "Paracetamol 500 mg tablet", "500mg", "Twice daily", 2d, "2026-12-18T09:00");
		theirs.setPatient(f.patient(2, "Other", "Patient", "10003T-1", "1980-01-01T00:00"));
		plain.setOrder(theirs);
		expect(MarService.CODE_INVALID, () -> f.svc.checkEncounterSave(note));
		expect(MarService.CODE_INVALID, () -> f.svc.checkObsOutsideDose(plain));
		plain.setOrder(bd); // this patient's own order: fine
		f.svc.checkObsOutsideDose(plain);
		// POST /obs with the dose group into any encounter
		Obs group = MarFixture.group(givenOnTime());
		group.setEncounter(note);
		expect(MarService.CODE_INVALID, () -> f.svc.checkObsOutsideDose(group));
		Obs member = new Obs();
		member.setConcept(f.concepts.get(MarConcepts.OUTCOME));
		Obs holder = new Obs();
		holder.setConcept(f.oral);
		holder.addGroupMember(member);
		expect(MarService.CODE_INVALID, () -> f.svc.checkObsOutsideDose(holder));
		f.system = true;
		f.svc.checkObsOutsideDose(group);
	}

	// ── SEC-1552: a stored dose record is never edited or retyped ──────────────────────────────────────────────

	@Test
	public void sec1552_unchanged_resave_passes_any_change_is_refused() {
		Encounter e = saved(givenOnTime(), 10, "2026-12-19T08:10");
		assertTrue(f.svc.checkEncounterSave(e)); // core re-saves without changes
		e.setEncounterDatetime(d("2026-12-19T07:55")); // re-dating after the rules ran
		expect(MarService.CODE_NO_EDIT, () -> f.svc.checkEncounterSave(e));
		Encounter loc = saved(givenOnTime(), 10, "2026-12-19T08:10");
		loc.setLocation(new org.openmrs.Location(71));
		expect(MarService.CODE_NO_EDIT, () -> f.svc.checkEncounterSave(loc));
		Encounter dx = saved(givenOnTime(), 10, "2026-12-19T08:10");
		org.openmrs.Diagnosis diagnosis = new org.openmrs.Diagnosis();
		diagnosis.setVoided(false);
		dx.getDiagnoses().add(diagnosis);
		expect(MarService.CODE_NO_EDIT, () -> f.svc.checkEncounterSave(dx));
		Encounter ord = saved(givenOnTime(), 10, "2026-12-19T08:10");
		ord.addOrder(bd);
		expect(MarService.CODE_NO_EDIT, () -> f.svc.checkEncounterSave(ord));
	}

	@Test
	public void sec1552_member_edits_removals_and_void_by_save_are_refused() {
		Encounter dirty = saved(givenOnTime(), 10, "2026-12-19T08:10");
		find(dirty, MarConcepts.DOSE_GIVEN).setValueNumeric(2d); // Obs.isDirty()
		expect(MarService.CODE_NO_EDIT, () -> f.svc.checkEncounterSave(dirty));
		Encounter removed = saved(givenOnTime(), 10, "2026-12-19T08:10");
		find(removed, MarConcepts.DOSE_GIVEN).setVoided(true); // a member taken out
		expect(MarService.CODE_NO_EDIT, () -> f.svc.checkEncounterSave(removed));
		Encounter voided = saved(givenOnTime(), 10, "2026-12-19T08:10");
		voided.setVoided(true); // a void must go through voidEncounter (reason + correction rules)
		expect(MarService.CODE_NO_EDIT, () -> f.svc.checkEncounterSave(voided));
		Encounter prov = saved(givenOnTime(), 10, "2026-12-19T08:10");
		prov.getEncounterProviders().iterator().next().setProvider(f.otherNurse); // Administered by swapped
		expect(MarService.CODE_NO_EDIT, () -> f.svc.checkEncounterSave(prov));
	}

	@Test
	public void sec1552_retyping_out_of_or_into_the_dose_type_is_refused() {
		Encounter out = saved(givenOnTime(), 10, "2026-12-19T08:10"); // stored as Medication administration
		out.setEncounterType(visitNote());
		assertTrue("the stored type counts", f.svc.isDoseRecord(out));
		expect(MarService.CODE_NO_EDIT, () -> f.svc.checkEncounterSave(out));
		Encounter in = givenOnTime();
		in.setEncounterType(visitNote());
		saved(in, 10, "2026-12-19T08:10"); // stored as a Visit Note holding a forged group
		in.setEncounterType(f.marType); // then retyped into the MAR: R1-R15 never ran
		expect(MarService.CODE_NO_EDIT, () -> f.svc.checkEncounterSave(in));
		expect(MarService.CODE_NO_EDIT, () -> f.svc.checkSave(in));
		Encounter plain = new Encounter(4242);
		plain.setEncounterType(visitNote());
		assertFalse(f.svc.isDoseRecord(plain)); // nothing stored for it
	}

	// ── SEC-1553: the label check trusts only a verified gateway token ─────────────────────────────────────────

	DrugOrder ins() {
		return insulin();
	}

	@Test
	public void sec1553_unsigned_label_is_not_done_never_a_match() {
		Encounter e = f.dose(ins(), MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		f.text(e, MarConcepts.LABEL_EXTRACTED, INSULIN_LABEL); // loose fields copied from the due list
		expect(MarService.CODE_LABEL_REQUIRED, () -> f.svc.checkSave(e));
		f.text(e, MarConcepts.LABEL_OVERRIDE_NOTE, "Gateway down; label checked by hand");
		f.svc.checkSave(e); // proposal R7: skipping with a reason is recorded as not_done
		assertEquals(MarConcepts.LABEL_NOT_DONE, find(e, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
		assertTrue(warnings(e).contains("LABEL_TOKEN_INVALID"));
		assertNull("unverified label text is never stored", find(e, MarConcepts.LABEL_EXTRACTED));
		assertTrue(find(e, MarConcepts.LABEL_FIELDS).getValueText().contains("no signed token"));
		// not a 400 either for a non-JSON or a non-object value
		Encounter odd = f.text(givenOnTime(), MarConcepts.LABEL_EXTRACTED, "not json");
		f.svc.checkSave(odd);
		assertEquals(MarConcepts.LABEL_NOT_DONE, find(odd, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
	}

	@Test
	public void sec1553_replay_other_user_expired_or_bad_key_are_not_done() {
		String token = f.signed(ins(), INSULIN_LABEL);
		Encounter first = f.text(f.dose(ins(), MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00"),
		    MarConcepts.LABEL_EXTRACTED, token);
		f.svc.checkSave(first);
		assertEquals(MarConcepts.LABEL_MATCH, find(first, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
		f.rows.clear(); // (a later slot; the replayed token is the point)
		Encounter replay = f.text(f.dose(ins(), MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00"),
		    MarConcepts.LABEL_EXTRACTED, token);
		expect(MarService.CODE_LABEL_REQUIRED, () -> f.svc.checkSave(replay));
		String other = MarTokens.signed(INSULIN_LABEL, "someone-else", f.now.getTime() / 1000L, ins().getUuid(),
		    f.patient.getUuid());
		String old = MarTokens.signed(INSULIN_LABEL, f.me.getUuid(), f.now.getTime() / 1000L - 301,
		    ins().getUuid(), f.patient.getUuid());
		for (String t : new String[] { other, old }) {
			Encounter e = f.text(f.dose(ins(), MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00"),
			    MarConcepts.LABEL_EXTRACTED, t);
			expect(MarService.CODE_LABEL_REQUIRED, () -> f.svc.checkSave(e));
		}
		f.tokenKey = null; // not configured: every check is not_done
		Encounter nokey = f.text(f.dose(ins(), MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00"),
		    MarConcepts.LABEL_EXTRACTED, f.signed(ins(), INSULIN_LABEL));
		f.text(nokey, MarConcepts.LABEL_OVERRIDE_NOTE, "No label check on this ward yet");
		f.svc.checkSave(nokey);
		assertTrue(find(nokey, MarConcepts.LABEL_FIELDS).getValueText().contains("no signing key"));
	}

	@Test
	public void sec1553_a_refused_save_keeps_the_token_for_the_corrected_retry() {
		Encounter e = f.dose(ins(), MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		f.text(e, MarConcepts.LABEL_EXTRACTED, f.signed(ins(), INSULIN_LABEL.replace("100,", "1000,")));
		expect(MarService.CODE_LABEL_MISMATCH, () -> f.svc.checkSave(e));
		assertTrue("obs 118 still holds the token", find(e, MarConcepts.LABEL_EXTRACTED).getValueText().contains("token"));
		assertTrue("the nonce was released with the refused transaction", f.usedNonces.isEmpty());
	}

	@Test
	public void ai_down_never_blocks_care_high_alert_not_done_is_accepted_with_a_reason() {
		// orchestrator decision 2026-12-20: gateway down / no photo / invalid or expired token = not_done + reason
		Encounter e = f.dose(ins(), MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00"); // no obs 118 at all
		expect(MarService.CODE_LABEL_REQUIRED, () -> f.svc.checkSave(e)); // the reason is required
		f.text(e, MarConcepts.LABEL_OVERRIDE_NOTE, "Label check unavailable");
		f.svc.checkSave(e);
		assertEquals(MarConcepts.LABEL_NOT_DONE, find(e, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
		assertEquals("Label check unavailable", find(e, MarConcepts.LABEL_OVERRIDE_NOTE).getValueText());
		assertTrue(warnings(e).contains("HIGH_ALERT"));
		// an expired token: same path, never "match"
		String old = MarTokens.signed(INSULIN_LABEL, f.me.getUuid(), f.now.getTime() / 1000L - 600,
		    ins().getUuid(), f.patient.getUuid());
		Encounter late = f.text(f.dose(ins(), MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00"),
		    MarConcepts.LABEL_EXTRACTED, old);
		f.rows.clear();
		f.text(late, MarConcepts.LABEL_OVERRIDE_NOTE, "Label unreadable");
		f.svc.checkSave(late);
		assertEquals(MarConcepts.LABEL_NOT_DONE, find(late, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
		assertTrue(find(late, MarConcepts.LABEL_FIELDS).getValueText().contains("expired"));
	}

	// ── SEC-1563 (1.7.4): the token is bound to the dose's order and the encounter's patient ──────────────────────

	@Test
	public void sec1563_a_v2_token_for_this_order_and_patient_matches() {
		DrugOrder ins = ins();
		Encounter e = f.dose(ins, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		f.text(e, MarConcepts.LABEL_EXTRACTED, MarTokens.signed(INSULIN_LABEL, f.me.getUuid(), f.now.getTime() / 1000L,
		    ins.getUuid(), f.patient.getUuid()));
		f.svc.checkSave(e);
		assertEquals(MarConcepts.LABEL_MATCH, find(e, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
		assertTrue(warnings(e).contains("LABEL_MATCH"));
		assertTrue(!warnings(e).contains("LABEL_TOKEN_CONTEXT") && !warnings(e).contains("LABEL_TOKEN_INVALID"));
		assertEquals(1, f.usedNonces.size());
	}

	@Test
	public void sec1563_a_token_for_another_order_of_the_same_drug_is_not_done() {
		DrugOrder ins = ins();
		DrugOrder other = f.order(108, "Insulin regular 100 units/mL injection", "100 units/mL", "Thrice daily", 3d,
		    "2026-12-18T09:00");
		other.setRoute(f.sc);
		Encounter e = f.dose(ins, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		f.text(e, MarConcepts.LABEL_EXTRACTED, f.signed(other, INSULIN_LABEL)); // same drug + strength: would match
		expect(MarService.CODE_LABEL_REQUIRED, () -> f.svc.checkSave(e)); // high-alert: a photo or a reason
		f.text(e, MarConcepts.LABEL_OVERRIDE_NOTE, "Retook nothing; checked by hand");
		f.svc.checkSave(e);
		assertEquals(MarConcepts.LABEL_NOT_DONE, find(e, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
		assertTrue(warnings(e).contains("LABEL_TOKEN_CONTEXT"));
		assertTrue(!warnings(e).contains("LABEL_TOKEN_INVALID") && !warnings(e).contains("LABEL_MATCH"));
		assertTrue(find(e, MarConcepts.LABEL_FIELDS).getValueText().contains("another order"));
		assertNull("unverified label text is never stored", find(e, MarConcepts.LABEL_EXTRACTED));
		assertTrue("the nonce is not used by a mismatched dose", f.usedNonces.isEmpty());
	}

	@Test
	public void sec1563_a_token_for_another_patient_is_not_done() {
		DrugOrder ins = ins();
		Encounter e = f.dose(ins, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		f.text(e, MarConcepts.LABEL_EXTRACTED, MarTokens.signed(INSULIN_LABEL, f.me.getUuid(), f.now.getTime() / 1000L,
		    ins.getUuid(), "patient-2"));
		f.text(e, MarConcepts.LABEL_OVERRIDE_NOTE, "Label checked by hand");
		f.svc.checkSave(e);
		assertEquals(MarConcepts.LABEL_NOT_DONE, find(e, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
		assertTrue(warnings(e).contains("LABEL_TOKEN_CONTEXT"));
		assertTrue(find(e, MarConcepts.LABEL_FIELDS).getValueText().contains("another patient"));
		assertTrue(f.usedNonces.isEmpty());
		// a v2 token with no order / patient at all: the same
		Encounter none = f.dose(ins, MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		f.text(none, MarConcepts.LABEL_EXTRACTED, MarTokens.signed(INSULIN_LABEL, f.me.getUuid(),
		    f.now.getTime() / 1000L, null, null));
		f.text(none, MarConcepts.LABEL_OVERRIDE_NOTE, "Label checked by hand");
		f.svc.checkSave(none);
		assertEquals(MarConcepts.LABEL_NOT_DONE, find(none, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
		assertTrue(warnings(none).contains("LABEL_TOKEN_CONTEXT"));
	}

	@Test
	public void sec1563_a_v1_token_is_not_done_invalid() {
		Encounter e = f.dose(ins(), MarConcepts.GIVEN, "2026-12-19T08:10", "2026-12-19T08:00");
		f.text(e, MarConcepts.LABEL_EXTRACTED, MarTokens.signedV1(INSULIN_LABEL, f.me.getUuid(), f.now.getTime() / 1000L));
		expect(MarService.CODE_LABEL_REQUIRED, () -> f.svc.checkSave(e));
		f.text(e, MarConcepts.LABEL_OVERRIDE_NOTE, "Old app version");
		f.svc.checkSave(e);
		assertEquals(MarConcepts.LABEL_NOT_DONE, find(e, MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
		assertTrue(warnings(e).contains("LABEL_TOKEN_INVALID"));
		assertTrue(!warnings(e).contains("LABEL_TOKEN_CONTEXT"));
		assertTrue(find(e, MarConcepts.LABEL_FIELDS).getValueText().contains("version"));
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.Map;

import org.junit.Test;
import org.openmrs.Concept;
import org.openmrs.ConceptName;
import org.openmrs.Drug;
import org.openmrs.DrugOrder;
import org.openmrs.Location;
import org.openmrs.Patient;
import org.openmrs.PatientIdentifier;
import org.openmrs.PersonName;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.module.agenticmrsepisodes.api.MarService;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarDue;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarSchedule;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ObjectNotFoundException;

/** REST contract of GET /agenticmrs/mar (TASK-0074): uuid-only references, period rules, representation. */
public class MarControllerTest {

	final List<String> calls = new ArrayList<String>();

	final Date now = new Date(1766112000000L); // 2025-12-19T02:40Z, fixed

	RuntimeException failNext;

	final Patient patient = patient();

	final Location ward = new Location(70);

	{
		ward.setUuid("4b1c6e9a-0000-4000-8000-000000000070");
	}

	static Patient patient() {
		Patient p = new Patient(1);
		p.setUuid("2c0d6c47-0000-4000-8000-000000000001");
		p.addName(new PersonName("Zzmar", null, "Testpatient"));
		PatientIdentifier id = new PatientIdentifier();
		id.setIdentifier("10002T-4");
		id.setPreferred(true);
		p.addIdentifier(id);
		return p;
	}

	MarDue.PatientList list() {
		MarDue.PatientList l = new MarDue.PatientList();
		l.patient = patient;
		l.configured = true;
		l.from = new Date(now.getTime() - 3600000L);
		l.to = new Date(now.getTime() + 3600000L);
		l.now = now;
		l.secondCheckMode = "ai_label";
		MarDue.Item i = new MarDue.Item();
		DrugOrder o = new DrugOrder(5);
		o.setUuid("order-uuid");
		Drug d = new Drug(1);
		d.setName("Paracetamol 500 mg tablet");
		d.setStrength("500mg");
		o.setDrug(d);
		Concept c = new Concept(9);
		c.setUuid("concept-uuid");
		c.addName(new ConceptName("Paracetamol", Locale.ENGLISH));
		o.setConcept(c);
		o.setDose(1d);
		o.setDateActivated(new Date(now.getTime() - 86400000L));
		i.order = o;
		i.plan = new MarSchedule.Plan();
		i.plan.kind = MarSchedule.Kind.SCHEDULED;
		i.plan.key = "BD";
		i.plan.windowMinutes = 60;
		i.plan.intervalHours = 12;
		MarSchedule.Slot s = new MarSchedule.Slot();
		s.scheduled = now;
		s.windowStart = new Date(now.getTime() - 3600000L);
		s.windowEnd = new Date(now.getTime() + 3600000L);
		s.status = MarSchedule.GIVEN;
		s.record = new MarSchedule.Record("rec-1", MarSchedule.GIVEN, now, now, "Asha Nurse");
		i.slots.add(s);
		i.warnings.add("HIGH_ALERT");
		i.highAlert = true;
		l.items.add(i);
		return l;
	}

	final MarService service = (MarService) Proxy.newProxyInstance(getClass().getClassLoader(),
	    new Class<?>[] { MarService.class }, (proxy, method, args) -> {
		    calls.add(method.getName());
		    if (failNext != null) {
			    RuntimeException e = failNext;
			    failNext = null;
			    throw e;
		    }
		    if ("getDueForPatient".equals(method.getName())) {
			    calls.add("span=" + (((Date) args[2]).getTime() - ((Date) args[1]).getTime()));
			    return list();
		    }
		    if ("getDueForLocation".equals(method.getName())) {
			    return new ArrayList<MarDue.PatientList>(Arrays.asList(list()));
		    }
		    return null;
	    });

	final MarController controller = new MarController() {

		@Override
		protected MarService service() {
			return service;
		}

		@Override
		protected Patient findPatient(String uuid) {
			calls.add("findPatient " + uuid);
			return uuid.equals(patient.getUuid()) ? patient : null;
		}

		@Override
		protected Location findLocation(String uuid) {
			return uuid.equals(ward.getUuid()) ? ward : null;
		}

		@Override
		protected Date now() {
			return now;
		}
	};

	static void expect400(Runnable r, String needle) {
		try {
			r.run();
			fail("expected 400");
		}
		catch (IllegalRequestException e) {
			assertTrue(e.getMessage(), e.getMessage().contains(needle));
		}
	}

	@Test
	public void exactly_one_of_patient_or_location_as_uuid_strings() {
		expect400(() -> controller.due(null, null, null, null), "exactly one");
		expect400(() -> controller.due(patient.getUuid(), ward.getUuid(), null, null), "exactly one");
		expect400(() -> controller.due("{\"uuid\":\"x\"}", null, null, null), "must be a uuid string");
		expect400(() -> controller.due("abc' or 1=1", null, null, null), "must be a uuid string");
		assertFalse("never looked up", calls.contains("getDueForPatient"));
	}

	@Test
	public void period_rules() {
		expect400(() -> controller.due(patient.getUuid(), null, "yesterday", null), "ISO 8601");
		expect400(() -> controller.due(patient.getUuid(), null, "2025-12-19T10:00:00Z", "2025-12-19T09:00:00Z"),
		    "after");
		expect400(() -> controller.due(patient.getUuid(), null, "2025-12-19T00:00:00Z", "2025-12-23T00:00:00Z"),
		    "at most 72");
		controller.due(patient.getUuid(), null, null, null);
		assertTrue("default now -12 h .. +12 h", calls.contains("span=" + 24 * 3600000L));
		controller.due(patient.getUuid(), null, "2025-12-19T08:00:00.000+0530", "2025-12-19T20:00:00+05:30");
		assertTrue(calls.contains("span=" + 12 * 3600000L));
	}

	@Test
	public void unknown_patient_or_location_is_404_and_403_passes() {
		try {
			controller.due("2c0d6c47-0000-4000-8000-0000000000ff", null, null, null);
			fail("404");
		}
		catch (ObjectNotFoundException expected) {
			// 404
		}
		try {
			controller.due(null, "4b1c6e9a-0000-4000-8000-0000000000ff", null, null);
			fail("404");
		}
		catch (ObjectNotFoundException expected) {
			// 404
		}
		failNext = new APIAuthenticationException("Privilege required: Get Orders");
		try {
			controller.due(patient.getUuid(), null, null, null);
			fail("403");
		}
		catch (APIAuthenticationException expected) {
			// REST 403
		}
	}

	@Test
	@SuppressWarnings("unchecked")
	public void patient_representation() {
		SimpleObject r = controller.due(patient.getUuid(), null, null, null);
		assertEquals(patient.getUuid(), r.get("patient"));
		assertEquals(true, r.get("configured"));
		assertEquals("ai_label", r.get("secondCheckMode"));
		Map<String, Integer> counts = (Map<String, Integer>) r.get("counts");
		assertEquals(Integer.valueOf(1), counts.get("given"));
		List<Object> results = (List<Object>) r.get("results");
		SimpleObject item = (SimpleObject) results.get(0);
		assertEquals("order-uuid", item.get("order"));
		assertEquals("SCHEDULED", item.get("kind"));
		assertEquals("BD", item.get("scheduleKey"));
		assertEquals(Integer.valueOf(60), item.get("windowMinutes"));
		assertEquals(true, item.get("highAlert"));
		assertEquals(Arrays.asList("HIGH_ALERT"), item.get("warnings"));
		assertNull(item.get("prn"));
		SimpleObject drug = (SimpleObject) item.get("drug");
		assertEquals("Paracetamol 500 mg tablet", drug.get("display"));
		assertEquals("500mg", drug.get("strength"));
		assertEquals("Paracetamol", ((SimpleObject) item.get("concept")).get("display"));
		SimpleObject slot = (SimpleObject) ((List<Object>) item.get("slots")).get(0);
		assertEquals("given", slot.get("status"));
		assertEquals(MarController.iso(now), slot.get("scheduled"));
		SimpleObject rec = (SimpleObject) slot.get("record");
		assertEquals("rec-1", rec.get("uuid"));
		assertEquals("Asha Nurse", rec.get("by"));
	}

	@Test
	@SuppressWarnings("unchecked")
	public void ward_representation() {
		SimpleObject r = controller.due(null, ward.getUuid(), null, null);
		assertEquals(ward.getUuid(), r.get("location"));
		SimpleObject row = (SimpleObject) ((List<Object>) r.get("results")).get(0);
		SimpleObject p = (SimpleObject) row.get("patient");
		assertEquals(patient.getUuid(), p.get("uuid"));
		assertEquals("Zzmar Testpatient", p.get("display"));
		assertEquals("10002T-4", p.get("identifier"));
		assertEquals(false, row.get("highAlert")); // the only high-alert slot is already given
		assertTrue(((Map<String, Integer>) row.get("counts")).containsKey("overdue"));
	}
}

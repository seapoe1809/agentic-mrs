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
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.Test;
import org.openmrs.Concept;
import org.openmrs.Drug;
import org.openmrs.DrugOrder;
import org.openmrs.Order;
import org.openmrs.module.agenticmrsepisodes.MedReview;
import org.openmrs.module.agenticmrsepisodes.MedReviewItem;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;

/** TASK-0041 item 5: POSTed items become lines; unknown uuids / fields / shapes are 400; voided lines hidden. */
public class MedReviewResourceItemsTest {

	private final DrugOrder order = new DrugOrder(1);

	private final Drug drug = new Drug(2);

	private final MedReviewResource resource = new MedReviewResource() {

		@Override
		protected Order findOrder(String uuid) {
			return "o-1".equals(uuid) ? order : null;
		}

		@Override
		protected Drug findDrug(String uuid) {
			return "d-1".equals(uuid) ? drug : null;
		}

		@Override
		protected Concept findConcept(String uuid) {
			return null;
		}
	};

	private static Map<String, Object> map(Object... kv) {
		Map<String, Object> m = new LinkedHashMap<String, Object>();
		for (int i = 0; i < kv.length; i += 2) {
			m.put((String) kv[i], kv[i + 1]);
		}
		return m;
	}

	private void expect400(Object items, String fragment) {
		try {
			resource.setItems(new MedReview(), items);
			fail("expected 400: " + fragment);
		}
		catch (IllegalRequestException e) {
			assertTrue(e.getMessage(), e.getMessage().contains(fragment));
		}
	}

	@Test
	public void itemsBecomeLines() {
		MedReview r = new MedReview();
		List<Object> items = new ArrayList<Object>();
		items.add(map("order", "o-1", "status", "TAKING", "source", "PATIENT"));
		items.add(map("drug", map("uuid", "d-1"), "medicineName", "Amla", "doseText", "1 tsp", "prescriber", "OTC",
		    "status", "TAKING", "note", "since 2019"));
		resource.setItems(r, items);
		assertEquals(2, r.getItems().size());
		assertSame(order, r.getItems().get(0).getOrder());
		assertFalse(r.getItems().get(0).isOutside());
		MedReviewItem o = r.getItems().get(1);
		assertSame(drug, o.getDrug());
		assertEquals("Amla", o.getMedicineName());
		assertEquals("OTC", o.getPrescriber());
		assertSame(r, o.getReview());
	}

	@Test
	public void badItems() {
		expect400("x", "items must be a list");
		expect400(Arrays.asList("x"), "items[1] must be an object");
		expect400(Arrays.asList(map("order", "nope", "status", "TAKING")), "items[1].order nope not found");
		expect400(Arrays.asList(map("concept", "nope", "status", "TAKING")), "items[1].concept nope not found");
		expect400(Arrays.asList(map("dose", "1", "status", "TAKING")), "items[1].dose is not a field");
		expect400(Arrays.asList(map("medicineName", 5, "status", "TAKING")), "items[1].medicineName must be a string");
	}

	@Test
	public void voidedLinesHiddenUnlessReviewVoided() {
		MedReview r = new MedReview();
		MedReviewItem a = new MedReviewItem();
		a.setMedicineName("A");
		a.setStatus("TAKING");
		a.setVoided(false);
		MedReviewItem b = new MedReviewItem();
		b.setMedicineName("B");
		b.setStatus("TAKING");
		b.setVoided(true);
		r.addItem(a);
		r.addItem(b);
		r.setVoided(false);
		List<SimpleObject> out = resource.getItems(r);
		assertEquals(1, out.size());
		assertEquals("A", out.get(0).get("medicineName"));
		assertNull(out.get(0).get("order"));
		assertEquals(Boolean.TRUE, out.get(0).get("outside"));
		r.setVoided(true);
		assertEquals(2, resource.getItems(r).size());
	}
}

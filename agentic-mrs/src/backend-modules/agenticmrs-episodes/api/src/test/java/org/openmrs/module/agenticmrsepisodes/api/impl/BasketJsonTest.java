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

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

import org.junit.Test;
import org.openmrs.api.ValidationException;

/** TASK-0070: basket validation, the cosign rewrite and the edit diff. */
public class BasketJsonTest {

	@Test
	public void validate_fillsPatientAndAction_keepsCallerMapUntouched() {
		Map<String, Object> b = PendingOrderServiceImplTest.basket(1);
		b.remove("patient");
		@SuppressWarnings("unchecked")
		Map<String, Object> line = (Map<String, Object>) ((List<Object>) b.get("orders")).get(1);
		line.remove("action");
		Map<String, Object> v = BasketJson.validate(b, "pat-uuid", "visit-uuid");
		assertEquals("pat-uuid", v.get("patient"));
		assertEquals("NEW", ((Map<?, ?>) ((List<?>) v.get("orders")).get(1)).get("action"));
		assertFalse(b.containsKey("patient"));
	}

	@Test
	public void validate_refusals() {
		for (String[] kv : new String[][] { { "type", "referralorder" }, { "action", "DISCONTINUE" }, { "action", "RENEW" },
		        { "careSetting", null }, { "drug", null } }) {
			Map<String, Object> b = PendingOrderServiceImplTest.basket(1);
			@SuppressWarnings("unchecked")
			Map<String, Object> line = (Map<String, Object>) ((List<Object>) b.get("orders")).get(0);
			if (kv[1] == null) {
				line.remove(kv[0]);
			} else {
				line.put(kv[0], kv[1]);
			}
			try {
				BasketJson.validate(b, "pat-uuid", "visit-uuid");
				fail("expected 400 for " + Arrays.toString(kv));
			}
			catch (ValidationException expected) {
				// 400
			}
		}
		Map<String, Object> revise = PendingOrderServiceImplTest.basket(1);
		@SuppressWarnings("unchecked")
		Map<String, Object> line = (Map<String, Object>) ((List<Object>) revise.get("orders")).get(0);
		line.put("action", "revise");
		try {
			BasketJson.validate(revise, "pat-uuid", null);
			fail("REVISE needs previousOrder");
		}
		catch (ValidationException expected) {
			// 400
		}
		line.put("previousOrder", "old-order");
		assertEquals("REVISE", ((Map<?, ?>) ((List<?>) BasketJson.validate(revise, "pat-uuid", null).get("orders")).get(0))
		        .get("action"));
		try {
			BasketJson.validate(PendingOrderServiceImplTest.basket(1), "pat-uuid", "another-visit");
			fail("visit mismatch");
		}
		catch (ValidationException expected) {
			// 400
		}
	}

	@Test
	@SuppressWarnings("unchecked")
	public void forCosign_setsOrdererAndProviders_dropsServerKeys() {
		Map<String, Object> b = PendingOrderServiceImplTest.basket(1);
		Map<String, Object> out = BasketJson.forCosign(b, "pat-uuid", "visit-uuid", "doc", "nurse", "sub-role", "unknown");
		assertFalse(out.containsKey("uuid"));
		List<Map<String, Object>> eps = (List<Map<String, Object>>) out.get("encounterProviders");
		assertEquals(2, eps.size());
		assertEquals("doc", eps.get(0).get("provider"));
		assertEquals("clinician-role", eps.get(0).get("encounterRole"));
		assertEquals("nurse", eps.get(1).get("provider"));
		assertEquals("sub-role", eps.get(1).get("encounterRole"));
		for (Object o : (List<Object>) out.get("orders")) {
			Map<String, Object> m = (Map<String, Object>) o;
			assertEquals("doc", m.get("orderer"));
			assertEquals("pat-uuid", m.get("patient"));
			assertFalse(m.containsKey("uuid"));
		}
		b.remove("encounterProviders");
		out = BasketJson.forCosign(b, "pat-uuid", null, "doc", "doc", "sub-role", "unknown");
		eps = (List<Map<String, Object>>) out.get("encounterProviders");
		assertEquals(1, eps.size()); // a submitter who is the cosigner is not listed twice
		assertEquals("unknown", eps.get(0).get("encounterRole"));
	}

	@Test
	@SuppressWarnings("unchecked")
	public void diff_changedAddedRemoved() {
		Map<String, Object> a = PendingOrderServiceImplTest.basket(1);
		Map<String, Object> b = PendingOrderServiceImplTest.basket(1.0);
		assertTrue(BasketJson.isEmptyDiff(BasketJson.diff(a, b)));

		Map<String, Object> c = PendingOrderServiceImplTest.basket(1);
		List<Object> orders = (List<Object>) c.get("orders");
		((Map<String, Object>) orders.get(0)).put("frequency", "tds");
		((Map<String, Object>) orders.get(1)).put("concept", "lft"); // another test = removed + added
		orders.add(PendingOrderServiceImplTest.labLine());
		Map<String, Object> d = BasketJson.diff(a, c);
		List<Map<String, Object>> changed = (List<Map<String, Object>>) d.get("changed");
		assertEquals(1, changed.size());
		assertEquals("frequency", changed.get(0).get("field"));
		assertEquals("bd", changed.get(0).get("from"));
		assertEquals("tds", changed.get(0).get("to"));
		assertEquals(Arrays.asList(1, 2), d.get("added"));
		assertEquals(Arrays.asList(1), d.get("removed"));

		Map<String, Object> e = PendingOrderServiceImplTest.basket(1);
		((List<Object>) e.get("orders")).remove(1);
		assertEquals(Arrays.asList(1), BasketJson.diff(a, e).get("removed"));
		assertEquals(new ArrayList<Object>(), BasketJson.diff(a, e).get("added"));
	}

	@Test
	public void json_roundTrip() {
		Map<String, Object> b = PendingOrderServiceImplTest.basket(1);
		assertEquals(BasketJson.toJson(b), BasketJson.toJson(BasketJson.parse(BasketJson.toJson(b))));
		assertEquals(Arrays.asList("a", "b"), BasketJson.parseList("[\"a\",\"b\"]"));
		assertTrue(BasketJson.parseList(null).isEmpty());
	}
}

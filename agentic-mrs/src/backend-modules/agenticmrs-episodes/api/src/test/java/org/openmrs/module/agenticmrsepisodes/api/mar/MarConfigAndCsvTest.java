/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.mar;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;

import org.junit.Test;

/**
 * The knowledgebase file parses with the owner's decisions (CMS windows, default second check = AI label), invalid
 * content is refused (= not configured), and the Initializer rows carry exactly the uuids the module uses.
 */
public class MarConfigAndCsvTest {

	@Test
	public void knowledgebase_rules_as_approved() {
		MarConfig c = MarTestKb.config();
		assertEquals("Asia/Kolkata", c.zone.getId());
		assertEquals(30, c.windowTimeCritical);
		assertEquals(60, c.windowMoreThanDaily);
		assertEquals(120, c.windowDailyOrLess);
		assertEquals(MarConfig.MODE_AI_LABEL, c.secondCheckMode);
		assertEquals(4d, c.timeCriticalMoreOftenThanHours, 0);
		assertEquals("OD", c.frequencyMap.get("once daily"));
		assertEquals("q6h", c.frequencyMap.get("every six hours"));
		assertTrue(c.routeIn("intravenous", "160242AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"));
		assertTrue(c.oneTimeKeys.contains("STAT"));
		assertEquals(18, c.paedAgeYearsBelow);
		assertEquals(7, c.paedWeightDaysUnder1);
		assertTrue(c.allergyClasses.size() > 5);
		assertEquals("sulfate", c.labelSpelling.get("sulphate"));
	}

	@Test
	public void invalid_content_is_refused() {
		List<Consumer<Map<String, Object>>> bad = new ArrayList<Consumer<Map<String, Object>>>();
		bad.add(m -> m.put("timezone", "India"));
		bad.add(m -> m.remove("windows_minutes"));
		bad.add(m -> sub(m, "windows_minutes").put("time_critical", 0));
		bad.add(m -> sub(m, "second_check").put("mode", "two_nurses"));
		bad.add(m -> sub(m, "frequency_map").put("every five hours", "q5h"));
		bad.add(m -> sub(m, "standard_times").put("BD", Arrays.asList("8 am")));
		bad.add(m -> sub(m, "paediatric").remove("weight_concept"));
		for (Consumer<Map<String, Object>> b : bad) {
			try {
				MarConfig.parse(MarTestKb.json(b));
				fail("must refuse");
			}
			catch (IllegalArgumentException expected) {
				assertNotNull(expected.getMessage());
			}
		}
		for (String s : new String[] { null, "", "  ", "{", "[]" }) {
			try {
				MarConfig.parse(s);
				fail("must refuse " + s);
			}
			catch (IllegalArgumentException expected) {
				assertNotNull(expected.getMessage());
			}
		}
	}

	@SuppressWarnings("unchecked")
	static Map<String, Object> sub(Map<String, Object> m, String k) {
		return (Map<String, Object>) m.get(k);
	}

	// ── Initializer rows ───────────────────────────────────────────────────────────────────────────────────────

	static List<Map<String, String>> csv(String rel) {
		List<Map<String, String>> out = new ArrayList<Map<String, String>>();
		List<List<String>> rows = parseCsv(MarTestKb.read(rel));
		List<String> head = rows.get(0);
		for (List<String> r : rows.subList(1, rows.size())) {
			Map<String, String> m = new HashMap<String, String>();
			for (int i = 0; i < head.size(); i++) {
				m.put(head.get(i), i < r.size() ? r.get(i) : "");
			}
			out.add(m);
		}
		return out;
	}

	/** RFC 4180 subset: quoted fields with doubled quotes, LF line ends. */
	static List<List<String>> parseCsv(String text) {
		List<List<String>> rows = new ArrayList<List<String>>();
		List<String> row = new ArrayList<String>();
		StringBuilder f = new StringBuilder();
		boolean q = false;
		for (int i = 0; i < text.length(); i++) {
			char ch = text.charAt(i);
			if (q) {
				if (ch == '"' && i + 1 < text.length() && text.charAt(i + 1) == '"') {
					f.append('"');
					i++;
				} else if (ch == '"') {
					q = false;
				} else {
					f.append(ch);
				}
			} else if (ch == '"') {
				q = true;
			} else if (ch == ',') {
				row.add(f.toString());
				f.setLength(0);
			} else if (ch == '\n') {
				row.add(f.toString());
				f.setLength(0);
				rows.add(row);
				row = new ArrayList<String>();
			} else if (ch != '\r') {
				f.append(ch);
			}
		}
		if (f.length() > 0 || !row.isEmpty()) {
			row.add(f.toString());
			rows.add(row);
		}
		return rows;
	}

	static Map<String, Map<String, String>> byUuid(List<Map<String, String>> rows) {
		Map<String, Map<String, String>> m = new HashMap<String, Map<String, String>>();
		for (Map<String, String> r : rows) {
			m.put(r.get("Uuid"), r);
		}
		return m;
	}

	static Set<String> list(String v) {
		return new LinkedHashSet<String>(v == null || v.isEmpty() ? new ArrayList<String>() : Arrays.asList(v.split(";")));
	}

	@Test
	public void concepts_csv_matches_the_module() {
		Map<String, Map<String, String>> rows = byUuid(csv("docker/initializer/concepts/agenticmrs-mar.csv"));
		assertEquals(MarConcepts.ALL, new HashSet<String>(rows.keySet()));
		assertEquals("group members, in order", new ArrayList<String>(MarConcepts.MEMBERS),
		    new ArrayList<String>(list(rows.get(MarConcepts.GROUP).get("Members"))));
		assertEquals(new LinkedHashSet<String>(Arrays.asList(MarConcepts.GIVEN, MarConcepts.NOT_GIVEN, MarConcepts.HELD)),
		    list(rows.get(MarConcepts.OUTCOME).get("Answers")));
		Set<String> reasons = new LinkedHashSet<String>(MarConcepts.NOT_GIVEN_REASONS);
		reasons.addAll(MarConcepts.HELD_REASONS);
		assertEquals(reasons, list(rows.get(MarConcepts.REASON_NOT_GIVEN).get("Answers")));
		assertEquals(MarConcepts.ALLERGY_REASONS, list(rows.get(MarConcepts.ALLERGY_OVERRIDE).get("Answers")));
		assertEquals("Received before without reaction",
		    rows.get(MarConcepts.ALLERGY_RECEIVED_BEFORE).get("Short name:en"));
		assertEquals("Will monitor", rows.get(MarConcepts.ALLERGY_WILL_MONITOR).get("Short name:en"));
		assertEquals("Other (free text)", rows.get(MarConcepts.ALLERGY_OTHER).get("Short name:en"));
		assertEquals(new LinkedHashSet<String>(Arrays.asList(MarConcepts.LABEL_MATCH, MarConcepts.LABEL_MISMATCH,
		    MarConcepts.LABEL_UNREADABLE, MarConcepts.LABEL_NOT_DONE)), list(rows.get(MarConcepts.LABEL_RESULT).get("Answers")));
		Map<String, String> types = new HashMap<String, String>();
		types.put(MarConcepts.DOSE_GIVEN, "Numeric");
		types.put(MarConcepts.SCHEDULED_TIME, "Datetime");
		types.put(MarConcepts.WEIGHT_USED, "Numeric");
		types.put(MarConcepts.ROUTE_GIVEN, "Coded");
		types.put(MarConcepts.LABEL_EXTRACTED, "Text");
		for (Map.Entry<String, String> e : types.entrySet()) {
			assertEquals(e.getKey(), e.getValue(), rows.get(e.getKey()).get("Data type"));
		}
		Set<String> names = new HashSet<String>();
		for (Map<String, String> r : rows.values()) {
			assertTrue("unique fully specified name " + r.get("Fully specified name:en"),
			    names.add(r.get("Fully specified name:en").toLowerCase()));
		}
		assertTrue(MarTestKb.read("docker/initializer/concepts/agenticmrs-mar.csv").startsWith("Uuid,"));
		assertTrue(MarTestKb.read("docker/initializer/concepts/agenticmrs-mar.csv").split("\n")[0].endsWith("_order:9730"));
	}

	@Test
	public void encounter_type_roles_privileges_rows() {
		Map<String, String> et = byUuid(csv("docker/initializer/encountertypes/agenticmrs-encountertypes.csv"))
		        .get(MarConcepts.ENCOUNTER_TYPE);
		assertEquals("Medication administration", et.get("Name"));
		assertEquals(MarConcepts.PRIV_ADMINISTER, et.get("Edit privilege"));
		Map<String, Map<String, String>> roles = byUuid(csv("docker/initializer/encounterroles/agenticmrs-encounterroles.csv"));
		assertEquals("Administered by", roles.get(MarConcepts.ROLE_ADMINISTERED_BY).get("Name"));
		assertEquals("Second checker", roles.get(MarConcepts.ROLE_SECOND_CHECKER).get("Name"));
		Map<String, String> priv = new HashMap<String, String>();
		for (Map<String, String> r : csv("docker/initializer/privileges/agenticmrs-privileges.csv")) {
			priv.put(r.get("Privilege name"), r.get("Description"));
		}
		for (String p : new String[] { MarConcepts.PRIV_ADMINISTER, MarConcepts.PRIV_CORRECT }) {
			assertTrue(p, priv.containsKey(p));
			assertTrue(p + " description <= 250", priv.get(p).length() <= 250);
		}
	}
}

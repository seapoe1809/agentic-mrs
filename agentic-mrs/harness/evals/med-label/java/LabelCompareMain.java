/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.mar;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * TASK-0075 eval harness (SEC-1557): scores the med-label eval with the PRODUCTION decider, the module's
 * {@link MarLabelCheck} (compiled from the module source by harness/evals/med-label/java_compare.sh), with the real
 * knowledgebase config ({@link MarTestKb#config()}, as the MAR GP is built). Not part of the module.
 * <p>
 * stdin, one JSON object per line: {"id", "labelCheck": {..the object the dose save carries..}, "order":
 * {"drugNames": [], "ingredients": [] (combination products only), "strength": "text as Drug.strength",
 * "formNames": [], "routeNames": [], "patientNames": [[given, middle, family]], "patientIdentifiers": [],
 * "onDate": "YYYY-MM-DD"}}.
 * stdout, one line each: {"id", "result": match|mismatch|unreadable|invalid, "mismatched", "unreadable",
 * "notCompared", "error"}. "invalid" = parse() refused the labelCheck (the module would answer 400).
 */
public final class LabelCompareMain {

	private LabelCompareMain() {
	}

	@SuppressWarnings("unchecked")
	public static void main(String[] args) throws Exception {
		ObjectMapper om = new ObjectMapper();
		MarConfig c = MarTestKb.config();
		BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
		String line;
		while ((line = in.readLine()) != null) {
			if (line.trim().isEmpty()) {
				continue;
			}
			Map<String, Object> row = om.readValue(line, Map.class);
			Map<String, Object> out = new LinkedHashMap<String, Object>();
			out.put("id", row.get("id"));
			Map<String, Object> o = (Map<String, Object>) row.get("order");
			MarLabelCheck.OrderFacts f = new MarLabelCheck.OrderFacts();
			f.drugNames.addAll((List<String>) o.get("drugNames"));
			List<String> ingredients = (List<String>) o.get("ingredients");
			if (ingredients != null && !ingredients.isEmpty()) {
				try { // module >= 1.7.1 (SEC-1554 b): combination ingredients apart, one list of alternatives each
					java.lang.reflect.Field fi = MarLabelCheck.OrderFacts.class.getField("ingredients");
					List<List<String>> per = (List<List<String>>) fi.get(f);
					for (String i : ingredients) {
						per.add(new java.util.ArrayList<String>(java.util.Collections.singletonList(i)));
					}
				}
				catch (NoSuchFieldException e) { // module 1.7.0: ingredient names are order names (MarServiceImpl)
					f.drugNames.addAll(ingredients);
				}
			}
			f.strength = (String) o.get("strength");
			f.formNames.addAll((List<String>) o.get("formNames"));
			f.routeNames.addAll((List<String>) o.get("routeNames"));
			for (List<String> n : (List<List<String>>) o.get("patientNames")) {
				f.patientNames.add(n.toArray(new String[0]));
			}
			f.patientIdentifiers.addAll((List<String>) o.get("patientIdentifiers"));
			f.onDate = LocalDate.parse((String) o.get("onDate"));
			try {
				MarLabelCheck.Label l = MarLabelCheck.parse(om.writeValueAsString(row.get("labelCheck")), c);
				MarLabelCheck.Result r = MarLabelCheck.compare(l, f, c);
				out.put("result", r.result);
				out.put("mismatched", r.mismatched);
				out.put("unreadable", r.unreadable);
				out.put("notCompared", r.notCompared);
			}
			catch (IllegalArgumentException e) {
				out.put("result", "invalid");
				out.put("error", e.getMessage());
			}
			System.out.println(om.writeValueAsString(out));
		}
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.mar;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * The REAL knowledgebase content for tests: knowledgebase/clinical/medication-administration.json merged with the
 * active classes of allergy-cross-reactivity.json, exactly as kb_sync.mar_gp_value builds the global property.
 */
public final class MarTestKb {

	private MarTestKb() {
	}

	public static File repo() {
		File d = new File(System.getProperty("user.dir")).getAbsoluteFile();
		while (d != null && !new File(d, "knowledgebase/clinical/medication-administration.json").isFile()) {
			d = d.getParentFile();
		}
		if (d == null) {
			throw new IllegalStateException("repo root not found above " + System.getProperty("user.dir"));
		}
		return d;
	}

	public static String read(String rel) {
		try {
			return new String(Files.readAllBytes(new File(repo(), rel).toPath()), StandardCharsets.UTF_8);
		}
		catch (IOException e) {
			throw new IllegalStateException(e);
		}
	}

	/** The GP JSON, optionally changed (e.g. the second-check mode). */
	@SuppressWarnings("unchecked")
	public static String json(Consumer<Map<String, Object>> change) {
		try {
			ObjectMapper om = new ObjectMapper();
			Map<String, Object> m = om.readValue(read("knowledgebase/clinical/medication-administration.json"), Map.class);
			Map<String, Object> cross = om.readValue(read("knowledgebase/clinical/allergy-cross-reactivity.json"),
			    Map.class);
			m.remove("description");
			m.remove("sources");
			List<Map<String, Object>> classes = (List<Map<String, Object>>) cross.get("classes");
			classes.removeIf(k -> Boolean.FALSE.equals(k.get("active")));
			for (Map<String, Object> k : classes) {
				k.remove("active");
			}
			m.put("allergy_classes", classes);
			if (change != null) {
				change.accept(m);
			}
			return om.writeValueAsString(m);
		}
		catch (IOException e) {
			throw new IllegalStateException(e);
		}
	}

	public static MarConfig config() {
		return MarConfig.parse(json(null));
	}
}

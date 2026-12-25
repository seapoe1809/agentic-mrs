/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

import org.openmrs.module.agenticmrsepisodes.api.mar.MarTestKb;

import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * The REAL knowledgebase content for tests: knowledgebase/credentialing/credential-types.json + alerts.json minus
 * description / sources, plus the attribute-types.json uuids, exactly as kb_sync.cred_gp_value builds the GP.
 */
public final class CredTestKb {

	private CredTestKb() {
	}

	@SuppressWarnings("unchecked")
	public static String json(Consumer<Map<String, Object>> change) {
		try {
			ObjectMapper om = new ObjectMapper();
			Map<String, Object> t = om.readValue(MarTestKb.read("knowledgebase/credentialing/credential-types.json"),
			    Map.class);
			Map<String, Object> a = om.readValue(MarTestKb.read("knowledgebase/credentialing/alerts.json"), Map.class);
			Map<String, Object> att = om.readValue(MarTestKb.read("knowledgebase/credentialing/attribute-types.json"),
			    Map.class);
			for (Map<String, Object> m : new Map[] { t, a }) {
				m.remove("description");
				m.remove("sources");
			}
			Map<String, Object> pa = new LinkedHashMap<String, Object>();
			for (Map<String, Object> x : (List<Map<String, Object>>) att.get("types")) {
				if (CredentialingConfig.ATTRIBUTE_KEYS.contains(x.get("key"))) {
					pa.put((String) x.get("key"), x.get("uuid"));
				}
			}
			Map<String, Object> root = new LinkedHashMap<String, Object>();
			root.put("types", t);
			root.put("alerts", a);
			root.put("provider_attributes", pa);
			if (change != null) {
				change.accept(root);
			}
			return om.writeValueAsString(root);
		}
		catch (IOException e) {
			throw new IllegalStateException(e);
		}
	}

	public static CredentialingConfig config() {
		return CredentialingConfig.parse(json(null));
	}

	@SuppressWarnings("unchecked")
	static Map<String, Object> types(Map<String, Object> root) {
		return (Map<String, Object>) root.get("types");
	}

	@SuppressWarnings("unchecked")
	static Map<String, Object> alerts(Map<String, Object> root) {
		return (Map<String, Object>) root.get("alerts");
	}
}

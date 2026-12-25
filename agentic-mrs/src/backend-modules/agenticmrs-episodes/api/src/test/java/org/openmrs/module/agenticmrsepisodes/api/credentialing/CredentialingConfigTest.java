/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

import org.junit.Test;

/**
 * TASK-0077: the knowledgebase configuration is read strictly (no built-in thresholds): real files parse, alert levels
 * follow thresholds_days, and every malformed or widened value is refused (writes then answer notConfigured).
 */
public class CredentialingConfigTest {

	@Test
	public void realKnowledgebase_parses() {
		CredentialingConfig c = CredTestKb.config();
		assertEquals(Arrays.asList(90, 60, 30), c.thresholdsDays);
		assertEquals("dea", c.type("dea").numberCheck);
		assertEquals("npi", c.type("npi").providerSummary);
		assertEquals("licence", c.type("nmc_registration").providerSummary);
		assertEquals(10L * 1024 * 1024, c.maxBytes);
		assertEquals(36, c.recredentialingMonths);
		assertEquals("a9e1c005-0000-4000-8000-000000000004", c.providerAttributes.get("license_number"));
		assertTrue(c.referenceBody.contains("{reply_to}"));
	}

	@Test
	public void levels_fromThresholds() {
		CredentialingConfig c = CredTestKb.config();
		assertEquals("90", c.level(90));
		assertEquals("60", c.level(60));
		assertEquals("60", c.level(31));
		assertEquals("30", c.level(30));
		assertEquals("30", c.level(0));
		assertEquals("expired", c.level(-1));
		assertEquals("expired", c.level(-365));
		assertNull("beyond the lookback", c.level(-366));
		assertNull(c.level(91));
	}

	@Test
	public void thresholdsComeFromTheKnowledgebase() {
		CredentialingConfig c = CredentialingConfig
		        .parse(CredTestKb.json(r -> CredTestKb.alerts(r).put("thresholds_days", Arrays.asList(120, 14))));
		assertEquals("120", c.level(100));
		assertEquals("14", c.level(3));
		assertNull(c.level(121));
	}

	@Test
	public void expiryRunTime_optional_HHmm() {
		assertNull("absent = the server default", CredTestKb.config().expiryRunTime);
		CredentialingConfig c = CredentialingConfig
		        .parse(CredTestKb.json(r -> CredTestKb.alerts(r).put("expiry_run_time", "03:15")));
		assertEquals(java.time.LocalTime.of(3, 15), c.expiryRunTime);
		assertEquals(java.time.LocalTime.of(0, 0), CredentialingConfig
		        .parse(CredTestKb.json(r -> CredTestKb.alerts(r).put("expiry_run_time", "00:00"))).expiryRunTime);
		for (Object bad : new Object[] { "3:15", "24:00", "01:60", "01:30:00", " 01:30", "", 130 }) {
			refuse(r -> CredTestKb.alerts(r).put("expiry_run_time", bad));
		}
	}

	@SuppressWarnings("unchecked")
	@Test
	public void emptyOrBad_isRefused() {
		refuse(null);
		refuse(r -> CredTestKb.alerts(r).put("thresholds_days", Arrays.asList(30, 60, 90)));
		refuse(r -> CredTestKb.types(r).put("statuses", Arrays.asList("active")));
		refuse(r -> CredTestKb.types(r).put("dea_schedules", Arrays.asList("1", "2")));
		refuse(r -> ((Map<String, Object>) CredTestKb.types(r).get("documents")).put("max_bytes", 20 * 1024 * 1024));
		refuse(r -> ((Map<String, Object>) CredTestKb.types(r).get("documents")).put("mime_types",
		    Arrays.asList("image/gif")));
		refuse(r -> ((Map<String, Object>) CredTestKb.alerts(r).get("reference_request")).put("subject", "a\nBcc: x"));
		refuse(r -> r.remove("provider_attributes"));
		refuse(r -> ((List<Map<String, Object>>) CredTestKb.types(r).get("types")).get(0).put("number_check", "luhn"));
		try {
			CredentialingConfig.parse("");
			fail();
		}
		catch (IllegalArgumentException expected) {}
		try {
			CredentialingConfig.parse("{not json");
			fail();
		}
		catch (IllegalArgumentException expected) {}
	}

	static void refuse(Consumer<Map<String, Object>> change) {
		if (change == null) {
			return;
		}
		try {
			CredentialingConfig.parse(CredTestKb.json(change));
			fail("must refuse");
		}
		catch (IllegalArgumentException expected) {}
	}
}

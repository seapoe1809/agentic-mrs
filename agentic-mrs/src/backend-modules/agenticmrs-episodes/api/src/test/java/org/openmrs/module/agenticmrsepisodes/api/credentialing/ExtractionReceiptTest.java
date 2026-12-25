/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** SEC-1784 (1.8.4): the receipt format the ai-gateway must produce. Synthetic key and values only. */
public class ExtractionReceiptTest {

	static final String KEY = "synthetic-test-receipt-key-0123456789abcdef";

	static String a64() {
		StringBuilder sb = new StringBuilder();
		for (int i = 0; i < 64; i++) {
			sb.append('a');
		}
		return sb.toString();
	}

	/**
	 * Cross-language vector (computed with Python: hmac.new(key, msg, sha256).hexdigest()), so the gateway side can
	 * check its implementation against the same bytes.
	 */
	@Test
	public void sign_matchesThePythonVector() {
		assertEquals("agenticmrs-extraction-receipt-v1\n" + a64() + "\nmedgemma\nmedgemma-2\n1766000000",
		    ExtractionReceipt.message(a64(), "medgemma", "medgemma-2", 1766000000L));
		assertEquals("a1ab4a73c10c608c92009f2943e7969a5efd69867a4f245570e5b91b9ee52d88",
		    ExtractionReceipt.sign(KEY, a64(), "medgemma", "medgemma-2", 1766000000L));
	}

	@Test
	public void problem_rules() {
		long t = 1766000000L;
		String sig = ExtractionReceipt.sign(KEY, a64(), "medgemma", "medgemma-2", t);
		ExtractionReceipt ok = new ExtractionReceipt(a64().toUpperCase(), " medgemma ", "medgemma-2", t, sig.toUpperCase());
		assertNull(ok.problem(KEY, a64(), t + 10));
		assertNull("key trimmed", ok.problem(" " + KEY + " ", a64(), t));
		assertTrue(ok.problem(null, a64(), t).contains("no receipt key"));
		assertTrue(ok.problem("short", a64(), t).contains("no receipt key"));
		assertTrue(ok.problem(KEY, "b" + a64().substring(1), t).contains("different file"));
		assertTrue(ok.problem(KEY, a64(), t + ExtractionReceipt.MAX_AGE_SECONDS + 1).contains("expired"));
		assertTrue(ok.problem(KEY, a64(), t - ExtractionReceipt.MAX_SKEW_SECONDS - 1).contains("future"));
		assertTrue(new ExtractionReceipt(a64(), "medgemma", "other", t, sig).problem(KEY, a64(), t).contains("signature"));
		assertTrue(new ExtractionReceipt(a64(), "", "m", t, sig).problem(KEY, a64(), t).contains("incomplete"));
		assertTrue(new ExtractionReceipt(a64(), "e", "m", t, null).problem(KEY, a64(), t).contains("incomplete"));
		assertFalse(ExtractionReceipt.usableKey("x"));
		assertTrue(ExtractionReceipt.usableKey(KEY));
	}
}

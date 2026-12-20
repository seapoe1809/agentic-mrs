/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.atomic.AtomicLong;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.openmrs.module.agenticmrsepisodes.api.mar.MarLabelToken;

/** Test tokens signed like ai-gateway /v1/med-label does (TASK-0075), with a fixed TEST key (never a real one). */
final class MarTokens {

	private MarTokens() {
	}

	/** 32 bytes, test only. */
	static final byte[] KEY = "agenticmrs-test-key-not-a-secret".getBytes(StandardCharsets.US_ASCII);

	private static final AtomicLong NONCES = new AtomicLong();

	/**
	 * labelCheck JSON as the phone sends it: {"token": ...}. {@code looseLabel} is a TASK-0074-style object; legible /
	 * engine / model / confidence move to the payload top level, the rest is the signed label. v2 (1.7.4, SEC-1563): bound
	 * to {@code orderUuid} + {@code patientUuid}.
	 */
	static String signed(String looseLabel, String userUuid, long iatSeconds, String orderUuid, String patientUuid) {
		return signed(looseLabel, userUuid, iatSeconds, orderUuid, patientUuid, 2);
	}

	/** A v1 token (no order / patient), as the gateway signed it before 1.7.4: refused since 1.7.4. */
	static String signedV1(String looseLabel, String userUuid, long iatSeconds) {
		return signed(looseLabel, userUuid, iatSeconds, null, null, 1);
	}

	@SuppressWarnings("unchecked")
	private static String signed(String looseLabel, String userUuid, long iatSeconds, String orderUuid,
	        String patientUuid, int version) {
		try {
			ObjectMapper om = new ObjectMapper();
			Map<String, Object> loose = om.readValue(looseLabel, Map.class);
			Map<String, Object> label = new TreeMap<String, Object>(loose);
			Map<String, Object> p = new TreeMap<String, Object>();
			p.put("v", version);
			if (version >= 2) {
				p.put("order", orderUuid);
				p.put("patient", patientUuid);
			}
			p.put("legible", label.containsKey("legible") ? label.remove("legible") : Boolean.TRUE);
			p.put("engine", label.remove("engine"));
			p.put("model", label.remove("model"));
			label.remove("confidence");
			p.put("label", label);
			p.put("user", userUuid);
			p.put("iat", iatSeconds);
			p.put("nonce", String.format("%032x", NONCES.incrementAndGet()));
			p.put("img", "ab".concat(String.format("%062x", 7)));
			return om.writeValueAsString(java.util.Collections.singletonMap("token",
			    MarLabelToken.sign(KEY, om.writeValueAsString(p))));
		}
		catch (java.io.IOException e) {
			throw new IllegalStateException(e);
		}
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.mar;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.nio.charset.StandardCharsets;
import java.util.Base64;

import org.junit.Test;

/**
 * SEC-1553: the signed extraction token of ai-gateway /v1/med-label (TASK-0075 "Signed extraction token"). TEST key
 * only; nothing here is a real secret.
 */
public class MarLabelTokenTest {

	static final byte[] KEY = "agenticmrs-test-key-not-a-secret".getBytes(StandardCharsets.US_ASCII);

	static final String USER = "1c3db49d-440a-11e6-a65c-00e04c680037";

	static final long NOW = 1_800_000_000L;

	/** SEC-1563 (1.7.4): the dose context the token is bound to (synthetic uuids). */
	static final String ORDER = "5e1d3c2b-7a9f-4b8e-9c0d-1a2b3c4d5e6f";

	static final String PATIENT = "8f7e6d5c-4b3a-4c2d-8e1f-0a9b8c7d6e5f";

	static final String IMG = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

	static String payload(String user, long iat, String nonce) {
		return "{\"engine\":\"medgemma\",\"iat\":" + iat + ",\"img\":\"" + IMG + "\",\"label\":{\"drug_name\":"
		        + "\"Insulin regular\",\"expiry_text\":null,\"strength\":{\"unit\":\"units/mL\",\"value\":100}},"
		        + "\"legible\":true,\"model\":\"medgemma-2-4b\",\"nonce\":\"" + nonce + "\",\"order\":\"" + ORDER
		        + "\",\"patient\":\"" + PATIENT + "\",\"user\":\"" + user + "\",\"v\":2}";
	}

	static final String NONCE = "0123456789abcdef0123456789abcdef";

	static String token() {
		return MarLabelToken.sign(KEY, payload(USER, NOW - 30, NONCE));
	}

	static void invalid(String token, byte[] key, String user, long now, String reason) {
		try {
			MarLabelToken.verify(token, key, user, now, ORDER, PATIENT);
			fail("must be invalid: " + reason);
		}
		catch (MarLabelToken.Invalid expected) {
			assertTrue(expected.getMessage() + " / " + reason, expected.getMessage().contains(reason));
		}
	}

	@Test
	public void a_valid_token_gives_the_signed_label_only() throws Exception {
		MarLabelToken.Verified v = MarLabelToken.verify(token(), KEY, USER, NOW, ORDER, PATIENT);
		assertEquals(USER, v.user);
		assertEquals(ORDER, v.order);
		assertEquals(PATIENT, v.patient);
		assertEquals(NONCE, v.nonce);
		assertEquals(IMG, v.img);
		assertEquals(NOW - 30, v.iat);
		assertEquals("medgemma", v.engine);
		assertEquals("medgemma-2-4b", v.model);
		assertEquals(Boolean.TRUE, v.legible);
		MarLabelCheck.Label l = MarLabelCheck.parse(v.labelCheckJson(), MarTestKb.config());
		assertEquals("Insulin regular", l.drugName);
		assertEquals(100d, l.strengthValue, 0);
		assertEquals("medgemma", l.engine);
	}

	@Test
	public void forged_tampered_or_wrongly_keyed_tokens_are_refused() {
		String t = token();
		String body = t.substring(0, t.indexOf('.'));
		String mac = t.substring(t.indexOf('.') + 1);
		String forged = Base64.getUrlEncoder().withoutPadding()
		        .encodeToString(payload(USER, NOW - 30, NONCE).replace("100}", "1000}").getBytes(StandardCharsets.UTF_8));
		invalid(forged + "." + mac, KEY, USER, NOW, "bad signature");
		invalid(body + "." + mac.substring(1), KEY, USER, NOW, "");
		byte[] other = "another-test-key-also-not-secret".getBytes(StandardCharsets.US_ASCII);
		invalid(t, other, USER, NOW, "bad signature");
		invalid(t, null, USER, NOW, "no signing key");
		invalid(t, "short".getBytes(StandardCharsets.US_ASCII), USER, NOW, "no signing key");
		invalid(null, KEY, USER, NOW, "no token");
		invalid("abc", KEY, USER, NOW, "malformed");
		invalid("a.b.c", KEY, USER, NOW, "malformed");
		invalid("a+b.c", KEY, USER, NOW, "malformed");
		// an unsigned extraction the phone made up is not a token at all
		invalid("{\"drug_name\":\"Insulin regular\"}", KEY, USER, NOW, "malformed");
	}

	@Test
	public void user_age_and_fields_are_checked() {
		invalid(token(), KEY, "someone-else", NOW, "another user");
		invalid(token(), KEY, null, NOW, "another user");
		invalid(token(), KEY, USER, NOW - 30 + 301, "expired");
		assertTrue(ok(MarLabelToken.sign(KEY, payload(USER, NOW - 300, NONCE))));
		invalid(MarLabelToken.sign(KEY, payload(USER, NOW + 61, NONCE)), KEY, USER, NOW, "future");
		invalid(MarLabelToken.sign(KEY, payload(USER, NOW, "short")), KEY, USER, NOW, "nonce");
		invalid(MarLabelToken.sign(KEY, payload(USER, NOW, NONCE).replace("\"v\":2", "\"v\":3")), KEY, USER, NOW,
		    "version");
		invalid(MarLabelToken.sign(KEY, payload(USER, NOW, NONCE).replace(IMG, "x")), KEY, USER, NOW, "image hash");
		invalid(MarLabelToken.sign(KEY, payload(USER, NOW, NONCE).replace("\"legible\":true", "\"legible\":\"yes\"")),
		    KEY, USER, NOW, "legible");
		invalid(MarLabelToken.sign(KEY, payload(USER, NOW, NONCE).replace("\"iat\":" + NOW, "\"iat\":1.5")), KEY, USER,
		    NOW, "issue time");
	}

	static boolean ok(String token) {
		try {
			MarLabelToken.verify(token, KEY, USER, NOW, ORDER, PATIENT);
			return true;
		}
		catch (MarLabelToken.Invalid e) {
			return false;
		}
	}

	@Test
	public void key_file_raw_or_hex() {
		assertArrayEquals(KEY, MarLabelToken.keyFrom(KEY));
		StringBuilder hex = new StringBuilder();
		for (byte b : KEY) {
			hex.append(String.format("%02x", b));
		}
		assertArrayEquals(KEY, MarLabelToken.keyFrom((hex + "\n").getBytes(StandardCharsets.US_ASCII)));
		assertNull("too short", MarLabelToken.keyFrom("0123".getBytes(StandardCharsets.US_ASCII)));
		assertNull(MarLabelToken.keyFrom(null));
	}

	@Test
	public void hmac_matches_the_rfc_4231_test_vector() {
		// RFC 4231 test case 2 (key "Jefe"), so the gateway's Python hmac and this agree byte for byte
		byte[] mac = MarLabelToken.hmac("Jefe".getBytes(StandardCharsets.US_ASCII),
		    "what do ya want for nothing?".getBytes(StandardCharsets.US_ASCII));
		StringBuilder hex = new StringBuilder();
		for (byte b : mac) {
			hex.append(String.format("%02x", b));
		}
		assertEquals("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843", hex.toString());
	}

	// ── SEC-1563 (1.7.4): bound to the order + patient; v1 refused ─────────────────────────────────────────────

	static void context(String token, String order, String patient, String reason) {
		try {
			MarLabelToken.verify(token, KEY, USER, NOW, order, patient);
			fail("must be a context mismatch: " + reason);
		}
		catch (MarLabelToken.ContextMismatch expected) {
			assertTrue(expected.getMessage() + " / " + reason, expected.getMessage().contains(reason));
		}
		catch (MarLabelToken.Invalid other) {
			fail("expected a context mismatch, got: " + other.getMessage());
		}
	}

	@Test
	public void the_token_must_be_for_this_order_and_this_patient() {
		assertTrue(ok(token()));
		context(token(), "11111111-2222-4333-8444-555555555555", PATIENT, "another order");
		context(token(), ORDER, "11111111-2222-4333-8444-555555555555", "another patient");
		context(token(), null, PATIENT, "another order");
		context(token(), ORDER, null, "another patient");
		context(token(), ORDER.toUpperCase(java.util.Locale.ROOT), PATIENT, "another order"); // exact uuid only
		String noContext = payload(USER, NOW, NONCE).replace(",\"order\":\"" + ORDER + "\",\"patient\":\"" + PATIENT + "\"",
		    "");
		assertTrue(noContext, !noContext.contains("order"));
		context(MarLabelToken.sign(KEY, noContext), ORDER, PATIENT, "no order / patient");
		context(MarLabelToken.sign(KEY, payload(USER, NOW, NONCE).replace("\"" + ORDER + "\"", "5")), ORDER, PATIENT,
		    "no order / patient");
		// a bad MAC / user / age is still reported as such (the context check comes last)
		invalid(token(), KEY, "someone-else", NOW, "another user");
	}

	@Test
	public void a_v1_token_is_refused() {
		String v1 = payload(USER, NOW, NONCE).replace(",\"order\":\"" + ORDER + "\",\"patient\":\"" + PATIENT + "\"", "")
		        .replace("\"v\":2", "\"v\":1");
		invalid(MarLabelToken.sign(KEY, v1), KEY, USER, NOW, "unknown token version");
		// the gateway's own pre-1.7.4 token (below) too
		invalid(PY_TOKEN, KEY, USER, 1_800_000_010L, "unknown token version");
		try {
			MarLabelToken.verify(PY_TOKEN, KEY, USER, 1_800_000_010L, ORDER, PATIENT);
			fail("v1");
		}
		catch (MarLabelToken.Invalid e) {
			assertTrue("v1 is invalid, not a context mismatch", !(e instanceof MarLabelToken.ContextMismatch));
		}
	}

	// ── 1.7.2: parity with the gateway's Python sign() (v1 fixture, refused since 1.7.4) ────────────────────────

	/**
	 * Made by docker/ai-gateway/app/medlabel.py {@code sign(KEY, label, True, "medgemma", "medgemma2:latest", USER,
	 * b"synthetic-test-image", now=1800000000, nonce="00112233445566778899aabbccddeeff")} with
	 * label = {drug_name "Ondans\u00e9tron" (non-ASCII on purpose), generic_name null, strength 4 mg, form Tablet, route
	 * Oral, patient Zzmar Testpatient / 10002T-4, expiry null, expiry_text "03/04/2027" (ambiguous, so unparsed)}. Both
	 * segments are base64url WITHOUT padding (each is 3 mod 4 long, so padding would have been needed). TEST key only.
	 */
	static final String PY_TOKEN = "eyJlbmdpbmUiOiJtZWRnZW1tYSIsImlhdCI6MTgwMDAwMDAwMCwiaW1nIjoiOTJiMzljMmE1MWVhYWZhOTYx" // gitleaks:allow (test-key fixture, synthetic)
	        + "NzkzYWY5OWZmMTJmNGYwNmIwNDQwN2Y0NjAwOGJkN2ViZWUzNzQ5Njc3MzljMiIsImxhYmVsIjp7ImRydWdfbmFtZSI6Ik9uZGFuc8Op"
	        + "dHJvbiIsImV4cGlyeSI6bnVsbCwiZXhwaXJ5X3RleHQiOiIwMy8wNC8yMDI3IiwiZm9ybSI6IlRhYmxldCIsImdlbmVyaWNfbmFtZSI6"
	        + "bnVsbCwicGF0aWVudF9pZGVudGlmaWVyIjoiMTAwMDJULTQiLCJwYXRpZW50X25hbWUiOiJaem1hciBUZXN0cGF0aWVudCIsInJvdXRl"
	        + "IjoiT3JhbCIsInN0cmVuZ3RoIjp7InVuaXQiOiJtZyIsInZhbHVlIjo0fX0sImxlZ2libGUiOnRydWUsIm1vZGVsIjoibWVkZ2VtbWEy"
	        + "OmxhdGVzdCIsIm5vbmNlIjoiMDAxMTIyMzM0NDU1NjY3Nzg4OTlhYWJiY2NkZGVlZmYiLCJ1c2VyIjoiMWMzZGI0OWQtNDQwYS0xMWU2"
	        + "LWE2NWMtMDBlMDRjNjgwMDM3IiwidiI6MX0.ub_UC0RTn70e1zjGDbggeE592_OFyQIuSUC9q2EhKu4";

	/** The payload as Python's canonical() wrote it (sorted keys, no spaces, UTF-8, non-ASCII not escaped). */
	static final String PY_PAYLOAD = "{\"engine\":\"medgemma\",\"iat\":1800000000,\"img\":\"92b39c2a51eaafa961793af99ff1"
	        + "2f4f06b04407f46008bd7ebee374967739c2\",\"label\":{\"drug_name\":\"Ondans\u00e9tron\",\"expiry\":null,"
	        + "\"expiry_text\":\"03/04/2027\",\"form\":\"Tablet\",\"generic_name\":null,\"patient_identifier\":"
	        + "\"10002T-4\",\"patient_name\":\"Zzmar Testpatient\",\"route\":\"Oral\",\"strength\":{\"unit\":\"mg\","
	        + "\"value\":4}},\"legible\":true,\"model\":\"medgemma2:latest\",\"nonce\":\"00112233445566778899aabbccddeeff\","
	        + "\"user\":\"" + USER + "\",\"v\":1}";

	@Test
	public void a_v1_token_signed_by_the_gateway_python_code_is_byte_for_byte_canonical() throws Exception {
		String p64 = PY_TOKEN.substring(0, PY_TOKEN.indexOf('.')), m64 = PY_TOKEN.substring(PY_TOKEN.indexOf('.') + 1);
		assertTrue("unpadded", !PY_TOKEN.contains("=") && p64.length() % 4 != 0 && m64.length() % 4 != 0);
		assertTrue("base64url alphabet ('_' in the MAC)", m64.contains("_"));
		byte[] payload = Base64.getUrlDecoder().decode(p64);
		assertArrayEquals("payload bytes = Python canonical()", PY_PAYLOAD.getBytes(StandardCharsets.UTF_8), payload);
		assertEquals("Java sign() over the same bytes = the Python token", PY_TOKEN,
		    MarLabelToken.sign(KEY, PY_PAYLOAD));
		// Jackson re-serialising the parsed payload with sorted keys gives the same bytes (canonical form agrees)
		com.fasterxml.jackson.databind.ObjectMapper om = new com.fasterxml.jackson.databind.ObjectMapper();
		om.configure(com.fasterxml.jackson.databind.SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS, true);
		assertEquals(PY_PAYLOAD, new String(om.writeValueAsBytes(om.readValue(payload, java.util.Map.class)),
		        StandardCharsets.UTF_8));

		invalid(PY_TOKEN, KEY, USER, 1_800_000_010L, "unknown token version"); // 1.7.4: v1 is refused
	}

	// ── 1.7.4: parity with the gateway's Python sign() v2 (order + patient) ─────────────────────────────────────

	/**
	 * Made by docker/ai-gateway/app/medlabel.py (TOKEN_VERSION 2) {@code sign(KEY, label, True, "medgemma",
	 * "medgemma2:latest", USER, b"synthetic-test-image", ORDER, PATIENT, now=1800000000,
	 * nonce="00112233445566778899aabbccddeeff")}, label as in {@link #PY_TOKEN}. TEST key and synthetic uuids only.
	 */
	static final String PY_TOKEN_V2 = "eyJlbmdpbmUiOiJtZWRnZW1tYSIsImlhdCI6MTgwMDAwMDAwMCwiaW1nIjoiOTJiMzljMmE1MWVhYWZhOTYxNzkzYWY5OWZmMTJmNGYw" // gitleaks:allow (test-key fixture, synthetic)
	        + "NmIwNDQwN2Y0NjAwOGJkN2ViZWUzNzQ5Njc3MzljMiIsImxhYmVsIjp7ImRydWdfbmFtZSI6Ik9uZGFuc8OpdHJvbiIsImV4cGlyeSI6"
	        + "bnVsbCwiZXhwaXJ5X3RleHQiOiIwMy8wNC8yMDI3IiwiZm9ybSI6IlRhYmxldCIsImdlbmVyaWNfbmFtZSI6bnVsbCwicGF0aWVudF9p"
	        + "ZGVudGlmaWVyIjoiMTAwMDJULTQiLCJwYXRpZW50X25hbWUiOiJaem1hciBUZXN0cGF0aWVudCIsInJvdXRlIjoiT3JhbCIsInN0cmVu"
	        + "Z3RoIjp7InVuaXQiOiJtZyIsInZhbHVlIjo0fX0sImxlZ2libGUiOnRydWUsIm1vZGVsIjoibWVkZ2VtbWEyOmxhdGVzdCIsIm5vbmNl"
	        + "IjoiMDAxMTIyMzM0NDU1NjY3Nzg4OTlhYWJiY2NkZGVlZmYiLCJvcmRlciI6IjVlMWQzYzJiLTdhOWYtNGI4ZS05YzBkLTFhMmIzYzRk"
	        + "NWU2ZiIsInBhdGllbnQiOiI4ZjdlNmQ1Yy00YjNhLTRjMmQtOGUxZi0wYTliOGM3ZDZlNWYiLCJ1c2VyIjoiMWMzZGI0OWQtNDQwYS0x"
	        + "MWU2LWE2NWMtMDBlMDRjNjgwMDM3IiwidiI6Mn0.43YUCrsCjOMHynzdl0vkwYWQsuL42LsAkmS1fQn-zps";

	static final String PY_PAYLOAD_V2 = PY_PAYLOAD.replace("\"user\":", "\"order\":\"" + ORDER + "\",\"patient\":\""
	        + PATIENT + "\",\"user\":").replace("\"v\":1}", "\"v\":2}");

	@Test
	public void a_v2_token_signed_by_the_gateway_python_code_verifies_byte_for_byte() throws Exception {
		String p64 = PY_TOKEN_V2.substring(0, PY_TOKEN_V2.indexOf('.'));
		assertTrue("unpadded", !PY_TOKEN_V2.contains("="));
		assertTrue("base64url alphabet ('-' in the MAC)", PY_TOKEN_V2.substring(PY_TOKEN_V2.indexOf('.')).contains("-"));
		byte[] payload = Base64.getUrlDecoder().decode(p64);
		assertArrayEquals("payload bytes = Python canonical()", PY_PAYLOAD_V2.getBytes(StandardCharsets.UTF_8), payload);
		assertEquals("Java sign() over the same bytes = the Python token", PY_TOKEN_V2,
		    MarLabelToken.sign(KEY, PY_PAYLOAD_V2));
		com.fasterxml.jackson.databind.ObjectMapper om = new com.fasterxml.jackson.databind.ObjectMapper();
		om.configure(com.fasterxml.jackson.databind.SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS, true);
		assertEquals(PY_PAYLOAD_V2, new String(om.writeValueAsBytes(om.readValue(payload, java.util.Map.class)),
		        StandardCharsets.UTF_8));

		MarLabelToken.Verified v = MarLabelToken.verify(PY_TOKEN_V2, KEY, USER, 1_800_000_010L, ORDER, PATIENT);
		assertEquals(1_800_000_000L, v.iat);
		assertEquals("00112233445566778899aabbccddeeff", v.nonce);
		assertEquals("92b39c2a51eaafa961793af99ff12f4f06b04407f46008bd7ebee374967739c2", v.img);
		assertEquals("medgemma2:latest", v.model);
		assertEquals("03/04/2027", v.label.get("expiry_text"));
		invalid(PY_TOKEN_V2, "agenticmrs-test-key-not-a-secreT".getBytes(StandardCharsets.US_ASCII), USER,
		    1_800_000_010L, "bad signature");

		// the signed label (with expiry_text and nulls) parses; expiry_text is ignored, never stored or compared
		MarLabelCheck.Label l = MarLabelCheck.parse(v.labelCheckJson(), MarTestKb.config());
		assertEquals("Ondans\u00e9tron", l.drugName);
		assertNull(l.expiry);
		assertTrue(l.canonicalJson, !l.canonicalJson.contains("expiry_text") && !l.canonicalJson.contains("03/04"));
		MarLabelCheck.OrderFacts o = MarLabelCheckTest.order("Ondansetron", "4 mg", "Tablet", "Oral");
		o.patientNames.set(0, new String[] { "Zzmar", null, "Testpatient" });
		MarLabelCheck.Result r = MarLabelCheck.compare(l, o, MarTestKb.config());
		assertEquals(r.fieldsText(), MarLabelCheck.MATCH, r.result);
		assertEquals(ORDER, v.order);
		assertEquals(PATIENT, v.patient);
		context(PY_TOKEN_V2, "11111111-2222-4333-8444-555555555555", PATIENT, "another order");
		context(PY_TOKEN_V2, ORDER, "11111111-2222-4333-8444-555555555555", "another patient");
	}

	/**
	 * Setup's deterministic gateway fixture (harness/evals/med-label/fixtures/token-v2.json, generator
	 * gen_token_fixture.py; public TEST-ONLY key, synthetic uuids): every case gives the expected outcome here. Skipped only
	 * when the module is built outside the repo (the embedded {@link #PY_TOKEN_V2} above always runs).
	 */
	@Test
	@SuppressWarnings("unchecked")
	public void setup_gateway_fixture_cases_give_the_expected_outcome() throws Exception {
		java.io.File f = new java.io.File("../../../../harness/evals/med-label/fixtures/token-v2.json");
		org.junit.Assume.assumeTrue("fixture not in this checkout: " + f.getAbsolutePath(), f.isFile());
		java.util.Map<String, Object> fx = new com.fasterxml.jackson.databind.ObjectMapper().readValue(f, java.util.Map.class);
		byte[] key = MarLabelToken.keyFrom(((String) fx.get("test_key_hex")).getBytes(StandardCharsets.US_ASCII));
		long now = ((Number) fx.get("iat")).longValue() + 10;
		java.util.Map<String, Object> ctx = (java.util.Map<String, Object>) fx.get("context");
		String user = (String) ctx.get("user");
		String token = (String) ((java.util.Map<String, Object>) fx.get("valid")).get("token");
		MarLabelToken.Verified v = MarLabelToken.verify(token, key, user, now, (String) ctx.get("order"),
		    (String) ctx.get("patient"));
		assertEquals(ctx.get("order"), v.order);
		assertEquals(ctx.get("patient"), v.patient);
		int n = 0;
		for (Object o : (java.util.List<Object>) fx.get("cases")) {
			java.util.Map<String, Object> c = (java.util.Map<String, Object>) o;
			String expect = (String) c.get("expect");
			try {
				MarLabelToken.verify((String) c.get("token"), key, user, now, (String) c.get("dose_order"),
				    (String) c.get("encounter_patient"));
				fail(c.get("name") + " must be refused");
			}
			catch (MarLabelToken.Invalid e) {
				boolean context = e instanceof MarLabelToken.ContextMismatch;
				assertEquals(c.get("name") + ": " + e.getMessage(), expect.endsWith("LABEL_TOKEN_CONTEXT"), context);
				assertTrue(c.get("name") + ": " + expect, expect.endsWith(context ? "LABEL_TOKEN_CONTEXT" : "LABEL_TOKEN_INVALID"));
			}
			n++;
		}
		assertEquals(5, n);
	}
}

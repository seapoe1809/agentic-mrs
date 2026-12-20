/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.mar;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Pattern;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * SEC-1553 (TASK-0075 "Signed extraction token"): the ai-gateway signs what it extracted from a label photo, so the
 * dose save no longer trusts label text the phone asserts.
 * <p>
 * Token = base64url(payload) "." base64url(HMAC-SHA256(K, payload)); payload = canonical JSON (sorted keys, no
 * spaces, UTF-8) {@code {"engine","img","iat","label","legible","model","nonce","order","patient","user","v":2}}. The MAC
 * is computed over the payload bytes exactly as received. Checked here: the MAC (constant time), {@code v} = 2 (v1, which
 * had no order / patient, is refused), {@code user} = the signed-in user's uuid, {@code iat} (epoch seconds) at most {@link #MAX_AGE_SECONDS} old and not more than
 * {@link #MAX_SKEW_SECONDS} in the future, {@code nonce} = 32-64 hex characters, {@code img} = 64 hex characters,
 * {@code label} an object, {@code legible} true / false, and (1.7.4, SEC-1563, TASK-0075 "Token bound to order +
 * patient") {@code order} = the dose's order uuid and {@code patient} = the encounter's patient uuid (missing or
 * different = {@link ContextMismatch}). The one-use nonce store is the caller's (database). Anything wrong =
 * {@link Invalid} with a short reason; the caller then records the label check as not_done.
 */
public final class MarLabelToken {

	private MarLabelToken() {
	}

	/** The only payload version accepted (v2 = bound to the order + patient; 1.7.4). */
	public static final int VERSION = 2;

	public static final long MAX_AGE_SECONDS = 300;

	public static final long MAX_SKEW_SECONDS = 60;

	public static final int MIN_KEY_BYTES = 32;

	/** Longest token accepted (a label of ≤ 1000 characters, base64url, plus the MAC). */
	public static final int MAX_TOKEN_CHARS = 4096;

	static final Pattern B64URL = Pattern.compile("^[A-Za-z0-9_-]+$");

	static final Pattern NONCE = Pattern.compile("^[0-9a-f]{32,64}$");

	static final Pattern SHA256_HEX = Pattern.compile("^[0-9a-f]{64}$");

	static final Pattern HEX_KEY = Pattern.compile("^[0-9a-fA-F]{64,}$");

	public static class Invalid extends Exception {

		private static final long serialVersionUID = 1L;

		public Invalid(String reason) {
			super(reason);
		}
	}

	/**
	 * SEC-1563: a valid token signed for another order or patient (or with no order / patient): the caller records
	 * not_done with warning LABEL_TOKEN_CONTEXT. Checked after everything else and before the nonce is used, so the
	 * token stays usable for the dose it was taken for.
	 */
	public static class ContextMismatch extends Invalid {

		private static final long serialVersionUID = 1L;

		public ContextMismatch(String reason) {
			super(reason);
		}
	}

	/** The verified payload. */
	public static class Verified {

		/** The label object exactly as signed (fed to {@link MarLabelCheck#parse} with legible / engine / model). */
		public Map<String, Object> label;

		public Boolean legible;

		public String engine, model, user, nonce, img, order, patient;

		public long iat;

		/** labelCheck JSON for {@link MarLabelCheck#parse}: the signed label fields + legible / engine / model. */
		public String labelCheckJson() {
			Map<String, Object> m = new LinkedHashMap<String, Object>(label);
			m.put("legible", legible);
			if (engine != null) {
				m.put("engine", engine);
			}
			if (model != null) {
				m.put("model", model);
			}
			try {
				return new ObjectMapper().writeValueAsString(m);
			}
			catch (IOException e) {
				throw new IllegalStateException(e);
			}
		}
	}

	/**
	 * Key file content: 64+ hex characters (decoded), else the raw bytes. Null when shorter than
	 * {@link #MIN_KEY_BYTES}.
	 */
	public static byte[] keyFrom(byte[] fileContent) {
		if (fileContent == null) {
			return null;
		}
		String text = new String(fileContent, StandardCharsets.US_ASCII).trim();
		byte[] key;
		if (HEX_KEY.matcher(text).matches() && text.length() % 2 == 0) {
			key = new byte[text.length() / 2];
			for (int i = 0; i < key.length; i++) {
				key[i] = (byte) Integer.parseInt(text.substring(2 * i, 2 * i + 2), 16);
			}
		} else {
			key = fileContent;
		}
		return key.length >= MIN_KEY_BYTES ? key : null;
	}

	public static byte[] hmac(byte[] key, byte[] data) {
		try {
			Mac mac = Mac.getInstance("HmacSHA256");
			mac.init(new SecretKeySpec(key, "HmacSHA256"));
			return mac.doFinal(data);
		}
		catch (GeneralSecurityException e) {
			throw new IllegalStateException("HmacSHA256 not available", e);
		}
	}

	/** Builds a token the way the gateway does (tests, and the gateway parity check). */
	public static String sign(byte[] key, String canonicalPayloadJson) {
		byte[] p = canonicalPayloadJson.getBytes(StandardCharsets.UTF_8);
		Base64.Encoder b = Base64.getUrlEncoder().withoutPadding();
		return b.encodeToString(p) + "." + b.encodeToString(hmac(key, p));
	}

	@SuppressWarnings("unchecked")
	/**
	 * @param orderUuid the uuid of the order this dose is recorded against
	 * @param patientUuid the uuid of the encounter's patient
	 */
	public static Verified verify(String token, byte[] key, String userUuid, long nowSeconds, String orderUuid,
	        String patientUuid) throws Invalid {
		if (key == null || key.length < MIN_KEY_BYTES) {
			throw new Invalid("no signing key configured");
		}
		if (token == null || token.isEmpty()) {
			throw new Invalid("no token");
		}
		if (token.length() > MAX_TOKEN_CHARS) {
			throw new Invalid("token too long");
		}
		int dot = token.indexOf('.');
		if (dot <= 0 || dot != token.lastIndexOf('.') || dot == token.length() - 1) {
			throw new Invalid("malformed token");
		}
		String p64 = token.substring(0, dot), m64 = token.substring(dot + 1);
		if (!B64URL.matcher(p64).matches() || !B64URL.matcher(m64).matches()) {
			throw new Invalid("malformed token");
		}
		byte[] payload, mac;
		try {
			payload = Base64.getUrlDecoder().decode(p64);
			mac = Base64.getUrlDecoder().decode(m64);
		}
		catch (IllegalArgumentException e) {
			throw new Invalid("malformed token");
		}
		if (!MessageDigest.isEqual(hmac(key, payload), mac)) {
			throw new Invalid("bad signature");
		}
		Map<String, Object> m;
		try {
			m = new ObjectMapper().readValue(payload, Map.class);
		}
		catch (IOException e) {
			throw new Invalid("payload is not JSON");
		}
		if (m == null || !Integer.valueOf(VERSION).equals(m.get("v"))) {
			throw new Invalid("unknown token version");
		}
		Verified v = new Verified();
		v.user = text(m, "user");
		if (v.user == null || userUuid == null || !v.user.equals(userUuid)) {
			throw new Invalid("token issued to another user");
		}
		Object iat = m.get("iat");
		if (!(iat instanceof Number) || iat instanceof Double || iat instanceof Float) {
			throw new Invalid("bad issue time");
		}
		v.iat = ((Number) iat).longValue();
		if (nowSeconds - v.iat > MAX_AGE_SECONDS) {
			throw new Invalid("token expired (older than " + MAX_AGE_SECONDS / 60 + " minutes)");
		}
		if (v.iat - nowSeconds > MAX_SKEW_SECONDS) {
			throw new Invalid("token issued in the future");
		}
		v.nonce = text(m, "nonce");
		if (v.nonce == null || !NONCE.matcher(v.nonce).matches()) {
			throw new Invalid("bad nonce");
		}
		v.img = text(m, "img");
		if (v.img == null || !SHA256_HEX.matcher(v.img).matches()) {
			throw new Invalid("bad image hash");
		}
		Object label = m.get("label");
		if (!(label instanceof Map)) {
			throw new Invalid("no label in token");
		}
		v.label = (Map<String, Object>) label;
		Object legible = m.get("legible");
		if (!(legible instanceof Boolean)) {
			throw new Invalid("bad legible flag");
		}
		v.legible = (Boolean) legible;
		v.engine = text(m, "engine");
		v.model = text(m, "model");
		Object order = m.get("order"), patient = m.get("patient");
		if (!(order instanceof String) || ((String) order).isEmpty() || !(patient instanceof String)
		        || ((String) patient).isEmpty()) {
			throw new ContextMismatch("token has no order / patient");
		}
		v.order = (String) order;
		v.patient = (String) patient;
		if (orderUuid == null || !v.order.equals(orderUuid)) {
			throw new ContextMismatch("photo was taken for another order");
		}
		if (patientUuid == null || !v.patient.equals(patientUuid)) {
			throw new ContextMismatch("photo was taken for another patient");
		}
		return v;
	}

	private static String text(Map<String, Object> m, String k) throws Invalid {
		Object o = m.get(k);
		if (o == null) {
			return null;
		}
		if (!(o instanceof String)) {
			throw new Invalid("bad " + k);
		}
		return (String) o;
	}
}

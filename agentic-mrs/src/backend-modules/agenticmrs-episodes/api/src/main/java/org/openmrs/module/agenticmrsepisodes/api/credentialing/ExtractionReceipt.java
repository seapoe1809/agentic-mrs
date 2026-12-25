/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import java.nio.charset.StandardCharsets;
import java.security.InvalidKeyException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.regex.Pattern;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * SEC-1784 (1.8.4): a gateway-signed extraction receipt. The ai-gateway, after reading a staff document, returns
 * {@code receipt: {sha256, engine, model, issuedAt, signature}} where {@code signature} = lower-case hex
 * HMAC-SHA256(key, {@link #message}) and {@code issuedAt} = Unix seconds. The key is shared by the gateway and the
 * backend only (never the phone): runtime property {@value #KEY_PROPERTY} or environment variable {@value #KEY_ENV},
 * at least {@value #MIN_KEY_LENGTH} characters; it is never logged or returned. A receipt proves that the gateway read a
 * file with this sha256 using this engine and model at that time; the client cannot make one.
 */
public final class ExtractionReceipt {

	/** openmrs-runtime.properties key holding the shared HMAC key. */
	public static final String KEY_PROPERTY = "agenticmrsepisodes.gateway.receipt_key";

	/** Environment variable holding the shared HMAC key (used when the runtime property is not set). */
	public static final String KEY_ENV = "AGENTICMRS_GATEWAY_RECEIPT_KEY";

	public static final int MIN_KEY_LENGTH = 32;

	/** Format tag at the start of the signed message. */
	public static final String VERSION = "agenticmrs-extraction-receipt-v1";

	/** A receipt older than this is refused (an admin reviews the reading the same day). */
	public static final long MAX_AGE_SECONDS = 24L * 3600L;

	/** Clock skew allowed for a receipt dated in the future. */
	public static final long MAX_SKEW_SECONDS = 300L;

	static final Pattern HEX64 = Pattern.compile("^[0-9a-f]{64}$");

	/** Provenance values stored in the extraction record. */
	public static final String SIGNED = "gateway-signed";

	public static final String ASSERTED = "client-asserted";

	public final String sha256;

	public final String engine;

	public final String model;

	public final long issuedAt;

	public final String signature;

	public ExtractionReceipt(String sha256, String engine, String model, long issuedAt, String signature) {
		this.sha256 = sha256 == null ? null : sha256.trim().toLowerCase(Locale.ROOT);
		this.engine = engine == null ? null : engine.trim();
		this.model = model == null ? null : model.trim();
		this.issuedAt = issuedAt;
		this.signature = signature == null ? null : signature.trim().toLowerCase(Locale.ROOT);
	}

	/** The signed text: version, sha256, engine, model, issuedAt, one per line (UTF-8, no trailing newline). */
	public static String message(String sha256, String engine, String model, long issuedAt) {
		return VERSION + "\n" + sha256 + "\n" + engine + "\n" + model + "\n" + issuedAt;
	}

	public static String sign(String key, String sha256, String engine, String model, long issuedAt) {
		try {
			Mac mac = Mac.getInstance("HmacSHA256");
			mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
			byte[] out = mac.doFinal(message(sha256, engine, model, issuedAt).getBytes(StandardCharsets.UTF_8));
			StringBuilder sb = new StringBuilder();
			for (byte b : out) {
				sb.append(String.format("%02x", b));
			}
			return sb.toString();
		}
		catch (NoSuchAlgorithmException | InvalidKeyException e) {
			throw new IllegalStateException("HMAC unavailable");
		}
	}

	/** True when the key is usable (set and long enough). */
	public static boolean usableKey(String key) {
		return key != null && key.trim().length() >= MIN_KEY_LENGTH;
	}

	/**
	 * Null when this receipt is valid for a document with {@code documentSha256} at {@code nowSeconds}; else the reason
	 * (no secret or key material in it).
	 */
	public String problem(String key, String documentSha256, long nowSeconds) {
		if (!usableKey(key)) {
			return "receipts cannot be checked: no receipt key configured";
		}
		if (sha256 == null || !HEX64.matcher(sha256).matches() || engine == null || engine.isEmpty()
		        || engine.length() > 100 || model == null || model.isEmpty() || model.length() > 100 || signature == null
		        || !HEX64.matcher(signature).matches()) {
			return "receipt incomplete";
		}
		if (!sha256.equals(documentSha256)) {
			return "receipt is for a different file than this document";
		}
		if (issuedAt > nowSeconds + MAX_SKEW_SECONDS || nowSeconds - issuedAt > MAX_AGE_SECONDS) {
			return "receipt expired or dated in the future";
		}
		String expected = sign(key.trim(), sha256, engine, model, issuedAt);
		if (!MessageDigest.isEqual(expected.getBytes(StandardCharsets.US_ASCII),
		    signature.getBytes(StandardCharsets.US_ASCII))) {
			return "receipt signature does not match";
		}
		return null;
	}
}

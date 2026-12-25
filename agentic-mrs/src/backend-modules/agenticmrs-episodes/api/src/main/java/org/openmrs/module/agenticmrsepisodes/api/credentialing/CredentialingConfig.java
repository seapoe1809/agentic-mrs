/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import java.io.IOException;
import java.time.LocalTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * Credentialing content (TASK-0077, ADR 0019): knowledgebase/credentialing/credential-types.json + alerts.json and the
 * Provider attribute type uuids of attribute-types.json, synced by kb-sync into the global property {@value #GP}.
 * Parsed strictly: anything missing or malformed throws {@link IllegalArgumentException} and the service then refuses
 * writes as not configured. The fixed lists (statuses, DEA schedules, application / reference statuses) must equal the
 * server's; the content may only narrow the document limits ({@link #MAX_BYTES_CAP}, {@link #MIME_TYPES}).
 */
public class CredentialingConfig {

	public static final String GP = "agenticmrsepisodes.credentialing.config";

	public static final List<String> STATUSES = Collections
	        .unmodifiableList(Arrays.asList("active", "pending", "expired", "suspended", "revoked"));

	public static final List<String> DEA_SCHEDULES = Collections
	        .unmodifiableList(Arrays.asList("2", "2N", "3", "3N", "4", "5"));

	public static final List<String> APPLICATION_STATUSES = Collections
	        .unmodifiableList(Arrays.asList("draft", "submitted", "in_review", "approved", "denied", "withdrawn"));

	public static final List<String> REFERENCE_STATUSES = Collections
	        .unmodifiableList(Arrays.asList("not_requested", "requested", "received", "declined"));

	public static final long MAX_BYTES_CAP = 10L * 1024 * 1024;

	public static final List<String> MIME_TYPES = Collections
	        .unmodifiableList(Arrays.asList("application/pdf", "image/jpeg", "image/png"));

	public static final List<String> ATTRIBUTE_KEYS = Collections.unmodifiableList(Arrays.asList("license_number",
	    "license_authority", "license_expiry", "credential_status", "verified_on", "npi"));

	static final Set<String> NUMBER_CHECKS = new LinkedHashSet<String>(Arrays.asList("none", "dea", "npi"));

	static final java.util.regex.Pattern RUN_TIME_RX = java.util.regex.Pattern.compile("^([01][0-9]|2[0-3]):[0-5][0-9]$");

	static final Set<String> TRI = new LinkedHashSet<String>(Arrays.asList("required", "optional", "none"));

	/** One credential type. */
	public static class Type {

		public String id, label, market, numberCheck, jurisdiction, expires, providerSummary;

		public boolean numberRequired, schedules;
	}

	/** An id + label pair (verification methods, application kinds). */
	public static class Option {

		public final String id, label;

		Option(String id, String label) {
			this.id = id;
			this.label = label;
		}
	}

	public String kbStatus;

	public final Map<String, Type> types = new LinkedHashMap<String, Type>();

	public final Map<String, Option> verificationMethods = new LinkedHashMap<String, Option>();

	public final Map<String, Option> applicationKinds = new LinkedHashMap<String, Option>();

	public int recredentialingMonths;

	public int numberMax, textMax, notesMax, phoneMax;

	public long maxBytes;

	public final Set<String> mimeTypes = new LinkedHashSet<String>();

	/** Largest first. */
	public final List<Integer> thresholdsDays = new ArrayList<Integer>();

	public boolean includeExpired;

	public int expiredLookbackDays;

	public String referenceSubject, referenceBody;

	/**
	 * 1.8.3: server-local time of the daily expiry job (alerts.json {@code expiry_run_time}, "HH:mm", 24 h). Optional:
	 * null = {@link CredentialingService#DEFAULT_EXPIRY_RUN_TIME}.
	 */
	public LocalTime expiryRunTime;

	/** attribute-types.json key (license_number, ...) → ProviderAttributeType uuid. */
	public final Map<String, String> providerAttributes = new LinkedHashMap<String, String>();

	public Type type(String id) {
		return id == null ? null : types.get(id);
	}

	/** Alert level of an item {@code daysLeft} days before its date: "expired", the smallest threshold, or null. */
	public String level(long daysLeft) {
		if (daysLeft < 0) {
			return includeExpired && -daysLeft <= expiredLookbackDays ? "expired" : null;
		}
		String level = null;
		for (Integer t : thresholdsDays) {
			if (daysLeft <= t) {
				level = String.valueOf(t);
			}
		}
		return level;
	}

	@SuppressWarnings("unchecked")
	public static CredentialingConfig parse(String json) {
		if (json == null || json.trim().isEmpty()) {
			throw new IllegalArgumentException("empty credentialing configuration");
		}
		Map<String, Object> root;
		try {
			root = new ObjectMapper().readValue(json, Map.class);
		}
		catch (IOException e) {
			throw new IllegalArgumentException("credentialing configuration is not JSON");
		}
		CredentialingConfig c = new CredentialingConfig();
		Map<String, Object> t = map(root, "types");
		Map<String, Object> a = map(root, "alerts");
		c.kbStatus = str(t, "status");
		fixed(t, "statuses", STATUSES);
		fixed(t, "dea_schedules", DEA_SCHEDULES);
		fixed(t, "application_statuses", APPLICATION_STATUSES);
		fixed(t, "reference_statuses", REFERENCE_STATUSES);
		for (Object o : list(t, "types")) {
			Map<String, Object> m = asMap(o, "types[]");
			Type ty = new Type();
			ty.id = str(m, "id");
			ty.label = str(m, "label");
			ty.market = str(m, "market");
			ty.numberCheck = oneOf(m, "number_check", NUMBER_CHECKS);
			ty.jurisdiction = oneOf(m, "jurisdiction", TRI);
			ty.expires = oneOf(m, "expires", TRI);
			Object ps = m.get("provider_summary");
			if (ps != null && !"licence".equals(ps) && !"npi".equals(ps)) {
				throw new IllegalArgumentException("types." + ty.id + ".provider_summary");
			}
			ty.providerSummary = (String) ps;
			ty.numberRequired = bool(m, "number_required");
			ty.schedules = bool(m, "schedules");
			if (c.types.put(ty.id, ty) != null) {
				throw new IllegalArgumentException("duplicate type " + ty.id);
			}
		}
		if (c.types.isEmpty()) {
			throw new IllegalArgumentException("no credential types");
		}
		options(t, "verification_methods", c.verificationMethods);
		options(t, "application_kinds", c.applicationKinds);
		c.recredentialingMonths = intIn(t, "recredentialing_months", 1, 36);
		Map<String, Object> lim = map(t, "limits");
		c.numberMax = intIn(lim, "number_max", 1, 64);
		c.textMax = intIn(lim, "text_max", 1, 255);
		c.notesMax = intIn(lim, "notes_max", 1, 2048);
		c.phoneMax = intIn(lim, "phone_max", 1, 50);
		Map<String, Object> docs = map(t, "documents");
		Object mb = docs.get("max_bytes");
		if (!(mb instanceof Number) || ((Number) mb).longValue() < 1 || ((Number) mb).longValue() > MAX_BYTES_CAP) {
			throw new IllegalArgumentException("documents.max_bytes");
		}
		c.maxBytes = ((Number) mb).longValue();
		for (Object o : list(docs, "mime_types")) {
			if (!MIME_TYPES.contains(o)) {
				throw new IllegalArgumentException("documents.mime_types: " + o);
			}
			c.mimeTypes.add((String) o);
		}
		if (c.mimeTypes.isEmpty()) {
			throw new IllegalArgumentException("documents.mime_types empty");
		}
		Integer prev = null;
		for (Object o : list(a, "thresholds_days")) {
			if (!(o instanceof Integer) || (Integer) o < 1 || (Integer) o > 730 || (prev != null && (Integer) o >= prev)) {
				throw new IllegalArgumentException("thresholds_days must be whole days, largest first");
			}
			prev = (Integer) o;
			c.thresholdsDays.add(prev);
		}
		if (c.thresholdsDays.isEmpty()) {
			throw new IllegalArgumentException("thresholds_days empty");
		}
		c.includeExpired = bool(a, "include_expired");
		c.expiredLookbackDays = intIn(a, "expired_lookback_days", 1, 3650);
		Object rt = a.get("expiry_run_time");
		if (rt != null) {
			if (!(rt instanceof String) || !RUN_TIME_RX.matcher((String) rt).matches()) {
				throw new IllegalArgumentException("expiry_run_time must be HH:mm (24 h)");
			}
			c.expiryRunTime = LocalTime.parse((String) rt);
		}
		Map<String, Object> rr = map(a, "reference_request");
		c.referenceSubject = str(rr, "subject");
		c.referenceBody = str(rr, "body");
		if (c.referenceSubject.indexOf('\n') >= 0 || c.referenceSubject.indexOf('\r') >= 0) {
			throw new IllegalArgumentException("reference_request.subject must be one line");
		}
		Map<String, Object> pa = map(root, "provider_attributes");
		for (String k : ATTRIBUTE_KEYS) {
			c.providerAttributes.put(k, str(pa, k));
		}
		return c;
	}

	// ── strict readers ───────────────────────────────────────────────────────────────────────────────────────

	@SuppressWarnings("unchecked")
	static Map<String, Object> asMap(Object o, String what) {
		if (!(o instanceof Map)) {
			throw new IllegalArgumentException(what + " must be an object");
		}
		return (Map<String, Object>) o;
	}

	static Map<String, Object> map(Map<String, Object> m, String k) {
		return asMap(m.get(k), k);
	}

	static List<?> list(Map<String, Object> m, String k) {
		Object o = m.get(k);
		if (!(o instanceof List)) {
			throw new IllegalArgumentException(k + " must be a list");
		}
		return (List<?>) o;
	}

	static String str(Map<String, Object> m, String k) {
		Object o = m.get(k);
		if (!(o instanceof String) || ((String) o).trim().isEmpty()) {
			throw new IllegalArgumentException(k + " must be text");
		}
		return (String) o;
	}

	static boolean bool(Map<String, Object> m, String k) {
		Object o = m.get(k);
		if (!(o instanceof Boolean)) {
			throw new IllegalArgumentException(k + " must be true or false");
		}
		return (Boolean) o;
	}

	static int intIn(Map<String, Object> m, String k, int lo, int hi) {
		Object o = m.get(k);
		if (!(o instanceof Integer) || (Integer) o < lo || (Integer) o > hi) {
			throw new IllegalArgumentException(k + " must be " + lo + ".." + hi);
		}
		return (Integer) o;
	}

	static String oneOf(Map<String, Object> m, String k, Set<String> allowed) {
		String s = str(m, k);
		if (!allowed.contains(s)) {
			throw new IllegalArgumentException(k + " must be one of " + allowed);
		}
		return s;
	}

	static void fixed(Map<String, Object> m, String k, List<String> expected) {
		if (!expected.equals(list(m, k))) {
			throw new IllegalArgumentException(k + " must be exactly " + expected + " (server)");
		}
	}

	static void options(Map<String, Object> m, String k, Map<String, Option> into) {
		for (Object o : list(m, k)) {
			Map<String, Object> x = asMap(o, k + "[]");
			String id = str(x, "id");
			if (into.put(id, new Option(id, str(x, "label"))) != null) {
				throw new IllegalArgumentException("duplicate " + k + " id " + id);
			}
		}
		if (into.isEmpty()) {
			throw new IllegalArgumentException(k + " empty");
		}
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import java.text.Normalizer;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

import org.openmrs.Provider;
import org.openmrs.ProviderAttribute;

/**
 * Deterministic credential checks (TASK-0077, ADR 0019). No AI, no I/O: the same rules run on save, on
 * {@code POST /credential/check} (the phone's AI pre-fill review) and in the tests.
 * <ul>
 * <li>DEA number (21 CFR 1301; DEA registration number format): 2 letters + 7 digits. 1st = registrant type letter, 2nd
 * = first letter of the registrant's last name or 9 (business name). Check digit: (d1 + d3 + d5) + 2 x (d2 + d4 + d6);
 * its last digit must equal d7.</li>
 * <li>NPI (45 CFR 162.406): 10 digits starting 1 or 2; the 10th is the ISO/IEC 7812 Luhn check digit computed over
 * the prefix 80840 + the first 9 digits (equivalently: Luhn over the 9 digits + 24).</li>
 * </ul>
 */
public final class CredentialChecks {

	public static final String PREFIX = "agenticmrs.credentialing.";

	static final Pattern DEA = Pattern.compile("^[A-Z][A-Z9][0-9]{7}$");

	static final Pattern NPI = Pattern.compile("^[12][0-9]{9}$");

	/**
	 * A strict single address (RFC 5322 subset): no spaces, commas, '?', '&', '%', quotes or line breaks, so a value can
	 * never add a second recipient or a header to a mailto: link.
	 */
	static final Pattern EMAIL = Pattern.compile("^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9-]{1,63}(\\.[A-Za-z0-9-]{1,63})+$");

	private CredentialChecks() {
	}

	/** One check result: {@code code} without the {@link #PREFIX}. */
	public static final class Issue {

		public final String code, message, field;

		public Issue(String code, String message, String field) {
			this.code = code;
			this.message = message;
			this.field = field;
		}

		public String fullCode() {
			return PREFIX + code;
		}

		@Override
		public String toString() {
			return code + (field == null ? "" : "(" + field + ")");
		}
	}

	/** Errors (block a save) and warnings (shown, never block). */
	public static final class Result {

		public final List<Issue> errors = new ArrayList<Issue>();

		public final List<Issue> warnings = new ArrayList<Issue>();

		public Result error(String code, String field, String message) {
			errors.add(new Issue(code, message, field));
			return this;
		}

		public Result warn(String code, String field, String message) {
			warnings.add(new Issue(code, message, field));
			return this;
		}

		public boolean ok() {
			return errors.isEmpty();
		}

		public boolean hasError(String code) {
			for (Issue i : errors) {
				if (i.code.equals(code)) {
					return true;
				}
			}
			return false;
		}

		public boolean hasWarning(String code) {
			for (Issue i : warnings) {
				if (i.code.equals(code)) {
					return true;
				}
			}
			return false;
		}
	}

	/** The values of one credential to check (already trimmed; null = empty). */
	public static class Values {

		public String type, number, issuingAuthority, jurisdiction, status, verificationMethod, notes;

		public LocalDate issuedOn, expiresOn, verifiedOn;

		public List<String> deaSchedules = new ArrayList<String>();
	}

	// ── number checks ────────────────────────────────────────────────────────────────────────────────────────

	public static boolean deaFormat(String n) {
		return n != null && DEA.matcher(n).matches();
	}

	/** True when the DEA check digit is right (format must already match). */
	public static boolean deaCheckDigit(String n) {
		if (!deaFormat(n)) {
			return false;
		}
		int[] d = new int[7];
		for (int i = 0; i < 7; i++) {
			d[i] = n.charAt(2 + i) - '0';
		}
		int sum = d[0] + d[2] + d[4] + 2 * (d[1] + d[3] + d[5]);
		return sum % 10 == d[6];
	}

	public static boolean npiFormat(String n) {
		return n != null && NPI.matcher(n).matches();
	}

	/** Luhn over "80840" + the NPI's 10 digits (the last one being the check digit). */
	public static boolean npiCheckDigit(String n) {
		return npiFormat(n) && luhn("80840" + n);
	}

	static boolean luhn(String digits) {
		int sum = 0;
		boolean dbl = false;
		for (int i = digits.length() - 1; i >= 0; i--) {
			int v = digits.charAt(i) - '0';
			if (dbl) {
				v *= 2;
				if (v > 9) {
					v -= 9;
				}
			}
			sum += v;
			dbl = !dbl;
		}
		return sum % 10 == 0;
	}

	public static boolean email(String e) {
		return e != null && e.length() <= 254 && EMAIL.matcher(e).matches();
	}

	/** Upper-case letters and digits only (DEA / NPI as typed: "ab 123-4563" → "AB1234563"). */
	public static String compact(String s) {
		return s == null ? null : s.replaceAll("[\\s-]", "").toUpperCase(Locale.ROOT);
	}

	// ── names ────────────────────────────────────────────────────────────────────────────────────────────────

	/** Lower-case letter words without accents ("Dr. Anné O'Neil" → [dr, anne, oneil]). */
	static Set<String> words(String s) {
		Set<String> out = new LinkedHashSet<String>();
		if (s == null) {
			return out;
		}
		String n = Normalizer.normalize(s, Normalizer.Form.NFD).replaceAll("\\p{M}", "").toLowerCase(Locale.ROOT)
		        .replaceAll("['’`.]", "");
		for (String w : n.split("[^a-z0-9]+")) {
			if (w.length() > 1) {
				out.add(w);
			}
		}
		return out;
	}

	/**
	 * True when the holder name on a document plausibly names the provider: the family name and at least one given
	 * name word both appear (order, titles, middle names and accents ignored). A warning only, never a block.
	 */
	public static boolean nameMatches(String holder, String given, String family) {
		Set<String> h = words(holder);
		Set<String> f = words(family);
		Set<String> g = words(given);
		if (h.isEmpty() || f.isEmpty()) {
			return false;
		}
		if (!h.containsAll(f)) {
			return false;
		}
		if (g.isEmpty()) {
			return true;
		}
		for (String w : g) {
			if (h.contains(w)) {
				return true;
			}
		}
		return false;
	}

	// ── a credential ─────────────────────────────────────────────────────────────────────────────────────────

	/**
	 * Field rules of one credential against the configuration. {@code familyName} (the provider's, may be null) drives
	 * the DEA 2nd-letter warning. Duplicates and holder-name checks need data and are added by the service.
	 */
	public static Result check(CredentialingConfig cfg, Values v, LocalDate today, String familyName) {
		Result r = new Result();
		CredentialingConfig.Type t = cfg.type(v.type);
		if (t == null) {
			return r.error("unknownType", "type", "unknown credential type '" + v.type + "'");
		}
		if (v.status == null || !CredentialingConfig.STATUSES.contains(v.status)) {
			r.error("unknownStatus", "status", "status must be one of " + CredentialingConfig.STATUSES);
		}
		length(r, "number", v.number, cfg.numberMax);
		length(r, "issuingAuthority", v.issuingAuthority, cfg.textMax);
		length(r, "jurisdiction", v.jurisdiction, Math.min(100, cfg.textMax));
		length(r, "notes", v.notes, cfg.notesMax);
		if (v.number == null) {
			if (t.numberRequired) {
				r.error("numberRequired", "number", t.label + " needs a number");
			}
		} else if ("dea".equals(t.numberCheck)) {
			if (!deaFormat(v.number)) {
				r.error("deaFormat", "number", "a DEA number is 2 letters and 7 digits (e.g. AB1234563)");
			} else if (!deaCheckDigit(v.number)) {
				r.error("deaCheckDigit", "number", "the DEA check digit does not match: please re-check the number");
			} else if (familyName != null) {
				char second = v.number.charAt(1);
				Set<String> fam = words(familyName);
				String first = fam.isEmpty() ? null : fam.iterator().next();
				if (second != '9' && first != null && Character.toUpperCase(first.charAt(0)) != second) {
					r.warn("deaNameInitial", "number",
					    "the 2nd letter of a DEA number is usually the first letter of the last name (or 9)");
				}
			}
		} else if ("npi".equals(t.numberCheck)) {
			if (!npiFormat(v.number)) {
				r.error("npiFormat", "number", "an NPI is 10 digits starting with 1 or 2");
			} else if (!npiCheckDigit(v.number)) {
				r.error("npiCheckDigit", "number", "the NPI check digit does not match: please re-check the number");
			}
		}
		if ("required".equals(t.jurisdiction) && v.jurisdiction == null) {
			r.error("invalid", "jurisdiction", t.label + " needs the state / country that issued it");
		}
		if ("required".equals(t.expires) && v.expiresOn == null) {
			r.error("expiryRequired", "expiresOn", t.label + " needs an expiry date");
		}
		if ("none".equals(t.expires) && v.expiresOn != null) {
			r.error("invalid", "expiresOn", t.label + " has no expiry date");
		}
		if (v.issuedOn != null && v.issuedOn.isAfter(today)) {
			r.error("issuedInFuture", "issuedOn", "the issue date is in the future");
		}
		if (v.issuedOn != null && v.expiresOn != null && !v.expiresOn.isAfter(v.issuedOn)) {
			r.error("expiryBeforeIssue", "expiresOn", "the expiry date must be after the issue date");
		}
		if (v.verifiedOn != null && v.verifiedOn.isAfter(today)) {
			r.error("verifiedInFuture", "verifiedOn", "the verification date is in the future");
		}
		if (v.verificationMethod != null && !cfg.verificationMethods.containsKey(v.verificationMethod)) {
			r.error("unknownVerificationMethod", "verificationMethod", "unknown verification method");
		}
		if (!v.deaSchedules.isEmpty()) {
			if (!t.schedules) {
				r.error("schedulesNotAllowed", "deaSchedules", t.label + " has no controlled-substance schedules");
			}
			for (String s : v.deaSchedules) {
				if (!CredentialingConfig.DEA_SCHEDULES.contains(s)) {
					r.error("unknownSchedule", "deaSchedules", "schedule must be one of " + CredentialingConfig.DEA_SCHEDULES);
					break;
				}
			}
		} else if ("dea".equals(t.numberCheck)) {
			r.error("schedulesRequired", "deaSchedules", "pick the schedules the DEA registration covers");
		}
		if (v.expiresOn != null && v.expiresOn.isBefore(today)
		        && ("active".equals(v.status) || "pending".equals(v.status))) {
			r.warn("expired", "expiresOn", "already past its expiry date: it will show as expired");
		}
		return r;
	}

	static void length(Result r, String field, String value, int max) {
		if (value != null && value.length() > max) {
			r.error("tooLong", field, field + " is longer than " + max + " characters");
		}
	}

	/** The status shown: an active / pending record past its expiry date is expired. */
	public static String effectiveStatus(String stored, LocalDate expiresOn, LocalDate today) {
		if (expiresOn != null && expiresOn.isBefore(today) && ("active".equals(stored) || "pending".equals(stored))) {
			return "expired";
		}
		return stored;
	}

	/**
	 * Provider attribute "Credential Status" (attribute-types.json: verified | pending | expired | suspended) for an
	 * effective status: active + verified on a date = verified, active without verification = pending.
	 */
	public static String summaryStatus(String effective, LocalDate verifiedOn) {
		if ("active".equals(effective)) {
			return verifiedOn != null ? "verified" : "pending";
		}
		if ("suspended".equals(effective) || "revoked".equals(effective)) {
			return "suspended";
		}
		return effective;
	}

	// ── ordering privileges (TASK-0085, ADR 0022) ────────────────────────────────────────────────────────────

	/**
	 * Provider attribute type "Ordering Privileges" (knowledgebase/credentialing/attribute-types.json, key
	 * {@code ordering_privileges}): {@value #PRIVILEGES_CREDENTIALED} | {@value #PRIVILEGES_NOT_CREDENTIALED}. Absent =
	 * credentialed (staff who were ordering before 1.9.1 keep ordering).
	 */
	public static final String ORDERING_ATTRIBUTE_UUID = "a9e1c005-0000-4000-8000-00000000000a";

	public static final String PRIVILEGES_CREDENTIALED = "credentialed", PRIVILEGES_NOT_CREDENTIALED = "not_credentialed";

	/** Ordering state: can order / marked not credentialed by an admin / provider record retired (deactivated). */
	public static final String STATE_ACTIVE = "active", STATE_NOT_CREDENTIALED = "not_credentialed",
	        STATE_DEACTIVATED = "deactivated";

	/**
	 * The stored Ordering Privileges value (trimmed, lower case) or null when the provider has none. Reads the
	 * provider as loaded (its attribute collection), never runs a query: safe on the guard path, where a query could
	 * auto-flush the caller's unsaved encounter (1.7.3 lesson).
	 */
	public static String orderingPrivileges(Provider p) {
		if (p == null || p.getAttributes() == null) {
			return null;
		}
		for (ProviderAttribute a : p.getActiveAttributes()) {
			if (a.getAttributeType() != null && ORDERING_ATTRIBUTE_UUID.equals(a.getAttributeType().getUuid())) {
				// FreeText: the stored reference is the text itself; a new, unsaved attribute has only its value
				String s;
				try {
					s = a.getValueReference();
				}
				catch (RuntimeException notYetPersisted) {
					s = null; // core: NotYetPersistedException for a value set but not yet serialised
				}
				if (s == null) {
					Object v = a.getValue();
					s = v == null ? null : String.valueOf(v);
				}
				return s == null || s.trim().isEmpty() ? null : s.trim().toLowerCase(Locale.ROOT);
			}
		}
		return null;
	}

	/**
	 * {@value #STATE_DEACTIVATED} (provider retired) wins over {@value #STATE_NOT_CREDENTIALED}; everything else is
	 * {@value #STATE_ACTIVE}. Licence / DEA expiry and the computed Credential Status attribute are NOT read: owner
	 * decision 2026-12-24, expiry alerts only.
	 */
	// SEC[P2|AUTHZ|SEC-1821]: (clinical-legal) expired DEA does not block controlled-substance orders (owner decision 2026-12-24); 21 CFR 1306.03 needs a current registration to prescribe controlled substances; decide before US production (owner + schema)
	public static String orderingState(Provider p) {
		if (p == null) {
			return STATE_ACTIVE;
		}
		if (Boolean.TRUE.equals(p.getRetired())) {
			return STATE_DEACTIVATED;
		}
		return PRIVILEGES_NOT_CREDENTIALED.equals(orderingPrivileges(p)) ? STATE_NOT_CREDENTIALED : STATE_ACTIVE;
	}

	/** canOrder = not retired and Ordering Privileges is not "not_credentialed". */
	public static boolean canOrder(Provider p) {
		return STATE_ACTIVE.equals(orderingState(p));
	}
}

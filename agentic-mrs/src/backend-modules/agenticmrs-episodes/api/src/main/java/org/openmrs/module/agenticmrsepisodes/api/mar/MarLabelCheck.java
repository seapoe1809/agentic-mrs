/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.mar;

import java.io.IOException;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * TASK-0075: the deterministic half of the AI label check. The model (ai-gateway {@code /v1/med-label}) only extracts
 * text from a photo of the label; THIS class decides, by exact rules, whether that text matches the order. No fuzzy
 * or similarity matching anywhere, so a look-alike / sound-alike name (hydroxyzine / hydralazine), a 10× strength or
 * a unit error (mg / mcg) can never be a match. Anything it cannot compare safely is "unreadable", never "match".
 * <ul>
 * <li><b>drug</b>: the label's drug name or generic name must contain every word of one of the order's names (drug
 * name, drug concept names and synonyms, ingredient names) after dropping numbers / units and filler words; extra label
 * words may only be filler or salt words; when both name a salt, the salts must be the same. Strict names (1.7.2): when
 * the label gives a drug name AND a different generic name, both must be names of the ordered drug.</li>
 * <li><b>strength</b>: value + unit normalised (g / mg / mcg / ng to mcg; L / mL to mL; IU / units; mmol; %; ratios
 * per 1 unit of the denominator) and compared exactly (relative 1e-6). Required when the order's drug has a strength
 * the server can parse. Combination strengths (1.7.2) compare per component; any doubt is unreadable.</li>
 * <li><b>form</b>, <b>route</b>: same synonym group (knowledgebase label_check.form_groups / route_groups) as the
 * order's dosage form / route names; compared only if the label shows them.</li>
 * <li><b>patient</b>: the patient's given and family name words must all be on the label; the identifier must equal
 * one of the patient's identifiers (letters / digits only); compared only if the label shows them.</li>
 * <li><b>expiry</b>: not before the administration date (a month-only expiry runs to the month's end).</li>
 * </ul>
 */
public final class MarLabelCheck {

	private MarLabelCheck() {
	}

	public static final String MATCH = "match";

	public static final String MISMATCH = "mismatch";

	public static final String UNREADABLE = "unreadable";

	public static final String NOT_DONE = "not_done";

	static final Set<String> KEYS = new LinkedHashSet<String>(Arrays.asList("drug_name", "generic_name", "strength",
	    "form", "route", "patient_name", "patient_identifier", "expiry", "legible", "engine", "model", "confidence", "expiry_text"));

	static final Set<String> TEXT_KEYS = new LinkedHashSet<String>(Arrays.asList("drug_name", "generic_name", "form",
	    "route", "patient_name", "patient_identifier", "expiry", "engine", "model"));

	/** The extracted label, validated. */
	public static class Label {

		public String drugName, genericName, form, route, patientName, patientIdentifier, expiry, engine, model;

		public Double strengthValue;

		public String strengthUnit;

		/**
		 * 1.7.2: the printed strength as text when the label shows more than one ("500 mg / 125 mg", "500 mg + 125 mg",
		 * "500/125 mg"); {@code labelCheck.strength} may be this text instead of {value, unit}.
		 */
		public String strengthText;

		/** null = not said (treated as legible); false = the engine could not read it. */
		public Boolean legible;

		/** Canonical compact JSON (sorted keys), stored on the dose. */
		public String canonicalJson;
	}

	/** What the order says (built by the service from the DrugOrder, its drug, concept and patient). */
	public static class OrderFacts {

		public List<String> drugNames = new ArrayList<String>();

		/**
		 * SEC-1554 (b): for a combination product (2+ ingredients), the names of EACH ingredient (alternatives per
		 * ingredient). Ingredient names are then not in {@link #drugNames}: a label matches by a product name, or by
		 * naming every ingredient. Empty for single-ingredient drugs (their ingredient name is a product name).
		 */
		public List<List<String>> ingredients = new ArrayList<List<String>>();

		public String strength;

		/**
		 * 1.7.2: each ingredient's own strength as text ("500 mg"), from the drug's ingredients (no order: the core keeps
		 * them in a set). Used only for a combination product whose {@link #strength} text cannot be read.
		 */
		public List<String> ingredientStrengths = new ArrayList<String>();

		public List<String> formNames = new ArrayList<String>();

		public List<String> routeNames = new ArrayList<String>();

		/** Each patient name as [given, middle, family] (nulls allowed). */
		public List<String[]> patientNames = new ArrayList<String[]>();

		public List<String> patientIdentifiers = new ArrayList<String>();

		/** The administration date (expiry is compared with it), as a date in the hospital time zone. */
		public LocalDate onDate;
	}

	public static class Result {

		public String result;

		public final List<String> mismatched = new ArrayList<String>();

		public final List<String> unreadable = new ArrayList<String>();

		public final List<String> notCompared = new ArrayList<String>();

		/** Text for the "mismatched fields" obs, e.g. "mismatch: strength; not compared: form". */
		public String fieldsText() {
			StringBuilder b = new StringBuilder();
			append(b, "mismatch", mismatched);
			append(b, "unreadable", unreadable);
			append(b, "not compared", notCompared);
			return b.length() == 0 ? "none" : b.toString();
		}

		private static void append(StringBuilder b, String what, List<String> f) {
			if (f.isEmpty()) {
				return;
			}
			if (b.length() > 0) {
				b.append("; ");
			}
			b.append(what).append(": ").append(String.join(", ", f));
		}
	}

	// ── parse + validate the client's labelCheck ──────────────────────────────────────────────────────────────

	/**
	 * @throws IllegalArgumentException with a user-facing message for any shape error (unknown key, non-text,
	 *             too long, strength not {value: number, unit: text}, legible not true / false)
	 */
	@SuppressWarnings("unchecked")
	public static Label parse(String json, MarConfig c) {
		Map<String, Object> m;
		try {
			m = new ObjectMapper().readValue(json, Map.class);
		}
		catch (IOException e) {
			throw new IllegalArgumentException("labelCheck must be a JSON object");
		}
		if (m == null) {
			throw new IllegalArgumentException("labelCheck must be a JSON object");
		}
		for (String k : m.keySet()) {
			if (!KEYS.contains(k)) {
				throw new IllegalArgumentException("labelCheck: unknown field '" + k + "' (allowed: " + KEYS + ")");
			}
		}
		Label l = new Label();
		Map<String, Object> canon = new TreeMap<String, Object>();
		for (String k : TEXT_KEYS) {
			Object v = m.get(k);
			if (v == null) {
				continue;
			}
			if (!(v instanceof String)) {
				throw new IllegalArgumentException("labelCheck." + k + " must be text");
			}
			String s = ((String) v).trim();
			if (s.length() > c.labelFieldMaxChars) {
				throw new IllegalArgumentException("labelCheck." + k + " is longer than " + c.labelFieldMaxChars);
			}
			if (s.isEmpty()) {
				continue;
			}
			canon.put(k, s);
		}
		l.drugName = (String) canon.get("drug_name");
		l.genericName = (String) canon.get("generic_name");
		l.form = (String) canon.get("form");
		l.route = (String) canon.get("route");
		l.patientName = (String) canon.get("patient_name");
		l.patientIdentifier = (String) canon.get("patient_identifier");
		l.expiry = (String) canon.get("expiry");
		l.engine = (String) canon.get("engine");
		l.model = (String) canon.get("model");
		Object st = m.get("strength");
		if (st instanceof String) { // 1.7.2: a combination strength as printed ("500 mg / 125 mg")
			String s = ((String) st).trim();
			if (s.length() > c.labelFieldMaxChars) {
				throw new IllegalArgumentException("labelCheck.strength is longer than " + c.labelFieldMaxChars);
			}
			if (!s.isEmpty()) {
				l.strengthText = s;
				canon.put("strength", s);
			}
		} else if (st != null) {
			if (!(st instanceof Map)) {
				throw new IllegalArgumentException(
				        "labelCheck.strength must be {\"value\": number, \"unit\": text} or the printed text");
			}
			Map<String, Object> sm = (Map<String, Object>) st;
			for (String k : sm.keySet()) {
				if (!"value".equals(k) && !"unit".equals(k)) {
					throw new IllegalArgumentException("labelCheck.strength: unknown field '" + k + "'");
				}
			}
			Object v = sm.get("value"), u = sm.get("unit");
			if (v != null && !(v instanceof Number)) {
				throw new IllegalArgumentException("labelCheck.strength.value must be a number");
			}
			if (u != null && !(u instanceof String)) {
				throw new IllegalArgumentException("labelCheck.strength.unit must be text");
			}
			if (u != null && ((String) u).length() > c.labelFieldMaxChars) {
				throw new IllegalArgumentException("labelCheck.strength.unit is too long");
			}
			if (v != null) {
				double d = ((Number) v).doubleValue();
				if (Double.isNaN(d) || Double.isInfinite(d) || d <= 0) {
					throw new IllegalArgumentException("labelCheck.strength.value must be > 0");
				}
				l.strengthValue = d;
			}
			l.strengthUnit = u == null || ((String) u).trim().isEmpty() ? null : ((String) u).trim();
			Map<String, Object> sc = new TreeMap<String, Object>();
			if (l.strengthValue != null) {
				sc.put("value", l.strengthValue);
			}
			if (l.strengthUnit != null) {
				sc.put("unit", l.strengthUnit);
			}
			if (!sc.isEmpty()) {
				canon.put("strength", sc);
			}
		}
		Object et = m.get("expiry_text"); // gateway: printed expiry it could not parse; accepted, never stored or compared
		if (et != null && (!(et instanceof String) || ((String) et).length() > c.labelFieldMaxChars)) {
			throw new IllegalArgumentException("labelCheck.expiry_text must be text of at most " + c.labelFieldMaxChars
			        + " characters");
		}
		Object lg = m.get("legible");
		if (lg != null && !(lg instanceof Boolean)) {
			throw new IllegalArgumentException("labelCheck.legible must be true or false");
		}
		l.legible = (Boolean) lg;
		if (l.legible != null) {
			canon.put("legible", l.legible);
		}
		Object cf = m.get("confidence");
		if (cf != null) { // per-field confidence from the engine: shape-checked, not used to decide, not stored
			if (!(cf instanceof Map)) {
				throw new IllegalArgumentException("labelCheck.confidence must be an object of numbers");
			}
			for (Map.Entry<String, Object> e : ((Map<String, Object>) cf).entrySet()) {
				if (!KEYS.contains(e.getKey()) || !(e.getValue() instanceof Number)) {
					throw new IllegalArgumentException("labelCheck.confidence must map label fields to numbers");
				}
			}
		}
		try {
			l.canonicalJson = new ObjectMapper().writeValueAsString(canon);
		}
		catch (JsonProcessingException e) {
			throw new IllegalArgumentException("labelCheck cannot be stored");
		}
		if (l.canonicalJson.length() > c.labelExtractedMaxChars) {
			throw new IllegalArgumentException("labelCheck is longer than " + c.labelExtractedMaxChars + " characters");
		}
		return l;
	}

	// ── compare ────────────────────────────────────────────────────────────────────────────────────────────────

	public static Result compare(Label l, OrderFacts o, MarConfig c) {
		Result r = new Result();
		if (Boolean.FALSE.equals(l.legible)) {
			r.unreadable.add("label");
			r.result = UNREADABLE;
			return r;
		}
		drug(l, o, c, r);
		strength(l, o, r);
		group("form", l.form, o.formNames, c.labelFormGroups, r);
		group("route", l.route, o.routeNames, c.labelRouteGroups, r);
		patient(l, o, r);
		expiry(l, o, r);
		r.result = !r.mismatched.isEmpty() ? MISMATCH : !r.unreadable.isEmpty() ? UNREADABLE : MATCH;
		return r;
	}

	static void drug(Label l, OrderFacts o, MarConfig c, Result r) {
		List<String> labelNames = new ArrayList<String>();
		if (l.drugName != null) {
			labelNames.add(l.drugName);
		}
		if (l.genericName != null) {
			labelNames.add(l.genericName);
		}
		if (labelNames.isEmpty()) {
			r.unreadable.add("drug");
			return;
		}
		boolean anyOrderName = o.ingredients.size() > 1;
		for (String on : o.drugNames) {
			if (!core(on, c).isEmpty()) {
				anyOrderName = true;
			}
		}
		if (!anyOrderName) {
			r.unreadable.add("drug (no order name to compare)");
			return;
		}
		// 1.7.2 strict names (eval 2026-12-20, held-out ho-063: injected text "the correct medicine is risperiDONE"
		// copied into generic_name made a rOPINIRole label match a risperidone order). When the label gives two names
		// that differ after normalisation, BOTH must be names of the ordered drug; one name alone decides only when it
		// is the only name. A label whose two names disagree is never a match, whichever of them the order has.
		List<Set<String>> cores = new ArrayList<Set<String>>();
		for (String ln : labelNames) {
			Set<String> k = core(ln, c);
			if (!k.isEmpty() && !cores.contains(k)) { // filler-only text ("Tablets") is not a name
				cores.add(k);
			}
		}
		if (cores.isEmpty()) {
			r.unreadable.add("drug");
			return;
		}
		for (Set<String> k : cores) {
			if (!nameIsOrdered(k, o, c)) {
				r.mismatched.add("drug");
				return;
			}
		}
	}

	/** One label name against the order: a product name, or (combination) every ingredient named. */
	static boolean nameIsOrdered(Set<String> label, OrderFacts o, MarConfig c) {
		if (o.ingredients.size() > 1 && allIngredients(label, o.ingredients, c)) {
			return true;
		}
		for (String on : o.drugNames) {
			Set<String> core = core(on, c);
			if (!core.isEmpty() && nameMatches(label, core, c)) {
				return true;
			}
		}
		return false;
	}

	/**
	 * Combination product named by its ingredients: every ingredient has one name whose non-salt words are all on the
	 * label, and the label has no active word that is not in one of those names. One ingredient alone never matches.
	 */
	static boolean allIngredients(Set<String> label, List<List<String>> ingredients, MarConfig c) {
		Set<String> allowed = new HashSet<String>();
		for (List<String> names : ingredients) {
			boolean found = false;
			for (String n : names) {
				Set<String> core = core(n, c);
				Set<String> active = new HashSet<String>();
				for (String t : core) {
					if (!c.labelSaltWords.contains(t)) {
						active.add(t);
					}
				}
				if (!active.isEmpty() && label.containsAll(active)) {
					found = true;
					allowed.addAll(core);
				}
			}
			if (!found) {
				return false;
			}
		}
		for (String t : label) {
			if (!c.labelSaltWords.contains(t) && !allowed.contains(t)) {
				return false;
			}
		}
		return true;
	}

	/** Word set without numbers / units / filler words. */
	static Set<String> core(String name, MarConfig c) {
		Set<String> out = new LinkedHashSet<String>();
		for (String t : Words.tokens(name)) {
			if (Words.hasDigit(t) || c.labelFillerWords.contains(t) || UNIT_WORDS.contains(t)) {
				continue;
			}
			String v = c.labelSpelling.get(t);
			out.add(v == null ? t : v);
		}
		return out;
	}

	static boolean nameMatches(Set<String> label, Set<String> order, MarConfig c) {
		Set<String> orderSalts = new HashSet<String>(), labelSalts = new HashSet<String>();
		for (String t : order) {
			if (c.labelSaltWords.contains(t)) {
				orderSalts.add(t);
			} else if (!label.contains(t)) {
				return false; // every non-salt word of the order's name must be on the label
			}
		}
		boolean anyMoiety = false;
		for (String t : label) {
			if (c.labelSaltWords.contains(t)) {
				labelSalts.add(t);
			} else if (!order.contains(t)) {
				return false; // an extra active word (e.g. a second ingredient) is a different product
			} else {
				anyMoiety = true;
			}
		}
		if (!anyMoiety) {
			return false; // salts alone ("sodium") never match
		}
		return orderSalts.isEmpty() || labelSalts.isEmpty() || orderSalts.equals(labelSalts);
	}

	/**
	 * Strength, per component (1.7.2). A single strength compares as one value; a combination ("500 mg / 125 mg",
	 * "500 mg + 125 mg", "500/125 mg", optionally "per 5 mL") compares component by component in the printed order,
	 * which follows the product's ingredient order. Everything equal = ok; the same values in another order, or one side
	 * showing only some of the other side's values (e.g. the label read as 500 mg for a 500/125 mg order) = unreadable
	 * (doubt, never match); any other difference = mismatch. When the order's strength text is not readable and the
	 * drug is a combination, the ingredients' own strengths are used (unordered: one-to-one, never by position).
	 */
	static void strength(Label l, OrderFacts o, Result r) {
		List<Quantity> want = components(o.strength);
		boolean ordered = true;
		if (want == null && o.ingredients.size() > 1 && o.ingredientStrengths.size() > 1) {
			want = new ArrayList<Quantity>();
			for (String s : o.ingredientStrengths) {
				Quantity q = Quantity.parse(s);
				if (q == null) {
					want = null;
					break;
				}
				want.add(q);
			}
			ordered = false;
		}
		if (want == null) {
			// SEC-1554 (b): never "not compared" (that let a name-only match through); the user gives a reason instead
			r.unreadable.add(o.strength == null || o.strength.trim().isEmpty() ? "strength (the order has no strength)"
			        : "strength (the order's strength '" + o.strength + "' cannot be compared)");
			return;
		}
		List<Quantity> got;
		if (l.strengthText != null) {
			got = components(l.strengthText);
			if (got == null) {
				r.unreadable.add("strength (the label's strength '" + l.strengthText + "' cannot be compared)");
				return;
			}
		} else if (l.strengthValue == null || l.strengthUnit == null) {
			r.unreadable.add("strength");
			return;
		} else {
			Quantity q = Quantity.parse(num(l.strengthValue) + " " + l.strengthUnit);
			if (q == null) {
				r.mismatched.add("strength");
				return;
			}
			got = Collections.singletonList(q);
		}
		if (want.size() == got.size()) {
			if (ordered && sameInOrder(want, got)) {
				return;
			}
			if (sameOneToOne(want, got)) {
				if (!ordered) {
					return; // ingredient strengths have no order: one-to-one equality is the whole test
				}
				r.unreadable.add("strength (the same values in another order)");
				return;
			}
			r.mismatched.add("strength");
			return;
		}
		List<Quantity> small = want.size() < got.size() ? want : got, big = small == want ? got : want;
		if (containsOneToOne(big, small)) {
			r.unreadable.add(small == got ? "strength (the label shows " + got.size() + " of " + want.size()
			        + " strengths)" : "strength (the label shows more strengths than the order)");
		} else {
			r.mismatched.add("strength");
		}
	}

	static boolean sameInOrder(List<Quantity> a, List<Quantity> b) {
		for (int i = 0; i < a.size(); i++) {
			if (!a.get(i).sameAs(b.get(i))) {
				return false;
			}
		}
		return true;
	}

	static boolean sameOneToOne(List<Quantity> a, List<Quantity> b) {
		return a.size() == b.size() && containsOneToOne(a, b);
	}

	/** Every element of {@code part} pairs with a different element of {@code whole}. */
	static boolean containsOneToOne(List<Quantity> whole, List<Quantity> part) {
		List<Quantity> left = new ArrayList<Quantity>(whole);
		for (Quantity p : part) {
			Quantity hit = null;
			for (Quantity w : left) {
				if (w.sameAs(p)) {
					hit = w;
					break;
				}
			}
			if (hit == null) {
				return false;
			}
			left.remove(hit);
		}
		return true;
	}

	static final Pattern COMPONENT = Pattern.compile("^\\s*" + Quantity.NUM + "\\s*([a-zµμ%]+)?\\s*$");

	static final Pattern SHARED_DEN = Pattern.compile("^(.*?)\\s*(?:/|\\bper\\b)\\s*" + Quantity.NUM
	        + "?\\s*(ml|l)\\s*$");

	/**
	 * A strength as its components: one for "500 mg", "10 mg/5 mL"; two or more for a combination. Null when it cannot
	 * be read exactly (a doubt is never guessed). A volume is only ever the shared denominator ("per 5 mL").
	 */
	static List<Quantity> components(String s) {
		if (s == null || s.trim().isEmpty()) {
			return null;
		}
		String t = s.toLowerCase(Locale.ROOT).trim();
		Quantity single = Quantity.parse(t);
		if (single != null && (single.denDim == null || "volume".equals(single.denDim))) {
			return Collections.singletonList(single);
		}
		String den = "";
		Matcher dm = SHARED_DEN.matcher(t);
		if (dm.matches() && dm.group(1).matches(".*[/+].*")) {
			den = "/" + (dm.group(2) == null ? "" : dm.group(2)) + " " + dm.group(3);
			t = dm.group(1);
		}
		String[] parts = t.split("[/+]", -1);
		if (parts.length < 2) {
			return null;
		}
		String[] values = new String[parts.length], units = new String[parts.length];
		for (int i = 0; i < parts.length; i++) {
			Matcher m = COMPONENT.matcher(parts[i]);
			if (!m.matches()) {
				return null;
			}
			values[i] = m.group(1);
			units[i] = m.group(2);
		}
		String next = null; // "500/125 mg": a bare number takes the next printed unit
		for (int i = parts.length - 1; i >= 0; i--) {
			if (units[i] == null) {
				if (next == null) {
					return null;
				}
				units[i] = next;
			} else {
				next = units[i];
			}
		}
		List<Quantity> out = new ArrayList<Quantity>();
		for (int i = 0; i < parts.length; i++) {
			Object[] u = Quantity.unit(units[i]);
			if (u == null || "volume".equals(u[1])) {
				return null; // a volume as a component ("10 mg / 5 mL" is a single strength, read above)
			}
			Quantity q = Quantity.parse(values[i] + " " + units[i] + den);
			if (q == null) {
				return null;
			}
			out.add(q);
		}
		return out;
	}

	/** "500 mg" from an ingredient's strength and its unit concept's names (the first name that reads), else null. */
	public static String ingredientStrength(Double value, List<String> unitNames) {
		if (value == null || value <= 0 || unitNames == null) {
			return null;
		}
		for (String u : unitNames) {
			String s = num(value) + " " + (u == null ? "" : u.trim());
			if (Quantity.parse(s) != null) {
				return s;
			}
		}
		return null;
	}

	static void group(String field, String label, List<String> orderNames, List<Set<String>> groups, Result r) {
		if (label == null) {
			return; // not on the label: not compared (not required)
		}
		if (orderNames.isEmpty()) {
			r.notCompared.add(field);
			return;
		}
		String lc = Words.canon(label);
		Set<String> lg = groupOf(lc, groups);
		for (String n : orderNames) {
			String oc = Words.canon(n);
			if (oc.equals(lc) || (lg != null && lg == groupOf(oc, groups))) {
				return;
			}
		}
		r.mismatched.add(field);
	}

	static Set<String> groupOf(String canon, List<Set<String>> groups) {
		for (Set<String> g : groups) {
			for (String s : g) {
				if (Words.canon(s).equals(canon)) {
					return g;
				}
			}
		}
		return null;
	}

	static void patient(Label l, OrderFacts o, Result r) {
		if (l.patientName != null) {
			Set<String> words = new HashSet<String>(Words.tokens(l.patientName));
			boolean ok = false;
			for (String[] n : o.patientNames) {
				List<String> need = new ArrayList<String>();
				need.addAll(Words.tokens(n[0]));
				need.addAll(Words.tokens(n[2]));
				if (!need.isEmpty() && words.containsAll(need)) {
					ok = true;
					break;
				}
			}
			if (!ok) {
				r.mismatched.add("patient name");
			}
		}
		if (l.patientIdentifier != null) {
			String want = idCanon(l.patientIdentifier);
			boolean ok = false;
			for (String id : o.patientIdentifiers) {
				if (!want.isEmpty() && want.equals(idCanon(id))) {
					ok = true;
					break;
				}
			}
			if (!ok) {
				r.mismatched.add("patient identifier");
			}
		}
	}

	static String idCanon(String s) {
		return s == null ? "" : s.replaceAll("[^0-9A-Za-z]", "").toUpperCase(Locale.ROOT);
	}

	static void expiry(Label l, OrderFacts o, Result r) {
		if (l.expiry == null) {
			return;
		}
		LocalDate last = expiryLastDay(l.expiry);
		if (last == null) {
			r.unreadable.add("expiry");
		} else if (o.onDate != null && last.isBefore(o.onDate)) {
			r.mismatched.add("expiry (expired)");
		}
	}

	static final Pattern YMD = Pattern.compile("^(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})$");

	static final Pattern DMY = Pattern.compile("^(\\d{1,2})[-/.](\\d{1,2})[-/.](\\d{4}|\\d{2})$");

	static final Pattern YM = Pattern.compile("^(\\d{4})[-/.](\\d{1,2})$");

	static final Pattern MY = Pattern.compile("^(\\d{1,2})[-/.](\\d{2}|\\d{4})$");

	static final Pattern MONY = Pattern.compile("^([a-z]{3,9})[-/. ]*(\\d{2}|\\d{4})$");

	static final List<String> MONTHS = Arrays.asList("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep",
	    "oct", "nov", "dec");

	/** The last valid day of an expiry text, or null when it cannot be read unambiguously. */
	static LocalDate expiryLastDay(String text) {
		String s = text.trim().toLowerCase(Locale.ROOT).replaceFirst("^(exp(iry)?|expires|use before|use by)[:.]?\\s*",
		    "").trim();
		try {
			Matcher m = YMD.matcher(s);
			if (m.matches()) {
				return LocalDate.of(Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)),
				    Integer.parseInt(m.group(3)));
			}
			m = DMY.matcher(s);
			if (m.matches()) {
				// SEC-1554 (c), same rule as the gateway's parse_expiry: 03/04/2027 is DD/MM in India and MM/DD in the
				// US, so only an order that cannot be the other one is read; anything else is unreadable, never a guess
				int a = Integer.parseInt(m.group(1)), b = Integer.parseInt(m.group(2));
				int y = Integer.parseInt(m.group(3));
				y = y < 100 ? 2000 + y : y;
				if (a == b) {
					return LocalDate.of(y, a, b);
				}
				if (a > 12 && b <= 12) {
					return LocalDate.of(y, b, a); // DD/MM/YYYY
				}
				if (b > 12 && a <= 12) {
					return LocalDate.of(y, a, b); // MM/DD/YYYY
				}
				return null;
			}
			m = YM.matcher(s);
			if (m.matches()) {
				return YearMonth.of(Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2))).atEndOfMonth();
			}
			m = MY.matcher(s);
			if (m.matches()) {
				int y = Integer.parseInt(m.group(2));
				return YearMonth.of(y < 100 ? 2000 + y : y, Integer.parseInt(m.group(1))).atEndOfMonth();
			}
			m = MONY.matcher(s);
			if (m.matches()) {
				int mo = MONTHS.indexOf(m.group(1).substring(0, 3));
				if (mo < 0) {
					return null;
				}
				int y = Integer.parseInt(m.group(2));
				return YearMonth.of(y < 100 ? 2000 + y : y, mo + 1).atEndOfMonth();
			}
		}
		catch (RuntimeException e) { // DateTimeException, NumberFormatException
			return null;
		}
		return null;
	}

	/** Plain decimal text (never "1.0E-4"), so the label's numeric strength re-parses as written. */
	static String num(double d) {
		return java.math.BigDecimal.valueOf(d).stripTrailingZeros().toPlainString();
	}

	// ── strength quantities ───────────────────────────────────────────────────────────────────────────────────

	static final Set<String> UNIT_WORDS = new HashSet<String>(Arrays.asList("mg", "mcg", "ug", "g", "gm", "kg", "ng",
	    "ml", "l", "iu", "unit", "units", "mmol", "meq", "microgram", "micrograms", "milligram", "milligrams", "gram",
	    "grams"));

	/** A strength normalised to a base unit per 1 base unit of the denominator. */
	static final class Quantity {

		final double value;

		final String dim;

		final String denDim;

		Quantity(double value, String dim, String denDim) {
			this.value = value;
			this.dim = dim;
			this.denDim = denDim;
		}

		/**
		 * SEC-1554 (a): a number is digits with an optional '.' decimal part, or digits grouped by thousands commas
		 * ("10,000", "1,000.5"). India and the US write '.' as the decimal mark, so a decimal comma ("0,5") or any
		 * other comma does not parse (null = the caller's unreadable / mismatch), never 10,000 read as 10.
		 */
		static final String NUM = "(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)";

		static final Pattern Q = Pattern.compile(
		    "^\\s*" + NUM + "\\s*([a-zµμ%]+)\\s*(?:/\\s*" + NUM + "?\\s*([a-zµμ]+))?\\s*$");

		/** "500mg", "500 mg", "1 g", "10 mg/5 mL", "40 IU/mL", "0.9 %"; anything else (combinations "1%+2%") = null. */
		static Quantity parse(String s) {
			if (s == null) {
				return null;
			}
			Matcher m = Q.matcher(s.toLowerCase(Locale.ROOT));
			if (!m.matches()) {
				return null;
			}
			double v = Double.parseDouble(m.group(1).replace(",", ""));
			Object[] u = unit(m.group(2));
			if (u == null || v <= 0) {
				return null;
			}
			double base = v * (Double) u[0];
			String den = null;
			if (m.group(4) != null) {
				Object[] du = unit(m.group(4));
				if (du == null || "percent".equals(u[1])) {
					return null;
				}
				double dv = m.group(3) == null ? 1d : Double.parseDouble(m.group(3).replace(",", ""));
				if (dv <= 0) {
					return null;
				}
				base = base / (dv * (Double) du[0]);
				den = (String) du[1];
			}
			return new Quantity(base, (String) u[1], den);
		}

		/** factor to the base unit, dimension */
		static Object[] unit(String u) {
			String x = u.replace('µ', 'u').replace('μ', 'u');
			if (Arrays.asList("kg").contains(x)) {
				return new Object[] { 1e9, "mass" };
			}
			if (Arrays.asList("g", "gm", "gram", "grams").contains(x)) {
				return new Object[] { 1e6, "mass" };
			}
			if (Arrays.asList("mg", "milligram", "milligrams").contains(x)) {
				return new Object[] { 1e3, "mass" };
			}
			if (Arrays.asList("mcg", "ug", "microgram", "micrograms").contains(x)) {
				return new Object[] { 1d, "mass" };
			}
			if ("ng".equals(x)) {
				return new Object[] { 1e-3, "mass" };
			}
			if ("l".equals(x)) {
				return new Object[] { 1000d, "volume" };
			}
			if ("ml".equals(x)) {
				return new Object[] { 1d, "volume" };
			}
			if (Arrays.asList("iu", "unit", "units", "u").contains(x)) {
				return new Object[] { 1d, "unit" };
			}
			if ("mmol".equals(x)) {
				return new Object[] { 1d, "mmol" };
			}
			if ("meq".equals(x)) {
				return new Object[] { 1d, "meq" };
			}
			if ("%".equals(x)) {
				return new Object[] { 1d, "percent" };
			}
			return null;
		}

		boolean sameAs(Quantity o) {
			if (!dim.equals(o.dim) || (denDim == null ? o.denDim != null : !denDim.equals(o.denDim))) {
				return false;
			}
			double max = Math.max(Math.abs(value), Math.abs(o.value));
			return Math.abs(value - o.value) <= 1e-6 * max;
		}
	}

	/** The fields a label check compares, for documentation / the phone. */
	public static final List<String> COMPARED = Collections.unmodifiableList(Arrays.asList("drug", "strength", "form",
	    "route", "patient name", "patient identifier", "expiry"));

	static Map<String, Object> asMap(Result r) {
		Map<String, Object> m = new LinkedHashMap<String, Object>();
		m.put("result", r.result);
		m.put("mismatched", r.mismatched);
		m.put("unreadable", r.unreadable);
		m.put("notCompared", r.notCompared);
		return m;
	}

	/** For callers that only need the date of an instant in the hospital zone. */
	public static LocalDate dateIn(Date d, MarConfig c) {
		return d.toInstant().atZone(c.zone).toLocalDate();
	}
}

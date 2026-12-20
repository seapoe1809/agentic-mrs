/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.mar;

import java.io.IOException;
import java.time.DateTimeException;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * The MAR rules as content (knowledgebase/clinical/medication-administration.json, synced by kb-sync into the global
 * property {@value #GP}). Parsed strictly: a missing or malformed value throws {@link IllegalArgumentException}, and
 * the service then treats MAR as not configured (saves refused). Nothing here has a built-in clinical default.
 */
public class MarConfig {

	public static final String GP = "agenticmrsepisodes.mar.config";

	public static final String MODE_OFF = "off";

	public static final String MODE_AI_LABEL = "ai_label";

	public static final String MODE_OPTIONAL = "optional";

	public static final String MODE_REQUIRED_FOR_HIGH_ALERT = "required_for_high_alert";

	static final Set<String> MODES = new LinkedHashSet<String>(
	        Arrays.asList(MODE_OFF, MODE_AI_LABEL, MODE_OPTIONAL, MODE_REQUIRED_FOR_HIGH_ALERT));

	/** A word class (time-critical, high-alert): whole words / phrases, optionally only for some route groups. */
	public static class WordClass {

		public final String name;

		public final List<List<String>> phrases;

		/** Route group names (keys of {@code routes}); empty = any route. */
		public final Set<String> routes;

		WordClass(String name, List<List<String>> phrases, Set<String> routes) {
			this.name = name;
			this.phrases = phrases;
			this.routes = routes;
		}
	}

	/** An allergy class from allergy-cross-reactivity.json: aliases name the class, members are its drugs. */
	public static class AllergyClass {

		public final String name;

		public final List<List<String>> aliases;

		public final List<List<String>> members;

		AllergyClass(String name, List<List<String>> aliases, List<List<String>> members) {
			this.name = name;
			this.aliases = aliases;
			this.members = members;
		}
	}

	public String version;

	public String status;

	public ZoneId zone;

	public int windowTimeCritical, windowMoreOftenThanQ4h, windowMoreThanDaily, windowDailyOrLess, windowStat;

	public int dueSoonMinutes, lateEntryMaxHours, recordedLateMinutes, futureSkewMinutes, undoMinutes,
	        ownCorrectionHours;

	/** Lower-case frequency name → schedule key. */
	public final Map<String, String> frequencyMap = new HashMap<String, String>();

	/** Frequency per day (rounded to 3 decimals, as text) → schedule key. */
	public final Map<String, String> fpdFallback = new HashMap<String, String>();

	public final Set<String> oneTimeKeys = new LinkedHashSet<String>();

	public final Map<String, List<LocalTime>> standardTimes = new LinkedHashMap<String, List<LocalTime>>();

	public LocalTime lessThanDailyTime;

	/** Route group name → route concept uuids. */
	public final Map<String, Set<String>> routes = new LinkedHashMap<String, Set<String>>();

	public double timeCriticalMoreOftenThanHours;

	public final Set<String> timeCriticalDrugConcepts = new LinkedHashSet<String>();

	public final List<WordClass> timeCriticalClasses = new ArrayList<WordClass>();

	public final Set<String> highAlertDrugConcepts = new LinkedHashSet<String>();

	public final List<WordClass> highAlertClasses = new ArrayList<WordClass>();

	public int paedAgeYearsBelow, paedWeightDaysUnder1, paedWeightDaysDefault;

	public String weightConcept;

	public String secondCheckMode;

	public int labelExtractedMaxChars, labelFieldMaxChars;

	public final Set<String> labelFillerWords = new LinkedHashSet<String>();

	public final Set<String> labelSaltWords = new LinkedHashSet<String>();

	/** Spelling variant → the one form names are compared in (sulphate → sulfate). */
	public final Map<String, String> labelSpelling = new HashMap<String, String>();

	public final List<Set<String>> labelFormGroups = new ArrayList<Set<String>>();

	public final List<Set<String>> labelRouteGroups = new ArrayList<Set<String>>();

	public final List<AllergyClass> allergyClasses = new ArrayList<AllergyClass>();

	/** Parses the GP value (or the knowledgebase file itself). */
	@SuppressWarnings("unchecked")
	public static MarConfig parse(String json) {
		if (json == null || json.trim().isEmpty()) {
			throw new IllegalArgumentException("empty MAR configuration");
		}
		Map<String, Object> m;
		try {
			m = new ObjectMapper().readValue(json, Map.class);
		}
		catch (IOException e) {
			throw new IllegalArgumentException("MAR configuration is not JSON: " + e.getMessage());
		}
		MarConfig c = new MarConfig();
		c.version = str(m, "version");
		c.status = str(m, "status");
		try {
			c.zone = ZoneId.of(str(m, "timezone"));
		}
		catch (DateTimeException e) {
			throw new IllegalArgumentException("bad timezone");
		}
		Map<String, Object> w = map(m, "windows_minutes");
		c.windowTimeCritical = posInt(w, "time_critical");
		c.windowMoreOftenThanQ4h = posInt(w, "more_often_than_q4h");
		c.windowMoreThanDaily = posInt(w, "more_than_daily");
		c.windowDailyOrLess = posInt(w, "daily_or_less");
		c.windowStat = posInt(w, "stat");
		c.dueSoonMinutes = posInt(m, "due_soon_minutes");
		c.lateEntryMaxHours = posInt(m, "late_entry_max_hours");
		c.recordedLateMinutes = posInt(m, "recorded_late_minutes");
		c.futureSkewMinutes = nonNegInt(m, "future_skew_minutes");
		c.undoMinutes = posInt(m, "undo_minutes");
		c.ownCorrectionHours = posInt(m, "own_correction_hours");
		Map<String, Object> times = map(m, "standard_times");
		for (Map.Entry<String, Object> e : times.entrySet()) {
			List<LocalTime> list = new ArrayList<LocalTime>();
			for (String t : strList(e.getValue(), "standard_times." + e.getKey())) {
				list.add(time(t));
			}
			if (list.isEmpty()) {
				throw new IllegalArgumentException("standard_times." + e.getKey() + " is empty");
			}
			Collections.sort(list);
			c.standardTimes.put(e.getKey(), list);
		}
		c.oneTimeKeys.addAll(strList(m.get("one_time_keys"), "one_time_keys"));
		for (Map.Entry<String, Object> e : map(m, "frequency_map").entrySet()) {
			String key = String.valueOf(e.getValue());
			if (!c.standardTimes.containsKey(key) && !c.oneTimeKeys.contains(key)) {
				throw new IllegalArgumentException("frequency_map." + e.getKey() + " -> unknown key " + key);
			}
			c.frequencyMap.put(e.getKey().trim().toLowerCase(Locale.ROOT), key);
		}
		for (Map.Entry<String, Object> e : map(m, "frequency_per_day_fallback").entrySet()) {
			String key = String.valueOf(e.getValue());
			if (!c.standardTimes.containsKey(key)) {
				throw new IllegalArgumentException("frequency_per_day_fallback." + e.getKey() + " -> unknown key " + key);
			}
			c.fpdFallback.put(fpdKey(Double.parseDouble(e.getKey())), key);
		}
		c.lessThanDailyTime = time(str(m, "less_than_daily_time"));
		for (Map.Entry<String, Object> e : map(m, "routes").entrySet()) {
			c.routes.put(e.getKey(), new LinkedHashSet<String>(strList(e.getValue(), "routes." + e.getKey())));
		}
		Map<String, Object> tc = map(m, "time_critical");
		Object h = tc.get("more_often_than_hours");
		if (!(h instanceof Number) || ((Number) h).doubleValue() <= 0) {
			throw new IllegalArgumentException("time_critical.more_often_than_hours must be > 0");
		}
		c.timeCriticalMoreOftenThanHours = ((Number) h).doubleValue();
		c.timeCriticalDrugConcepts.addAll(strList(tc.get("drug_concepts"), "time_critical.drug_concepts"));
		c.timeCriticalClasses.addAll(wordClasses(tc.get("classes"), c.routes.keySet(), "time_critical"));
		Map<String, Object> ha = map(m, "high_alert");
		c.highAlertDrugConcepts.addAll(strList(ha.get("drug_concepts"), "high_alert.drug_concepts"));
		c.highAlertClasses.addAll(wordClasses(ha.get("classes"), c.routes.keySet(), "high_alert"));
		Map<String, Object> pd = map(m, "paediatric");
		c.paedAgeYearsBelow = posInt(pd, "age_years_below");
		c.weightConcept = str(pd, "weight_concept");
		Map<String, Object> wd = map(pd, "weight_max_age_days");
		c.paedWeightDaysUnder1 = posInt(wd, "under_1_year");
		c.paedWeightDaysDefault = posInt(wd, "default");
		c.secondCheckMode = str(map(m, "second_check"), "mode");
		if (!MODES.contains(c.secondCheckMode)) {
			throw new IllegalArgumentException("second_check.mode must be one of " + MODES);
		}
		Map<String, Object> lc = map(m, "label_check");
		c.labelExtractedMaxChars = posInt(lc, "extracted_max_chars");
		c.labelFieldMaxChars = posInt(lc, "field_max_chars");
		c.labelFillerWords.addAll(lower(strList(lc.get("filler_words"), "label_check.filler_words")));
		c.labelSaltWords.addAll(lower(strList(lc.get("salt_words"), "label_check.salt_words")));
		for (Map.Entry<String, Object> e : map(lc, "spelling_variants").entrySet()) {
			if (!(e.getValue() instanceof String)) {
				throw new IllegalArgumentException("label_check.spelling_variants values must be text");
			}
			c.labelSpelling.put(e.getKey().trim().toLowerCase(Locale.ROOT),
			    ((String) e.getValue()).trim().toLowerCase(Locale.ROOT));
		}
		for (Object g : list(lc.get("form_groups"), "label_check.form_groups")) {
			c.labelFormGroups.add(new LinkedHashSet<String>(lower(strList(g, "label_check.form_groups"))));
		}
		for (Object g : list(lc.get("route_groups"), "label_check.route_groups")) {
			c.labelRouteGroups.add(new LinkedHashSet<String>(lower(strList(g, "label_check.route_groups"))));
		}
		Object ac = m.get("allergy_classes");
		if (ac != null) {
			for (Object o : list(ac, "allergy_classes")) {
				Map<String, Object> x = (Map<String, Object>) o;
				c.allergyClasses.add(new AllergyClass(str(x, "name"),
				        phrases(strList(x.get("aliases"), "allergy_classes.aliases")),
				        phrases(strList(x.get("members"), "allergy_classes.members"))));
			}
		}
		return c;
	}

	/** Stable key for a frequency per day (3 decimals). */
	public static String fpdKey(double fpd) {
		return String.valueOf(Math.round(fpd * 1000d) / 1000d);
	}

	/** True when the route concept uuid belongs to route group {@code group}. */
	public boolean routeIn(String group, String routeUuid) {
		Set<String> s = routes.get(group);
		return s != null && routeUuid != null && s.contains(routeUuid);
	}

	// ── strict readers ─────────────────────────────────────────────────────────────────────────────────────────

	@SuppressWarnings("unchecked")
	private static List<WordClass> wordClasses(Object v, Set<String> routeGroups, String where) {
		List<WordClass> out = new ArrayList<WordClass>();
		for (Object o : list(v, where + ".classes")) {
			if (!(o instanceof Map)) {
				throw new IllegalArgumentException(where + ".classes entries must be objects");
			}
			Map<String, Object> x = (Map<String, Object>) o;
			Set<String> r = new LinkedHashSet<String>();
			if (x.get("routes") != null) {
				for (String g : strList(x.get("routes"), where + ".classes.routes")) {
					if (!routeGroups.contains(g)) {
						throw new IllegalArgumentException(where + ".classes.routes: unknown route group " + g);
					}
					r.add(g);
				}
			}
			out.add(new WordClass(str(x, "name"), phrases(strList(x.get("words"), where + ".classes.words")), r));
		}
		return out;
	}

	static List<List<String>> phrases(List<String> words) {
		List<List<String>> out = new ArrayList<List<String>>();
		for (String w : words) {
			List<String> t = Words.tokens(w);
			if (!t.isEmpty()) {
				out.add(t);
			}
		}
		return out;
	}

	private static List<String> lower(List<String> in) {
		List<String> out = new ArrayList<String>();
		for (String s : in) {
			out.add(s.trim().toLowerCase(Locale.ROOT));
		}
		return out;
	}

	private static LocalTime time(String t) {
		try {
			return LocalTime.parse(t);
		}
		catch (DateTimeException e) {
			throw new IllegalArgumentException("bad time " + t);
		}
	}

	@SuppressWarnings("unchecked")
	private static Map<String, Object> map(Map<String, Object> m, String k) {
		Object v = m.get(k);
		if (!(v instanceof Map)) {
			throw new IllegalArgumentException(k + " must be an object");
		}
		return (Map<String, Object>) v;
	}

	private static List<?> list(Object v, String k) {
		if (!(v instanceof List)) {
			throw new IllegalArgumentException(k + " must be a list");
		}
		return (List<?>) v;
	}

	private static List<String> strList(Object v, String k) {
		List<String> out = new ArrayList<String>();
		for (Object o : list(v, k)) {
			if (!(o instanceof String) || ((String) o).trim().isEmpty()) {
				throw new IllegalArgumentException(k + " must be a list of text");
			}
			out.add(((String) o).trim());
		}
		return out;
	}

	private static String str(Map<String, Object> m, String k) {
		Object v = m.get(k);
		if (!(v instanceof String) || ((String) v).trim().isEmpty()) {
			throw new IllegalArgumentException(k + " must be text");
		}
		return ((String) v).trim();
	}

	private static int posInt(Map<String, Object> m, String k) {
		int i = nonNegInt(m, k);
		if (i <= 0) {
			throw new IllegalArgumentException(k + " must be > 0");
		}
		return i;
	}

	private static int nonNegInt(Map<String, Object> m, String k) {
		Object v = m.get(k);
		if (!(v instanceof Integer) || (Integer) v < 0) {
			throw new IllegalArgumentException(k + " must be a whole number >= 0");
		}
		return (Integer) v;
	}
}

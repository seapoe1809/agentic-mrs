/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import java.io.IOException;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.PendingOrder;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * The order basket of a pending order (TASK-0070): the encounter payload the phone would POST to /encounter
 * ({@code {"patient","encounterType","visit"?,"location"?,"encounterProviders"?,"obs":[]?,"orders":[...]}}). Pure
 * functions: validation, the rewrite applied at cosign (orderer = the cosigner, the submitter recorded as a second
 * encounter provider), the edit diff, and JSON.
 */
public final class BasketJson {

	/** Encounter-level keys a basket may carry. Anything else (diagnoses, forms, ...) is refused: cosign is orders only. */
	static final Set<String> TOP_KEYS = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList("uuid", "patient",
	    "encounterType", "visit", "location", "encounterProviders", "obs", "orders", "encounterDatetime")));

	static final Set<String> ORDER_TYPES = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList("drugorder",
	    "testorder")));

	/** A stop request (TASK-0078): the line names only the order to stop and why. */
	public static final String DISCONTINUE = "DISCONTINUE";

	/**
	 * NEW and REVISE (renew / change dose), and DISCONTINUE (TASK-0078, PERSONAS.md §5 "Request stop": a nurse asks to
	 * stop an active order; it stays active until a doctor cosigns).
	 */
	static final Set<String> ACTIONS = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList("NEW", "REVISE",
	    DISCONTINUE)));

	/**
	 * TASK-0078: the only keys of a DISCONTINUE line. No dose and no orderable: at cosign the server copies the drug /
	 * concept, care setting and (tests) order type from the previous order, so the stop always matches what it stops.
	 */
	static final Set<String> STOP_ORDER_KEYS = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList("uuid",
	    "type", "action", "patient", "careSetting", "orderer", "previousOrder", "orderReasonNonCoded")));

	/** orders.order_reason_non_coded is varchar(255). */
	public static final int STOP_REASON_MAX = 255;

	/** TASK-0078: 400 codes ({@code error.globalErrors[0].code}), in the module's agenticmrs.* convention. */
	public static final String CODE_INVALID = "agenticmrs.pendingOrder.invalid";

	public static final String CODE_DUPLICATE_STOP = "agenticmrs.pendingOrder.duplicateStopRequest";

	public static final String CODE_STOP_NOT_ACTIVE = "agenticmrs.pendingOrder.stopNotActive";

	/** Order keys the server owns at cosign: dropped from the basket (orderer / patient are then set by the server). */
	static final List<String> SERVER_ORDER_KEYS = Collections.unmodifiableList(Arrays.asList("uuid", "orderer", "patient",
	    "encounter", "dateActivated", "dateStopped", "autoExpireDate", "orderNumber"));

	/** SimpleDosingInstructions only: a free-text dose (FreeTextDosingInstructions) is not cosigned (SEC-1473). */
	static final String SIMPLE_DOSING = "org.openmrs.SimpleDosingInstructions";

	/**
	 * SEC-1473: the order keys a basket may carry, per type: what the phone builds (orders.resource.ts
	 * buildNewOrderPayload / orderBody) plus asNeededCondition and urgency. "uuid" = the client uuid, dropped at cosign.
	 * Everything else (fulfillerStatus, fulfillerComment, accessionNumber, scheduledDate, dosingInstructions,
	 * orderReason, brandName, dispenseAsWritten, specimenSource, laterality, dateActivated, encounter ...) = 400.
	 */
	static final Set<String> DRUG_ORDER_KEYS = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList("uuid", "type",
	    "action", "patient", "careSetting", "orderer", "drug", "concept", "dosingType", "dose", "doseUnits", "route",
	    "frequency", "asNeeded", "asNeededCondition", "duration", "durationUnits", "quantity", "quantityUnits", "numRefills",
	    "instructions", "previousOrder", "urgency", "commentToFulfiller")));

	/** orderType: the phone's "Other" free-text test order names its order type (checked by the service). */
	static final Set<String> TEST_ORDER_KEYS = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList("uuid", "type",
	    "action", "patient", "careSetting", "orderer", "concept", "urgency", "instructions", "previousOrder", "orderType")));

	/** ON_SCHEDULED_DATE needs scheduledDate, which is not allowed. */
	static final Set<String> URGENCIES = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList("ROUTINE", "STAT")));

	/**
	 * SEC-1483: encounter-level keys whose value must be a plain uuid string (or null / absent). An object such as
	 * {@code {"uuid":"..","editPrivilege":..}} is refused: at cosign the REST conversion would load the entity by uuid
	 * and set every other key on it.
	 */
	static final Set<String> TOP_REF_KEYS = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList("uuid",
	    "patient", "encounterType", "visit", "location")));

	/** SEC-1483: the keys of one encounterProviders entry; both are plain uuid strings. */
	static final Set<String> PROVIDER_KEYS = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList("provider",
	    "encounterRole")));

	/** SEC-1483: order keys whose value must be a plain uuid string (or null / absent). */
	static final Set<String> ORDER_REF_KEYS = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList("uuid",
	    "patient", "careSetting", "orderer", "drug", "concept", "doseUnits", "route", "frequency", "durationUnits",
	    "quantityUnits", "previousOrder", "orderType")));

	/** SEC-1483: order keys whose value must be a JSON string (or null / absent). */
	static final Set<String> ORDER_TEXT_KEYS = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList("type",
	    "action", "dosingType", "urgency", "instructions", "asNeededCondition", "commentToFulfiller",
	    "orderReasonNonCoded")));

	/** SEC-1483: order keys whose value must be a JSON number (or null / absent). */
	static final Set<String> ORDER_NUMBER_KEYS = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList("dose",
	    "duration", "quantity", "numRefills")));

	/** Keys that are not part of the clinical content, so the diff ignores them. */
	static final Set<String> DIFF_IGNORED = Collections.unmodifiableSet(new HashSet<String>(SERVER_ORDER_KEYS));

	public static final int MAX_ORDERS = 50;

	private static final ObjectMapper MAPPER = new ObjectMapper();

	private BasketJson() {
	}

	// ── JSON ───────────────────────────────────────────────────────────────────────────────────────────────────

	public static String toJson(Object o) {
		try {
			return MAPPER.writeValueAsString(o);
		}
		catch (IOException e) {
			throw new ValidationException("basket is not valid JSON: " + e.getMessage());
		}
	}

	public static Map<String, Object> parse(String json) {
		if (json == null || json.trim().isEmpty()) {
			return null;
		}
		try {
			return MAPPER.readValue(json, new TypeReference<LinkedHashMap<String, Object>>() {});
		}
		catch (IOException e) {
			throw new ValidationException("stored basket is not valid JSON");
		}
	}

	public static List<Object> parseList(String json) {
		if (json == null || json.trim().isEmpty()) {
			return new ArrayList<Object>();
		}
		try {
			return MAPPER.readValue(json, new TypeReference<ArrayList<Object>>() {});
		}
		catch (IOException e) {
			throw new ValidationException("stored value is not a JSON array");
		}
	}

	/** Deep copy through JSON (the caller's map is never changed). */
	public static Map<String, Object> copy(Map<String, Object> basket) {
		return parse(toJson(basket));
	}

	// ── validation ─────────────────────────────────────────────────────────────────────────────────────────────

	/**
	 * Reads a uuid / text value for display and lookups. Lenient ({@code {"uuid":..}} gives its uuid) because it also
	 * reads rows stored before 1.5.1; {@link #validate} (submit, edit, and the stored basket at cosign) refuses any
	 * value that is not a plain string first (SEC-1483), so an object never reaches the REST conversion at cosign.
	 */
	static String text(Object o) {
		if (o == null) {
			return null;
		}
		if (o instanceof Map) {
			return text(((Map<?, ?>) o).get("uuid")); // {"uuid": "..."} is accepted where a uuid is expected
		}
		String s = String.valueOf(o).trim();
		return s.isEmpty() ? null : s;
	}

	@SuppressWarnings("unchecked")
	static List<Map<String, Object>> orders(Map<String, Object> basket) {
		Object o = basket.get("orders");
		if (!(o instanceof List) || ((List<?>) o).isEmpty()) {
			throw new ValidationException("basket.orders must be a non-empty list");
		}
		List<Map<String, Object>> out = new ArrayList<Map<String, Object>>();
		for (Object row : (List<Object>) o) {
			if (!(row instanceof Map)) {
				throw new ValidationException("each basket order must be an object");
			}
			out.add((Map<String, Object>) row);
		}
		return out;
	}

	/**
	 * Checks the shape and returns a normalised deep copy. The patient (and visit, if both are given) must match.
	 *
	 * @param patientUuid the pending order's patient; the basket's patient (top and per order) must be this one
	 * @param visitUuid the pending order's visit or null; a basket visit must be this one
	 */
	// SEC[P4|INPUT|SEC-1485]: basket hygiene left after 1.5.1 (urgency now normalised, asNeeded must be a JSON boolean, orderType shown in lines): encounterType may be any encounter type (not checked against the order encounter type), and commentToFulfiller is labelled "Allergy override" in lines whatever it says. Restrict / label them (owner: schema)
	public static Map<String, Object> validate(Map<String, Object> basket, String patientUuid, String visitUuid) {
		if (basket == null) {
			throw new ValidationException("basket is required");
		}
		Map<String, Object> b = copy(basket);
		if (toJson(b).length() > PendingOrder.BASKET_MAX) {
			throw new ValidationException("basket is larger than " + PendingOrder.BASKET_MAX + " characters");
		}
		Set<String> unknown = new TreeSet<String>(b.keySet());
		unknown.removeAll(TOP_KEYS);
		if (!unknown.isEmpty()) {
			throw new ValidationException("basket field(s) not allowed for cosign: " + unknown + " (orders only)");
		}
		Object obs = b.get("obs");
		if (obs != null && !(obs instanceof List && ((List<?>) obs).isEmpty())) {
			throw new ValidationException("basket.obs must be empty (cosign covers orders only)");
		}
		// SEC-1483: references are plain uuid strings, never objects (the REST convert would write their other keys)
		for (String k : TOP_REF_KEYS) {
			requireString(b, k, "basket." + k, true);
		}
		requireString(b, "encounterDatetime", "basket.encounterDatetime", false);
		checkEncounterProviders(b.get("encounterProviders"));
		String p = text(b.get("patient"));
		if (p == null) {
			b.put("patient", patientUuid);
		} else if (!p.equals(patientUuid)) {
			throw new ValidationException("basket.patient is not the patient of this pending order");
		}
		if (text(b.get("encounterType")) == null) {
			throw new ValidationException("basket.encounterType is required");
		}
		String v = text(b.get("visit"));
		if (v != null && visitUuid != null && !v.equals(visitUuid)) {
			throw new ValidationException("basket.visit is not the visit of this pending order");
		}
		List<Map<String, Object>> orders = orders(b);
		if (orders.size() > MAX_ORDERS) {
			throw new ValidationException("a basket holds at most " + MAX_ORDERS + " orders");
		}
		int i = 0;
		for (Map<String, Object> o : orders) {
			checkOrderShapes(o, i);
			String type = text(o.get("type"));
			if (type == null || !ORDER_TYPES.contains(type)) {
				throw new ValidationException("orders[" + i + "].type must be drugorder or testorder");
			}
			String action = text(o.get("action"));
			if (action != null && !ACTIONS.contains(action.toUpperCase())) {
				throw new ValidationException("orders[" + i + "].action must be NEW, REVISE or DISCONTINUE");
			}
			if (action != null && DISCONTINUE.equals(action.toUpperCase())) {
				validateStopLine(o, i, patientUuid);
				i++;
				continue;
			}
			// SEC-1473: allow-listed keys only (at submit, at edit and cosign, and on the stored basket at cosign)
			Set<String> extra = new TreeSet<String>(o.keySet());
			extra.removeAll("drugorder".equals(type) ? DRUG_ORDER_KEYS : TEST_ORDER_KEYS);
			if (!extra.isEmpty()) {
				throw new ValidationException("orders[" + i + "] field(s) not allowed for cosign: " + extra);
			}
			String dosing = text(o.get("dosingType"));
			if (dosing != null && !SIMPLE_DOSING.equals(dosing)) {
				throw new ValidationException("orders[" + i + "].dosingType must be " + SIMPLE_DOSING
				        + " (a free-text dose is not cosigned)");
			}
			String urgency = text(o.get("urgency"));
			if (urgency != null) {
				if (!URGENCIES.contains(urgency.toUpperCase())) {
					throw new ValidationException("orders[" + i + "].urgency must be ROUTINE or STAT");
				}
				o.put("urgency", urgency.toUpperCase()); // SEC-1485: "stat" would fail the REST enum conversion at cosign
			}
			o.put("action", action == null ? "NEW" : action.toUpperCase());
			// SEC-1474: shape here; PendingOrderServiceImpl.checkPreviousOrders checks that the previous order is an
			// active order of THIS patient with the same type and orderable (at submit and again at cosign)
			if ("REVISE".equals(o.get("action")) && text(o.get("previousOrder")) == null) {
				throw new ValidationException("orders[" + i + "].previousOrder is required for REVISE");
			}
			if ("NEW".equals(o.get("action")) && o.get("previousOrder") != null) {
				throw new ValidationException("orders[" + i + "].previousOrder is only allowed on REVISE");
			}
			String op = text(o.get("patient"));
			if (op != null && !op.equals(patientUuid)) {
				throw new ValidationException("orders[" + i + "].patient is not the patient of this pending order");
			}
			if (text(o.get("careSetting")) == null) {
				throw new ValidationException("orders[" + i + "].careSetting is required");
			}
			if ("drugorder".equals(type) ? text(o.get("drug")) == null && text(o.get("concept")) == null
			        : text(o.get("concept")) == null) {
				throw new ValidationException("orders[" + i + "] needs " + ("drugorder".equals(type) ? "a drug" : "a concept"));
			}
			i++;
		}
		checkOneChangePerOrder(orders);
		return b;
	}

	/** 400 with a code the phone can map (agenticmrs.pendingOrder.*); the message is user-readable. */
	public static ValidationException failure(String code, String message) {
		return SupervisorServiceImpl.failure(code, message);
	}

	/**
	 * TASK-0078: a DISCONTINUE line = previousOrder (required) + orderReasonNonCoded (required, 1..255) and nothing
	 * clinical. Any dose or orderable field = 400 {@link #CODE_INVALID} naming the field(s). The previous order itself
	 * (this patient's, active, same kind) is checked against the database by PendingOrderServiceImpl.
	 */
	// SEC[P3|AUDIT|SEC-1799]: the stop reason (orderReasonNonCoded) is free text up to 255 characters, stored in the basket JSON and copied onto the core DISCONTINUE order at cosign; it is neither coded nor screened for PHI of other people, and it is echoed in lines / REST responses. Offer coded reasons (chips -> concept) and review redaction before production (owner: schema + security)
	static void validateStopLine(Map<String, Object> o, int i, String patientUuid) {
		Set<String> extra = new TreeSet<String>(o.keySet());
		extra.removeAll(STOP_ORDER_KEYS);
		if (!extra.isEmpty()) {
			throw failure(CODE_INVALID, "orders[" + i + "] field(s) not allowed on a stop request: " + extra
			        + " (a stop names only previousOrder and orderReasonNonCoded)");
		}
		o.put("action", DISCONTINUE);
		if (text(o.get("previousOrder")) == null) {
			throw failure(CODE_INVALID, "orders[" + i + "].previousOrder is required to stop an order");
		}
		String reason = text(o.get("orderReasonNonCoded"));
		if (reason == null) {
			throw failure(CODE_INVALID, "orders[" + i + "].orderReasonNonCoded is required: say why the order should stop");
		}
		if (reason.length() > STOP_REASON_MAX) {
			throw failure(CODE_INVALID, "orders[" + i + "].orderReasonNonCoded is longer than " + STOP_REASON_MAX
			        + " characters");
		}
		o.put("orderReasonNonCoded", reason);
		String op = text(o.get("patient"));
		if (op != null && !op.equals(patientUuid)) {
			throw new ValidationException("orders[" + i + "].patient is not the patient of this pending order");
		}
	}

	/**
	 * TASK-0078: one basket may not stop an order twice, nor stop and change (REVISE) the same order: 400
	 * {@link #CODE_INVALID}.
	 */
	static void checkOneChangePerOrder(List<Map<String, Object>> orders) {
		Map<String, Integer> stops = new LinkedHashMap<String, Integer>();
		Map<String, Integer> revises = new LinkedHashMap<String, Integer>();
		for (int i = 0; i < orders.size(); i++) {
			Map<String, Object> o = orders.get(i);
			String prev = text(o.get("previousOrder"));
			if (prev == null) {
				continue;
			}
			boolean stop = DISCONTINUE.equals(o.get("action"));
			Integer earlier = stops.containsKey(prev) ? stops.get(prev) : stop ? revises.get(prev) : null;
			if (earlier != null) {
				throw failure(CODE_INVALID, "orders[" + i + "] and orders[" + earlier + "] both " + (stop ? "stop" : "change")
				        + " the same order; a basket may stop an order or change it, once");
			}
			(stop ? stops : revises).put(prev, i);
		}
	}

	/** True if any line of the basket is a stop request. */
	public static boolean hasStop(Map<String, Object> basket) {
		if (basket == null || !(basket.get("orders") instanceof List)) {
			return false;
		}
		for (Object row : (List<?>) basket.get("orders")) {
			if (row instanceof Map && DISCONTINUE.equalsIgnoreCase(String.valueOf(((Map<?, ?>) row).get("action")))) {
				return true;
			}
		}
		return false;
	}

	/** The previousOrder uuids of the basket's stop lines (in order). */
	public static List<String> stoppedOrders(Map<String, Object> basket) {
		List<String> out = new ArrayList<String>();
		if (basket == null || !(basket.get("orders") instanceof List)) {
			return out;
		}
		for (Object row : (List<?>) basket.get("orders")) {
			if (row instanceof Map && DISCONTINUE.equalsIgnoreCase(String.valueOf(((Map<?, ?>) row).get("action")))) {
				String prev = text(((Map<?, ?>) row).get("previousOrder"));
				if (prev != null) {
					out.add(prev);
				}
			}
		}
		return out;
	}

	/**
	 * SEC-1483: a value under {@code key} must be absent, null or a JSON string ({@code uuid} = also non-blank). Any
	 * other shape (object, list, number, boolean) is a 400. The message names the field only, never the value.
	 */
	static void requireString(Map<String, Object> m, String key, String label, boolean uuid) {
		if (!m.containsKey(key) || m.get(key) == null) {
			return;
		}
		Object v = m.get(key);
		if (!(v instanceof String) || uuid && ((String) v).trim().isEmpty()) {
			throw new ValidationException(label + (uuid ? " must be a uuid string" : " must be a string"));
		}
	}

	/** SEC-1483: encounterProviders = a list of {"provider": "<uuid>", "encounterRole": "<uuid>"}, nothing else. */
	@SuppressWarnings("unchecked")
	static void checkEncounterProviders(Object eps) {
		if (eps == null) {
			return;
		}
		if (!(eps instanceof List)) {
			throw new ValidationException("basket.encounterProviders must be a list");
		}
		int j = 0;
		for (Object ep : (List<Object>) eps) {
			if (!(ep instanceof Map)) {
				throw new ValidationException("basket.encounterProviders[" + j + "] must be an object");
			}
			Map<String, Object> m = (Map<String, Object>) ep;
			Set<String> extra = new TreeSet<String>(m.keySet());
			extra.removeAll(PROVIDER_KEYS);
			if (!extra.isEmpty()) {
				throw new ValidationException("basket.encounterProviders[" + j + "] field(s) not allowed: " + extra);
			}
			for (String k : PROVIDER_KEYS) {
				requireString(m, k, "basket.encounterProviders[" + j + "]." + k, true);
			}
			j++;
		}
	}

	/**
	 * SEC-1483 / SEC-1485: value shapes of one order. References = uuid strings; texts = strings; amounts = numbers;
	 * asNeeded = a JSON boolean (so "True" can no longer become true at cosign while the line omits "as needed").
	 */
	static void checkOrderShapes(Map<String, Object> o, int i) {
		String at = "orders[" + i + "].";
		for (String k : ORDER_REF_KEYS) {
			requireString(o, k, at + k, true);
		}
		for (String k : ORDER_TEXT_KEYS) {
			requireString(o, k, at + k, false);
		}
		for (String k : ORDER_NUMBER_KEYS) {
			Object v = o.get(k);
			if (v != null && !(v instanceof Number)) {
				throw new ValidationException(at + k + " must be a number");
			}
		}
		Object asNeeded = o.get("asNeeded");
		if (asNeeded != null && !(asNeeded instanceof Boolean)) {
			throw new ValidationException(at + "asNeeded must be true or false");
		}
	}

	public static String visitOf(Map<String, Object> basket) {
		return text(basket.get("visit"));
	}

	public static String locationOf(Map<String, Object> basket) {
		return text(basket.get("location"));
	}

	public static String patientOf(Map<String, Object> basket) {
		return basket == null ? null : text(basket.get("patient"));
	}

	/** The basket's own (first) encounter role, or null. */
	@SuppressWarnings("unchecked")
	static String firstEncounterRole(Map<String, Object> basket) {
		Object eps = basket.get("encounterProviders");
		if (eps instanceof List && !((List<?>) eps).isEmpty() && ((List<?>) eps).get(0) instanceof Map) {
			return text(((Map<String, Object>) ((List<?>) eps).get(0)).get("encounterRole"));
		}
		return null;
	}

	// ── cosign rewrite ─────────────────────────────────────────────────────────────────────────────────────────

	/**
	 * The encounter payload actually created at cosign: server-owned keys dropped, orderer = the cosigner's provider
	 * on every order, encounter providers = the cosigner (basket's role, else {@code fallbackRoleUuid}) and the
	 * submitter (role {@code submitterRoleUuid}), patient / visit forced to the pending order's. Client uuids are
	 * dropped: the pending row is the idempotency key, and an edited basket may reuse them.
	 */
	public static Map<String, Object> forCosign(Map<String, Object> basket, String patientUuid, String visitUuid,
	        String cosignerProviderUuid, String submitterProviderUuid, String submitterRoleUuid, String fallbackRoleUuid) {
		Map<String, Object> b = copy(basket);
		String role = firstEncounterRole(b);
		b.remove("uuid");
		b.remove("encounterDatetime");
		b.put("patient", patientUuid);
		if (visitUuid != null) {
			b.put("visit", visitUuid);
		}
		b.put("obs", new ArrayList<Object>());
		List<Map<String, Object>> eps = new ArrayList<Map<String, Object>>();
		eps.add(encounterProvider(cosignerProviderUuid, role != null ? role : fallbackRoleUuid));
		if (submitterProviderUuid != null && !submitterProviderUuid.equals(cosignerProviderUuid)) {
			eps.add(encounterProvider(submitterProviderUuid, submitterRoleUuid));
		}
		b.put("encounterProviders", eps);
		for (Map<String, Object> o : orders(b)) {
			for (String k : SERVER_ORDER_KEYS) {
				o.remove(k);
			}
			o.put("patient", patientUuid);
			o.put("orderer", cosignerProviderUuid);
		}
		return b;
	}

	/**
	 * TASK-0071: adds one more encounter provider to a payload built by {@link #forCosign} (the mid-level cosigner's
	 * supervising doctor, in the "Supervising provider" role).
	 */
	@SuppressWarnings("unchecked")
	public static void addEncounterProvider(Map<String, Object> payload, String provider, String role) {
		Object eps = payload.get("encounterProviders");
		if (!(eps instanceof List)) {
			eps = new ArrayList<Object>();
			payload.put("encounterProviders", eps);
		}
		((List<Object>) eps).add(encounterProvider(provider, role));
	}

	private static Map<String, Object> encounterProvider(String provider, String role) {
		Map<String, Object> m = new LinkedHashMap<String, Object>();
		m.put("provider", provider);
		m.put("encounterRole", role);
		return m;
	}

	// ── diff ───────────────────────────────────────────────────────────────────────────────────────────────────

	/**
	 * What the cosigner changed in the orders: {@code {"changed":[{"order":i,"field","from","to"}],"added":[i],
	 * "removed":[i]}} (indexes into the submitted / cosigned order lists). Lines are paired by position; a line whose
	 * type or orderable (drug / concept) differs counts as removed + added. Server-owned keys are ignored; numbers
	 * compare by value (1 == 1.0). Empty lists = no clinical change.
	 */
	public static Map<String, Object> diff(Map<String, Object> before, Map<String, Object> after) {
		List<Map<String, Object>> a = orders(before);
		List<Map<String, Object>> b = orders(after);
		List<Object> changed = new ArrayList<Object>();
		List<Object> added = new ArrayList<Object>();
		List<Object> removed = new ArrayList<Object>();
		int n = Math.min(a.size(), b.size());
		for (int i = 0; i < n; i++) {
			Map<String, Object> x = a.get(i);
			Map<String, Object> y = b.get(i);
			if (!same(x.get("type"), y.get("type")) || !same(x.get("drug"), y.get("drug"))
			        || !same(x.get("concept"), y.get("concept"))) {
				removed.add(i);
				added.add(i);
				continue;
			}
			Set<String> keys = new TreeSet<String>(x.keySet());
			keys.addAll(y.keySet());
			keys.removeAll(DIFF_IGNORED);
			for (String k : keys) {
				if (!same(x.get(k), y.get(k))) {
					Map<String, Object> c = new LinkedHashMap<String, Object>();
					c.put("order", i);
					c.put("field", k);
					c.put("from", x.get(k));
					c.put("to", y.get(k));
					changed.add(c);
				}
			}
		}
		for (int i = n; i < b.size(); i++) {
			added.add(i);
		}
		for (int i = n; i < a.size(); i++) {
			removed.add(i);
		}
		Map<String, Object> d = new LinkedHashMap<String, Object>();
		d.put("changed", changed);
		d.put("added", added);
		d.put("removed", removed);
		return d;
	}

	public static boolean isEmptyDiff(Map<String, Object> d) {
		return ((List<?>) d.get("changed")).isEmpty() && ((List<?>) d.get("added")).isEmpty()
		        && ((List<?>) d.get("removed")).isEmpty();
	}

	static boolean same(Object x, Object y) {
		x = x instanceof Map ? text(x) : x;
		y = y instanceof Map ? text(y) : y;
		if (x == null || y == null) {
			return x == y;
		}
		if (x instanceof Number && y instanceof Number) {
			return new BigDecimal(x.toString()).compareTo(new BigDecimal(y.toString())) == 0;
		}
		if (x instanceof List || y instanceof List) {
			return toJson(x).equals(toJson(y));
		}
		return x.toString().trim().equals(y.toString().trim());
	}
}

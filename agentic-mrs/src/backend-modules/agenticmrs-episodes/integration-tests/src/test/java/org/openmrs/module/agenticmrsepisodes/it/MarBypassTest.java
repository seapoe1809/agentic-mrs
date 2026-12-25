/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.File;
import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Savepoint;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import javax.xml.parsers.DocumentBuilderFactory;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.aopalliance.aop.Advice;
import org.hibernate.FlushMode;
import org.hibernate.SessionFactory;
import org.hl7.fhir.r4.model.CodeableConcept;
import org.hl7.fhir.r4.model.Coding;
import org.hl7.fhir.r4.model.DateTimeType;
import org.hl7.fhir.r4.model.Observation;
import org.hl7.fhir.r4.model.Reference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.openmrs.Encounter;
import org.openmrs.GlobalProperty;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Privilege;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.api.UserService;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.UsernamePasswordCredentials;
import org.openmrs.module.agenticmrsepisodes.api.db.MarDao;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConcepts;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConfig;
import org.openmrs.module.fhir2.FhirConstants;
import org.openmrs.module.fhir2.api.FhirEncounterService;
import org.openmrs.module.fhir2.api.FhirObservationService;
import org.openmrs.module.webservices.rest.web.v1_0.controller.jupiter.RestControllerTestUtils;
import org.openmrs.util.PrivilegeConstants;
import org.springframework.beans.factory.annotation.Autowired;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

/**
 * SEC-1531 (SEC-REVIEW-2026-12-20c §3, Option A): can a medicine dose record (encounter type Medication administration)
 * be created or changed without passing the EncounterService guard? Real core, webservices.rest 3.6.0 and fhir2 4.3.0
 * on H2, with the {@code <advice>} entries of the module's own config.xml. Every test runs in one transaction that the
 * framework rolls back. Synthetic data only.
 * <p>
 * A request is simulated as OpenMRS runs it: a clean session in FlushMode MANUAL, the call, and, only when the call
 * returned normally, the flush that the commit of the service's read-write transaction does. (The commit itself is not
 * exercised: the surrounding test transaction is never committed.) The rows are then read with plain SQL.
 */
public class MarBypassTest extends RestControllerTestUtils {

	static final String PATIENT = "da7f524f-27ce-4bb2-86d6-6d1d05312bd5"; // patient 2

	static final String VISIT = "4e663d66-6b78-11e0-93c3-18a905e044dc"; // visit 2 of patient 2

	static final String OTHER_VISIT = "6f85b2a6-6b78-11e0-93c3-18a905e044dc"; // visit 3 of patient 2

	static final String VISIT_TYPE = "c0c579b0-8e59-401d-8a4a-976a0b183519";

	static final String LOCATION = "8d6c993e-c2cc-11de-8d13-0010c6dffd0f";

	static final String NOTE_TYPE = "61ae96f4-6afe-4351-b6f8-cd4fc383cce1"; // Scheduled: a non-MAR type

	static final String DRUG_ORDER = "e3d621f0-a4d5-47d1-a4e1-5ace3f66d43a"; // order 3 of patient 2, active

	static final String PASSWORD = "Synthetic123";

	final ObjectMapper json = new ObjectMapper();

	@Autowired
	SessionFactory sessions;

	@Autowired
	FhirEncounterService fhirEncounters;

	@Autowired
	FhirObservationService fhirObservations;

	final List<Object[]> advice = new ArrayList<Object[]>();

	// ── world ──────────────────────────────────────────────────────────────────────────────────────────────────

	static File repo() {
		File d = new File(System.getProperty("user.dir")).getAbsoluteFile();
		while (d != null && !new File(d, "knowledgebase/clinical/medication-administration.json").isFile()) {
			d = d.getParentFile();
		}
		assertNotNull(d, "repo root");
		return d;
	}

	/** The advice of the module's config.xml, in file order (core registers it with the same Context.addAdvice). */
	void loadAdvice() throws Exception {
		File config = new File(repo(), "src/backend-modules/agenticmrs-episodes/omod/src/main/resources/config.xml");
		NodeList l = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(config).getElementsByTagName("advice");
		for (int i = 0; i < l.getLength(); i++) {
			Element a = (Element) l.item(i);
			Class<?> point = Class.forName(a.getElementsByTagName("point").item(0).getTextContent().trim());
			Advice guard = (Advice) Class.forName(a.getElementsByTagName("class").item(0).getTextContent().trim())
			        .getDeclaredConstructor().newInstance();
			Context.addAdvice(point, guard);
			advice.add(new Object[] { point, guard });
		}
		assertEquals(10, advice.size(),
		    "config.xml advice entries (1.8.2: + StorageDirGuard, SecretUserPropertyGuard; 1.8.4: + SessionCacheAdvice; 1.9.1: + OrderingPrivilegeGuard x2; 1.9.4: + ForcePasswordAdvice)");
	}

	@AfterEach
	public void removeAdvice() {
		for (Object[] a : advice) {
			Context.removeAdvice((Class<?>) a[0], (Advice) a[1]);
		}
	}

	PreparedStatement statement(String text, Object... values) throws SQLException {
		PreparedStatement s = getConnection().prepareStatement(text);
		for (int i = 0; i < values.length; i++) {
			s.setObject(i + 1, values[i]);
		}
		return s;
	}

	void sql(String text, Object... values) throws Exception {
		try (PreparedStatement s = statement(text, values)) {
			s.executeUpdate();
		}
	}

	String row(String text, Object... values) {
		try (PreparedStatement s = statement(text, values); ResultSet r = s.executeQuery()) {
			StringBuilder b = new StringBuilder();
			while (r.next()) {
				for (int i = 1; i <= r.getMetaData().getColumnCount(); i++) {
					b.append(r.getString(i)).append('|');
				}
				b.append(';');
			}
			return b.toString();
		}
		catch (Exception e) {
			throw new IllegalStateException(e);
		}
	}

	int doseCount() {
		return Integer.parseInt(row("select count(*) from encounter e join encounter_type t on t.encounter_type_id ="
		        + " e.encounter_type where t.uuid = ?", MarConcepts.ENCOUNTER_TYPE).replaceAll("[|;]", ""));
	}

	/** Everything the MAR reads of one dose: the encounter row, its obs and its providers. */
	String stored(String uuid) {
		return "encounter " + row("select t.name, e.encounter_datetime, e.patient_id, e.visit_id, e.location_id, e.voided"
		        + " from encounter e join encounter_type t on t.encounter_type_id = e.encounter_type where e.uuid = ?",
		    uuid) + " obs " + row("select o.obs_id, o.concept_id, o.voided, o.obs_datetime, o.value_coded, o.order_id from"
		        + " obs o join encounter e on e.encounter_id = o.encounter_id where e.uuid = ? order by o.obs_id", uuid)
		        + " providers " + row("select p.provider_id, r.uuid, p.voided from encounter_provider p join encounter e on"
		        + " e.encounter_id = p.encounter_id join encounter_role r on r.encounter_role_id = p.encounter_role_id"
		        + " where e.uuid = ? order by p.encounter_provider_id", uuid);
	}

	int nextId = 7400;

	void concept(String uuid) throws Exception {
		int datatype = 4; // N/A
		if (MarConcepts.DOSE_GIVEN.equals(uuid) || MarConcepts.WEIGHT_USED.equals(uuid)) {
			datatype = 1;
		} else if (MarConcepts.SCHEDULED_TIME.equals(uuid)) {
			datatype = 8;
		} else if (Arrays.asList(MarConcepts.OUTCOME, MarConcepts.REASON_NOT_GIVEN, MarConcepts.ROUTE_GIVEN,
		    MarConcepts.TIMING, MarConcepts.ALLERGY_OVERRIDE, MarConcepts.LABEL_RESULT, MarConcepts.LABEL_OVERRIDE)
		        .contains(uuid)) {
			datatype = 2;
		} else if (MarConcepts.MEMBERS.contains(uuid)) {
			datatype = 3;
		}
		int id = ++nextId;
		sql("insert into concept (concept_id, retired, datatype_id, class_id, is_set, creator, date_created, uuid) values"
		        + " (?, false, ?, 11, false, 1, '2005-01-01 00:00:00', ?)", id, datatype, uuid);
		if (datatype == 1) {
			sql("insert into concept_numeric (concept_id, allow_decimal) values (?, true)", id);
		}
	}

	String dose;

	@BeforeEach
	public void world() throws Exception {
		for (String u : MarConcepts.ALL) {
			concept(u);
		}
		for (String p : Arrays.asList(MarConcepts.PRIV_ADMINISTER, MarConcepts.PRIV_CORRECT)) {
			sql("insert into privilege (privilege, description, uuid) values (?, 'x', ?)", p, UUID.randomUUID().toString());
		}
		sql("insert into encounter_type (encounter_type_id, name, description, creator, date_created, retired, uuid,"
		        + " edit_privilege) values (74, 'Medication administration', 'x', 1, '2005-01-01 00:00:00', false, ?, ?)",
		    MarConcepts.ENCOUNTER_TYPE, MarConcepts.PRIV_ADMINISTER);
		sql("insert into encounter_role (encounter_role_id, name, description, creator, date_created, retired, uuid) values"
		        + " (74, 'Administered by', 'x', 1, '2005-01-01 00:00:00', false, ?)", MarConcepts.ROLE_ADMINISTERED_BY);
		sql("update drug_order set as_needed = true where order_id = 3"); // PRN: no slot times in these tests
		Context.getAdministrationService().saveGlobalProperty(new GlobalProperty(MarConfig.GP, new String(
		        Files.readAllBytes(new File(repo(), "knowledgebase/clinical/medication-administration.json").toPath()),
		        StandardCharsets.UTF_8)));
		user("nurse", MarConcepts.PRIV_ADMINISTER, "Edit Visits", "Delete Visits", "Add Encounters", "Edit Encounters", "Add Observations",
		    "Edit Observations");
		user("clerk", "Add Visits", "Edit Visits"); // front desk
		user("other", "Add Visits", "Edit Visits", "Add Encounters", "Edit Encounters", "Add Observations",
		    "Edit Observations", "Delete Encounters", "Delete Observations", "Add Orders", "Edit Orders"); // no dose privilege
		loadAdvice();
		Context.flushSession();
		as("nurse");
		dose = recordDose();
	}

	/** A synthetic login with every read privilege plus {@code extra}. */
	void user(String name, String... extra) throws Exception {
		UserService us = Context.getUserService();
		Role role = new Role("it-" + name, "x");
		List<String> privileges = new ArrayList<String>(Arrays.asList(extra));
		for (Field f : PrivilegeConstants.class.getFields()) {
			String v = f.getType() == String.class ? (String) f.get(null) : "";
			if (v.startsWith("Get ") || v.startsWith("View ")) {
				privileges.add(v);
			}
		}
		for (String p : privileges) {
			Privilege x = us.getPrivilege(p);
			role.addPrivilege(x != null ? x : us.savePrivilege(new Privilege(p, "x")));
		}
		us.saveRole(role);
		Person person = new Person();
		person.setGender("F");
		person.addName(new PersonName("Zz" + name, null, "Synthetic"));
		User u = new User(person);
		u.setUsername("it-" + name);
		u.addRole(role);
		us.createUser(u, PASSWORD);
		org.openmrs.Provider p = new org.openmrs.Provider();
		p.setPerson(person);
		p.setIdentifier("it-" + name);
		Context.getProviderService().saveProvider(p);
	}

	void as(String name) {
		Context.logout();
		Context.authenticate(new UsernamePasswordCredentials("it-" + name, PASSWORD));
	}

	// ── a request ──────────────────────────────────────────────────────────────────────────────────────────────

	interface Call {

		void run() throws Exception;
	}

	/**
	 * Runs one request; returns null, or the refusal. A failed call is not flushed, and its inserts are undone (a
	 * savepoint stands in for the rollback of the service's transaction).
	 */
	Throwable request(Call call) {
		Context.clearSession();
		sessions.getCurrentSession().setHibernateFlushMode(FlushMode.MANUAL);
		Savepoint start = null;
		try {
			start = getConnection().setSavepoint();
			call.run();
			sessions.getCurrentSession().flush();
			return null;
		}
		catch (Throwable t) {
			try {
				getConnection().rollback(start);
			}
			catch (SQLException e) {
				throw new IllegalStateException(e);
			}
			return t;
		}
		finally {
			Context.clearSession();
			sessions.getCurrentSession().setHibernateFlushMode(FlushMode.AUTO);
		}
	}

	static String text(Throwable t) {
		StringBuilder b = new StringBuilder();
		for (Throwable x = t; x != null; x = x.getCause()) {
			b.append(x.getClass().getSimpleName()).append(": ").append(x.getMessage()).append(" / ");
		}
		return b.toString();
	}

	Call post(String resource, Map<String, Object> body) {
		return () -> handle(newPostRequest(resource, json.writeValueAsString(body)));
	}

	/** The request must be refused by the dose guard and leave dose records exactly as they were. */
	void refused(Call call) {
		String before = stored(dose);
		int count = doseCount();
		Throwable t = request(call);
		String result = t == null ? "accepted" : text(t);
		assertEquals(before, stored(dose), "the stored dose changed; request " + result);
		assertEquals(count, doseCount(), "a dose record was created; request " + result);
		assertNotNull(t, "not refused (but nothing was stored)");
		assertTrue(result.contains("ValidationException") && result.contains("dose"), "refused for another reason: " + result);
	}

	void accepted(Call call) {
		Throwable t = request(call);
		assertEquals("", text(t));
	}

	static Map<String, Object> map(Object... kv) {
		Map<String, Object> m = new LinkedHashMap<String, Object>();
		for (int i = 0; i < kv.length; i += 2) {
			m.put((String) kv[i], kv[i + 1]);
		}
		return m;
	}

	static String iso(Date d) {
		return new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSZ").format(d);
	}

	static Date minutesAgo(int m) {
		return new Date(System.currentTimeMillis() / 1000L * 1000L - m * 60000L);
	}

	static Map<String, Object> obs(String concept, Object value) {
		return map("concept", concept, "value", value);
	}

	/** POST /encounter body of a Given (PRN order 3, ordered dose 2). */
	static Map<String, Object> doseBody(String uuid, Date at) {
		Map<String, Object> group = map("concept", MarConcepts.GROUP, "order", DRUG_ORDER, "groupMembers",
		    Arrays.asList(obs(MarConcepts.OUTCOME, MarConcepts.GIVEN), obs(MarConcepts.DOSE_GIVEN, 2),
		        obs(MarConcepts.GIVEN_FOR, "synthetic pain")));
		return map("uuid", uuid, "patient", PATIENT, "visit", VISIT, "location", LOCATION, "encounterType",
		    MarConcepts.ENCOUNTER_TYPE, "encounterDatetime", iso(at), "obs", Collections.singletonList(group));
	}

	String recordDose() {
		String uuid = UUID.randomUUID().toString();
		accepted(post("encounter", doseBody(uuid, minutesAgo(5))));
		assertTrue(stored(uuid).startsWith("encounter Medication administration|"), stored(uuid));
		return uuid;
	}

	// ── controls: the normal path ──────────────────────────────────────────────────────────────────────────────

	@Test
	public void control_guardedDoseIsStored() {
		assertEquals(1, doseCount());
		String s = stored(dose);
		assertTrue(s.contains(MarConcepts.ROLE_ADMINISTERED_BY), s);
	}

	@Test
	public void control_encounterPathRefusesNewDoseWithoutPrivilege() {
		as("other");
		Throwable t = request(post("encounter", doseBody(UUID.randomUUID().toString(), minutesAgo(1))));
		assertNotNull(t);
		assertTrue(text(t).contains(MarConcepts.PRIV_ADMINISTER), text(t));
		assertEquals(1, doseCount());
	}

	@Test
	public void control_encounterPathRefusesRedate() {
		refused(post("encounter/" + dose, map("encounterDatetime", iso(minutesAgo(200)))));
	}

	@Test
	public void control_encounterPathRefusesRetype() {
		refused(post("encounter/" + dose, map("encounterType", NOTE_TYPE)));
	}

	// ── BUG-0352 (1.7.6): the revision chain, read from the database ─────────────────────────────────────────────

	/** Copies the row that {@code selectOne} (fixed SQL, one row by order_id) returns, with some columns replaced. */
	void copyRow(String selectOne, int fromOrderId, Map<String, Object> replace) throws Exception {
		try (PreparedStatement st = getConnection().prepareStatement(selectOne, ResultSet.TYPE_SCROLL_SENSITIVE,
		    ResultSet.CONCUR_UPDATABLE)) {
			st.setInt(1, fromOrderId);
			try (ResultSet r = st.executeQuery()) {
				assertTrue(r.next(), "row to copy");
				int n = r.getMetaData().getColumnCount();
				Object[] values = new Object[n];
				String[] cols = new String[n];
				for (int i = 1; i <= n; i++) {
					cols[i - 1] = r.getMetaData().getColumnName(i).toLowerCase(java.util.Locale.ROOT);
					values[i - 1] = replace.containsKey(cols[i - 1]) ? replace.get(cols[i - 1]) : r.getObject(i);
				}
				r.moveToInsertRow();
				for (int i = 1; i <= n; i++) {
					r.updateObject(i, values[i - 1]);
				}
				r.insertRow();
			}
		}
	}

	static final String ORDER_ROW = "select * from orders where order_id = ?";

	static final String DRUG_ORDER_ROW = "select * from drug_order where order_id = ?";

	@Test
	public void bug0352_aRenewedOrderSeesTheDoseOfTheOrderItReplaced() throws Exception {
		// a phone Renew as core stores it: a new row (action REVISE, previous_order_id = 3); order 3 stopped
		java.sql.Timestamp renewedAt = new java.sql.Timestamp(minutesAgo(2).getTime());
		sql("update orders set date_stopped = ? where order_id = 3", new java.sql.Timestamp(renewedAt.getTime() - 1000L));
		String revised = UUID.randomUUID().toString();
		copyRow(ORDER_ROW, 3, map("order_id", 9003, "uuid", revised, "previous_order_id", 3, "order_action", "REVISE",
		    "order_number", "ORD-9003", "date_activated", renewedAt, "date_stopped", null, "auto_expire_date", null));
		copyRow(DRUG_ORDER_ROW, 3, map("order_id", 9003));
		Context.clearSession();
		MarDao dao = Context.getRegisteredComponent("agenticmrsepisodes.MarDao", MarDao.class);
		org.openmrs.Order rev = Context.getOrderService().getOrderByUuid(revised);
		org.openmrs.DrugOrder prev = dao.previousDrugOrder(rev);
		assertNotNull(prev, "previousOrder read as a drug order");
		assertEquals(Integer.valueOf(3), prev.getOrderId());
		List<Integer> ids = new ArrayList<Integer>();
		for (org.openmrs.DrugOrder o : dao.getDrugOrdersSince(rev.getPatient(), minutesAgo(60), new Date())) {
			ids.add(o.getOrderId());
		}
		assertTrue(ids.contains(3) && ids.contains(9003), "the stopped order and its renewal: " + ids);
		org.openmrs.module.agenticmrsepisodes.api.mar.MarDue.PatientList l = Context.getService(
		    org.openmrs.module.agenticmrsepisodes.api.MarService.class).getDueForPatient(
		    (org.openmrs.Patient) rev.getPatient(), minutesAgo(24 * 60), new Date(System.currentTimeMillis() + 3600000L));
		org.openmrs.module.agenticmrsepisodes.api.mar.MarDue.Item item = null;
		for (org.openmrs.module.agenticmrsepisodes.api.mar.MarDue.Item i : l.items) {
			assertTrue(i.order.getOrderId() != 3, "the stopped order is off the list");
			if (i.order.getOrderId() == 9003) {
				item = i;
			}
		}
		assertNotNull(item, "renewed order listed");
		assertNotNull(item.prn.last, "the dose given on order 3 counts for the renewal");
		assertEquals(dose, item.prn.last.uuid);
		assertTrue(item.prn.last.earlierOrder);
	}

	/**
	 * BUG-0365 (SEC-1592) on real Hibernate: the same row as above but with action NEW (a stock POST /order may name a
	 * previousOrder). It starts its own chain: the dose given on order 3 is not carried onto it.
	 */
	@Test
	public void bug0365_aNewOrderNamingAPreviousOrderDoesNotInheritItsDoses() throws Exception {
		java.sql.Timestamp at = new java.sql.Timestamp(minutesAgo(2).getTime());
		sql("update orders set date_stopped = ? where order_id = 3", new java.sql.Timestamp(at.getTime() - 1000L));
		String fresh = UUID.randomUUID().toString();
		copyRow(ORDER_ROW, 3, map("order_id", 9010, "uuid", fresh, "previous_order_id", 3, "order_action", "NEW",
		    "order_number", "ORD-9010", "date_activated", at, "date_stopped", null, "auto_expire_date", null));
		copyRow(DRUG_ORDER_ROW, 3, map("order_id", 9010));
		Context.clearSession();
		org.openmrs.Order n = Context.getOrderService().getOrderByUuid(fresh);
		org.openmrs.module.agenticmrsepisodes.api.mar.MarDue.PatientList l = Context.getService(
		    org.openmrs.module.agenticmrsepisodes.api.MarService.class).getDueForPatient(
		    (org.openmrs.Patient) n.getPatient(), minutesAgo(24 * 60), new Date(System.currentTimeMillis() + 3600000L));
		org.openmrs.module.agenticmrsepisodes.api.mar.MarDue.Item item = null;
		for (org.openmrs.module.agenticmrsepisodes.api.mar.MarDue.Item i : l.items) {
			if (i.order.getOrderId() == 9010) {
				item = i;
			}
		}
		assertNotNull(item, "new order listed");
		assertTrue(item.prn.last == null, "the dose given on order 3 is not carried onto a NEW order");
		assertEquals(0, item.prn.givenLast24h);
	}

	/**
	 * BUG-0360 on real Hibernate + REST: order 3 (now scheduled every hour) was renewed 2 minutes ago with a missed slot
	 * an hour or more back. The renewed item lists it (earlier order, overdue); the current phone's body (obs.order = the
	 * renewed order + that slot time) is accepted and stored on order 3, the order active at that dose time.
	 */
	@Test
	public void bug0360_aMissedSlotOfTheRenewedOrderStaysListedAndIsRecordedOnTheEarlierOrder() throws Exception {
		sql("update drug_order set as_needed = false where order_id = 3");
		sql("update order_frequency set frequency_per_day = 24 where order_frequency_id = 1"); // q1h (fpd fallback)
		sql("update orders set date_activated = ? where order_id = 3", new java.sql.Timestamp(minutesAgo(150).getTime()));
		java.sql.Timestamp renewedAt = new java.sql.Timestamp(minutesAgo(2).getTime());
		sql("update orders set date_stopped = ? where order_id = 3", new java.sql.Timestamp(renewedAt.getTime() - 1000L));
		String revised = UUID.randomUUID().toString();
		copyRow(ORDER_ROW, 3, map("order_id", 9004, "uuid", revised, "previous_order_id", 3, "order_action", "RENEW",
		    "order_number", "ORD-9004", "date_activated", renewedAt, "date_stopped", null, "auto_expire_date", null));
		copyRow(DRUG_ORDER_ROW, 3, map("order_id", 9004));
		Context.clearSession();
		MarConfig c = MarConfig.parse(Context.getAdministrationService().getGlobalProperty(MarConfig.GP));
		Date slot = Date.from(java.time.ZonedDateTime.now(c.zone).truncatedTo(java.time.temporal.ChronoUnit.HOURS)
		        .minusHours(1).toInstant());
		org.openmrs.Patient patient = Context.getOrderService().getOrderByUuid(revised).getPatient();
		org.openmrs.module.agenticmrsepisodes.api.MarService mar = Context
		        .getService(org.openmrs.module.agenticmrsepisodes.api.MarService.class);
		org.openmrs.module.agenticmrsepisodes.api.mar.MarSchedule.Slot carried = null;
		for (org.openmrs.module.agenticmrsepisodes.api.mar.MarDue.Item i : mar.getDueForPatient(patient,
		    minutesAgo(24 * 60), new Date(System.currentTimeMillis() + 3600000L)).items) {
			assertTrue(i.order.getOrderId() != 3, "the stopped order is off the list");
			for (org.openmrs.module.agenticmrsepisodes.api.mar.MarSchedule.Slot s : i.slots) {
				if (i.order.getOrderId() == 9004 && s.scheduled.equals(slot)) {
					carried = s;
				}
			}
		}
		assertNotNull(carried, "the missed slot of order 3 is on the renewed item");
		assertTrue(carried.earlierOrder);
		assertEquals("e3d621f0-a4d5-47d1-a4e1-5ace3f66d43a", carried.orderUuid);
		assertEquals("overdue", carried.status);
		String uuid = UUID.randomUUID().toString();
		Map<String, Object> group = map("concept", MarConcepts.GROUP, "order", revised, "groupMembers",
		    Arrays.asList(obs(MarConcepts.OUTCOME, MarConcepts.NOT_GIVEN), obs(MarConcepts.SCHEDULED_TIME, iso(slot)),
		        obs(MarConcepts.REASON_NOT_GIVEN, MarConcepts.NG_OTHER), obs(MarConcepts.NOTE, "synthetic missed dose")));
		accepted(post("encounter", map("uuid", uuid, "patient", PATIENT, "visit", VISIT, "location", LOCATION,
		    "encounterType", MarConcepts.ENCOUNTER_TYPE, "encounterDatetime", iso(minutesAgo(1)), "obs",
		    Collections.singletonList(group))));
		assertEquals("3|;", row("select distinct o.order_id from obs o join encounter e on e.encounter_id = o.encounter_id"
		        + " where e.uuid = ? and o.voided = false", uuid), "stored on the earlier order");
		Context.clearSession();
		for (org.openmrs.module.agenticmrsepisodes.api.mar.MarDue.Item i : mar.getDueForPatient(patient,
		    minutesAgo(24 * 60), new Date(System.currentTimeMillis() + 3600000L)).items) {
			for (org.openmrs.module.agenticmrsepisodes.api.mar.MarSchedule.Slot s : i.slots) {
				assertTrue(!(s.earlierOrder && s.scheduled.equals(slot)), "recorded: the slot leaves Overdue");
			}
		}
	}

	/** BUG-0361 / BUG-0362 fixture: order 3 scheduled every hour from 150 min ago, changed 2 min ago (row 9xxx). */
	Date changeOrder3(int id, String revised, Map<String, Object> drugOrder) throws Exception {
		sql("update drug_order set as_needed = false where order_id = 3");
		sql("update order_frequency set frequency_per_day = 24 where order_frequency_id = 1");
		sql("update orders set date_activated = ? where order_id = 3", new java.sql.Timestamp(minutesAgo(150).getTime()));
		java.sql.Timestamp changedAt = new java.sql.Timestamp(minutesAgo(2).getTime());
		sql("update orders set date_stopped = ? where order_id = 3", new java.sql.Timestamp(changedAt.getTime() - 1000L));
		copyRow(ORDER_ROW, 3, map("order_id", id, "uuid", revised, "previous_order_id", 3, "order_action", "REVISE",
		    "order_number", "ORD-" + id, "date_activated", changedAt, "date_stopped", null, "auto_expire_date", null));
		drugOrder.put("order_id", id);
		copyRow(DRUG_ORDER_ROW, 3, drugOrder);
		Context.clearSession();
		MarConfig c = MarConfig.parse(Context.getAdministrationService().getGlobalProperty(MarConfig.GP));
		return Date.from(java.time.ZonedDateTime.now(c.zone).truncatedTo(java.time.temporal.ChronoUnit.HOURS)
		        .minusHours(1).toInstant());
	}

	Map<String, Object> slotDose(String uuid, String order, String outcome, Date slot, Date at, Object... members) {
		List<Object> m = new ArrayList<Object>();
		m.add(obs(MarConcepts.OUTCOME, outcome));
		m.add(obs(MarConcepts.SCHEDULED_TIME, iso(slot)));
		for (int k = 0; k + 1 < members.length; k += 2) {
			m.add(obs((String) members[k], members[k + 1]));
		}
		return map("uuid", uuid, "patient", PATIENT, "visit", VISIT, "location", LOCATION, "encounterType",
		    MarConcepts.ENCOUNTER_TYPE, "encounterDatetime", iso(at), "obs",
		    Collections.singletonList(map("concept", MarConcepts.GROUP, "order", order, "groupMembers", m)));
	}

	/**
	 * BUG-0361 on real Hibernate + REST: Change dose (2 to 4) two minutes ago. The carried slot names order 3 and its
	 * dose 2; a late Given of 4 on it is refused in words naming the earlier dose; a late Given of 2 is stored on 3.
	 */
	@Test
	public void bug0361_aCarriedSlotShowsAndChecksTheEarlierOrdersDose() throws Exception {
		String revised = UUID.randomUUID().toString();
		Date slot = changeOrder3(9005, revised, map("dose", 4d));
		org.openmrs.Patient patient = Context.getOrderService().getOrderByUuid(revised).getPatient();
		org.openmrs.module.agenticmrsepisodes.api.MarService mar = Context
		        .getService(org.openmrs.module.agenticmrsepisodes.api.MarService.class);
		org.openmrs.module.agenticmrsepisodes.api.mar.MarSchedule.Slot carried = null;
		for (org.openmrs.module.agenticmrsepisodes.api.mar.MarDue.Item i : mar.getDueForPatient(patient,
		    minutesAgo(24 * 60), new Date(System.currentTimeMillis() + 3600000L)).items) {
			for (org.openmrs.module.agenticmrsepisodes.api.mar.MarSchedule.Slot s : i.slots) {
				if (i.order.getOrderId() == 9005 && s.scheduled.equals(slot)) {
					carried = s;
				}
			}
		}
		assertNotNull(carried, "the missed slot of order 3 is on the changed item");
		assertTrue(carried.earlierOrder);
		assertNotNull(carried.sourceOrder);
		assertEquals(Integer.valueOf(3), carried.sourceOrder.getOrderId());
		assertEquals(Double.valueOf(2d), carried.sourceOrder.getDose());
		String order3 = "e3d621f0-a4d5-47d1-a4e1-5ace3f66d43a";
		Date at = new Date(slot.getTime() + 5 * 60000L); // given before the change, recorded now
		int count = doseCount();
		Throwable t = request(post("encounter", slotDose(UUID.randomUUID().toString(), order3, MarConcepts.GIVEN, slot, at,
		    MarConcepts.DOSE_GIVEN, 4)));
		assertNotNull(t, "the new dose on a carried slot is refused");
		assertTrue(text(t).contains("is not the dose of the earlier order") && text(t).contains("(2 "), text(t));
		assertEquals(count, doseCount(), "nothing stored");
		String uuid = UUID.randomUUID().toString();
		accepted(post("encounter", slotDose(uuid, order3, MarConcepts.GIVEN, slot, at, MarConcepts.DOSE_GIVEN, 2)));
		assertEquals("3|;", row("select distinct o.order_id from obs o join encounter e on e.encounter_id = o.encounter_id"
		        + " where e.uuid = ? and o.voided = false", uuid), "stored on the earlier order");
	}

	/**
	 * BUG-0362 on real Hibernate + REST: a change to as needed carries no slot, and a late Not given for an old slot
	 * (naming the as-needed order, as VERIFY35 N did, or order 3) is refused, orderNotActive, nothing stored.
	 */
	@Test
	public void bug0362_noLateEntryForAnEarlierSlotAfterAChangeToAsNeeded() throws Exception {
		String revised = UUID.randomUUID().toString();
		Date slot = changeOrder3(9006, revised, map("as_needed", true));
		org.openmrs.Patient patient = Context.getOrderService().getOrderByUuid(revised).getPatient();
		for (org.openmrs.module.agenticmrsepisodes.api.mar.MarDue.Item i : Context
		        .getService(org.openmrs.module.agenticmrsepisodes.api.MarService.class)
		        .getDueForPatient(patient, minutesAgo(24 * 60), new Date(System.currentTimeMillis() + 3600000L)).items) {
			assertTrue(i.slots.isEmpty() || i.order.getOrderId() != 9006, "nothing carried onto the as-needed item");
		}
		int count = doseCount();
		for (String named : new String[] { revised, "e3d621f0-a4d5-47d1-a4e1-5ace3f66d43a" }) {
			Throwable t = request(post("encounter", slotDose(UUID.randomUUID().toString(), named, MarConcepts.NOT_GIVEN,
			    slot, minutesAgo(1), MarConcepts.REASON_NOT_GIVEN, MarConcepts.NG_OTHER, MarConcepts.NOTE, "synthetic")));
			assertNotNull(t, "refused for " + named);
			assertTrue(text(t).contains("which was changed to as needed at"), text(t));
			assertEquals(count, doseCount(), "nothing stored");
		}
	}

	/**
	 * BUG-0364 on real Hibernate + REST: order 3 (every hour, dose 2) changed to dose 4 one minute after a dose time,
	 * inside its window. The slot is the changed order's own (not carried, its dose); the old dose is refused, the new
	 * dose is stored on the changed order, and the slot then reads given. DRAFT (ADR 0018 amendment 2026-12-23 d).
	 */
	@Test
	public void bug0364_aSlotStillInItsWindowAtTheChangeBelongsToTheNewOrder() throws Exception {
		sql("update drug_order set as_needed = false where order_id = 3");
		sql("update order_frequency set frequency_per_day = 24 where order_frequency_id = 1"); // q1h (fpd fallback)
		sql("update orders set date_activated = ? where order_id = 3", new java.sql.Timestamp(minutesAgo(150).getTime()));
		// the fixture's dose 5 min ago would make a Given now too soon (minimum interval): out of the way
		sql("update obs set voided = true where encounter_id in (select encounter_id from encounter where uuid = ?)", dose);
		sql("update encounter set voided = true where uuid = ?", dose);
		MarConfig c = MarConfig.parse(Context.getAdministrationService().getGlobalProperty(MarConfig.GP));
		// the latest dose time at least 90 s ago; the change is signed one minute after it (window +/-30 min open)
		Date slot = Date.from(java.time.ZonedDateTime.now(c.zone).minusSeconds(90)
		        .truncatedTo(java.time.temporal.ChronoUnit.HOURS).toInstant());
		java.sql.Timestamp changedAt = new java.sql.Timestamp(slot.getTime() + 60000L);
		sql("update orders set date_stopped = ? where order_id = 3", new java.sql.Timestamp(changedAt.getTime() - 1000L));
		String revised = UUID.randomUUID().toString();
		copyRow(ORDER_ROW, 3, map("order_id", 9007, "uuid", revised, "previous_order_id", 3, "order_action", "REVISE",
		    "order_number", "ORD-9007", "date_activated", changedAt, "date_stopped", null, "auto_expire_date", null));
		copyRow(DRUG_ORDER_ROW, 3, map("order_id", 9007, "dose", 4d));
		Context.clearSession();
		org.openmrs.Patient patient = Context.getOrderService().getOrderByUuid(revised).getPatient();
		org.openmrs.module.agenticmrsepisodes.api.MarService mar = Context
		        .getService(org.openmrs.module.agenticmrsepisodes.api.MarService.class);
		org.openmrs.module.agenticmrsepisodes.api.mar.MarSchedule.Slot open = openSlot(mar, patient, 9007, slot);
		assertNotNull(open, "the open slot is on the changed item");
		assertTrue(!open.earlierOrder && open.openAtRenewal && open.orderUuid == null && open.sourceOrder == null,
		    "listed as the changed order's own slot (its order and dose)");
		int count = doseCount();
		Date at = new Date(); // given now, after the change (late when the window has since closed: reason sent)
		Throwable t = request(post("encounter", slotDose(UUID.randomUUID().toString(), revised, MarConcepts.GIVEN, slot,
		    at, MarConcepts.DOSE_GIVEN, 2, MarConcepts.TIMING_REASON, "synthetic")));
		assertNotNull(t, "the earlier order's dose is refused");
		assertTrue(text(t).contains("is not the ordered dose (4)"), text(t));
		assertEquals(count, doseCount(), "nothing stored");
		String uuid = UUID.randomUUID().toString();
		accepted(post("encounter", slotDose(uuid, revised, MarConcepts.GIVEN, slot, at, MarConcepts.DOSE_GIVEN, 4,
		    MarConcepts.TIMING_REASON, "synthetic")));
		assertEquals("9007|;", row("select distinct o.order_id from obs o join encounter e on e.encounter_id = "
		        + "o.encounter_id where e.uuid = ? and o.voided = false", uuid), "stored on the changed order");
		Context.clearSession();
		open = openSlot(mar, patient, 9007, slot);
		assertNotNull(open, "still listed once");
		assertEquals("given", open.status);
		Throwable again = request(post("encounter", slotDose(UUID.randomUUID().toString(), revised, MarConcepts.GIVEN,
		    slot, new Date(), MarConcepts.DOSE_GIVEN, 4, MarConcepts.TIMING_REASON, "synthetic")));
		assertNotNull(again, "a second Given for the same dose time is refused");
	}

	static org.openmrs.module.agenticmrsepisodes.api.mar.MarSchedule.Slot openSlot(
	        org.openmrs.module.agenticmrsepisodes.api.MarService mar, org.openmrs.Patient patient, int orderId, Date slot) {
		org.openmrs.module.agenticmrsepisodes.api.mar.MarSchedule.Slot out = null;
		for (org.openmrs.module.agenticmrsepisodes.api.mar.MarDue.Item i : mar.getDueForPatient(patient,
		    new Date(System.currentTimeMillis() - 24 * 3600000L), new Date(System.currentTimeMillis() + 3600000L)).items) {
			for (org.openmrs.module.agenticmrsepisodes.api.mar.MarSchedule.Slot s : i.slots) {
				if (i.order.getOrderId() == orderId && s.scheduled.equals(slot)) {
					assertTrue(out == null, "one slot for " + slot);
					out = s;
				}
			}
		}
		return out;
	}

	// ── route 1: fhir2 ─────────────────────────────────────────────────────────────────────────────────────────

	org.hl7.fhir.r4.model.Encounter fhirDose(String uuid, String type, Date at) {
		org.hl7.fhir.r4.model.Encounter e = new org.hl7.fhir.r4.model.Encounter();
		e.setId(uuid);
		e.setStatus(org.hl7.fhir.r4.model.Encounter.EncounterStatus.UNKNOWN);
		e.addType(new CodeableConcept().addCoding(new Coding(FhirConstants.ENCOUNTER_TYPE_SYSTEM_URI, type, null)));
		e.setSubject(new Reference("Patient/" + PATIENT).setType("Patient"));
		e.setPartOf(new Reference("Encounter/" + VISIT).setType("Encounter"));
		e.addLocation().setLocation(new Reference("Location/" + LOCATION).setType("Location"));
		e.getPeriod().setStart(at);
		return e;
	}

	@Test
	public void fhir2_encounterCreateOfADose() {
		as("other");
		refused(() -> fhirEncounters.create(fhirDose(UUID.randomUUID().toString(), MarConcepts.ENCOUNTER_TYPE,
		    minutesAgo(1))));
	}

	@Test
	public void fhir2_encounterUpdateRedatesADose() {
		as("other");
		refused(() -> fhirEncounters.update(dose, fhirDose(dose, MarConcepts.ENCOUNTER_TYPE, minutesAgo(200))));
	}

	@Test
	public void fhir2_encounterUpdateRetypesADose() {
		as("other");
		refused(() -> fhirEncounters.update(dose, fhirDose(dose, NOTE_TYPE, minutesAgo(5))));
	}

	@Test
	public void fhir2_encounterDeleteVoidsADose() {
		as("other");
		refused(() -> fhirEncounters.delete(dose));
	}

	@Test
	public void fhir2_observationCreateInADose() {
		as("other");
		Observation o = new Observation();
		o.setId(UUID.randomUUID().toString());
		o.setStatus(Observation.ObservationStatus.FINAL);
		o.setCode(new CodeableConcept().addCoding(new Coding(null, MarConcepts.OUTCOME, null)));
		o.setValue(new CodeableConcept().addCoding(new Coding(null, MarConcepts.NOT_GIVEN, null)));
		o.setSubject(new Reference("Patient/" + PATIENT).setType("Patient"));
		o.setEncounter(new Reference("Encounter/" + dose).setType("Encounter"));
		o.setEffective(new DateTimeType(minutesAgo(5)));
		refused(() -> fhirObservations.create(o));
	}

	String member(String concept) {
		return row("select o.uuid from obs o join concept c on c.concept_id = o.concept_id join encounter e on"
		        + " e.encounter_id = o.encounter_id where e.uuid = ? and c.uuid = ?", dose, concept)
		                .replaceAll("[|;]", "");
	}

	@Test
	public void fhir2_observationDeleteInADose() {
		as("other");
		refused(() -> fhirObservations.delete(member(MarConcepts.OUTCOME)));
	}

	// ── route 2: POST /visit with nested encounters ────────────────────────────────────────────────────────────

	Map<String, Object> visit(Object encounters) {
		return map("patient", PATIENT, "visitType", VISIT_TYPE, "startDatetime", iso(minutesAgo(600)), "location", LOCATION,
		    "encounters", Collections.singletonList(encounters));
	}

	/** Creating: nothing may be stored, whether the request is refused or the nested encounter is ignored. */
	void newDoseIsNotStored(String route, Call call) {
		Throwable t = request(call);
		System.out.println("SEC-1531 " + route + " new nested dose: " + (t == null ? "request accepted" : text(t))
		        + "; dose encounters " + doseCount());
		assertEquals(1, doseCount(), text(t));
	}

	/** Visit.encounters has no cascade in core 2.8.10 and 2.9.0-SNAPSHOT, so core ignores the nested encounter. */
	@Test
	public void visit_nestedNewDoseIsNotStored() {
		as("clerk");
		Map<String, Object> forged = doseBody(UUID.randomUUID().toString(), minutesAgo(1));
		forged.remove("visit");
		newDoseIsNotStored("POST /visit", post("visit", visit(forged)));
	}

	@Test
	public void visit_nestedReferenceRedatesADose() {
		as("clerk");
		refused(post("visit", visit(map("uuid", dose, "encounterDatetime", iso(minutesAgo(200))))));
	}

	@Test
	public void visit_nestedReferenceRetypesADose() {
		as("clerk");
		refused(post("visit", visit(map("uuid", dose, "encounterType", NOTE_TYPE))));
	}

	@Test
	public void visit_updateWithNestedReferenceRedatesADose() {
		as("clerk");
		refused(post("visit/" + VISIT, map("encounters",
		    Collections.singletonList(map("uuid", dose, "encounterDatetime", iso(minutesAgo(200)))))));
	}

	// ── route 3: a nested reference in another stock POST ──────────────────────────────────────────────────────

	Map<String, Object> testOrder(Object encounter) {
		return map("type", "testorder", "patient", PATIENT, "concept", "a09ab2c5-878e-4905-b25d-5784167d0216", "careSetting",
		    "6f0c9a92-6f24-11e3-af88-005056821db0", "encounter", encounter, "orderer", "c2299800-cca9-11e0-9572-0800200c9a66");
	}

	@Test
	public void order_nestedReferenceRedatesADose() {
		as("other");
		refused(post("order", testOrder(map("uuid", dose, "encounterDatetime", iso(minutesAgo(200))))));
	}

	@Test
	public void order_nestedReferenceRetypesADose() {
		as("other");
		refused(post("order", testOrder(map("uuid", dose, "encounterType", NOTE_TYPE))));
	}

	@Test
	public void obs_nestedReferenceRetypesADose() {
		as("other");
		refused(post("obs", map("person", PATIENT, "concept", "c607c80f-1ea9-4da3-bb88-6276ce8868dd", "value", 60,
		    "obsDatetime", iso(minutesAgo(1)), "encounter", map("uuid", dose, "encounterType", NOTE_TYPE))));
	}

	/** A note retyped INTO a dose record would skip R1-R15. */
	@Test
	public void order_nestedReferenceRetypesANoteIntoADose() {
		as("other");
		refused(post("order", testOrder(map("uuid", "y403fafb-e5e4-42d0-9d11-4f52e89d123r", "encounterType",
		    MarConcepts.ENCOUNTER_TYPE))));
	}

	@Test
	public void order_nestedReferenceVoidsADose() {
		as("other");
		refused(post("order", testOrder(map("uuid", dose, "voided", true))));
	}

	@Test
	public void order_nestedReferenceChangesWhoGaveADose() {
		as("other");
		refused(post("order", testOrder(map("uuid", dose, "encounterProviders", Collections.singletonList(
		    map("encounter", dose, "provider", "c2299800-cca9-11e0-9572-0800200c9a66", "encounterRole",
		        MarConcepts.ROLE_ADMINISTERED_BY))))));
	}

	@Test
	public void order_nestedNewDoseIsNotStored() {
		as("other");
		newDoseIsNotStored("POST /order", post("order", testOrder(doseBody(UUID.randomUUID().toString(), minutesAgo(1)))));
	}

	@Test
	public void obs_nestedNewDoseIsNotStored() {
		as("other");
		newDoseIsNotStored("POST /obs", post("obs", map("person", PATIENT, "concept", "c607c80f-1ea9-4da3-bb88-6276ce8868dd",
		    "value", 60, "obsDatetime", iso(minutesAgo(1)), "encounter",
		    doseBody(UUID.randomUUID().toString(), minutesAgo(1)))));
	}

	// ── a record moved out of, or into, a dose (SEC-REVIEW-2026-12-22 M1): the clerk's visit privileges only ───────

	/** A note of the same visit with one obs and one provider. */
	String note() {
		as("other");
		String uuid = UUID.randomUUID().toString();
		accepted(post("encounter", map("uuid", uuid, "patient", PATIENT, "visit", VISIT, "location", LOCATION,
		    "encounterType", NOTE_TYPE, "encounterDatetime", iso(minutesAgo(30)), "obs",
		    Collections.singletonList(obs("c607c80f-1ea9-4da3-bb88-6276ce8868dd", 60)), "encounterProviders",
		    Collections.singletonList(map("provider", "c2299800-cca9-11e0-9572-0800200c9a66", "encounterRole",
		        "a0b03050-c99b-11e0-9572-0800200c9a66")))));
		return uuid;
	}

	String only(String table, String encounter) {
		String sql = "obs".equals(table) ? "select x.uuid from obs x join encounter e on e.encounter_id = x.encounter_id where"
		        + " e.uuid = ?" : "select x.uuid from encounter_provider x join encounter e on e.encounter_id ="
		        + " x.encounter_id where e.uuid = ?";
		return row(sql, encounter).replaceAll("[|;]", "");
	}

	Call nested(Object... encounter) {
		return post("visit/" + VISIT, map("encounters", Collections.singletonList(map(encounter))));
	}

	@Test
	public void visit_nestedObsIsMovedOutOfADoseAndVoided() {
		String note = note();
		as("clerk");
		refused(nested("uuid", note, "obs",
		    Collections.singletonList(map("uuid", member(MarConcepts.OUTCOME), "voided", true))));
	}

	@Test
	public void visit_nestedProviderIsMovedOutOfADose() {
		String note = note();
		as("clerk");
		refused(nested("uuid", note, "encounterProviders",
		    Collections.singletonList(map("uuid", only("encounter_provider", dose), "encounter", note))));
	}

	@Test
	public void visit_nestedVoidedObsIsMovedIntoADose() throws Exception {
		String obs = only("obs", note());
		sql("update obs set voided = true, void_reason = 'synthetic' where uuid = ?", obs);
		as("clerk");
		refused(nested("uuid", dose, "obs", Collections.singletonList(map("uuid", obs, "comment", "synthetic"))));
	}

	@Test
	public void visit_nestedProviderIsMovedIntoADose() {
		String provider = only("encounter_provider", note());
		as("clerk");
		refused(nested("uuid", dose, "encounterProviders",
		    Collections.singletonList(map("uuid", provider, "encounter", dose))));
	}

	// the encounter check by itself (an order onto a dose is refused before it)

	@Test
	public void visit_nestedReferenceVoidsADose() {
		as("clerk");
		refused(nested("uuid", dose, "voidReason", "synthetic", "voided", true));
	}

	@Test
	public void visit_nestedReferenceChangesWhoGaveADose() {
		as("clerk");
		refused(nested("uuid", dose, "encounterProviders", Collections.singletonList(map("encounter", dose, "provider",
		    "c2299800-cca9-11e0-9572-0800200c9a66", "encounterRole", MarConcepts.ROLE_ADMINISTERED_BY))));
	}

	@Test
	public void visit_nestedReferenceRetypesANoteIntoADose() {
		String note = note();
		as("clerk");
		refused(nested("uuid", note, "encounterType", MarConcepts.ENCOUNTER_TYPE));
	}

	// ── S2-S4 of the same review ───────────────────────────────────────────────────────────────────────────────

	/** S3: a dose record never holds orders; the plain uuid reference is refused too. */
	@Test
	public void order_isPlacedOnADose() {
		as("other");
		refused(post("order", testOrder(dose)));
		assertEquals("0|;", row("select count(*) from orders o join encounter e on e.encounter_id = o.encounter_id where"
		        + " e.uuid = ?", dose));
	}

	@Test
	public void legit_orderOnAnotherEncounter() {
		String note = note();
		accepted(post("order", testOrder(note)));
	}

	/** S4 */
	@Test
	public void hibernate_obsOfADoseIsDeleted() {
		String outcome = member(MarConcepts.OUTCOME);
		as("other");
		refused(() -> sessions.getCurrentSession().delete(Context.getObsService().getObsByUuid(outcome)));
	}

	@Test
	public void hibernate_doseIsDeleted() {
		as("other");
		refused(() -> sessions.getCurrentSession().delete(Context.getEncounterService().getEncounterByUuid(dose)));
	}

	/** S2: only a member in the dose's own encounter counts (moved here with SQL, past every guard). */
	@Test
	public void records_ignoreAMemberOfAnotherEncounter() throws Exception {
		assertEquals(1, outcomesRead());
		sql("update obs set encounter_id = 6 where uuid = ?", member(MarConcepts.OUTCOME));
		assertEquals(0, outcomesRead());
	}

	int outcomesRead() {
		Integer group = Context.getConceptService().getConceptByUuid(MarConcepts.GROUP).getConceptId();
		Integer outcome = Context.getConceptService().getConceptByUuid(MarConcepts.OUTCOME).getConceptId();
		int n = 0;
		for (MarDao.RecordRow r : Context.getRegisteredComponent("agenticmrsepisodes.MarDao", MarDao.class).records(
		    Collections.singletonList(3), group, Collections.singletonList(outcome), 74, 2, false)) {
			n += outcome.equals(r.questionId) ? 1 : 0;
		}
		return n;
	}

	// ── any future path: a detached encounter handed to Hibernate ──────────────────────────────────────────────

	Encounter detached(String uuid) {
		Encounter e = Context.getEncounterService().getEncounterByUuid(uuid);
		e.getEncounterProviders().size();
		Context.clearSession();
		return e;
	}

	@Test
	public void hibernate_detachedDoseIsRedated() {
		as("other");
		refused(() -> {
			Encounter e = detached(dose);
			e.setEncounterDatetime(minutesAgo(200));
			sessions.getCurrentSession().saveOrUpdate(e);
		});
	}

	@Test
	public void hibernate_detachedDoseIsRetyped() {
		as("other");
		refused(() -> {
			Encounter e = detached(dose);
			e.setEncounterType(Context.getEncounterService().getEncounterTypeByUuid(NOTE_TYPE));
			sessions.getCurrentSession().saveOrUpdate(e);
		});
	}

	// ── legitimate paths ───────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void legit_enteredInErrorVoidsTheDose() {
		as("nurse");
		accepted(() -> handle(newDeleteRequest("encounter/" + dose,
		    new org.openmrs.module.webservices.rest.web.v1_0.controller.MainResourceControllerTest.Parameter("reason",
		            "entered in error (synthetic)"))));
		assertEquals("true|;", row("select voided from encounter where uuid = ?", dose).toLowerCase());
		assertEquals("0|;", row("select count(*) from obs o join encounter e on e.encounter_id = o.encounter_id where"
		        + " e.uuid = ? and o.voided = false", dose));
	}

	/** The visit's void handler voids its encounters in the visit's transaction: the flush comes after the guard returned. */
	@Test
	public void legit_visitVoidVoidsItsDose() {
		as("nurse");
		accepted(() -> Context.getVisitService().voidVisit(Context.getVisitService().getVisitByUuid(VISIT), "synthetic"));
		assertEquals("true|;", row("select voided from encounter where uuid = ?", dose).toLowerCase());
	}

	@Test
	public void legit_detachedOtherEncounter() {
		as("other");
		String uuid = "eec646cb-c847-45a7-98bc-91c8c4f70add"; // encounter 4 of the core test data
		accepted(() -> {
			Encounter e = detached(uuid);
			e.setEncounterDatetime(minutesAgo(200));
			sessions.getCurrentSession().saveOrUpdate(e);
		});
	}

	@Test
	public void legit_fhir2OtherEncounterIsCreatedAndRedated() {
		as("other");
		String uuid = UUID.randomUUID().toString();
		accepted(() -> fhirEncounters.create(fhirDose(uuid, NOTE_TYPE, minutesAgo(30))));
		accepted(() -> fhirEncounters.update(uuid, fhirDose(uuid, NOTE_TYPE, minutesAgo(90))));
		assertTrue(stored(uuid).startsWith("encounter Scheduled|"), stored(uuid));
	}

	@Test
	public void legit_otherEncounterIsCreatedRedatedAndVoided() {
		as("other");
		String uuid = UUID.randomUUID().toString();
		accepted(post("encounter", map("uuid", uuid, "patient", PATIENT, "visit", VISIT, "location", LOCATION,
		    "encounterType", NOTE_TYPE, "encounterDatetime", iso(minutesAgo(30)), "obs",
		    Collections.singletonList(obs("c607c80f-1ea9-4da3-bb88-6276ce8868dd", 60)))));
		accepted(post("encounter/" + uuid, map("encounterDatetime", iso(minutesAgo(90)))));
		assertTrue(stored(uuid).startsWith("encounter Scheduled|"), stored(uuid));
		accepted(() -> handle(newDeleteRequest("encounter/" + uuid)));
	}

	@Test
	public void legit_obsEditOutsideADose() {
		as("other");
		String uuid = UUID.randomUUID().toString();
		accepted(post("obs", map("uuid", uuid, "person", PATIENT, "concept", "c607c80f-1ea9-4da3-bb88-6276ce8868dd", "value",
		    60, "obsDatetime", iso(minutesAgo(1)))));
		accepted(post("obs/" + uuid, map("value", 61)));
		assertEquals("61.0|;", row("select n.value_numeric from obs n join obs p on p.obs_id = n.previous_version where"
		        + " p.uuid = ? and p.voided = true and n.voided = false", uuid));
	}

	@Test
	public void legit_visitWithADoseIsEnded() {
		as("clerk");
		accepted(post("visit/" + VISIT, map("stopDatetime", iso(new Date()))));
		assertTrue(!row("select date_stopped from visit where uuid = ?", VISIT).contains("null"));
	}

	@Test
	public void legit_newVisitWithoutEncounters() {
		as("clerk");
		Map<String, Object> v = visit(null);
		v.remove("encounters");
		accepted(post("visit", v));
	}
}

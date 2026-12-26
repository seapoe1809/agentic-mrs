/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.util.List;
import java.util.Map;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.hibernate.Query;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.openmrs.api.context.Context;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.api.OrderAckService;
import org.openmrs.module.agenticmrsepisodes.api.db.OrderAckDao;
import org.openmrs.module.agenticmrsepisodes.api.impl.OrderAckServiceImpl;
import org.openmrs.module.agenticmrsepisodes.web.controller.OrderAckPendingController;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.web.test.jupiter.BaseModuleWebContextSensitiveTest;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * TASK-0089 H7 on real core (H2, standard test dataset) with the real REST conversion: GET agenticmrs/orderack/pending
 * carries each drug order's dosing exactly as stored, other order types are unchanged, the same rows appear, and the
 * number of statements does not grow with the number of drug orders. Synthetic data only; rolled back.
 */
public class AckListDosingTest extends BaseModuleWebContextSensitiveTest {

	static final String REVISED = "e1f95924-697a-11e3-bd76-0800271c1b75"; // order 111, revises order 1

	static final String FREE_TEXT = "2662e6c2-697b-11e3-bd76-0800271c1b75"; // order 222

	static final String TABLETS = "e3d621f0-a4d5-47d1-a4e1-5ace3f66d43a"; // order 3

	static final String NO_DOSE = "9c21e407-697b-11e3-bd76-0800271c1b75"; // order 444

	static final String RETIRED = "0c96f25c-4949-4f72-9931-d808fbc226db"; // order 5, retired drug

	static final String TEST_ORDER = "2c96f25c-4949-4f72-9931-d808fbc226df"; // order 7

	static final String[] DOSING = { "drug", "drugNonCoded", "dosingType", "dose", "doseUnits", "route", "frequency",
	        "duration", "durationUnits", "asNeeded", "asNeededCondition", "dosingInstructions" };

	@Autowired
	DbSessionFactory sessionFactory;

	OrderAckPendingController controller;

	@BeforeEach
	public void world() {
		OrderAckDao dao = new OrderAckDao();
		dao.setSessionFactory(sessionFactory);
		final OrderAckServiceImpl service = new OrderAckServiceImpl();
		service.setDao(dao);
		controller = new OrderAckPendingController() {

			@Override
			protected OrderAckService service() {
				return service;
			}
		};
	}

	/** Test setup only: fixed statements, every value bound (?1, ?2, ...). */
	void sql(String statement, Object... values) {
		Query q = sessionFactory.getCurrentSession().createSQLQuery(statement);
		for (int i = 0; i < values.length; i++) {
			q.setParameter(i + 1, values[i]);
		}
		q.executeUpdate();
	}

	void fresh() {
		Context.flushSession();
		Context.clearSession();
	}

	/** The rows as the client reads them (written to JSON and read back). */
	@SuppressWarnings("unchecked")
	List<Map<String, Object>> rows(String scope) {
		fresh();
		Map<String, Object> page;
		try {
			ObjectMapper json = new ObjectMapper();
			page = json.readValue(json.writeValueAsString(controller.pending(scope, null, 0, 200)), Map.class);
		}
		catch (IOException e) {
			throw new AssertionError(e);
		}
		List<Map<String, Object>> rows = (List<Map<String, Object>>) page.get("results");
		assertEquals(((Number) page.get("totalCount")).intValue(), rows.size());
		return rows;
	}

	Map<String, Object> row(String scope, String uuid) {
		for (Map<String, Object> r : rows(scope)) {
			if (uuid.equals(r.get("uuid"))) {
				return r;
			}
		}
		throw new AssertionError("not listed: " + uuid);
	}

	static Object at(Map<String, Object> row, String field, String inner) {
		Object o = row.get(field);
		assertNotNull(o, field);
		return ((Map<?, ?>) o).get(inner);
	}

	@Test
	public void structuredDose_decimalAndAsNeeded_asStored() {
		sql("update drug_order set dose = 0.5, as_needed = true, as_needed_condition = 'pain', duration = 3,"
		        + " duration_units = 28 where order_id = 3");
		Map<String, Object> r = row("pharmacist", TABLETS);
		assertEquals(0.5, ((Number) r.get("dose")).doubleValue(), 0);
		assertEquals(Context.getConceptService().getConcept(51).getName().getName(), at(r, "doseUnits", "display"));
		assertFalse(((List<?>) at(r, "doseUnits", "names")).isEmpty());
		assertEquals(Context.getConceptService().getConcept(22).getName().getName(), at(r, "route", "display"));
		assertEquals(Context.getConceptService().getConcept(113).getName().getName(), at(r, "frequency", "display"));
		assertEquals(3, ((Number) r.get("duration")).intValue());
		assertNotNull(at(r, "durationUnits", "display"));
		assertEquals(Boolean.TRUE, r.get("asNeeded"));
		assertEquals("pain", r.get("asNeededCondition"));
		assertEquals("Triomune-30", at(r, "drug", "display"));
		assertEquals("org.openmrs.SimpleDosingInstructions", r.get("dosingType"));
		assertEquals("1x daily with food", r.get("instructions"));
		assertEquals(Context.getProviderService().getProvider(1).getName(),
		    ((Map<?, ?>) at(r, "orderer", "person")).get("display"));
	}

	@Test
	public void freeTextAndMissingDose_areNotFilledIn() {
		Map<String, Object> free = row("pharmacist", FREE_TEXT);
		assertEquals("org.openmrs.FreeTextDosingInstructions", free.get("dosingType"));
		assertEquals("As directed", free.get("dosingInstructions"));
		assertTrue(free.containsKey("dose"));
		assertNull(free.get("dose"));
		assertNull(free.get("doseUnits"));

		sql("update drug_order set dose_units = null, route = null, frequency = null where order_id = 444");
		Map<String, Object> none = row("pharmacist", NO_DOSE);
		assertEquals(325.0, ((Number) none.get("dose")).doubleValue(), 0);
		for (String f : new String[] { "doseUnits", "route", "frequency", "dosingInstructions" }) {
			assertTrue(none.containsKey(f), f);
			assertNull(none.get(f), f);
		}
		assertEquals(at(none, "concept", "display"), none.get("display"));
	}

	/** Before 1.9.6 one such order failed the whole list (core's display text needs unit, route and frequency). */
	@Test
	public void eachMissingPart_aloneOrTogether_keepsTheWholeList() {
		int all = rows("pharmacist").size();
		String[] without = { "update drug_order set dose = null where order_id = 444",
		        "update drug_order set dose_units = null where order_id = 444",
		        "update drug_order set route = null where order_id = 444",
		        "update drug_order set frequency = null where order_id = 444",
		        "update drug_order set dosing_type = null where order_id = 444",
		        "update drug_order set drug_inventory_id = null where order_id = 444" };
		for (String part : without) {
			sql(part);
			assertEquals(all, rows("pharmacist").size(), part);
			assertEquals(NO_DOSE, row("pharmacist", NO_DOSE).get("uuid"));
		}
	}

	@Test
	public void revisedOrder_showsItsOwnDose_andTheReplacedOneIsNotListed() {
		sql("update drug_order set dose = 162.5 where order_id = 111");
		Map<String, Object> r = row("pharmacist", REVISED);
		assertEquals("REVISE", r.get("action"));
		assertEquals(162.5, ((Number) r.get("dose")).doubleValue(), 0);
		for (Map<String, Object> other : rows("pharmacist")) {
			assertFalse("921de0a3-05c4-444a-be03-e01b4c4b9142".equals(other.get("uuid")));
		}
	}

	@Test
	public void retiredDrugFrequencyAndConcepts_andALongFreeTextDrug_stillRead() {
		sql("update concept set retired = true where concept_id in (22, 50)");
		sql("update drug_order set frequency = 3 where order_id = 5");
		StringBuilder name = new StringBuilder("Synthetic");
		while (name.length() < 250) {
			name.append(" compound");
		}
		String longName = name.substring(0, 250);
		sql("update drug_order set drug_non_coded = ?1, drug_inventory_id = null where order_id = 3", longName);
		Map<String, Object> r = row("pharmacist", RETIRED);
		assertEquals("NYQUIL", at(r, "drug", "display"));
		assertEquals(Context.getConceptService().getConcept(50).getName().getName(), at(r, "doseUnits", "display"));
		assertNotNull(at(r, "route", "display"));
		assertEquals(Context.getConceptService().getConcept(4).getName().getName(), at(r, "frequency", "display"));
		Map<String, Object> free = row("pharmacist", TABLETS);
		assertEquals(longName, free.get("drugNonCoded"));
		assertNull(free.get("drug"));
	}

	@Test
	public void otherOrderTypes_haveNoDosingFields_andTheNurseListMixesBoth() {
		Map<String, Object> lab = row("lab", TEST_ORDER);
		for (String f : DOSING) {
			assertFalse(lab.containsKey(f), f);
		}
		assertNotNull(at(lab, "concept", "display"));
		sql("update visit set date_stopped = null");
		fresh();
		SimpleObject nurse = controller.pending("nurse", Context.getLocationService().getLocation(1).getUuid(), 0, 200);
		boolean drug = false;
		boolean test = false;
		for (Object o : (List<?>) nurse.get("results")) {
			Map<?, ?> r = (Map<?, ?>) o;
			drug |= r.containsKey("dose");
			test |= !r.containsKey("dose");
		}
		assertTrue(drug, "a drug order in the nurse list");
		assertTrue(test, "a test order in the nurse list");
	}

	/** Every new order has its own drug, and units / route differ: still not one statement more. */
	@Test
	public void statements_doNotGrowWithDrugOrders() {
		add(1000, 2);
		long few = statements(2);
		add(1100, 30);
		long many = statements(32);
		assertEquals(few, many, "30 more drug orders");
	}

	static final String INSERT_DRUG = "insert into drug (drug_id, concept_id, name, combination, creator, date_created,"
	        + " retired, uuid) values (?1, 88, ?2, false, 1, now(), false, ?3)";

	static final String INSERT_ORDER = "insert into orders (order_id, order_type_id, order_number, urgency, order_action,"
	        + " concept_id, orderer, date_activated, creator, date_created, voided, patient_id, uuid, care_setting,"
	        + " encounter_id) values (?1, 1, ?2, 'ROUTINE', 'NEW', 88, 1, now(), 1, now(), false, 2, ?3, 1, 6)";

	static final String INSERT_DRUG_ORDER = "insert into drug_order (order_id, drug_inventory_id, dose, dose_units, as_needed,"
	        + " frequency, dosing_type, route, dispense_as_written) values (?1, ?1, 1, ?2, false, ?3,"
	        + " 'org.openmrs.SimpleDosingInstructions', ?4, false)";

	int base = -1;

	void add(int from, int count) {
		int[] concepts = { 50, 51, 22, 3, 4, 5, 6, 7, 8, 9 };
		for (int i = from; i < from + count; i++) {
			sql(INSERT_DRUG, i, "IT drug " + i, "it-drug-" + i);
			sql(INSERT_ORDER, i, "IT-" + i, "it-order-" + i);
			sql(INSERT_DRUG_ORDER, i, concepts[i % concepts.length], 1 + i % 3, concepts[(i + 1) % concepts.length]);
		}
	}

	long statements(int added) {
		int before = rows("pharmacist").size();
		if (base < 0) {
			base = before - added;
		}
		assertEquals(base + added, before);
		fresh();
		Statistics s = sessionFactory.getHibernateSessionFactory().getStatistics();
		s.setStatisticsEnabled(true);
		s.clear();
		controller.pending("pharmacist", null, 0, 200);
		return s.getPrepareStatementCount();
	}
}

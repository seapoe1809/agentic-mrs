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
import static org.junit.jupiter.api.Assertions.fail;

import java.lang.reflect.Field;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.openmrs.Encounter;
import org.openmrs.EncounterRole;
import org.openmrs.Order;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Privilege;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.api.UserService;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.UsernamePasswordCredentials;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.PendingOrder;
import org.openmrs.module.agenticmrsepisodes.PendingOrderEvent;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService.CosignResult;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService.EncounterBuilder;
import org.openmrs.module.agenticmrsepisodes.api.db.PendingOrderDao;
import org.openmrs.module.agenticmrsepisodes.api.impl.BasketJson;
import org.openmrs.module.agenticmrsepisodes.api.impl.PendingOrderServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.impl.SupervisorServiceImpl;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.api.RestService;
import org.openmrs.module.webservices.rest.web.resource.impl.DelegatingCrudResource;
import org.openmrs.module.webservices.rest.web.v1_0.controller.jupiter.RestControllerTestUtils;
import org.openmrs.util.PrivilegeConstants;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * TASK-0078 on real core (H2, standard test dataset) and the real webservices.rest 3.6.0 Encounter conversion: a nurse's
 * Request stop (a DISCONTINUE line, no dose / orderable) is held as a pending order, and the doctor's cosign builds a
 * core DISCONTINUE order that stops the previous order, with the doctor as orderer and the nurse recorded. The pending
 * rows are kept in memory (the module's own tables are not part of this H2 schema); every OpenMRS object is real.
 * Synthetic users only; the test transaction is rolled back.
 */
public class PendingOrderStopTest extends RestControllerTestUtils {

	static final String PATIENT = "da7f524f-27ce-4bb2-86d6-6d1d05312bd5"; // patient 2

	static final String VISIT = "4e663d66-6b78-11e0-93c3-18a905e044dc"; // visit 2 of patient 2

	static final String LOCATION = "8d6c993e-c2cc-11de-8d13-0010c6dffd0f";

	static final String ENCOUNTER_TYPE = "61ae96f4-6afe-4351-b6f8-cd4fc383cce1";

	static final String DRUG_ORDER = "e3d621f0-a4d5-47d1-a4e1-5ace3f66d43a"; // order 3 of patient 2, active

	static final String PASSWORD = "Synthetic123";

	@Autowired
	DbSessionFactory sessionFactory;

	final List<PendingOrder> rows = new ArrayList<PendingOrder>();

	final List<PendingOrderEvent> events = new ArrayList<PendingOrderEvent>();

	PendingOrderServiceImpl service;

	String nurseProvider;

	String doctorProvider;

	/** The REST module's own POST /encounter conversion (what PendingOrderController.encounterBuilder does). */
	final EncounterBuilder builder = new EncounterBuilder() {

		@Override
		@SuppressWarnings("unchecked")
		public Encounter build(Map<String, Object> payload) {
			SimpleObject post = new SimpleObject();
			post.putAll(payload);
			return ((DelegatingCrudResource<Encounter>) Context.getService(RestService.class)
			        .getResourceBySupportedClass(Encounter.class)).convert(post);
		}
	};

	@BeforeEach
	public void world() throws Exception {
		nurseProvider = user("nurse", PendingOrderService.PRIV_SUBMIT, "Add Encounters", "Edit Encounters");
		doctorProvider = user("doctor", PendingOrderService.PRIV_COSIGN, "Add Orders", "Edit Orders", "Add Encounters",
		    "Edit Encounters");
		PendingOrderDao dao = new PendingOrderDao() {

			@Override
			public PendingOrder getByUuid(String uuid) {
				for (PendingOrder p : rows) {
					if (uuid.equals(p.getUuid())) {
						return p;
					}
				}
				return null;
			}

			@Override
			public PendingOrder lock(PendingOrder p) {
				return p;
			}

			@Override
			public PendingOrder save(PendingOrder p) {
				if (!rows.contains(p)) {
					p.setId(rows.size() + 1);
					rows.add(p);
				}
				return p;
			}

			@Override
			public PendingOrderEvent saveEvent(PendingOrderEvent e) {
				events.add(e);
				return e;
			}

			@Override
			public List<PendingOrderEvent> getEvents(PendingOrder p) {
				List<PendingOrderEvent> out = new ArrayList<PendingOrderEvent>();
				for (PendingOrderEvent e : events) {
					if (e.getPendingOrder() == p) {
						out.add(e);
					}
				}
				return out;
			}

			@Override
			public List<PendingOrder> list(Party party, Object who, Collection<String> statuses, int start, int limit) {
				List<PendingOrder> out = new ArrayList<PendingOrder>();
				for (PendingOrder p : rows) {
					if (party == Party.PATIENT && p.getPatient().getUuid().equals(((org.openmrs.Patient) who).getUuid())
					        && (statuses == null || statuses.contains(p.getStatus()))) {
						out.add(p);
					}
				}
				return out;
			}
		};
		dao.setSessionFactory(sessionFactory);
		service = new PendingOrderServiceImpl() {

			@Override
			protected void writeUserProperty(User user, String key, String value) {
				// the last-cosigner property: not part of this test
			}
		};
		service.setDao(dao);
		SupervisorServiceImpl sup = new SupervisorServiceImpl();
		sup.setDao(dao);
		service.setSupervisorService(sup);
		Context.flushSession();
	}

	/** A synthetic login with every read privilege plus {@code extra}, and a provider record; returns its uuid. */
	String user(String name, String... extra) throws Exception {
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
		return Context.getProviderService().saveProvider(p).getUuid();
	}

	void as(String name) {
		Context.logout();
		Context.authenticate(new UsernamePasswordCredentials("it-" + name, PASSWORD));
	}

	String row(String text, Object... values) throws Exception {
		Context.flushSession();
		try (PreparedStatement s = getConnection().prepareStatement(text)) {
			for (int i = 0; i < values.length; i++) {
				s.setObject(i + 1, values[i]);
			}
			try (ResultSet r = s.executeQuery()) {
				StringBuilder b = new StringBuilder();
				while (r.next()) {
					for (int i = 1; i <= r.getMetaData().getColumnCount(); i++) {
						b.append(r.getString(i)).append('|');
					}
					b.append(';');
				}
				return b.toString();
			}
		}
	}

	/** The phone's Request stop basket (TASK-0079): one DISCONTINUE line, no dose, no orderable. */
	Map<String, Object> stopBasket(String careSetting) {
		Map<String, Object> line = new LinkedHashMap<String, Object>();
		line.put("patient", PATIENT);
		if (careSetting != null) {
			line.put("careSetting", careSetting);
		}
		line.put("orderer", nurseProvider);
		line.put("action", "DISCONTINUE");
		line.put("type", "drugorder");
		line.put("previousOrder", DRUG_ORDER);
		line.put("orderReasonNonCoded", "Patient refused");
		Map<String, Object> ep = new LinkedHashMap<String, Object>();
		ep.put("provider", nurseProvider);
		ep.put("encounterRole", EncounterRole.UNKNOWN_ENCOUNTER_ROLE_UUID);
		Map<String, Object> b = new LinkedHashMap<String, Object>();
		b.put("patient", PATIENT);
		b.put("encounterType", ENCOUNTER_TYPE);
		b.put("visit", VISIT);
		b.put("location", LOCATION);
		b.put("encounterProviders", new ArrayList<Object>(Arrays.asList(ep)));
		b.put("obs", new ArrayList<Object>());
		b.put("orders", new ArrayList<Object>(Arrays.asList(line)));
		return b;
	}

	String careSettingOfOrder3() throws Exception {
		return Context.getOrderService().getOrderByUuid(DRUG_ORDER).getCareSetting().getUuid();
	}

	@Test
	public void nurseRequestsStop_heldUntilCosign_doctorCosigns_coreStopsTheOrder() throws Exception {
		assertEquals("null|;", row("select date_stopped from orders where uuid = ?", DRUG_ORDER), "order 3 starts active");
		as("nurse");
		PendingOrder p = service.submit(null, null, doctorProvider, stopBasket(careSettingOfOrder3()), null, null);
		assertEquals(PendingOrder.PENDING, p.getStatus());
		assertEquals("null|;", row("select date_stopped from orders where uuid = ?", DRUG_ORDER),
		    "hold until cosigned: still active");
		Map<String, Object> line = service.describeBasket(BasketJson.parse(p.getBasketJson())).get(0);
		assertEquals("DISCONTINUE", line.get("action"));
		assertNotNull(line.get("name"), "the drug's name, from the database");
		// a second request while this one is pending
		try {
			service.submit(null, null, doctorProvider, stopBasket(null), null, null);
			fail("expected duplicateStopRequest");
		}
		catch (ValidationException e) {
			assertEquals(BasketJson.CODE_DUPLICATE_STOP, e.getErrors().getGlobalError().getCode());
		}
		as("doctor");
		CosignResult r = service.cosign(p, null, builder);
		assertFalse(r.isAlreadyCosigned());
		Context.flushSession();
		assertEquals(PendingOrder.COSIGNED, p.getStatus());
		assertFalse(row("select date_stopped from orders where uuid = ?", DRUG_ORDER).startsWith("null"),
		    "core stopped order 3");
		Order stop = r.getOrders().get(0);
		String stored = row("select o.order_action, p.uuid, prev.uuid, o.order_reason_non_coded from orders o join provider"
		        + " p on p.provider_id = o.orderer join orders prev on prev.order_id = o.previous_order_id where o.uuid = ?",
		    stop.getUuid());
		assertEquals("DISCONTINUE|" + doctorProvider + "|" + DRUG_ORDER + "|Patient refused|;", stored);
		String providers = row("select p.uuid from encounter_provider ep join provider p on p.provider_id = ep.provider_id"
		        + " join encounter e on e.encounter_id = ep.encounter_id where e.uuid = ? order by p.uuid",
		    r.getEncounter().getUuid());
		assertTrue(providers.contains(doctorProvider) && providers.contains(nurseProvider), providers);
		// the order is stopped now: a new stop request is refused at submit (no double stop)
		as("nurse");
		try {
			service.submit(null, null, doctorProvider, stopBasket(null), null, null);
			fail("expected stopNotActive");
		}
		catch (ValidationException e) {
			assertEquals(BasketJson.CODE_STOP_NOT_ACTIVE, e.getErrors().getGlobalError().getCode());
		}
	}

	@Test
	public void staleAtCosign_is400_andThePendingOrderStaysPending() throws Exception {
		as("nurse");
		PendingOrder p = service.submit(null, null, doctorProvider, stopBasket(null), null, null);
		as("doctor");
		Order order3 = Context.getOrderService().getOrderByUuid(DRUG_ORDER);
		Context.getOrderService().discontinueOrder(order3, "stopped directly", null,
		    Context.getProviderService().getProviderByUuid(doctorProvider),
		    Context.getEncounterService().getEncounterByUuid(
		        row("select e.uuid from encounter e join orders o on o.encounter_id = e.encounter_id where o.uuid = ?",
		            DRUG_ORDER).replaceAll("[|;]", "")));
		Context.flushSession();
		try {
			service.cosign(p, null, builder);
			fail("expected stopNotActive");
		}
		catch (ValidationException e) {
			assertEquals(BasketJson.CODE_STOP_NOT_ACTIVE, e.getErrors().getGlobalError().getCode());
		}
		assertEquals(PendingOrder.PENDING, p.getStatus());
		assertNull(p.getCosignedEncounter());
		service.returnToSubmitter(p, "Already stopped");
		assertEquals(PendingOrder.RETURNED, p.getStatus());
	}

	/** POST /encounter with the phone's direct-stop shape (orderable included), as {@code name} and their provider. */
	Throwable directStop(String name, String provider) throws Exception {
		as(name);
		Map<String, Object> body = stopBasket(careSettingOfOrder3());
		@SuppressWarnings("unchecked")
		Map<String, Object> line = (Map<String, Object>) ((List<Object>) body.get("orders")).get(0);
		line.put("concept", Context.getOrderService().getOrderByUuid(DRUG_ORDER).getConcept().getUuid());
		line.put("drug", ((org.openmrs.DrugOrder) Context.getOrderService().getOrderByUuid(DRUG_ORDER)).getDrug().getUuid());
		line.put("orderer", provider);
		@SuppressWarnings("unchecked")
		Map<String, Object> ep = (Map<String, Object>) ((List<Object>) body.get("encounterProviders")).get(0);
		ep.put("provider", provider);
		try {
			handle(newPostRequest("encounter", new ObjectMapper().writeValueAsString(body)));
			Context.flushSession();
			return null;
		}
		catch (Exception e) {
			return e;
		}
	}

	@Test
	public void nurseDirectDiscontinueOverRest_isStillRefused_withoutAddOrders() throws Exception {
		Throwable t = directStop("nurse", nurseProvider);
		assertNotNull(t, "a nurse must not stop an order directly");
		boolean authz = false;
		for (Throwable x = t; x != null; x = x.getCause()) {
			authz |= x instanceof org.openmrs.api.APIAuthenticationException;
		}
		assertTrue(authz, String.valueOf(t));
		Context.clearSession();
		assertEquals("null|;", row("select date_stopped from orders where uuid = ?", DRUG_ORDER));
		// control: the same request from the doctor (Add Orders + Edit Orders) stops it, so the refusal is the privilege
		assertNull(directStop("doctor", doctorProvider));
		assertFalse(row("select date_stopped from orders where uuid = ?", DRUG_ORDER).startsWith("null"));
	}
}

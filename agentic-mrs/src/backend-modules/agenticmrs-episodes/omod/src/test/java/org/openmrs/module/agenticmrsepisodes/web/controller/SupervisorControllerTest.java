/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;

import org.junit.After;
import org.junit.Test;
import org.openmrs.Encounter;
import org.openmrs.EncounterProvider;
import org.openmrs.EncounterRole;
import org.openmrs.Order;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.TestOrder;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.EncounterService;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.UserContext;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService.MySupervisor;
import org.openmrs.module.agenticmrsepisodes.api.guard.SupervisorGuard;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.RequestContext;
import org.openmrs.module.webservices.rest.web.annotation.PropertySetter;
import org.openmrs.module.webservices.rest.web.representation.Representation;
import org.openmrs.module.webservices.rest.web.resource.impl.DataDelegatingCrudResource;
import org.openmrs.module.webservices.rest.web.resource.impl.DelegatingResourceDescription;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.springframework.aop.framework.ProxyFactory;

/**
 * TASK-0071: REST contract of /agenticmrs/supervisor/candidates and /agenticmrs/me/supervisor (400 mapping), and an
 * encounter converted by the real REST conversion path (DelegatingCrudResource.convert, as in the 1.4.1 builder test)
 * going through the real advice class on a Spring AOP proxy of EncounterService.
 */
public class SupervisorControllerTest {

	private final List<String> calls = new ArrayList<String>();

	private final Provider doctor = provider("prov-doc", "Ada", "Okafor", "DOC-1");

	private final EncounterRole role = new EncounterRole();

	private MySupervisor mine = new MySupervisor(null, MySupervisor.NOT_SET, true);

	private RuntimeException failNext;

	private SupervisorService.SupervisedPage signedPage;

	{
		role.setUuid(SupervisorService.DEFAULT_ENCOUNTER_ROLE_UUID);
		role.setName(SupervisorService.ROLE_NAME);
	}

	static Provider provider(String uuid, String given, String family, String id) {
		Person person = new Person(1);
		person.setUuid("person-" + uuid);
		person.addName(new PersonName(given, null, family));
		Provider p = new Provider(1);
		p.setUuid(uuid);
		p.setPerson(person);
		p.setIdentifier(id);
		return p;
	}

	/** A SupervisorService stand-in that records calls (the rules are covered by SupervisorServiceImplTest). */
	private final SupervisorService service = (SupervisorService) Proxy.newProxyInstance(getClass().getClassLoader(),
	    new Class<?>[] { SupervisorService.class }, (proxy, method, args) -> {
		    String m = method.getName();
		    calls.add(m + (args == null ? "" : Arrays.toString(args)));
		    if (failNext != null && !"getSupervisorEncounterRole".equals(m) && !"roleLabel".equals(m)) {
			    RuntimeException e = failNext;
			    failNext = null;
			    throw e;
		    }
		    if ("searchCandidates".equals(m)) {
			    return Collections.singletonList(doctor);
		    }
		    if ("roleLabel".equals(m)) {
			    return "Doctor";
		    }
		    if ("getSupervisorEncounterRole".equals(m)) {
			    return role;
		    }
		    if ("getSignedUnderMySupervision".equals(m)) {
			    return signedPage;
		    }
		    if ("getMySupervisor".equals(m)) {
			    return mine;
		    }
		    if ("setMySupervisor".equals(m)) {
			    mine = new MySupervisor(args[0] == null ? null : doctor, args[0] == null ? MySupervisor.NOT_SET : null, true);
			    return mine;
		    }
		    throw new UnsupportedOperationException(m);
	    });

	private final SupervisorController controller = new SupervisorController() {

		@Override
		protected SupervisorService service() {
			return service;
		}
	};

	@After
	public void tearDown() {
		Context.clearUserContext();
	}

	private static SimpleObject body(String k, Object v) {
		SimpleObject b = new SimpleObject();
		b.put(k, v);
		return b;
	}

	private static void expect400(Runnable r) {
		try {
			r.run();
			fail("expected 400 (IllegalRequestException)");
		}
		catch (IllegalRequestException expected) {
			// 400
		}
	}

	@Test
	@SuppressWarnings("unchecked")
	public void candidates_rowShape_sameAsTheCosignerPicker() {
		SimpleObject r = controller.candidates("ok", null);
		List<Object> rows = (List<Object>) r.get("results");
		assertEquals(1, rows.size());
		Map<String, Object> row = (Map<String, Object>) rows.get(0);
		assertEquals(Arrays.asList("uuid", "display", "familyName", "givenName", "person", "identifier", "label"),
		    new ArrayList<String>(row.keySet()));
		assertEquals("prov-doc", row.get("uuid"));
		assertEquals("Ada Okafor", row.get("display"));
		assertEquals("Okafor", row.get("familyName"));
		assertEquals("Doctor", row.get("label"));
		assertEquals("searchCandidates[ok, 20]", calls.get(0));
		controller.candidates("ok", 5);
		assertTrue(calls.contains("searchCandidates[ok, 5]"));
	}

	@Test
	public void candidates_validationIs400_privilegeIs403() {
		failNext = new ValidationException("type at least 2 letters of the name");
		expect400(() -> controller.candidates("o", null));
		failNext = new APIAuthenticationException("Privilege required: Add Orders");
		try {
			controller.candidates("ok", null);
			fail("expected 403");
		}
		catch (APIAuthenticationException expected) {
			// 403 / 401 by the REST handler
		}
	}

	@Test
	@SuppressWarnings("unchecked")
	public void getMine_shape() {
		SimpleObject r = controller.getMine();
		assertEquals(Arrays.asList("supervisor", "reason", "required", "encounterRole"), new ArrayList<String>(r.keySet()));
		assertNull(r.get("supervisor"));
		assertEquals("notSet", r.get("reason"));
		assertEquals(true, r.get("required"));
		Map<String, Object> er = (Map<String, Object>) r.get("encounterRole");
		assertEquals(SupervisorService.DEFAULT_ENCOUNTER_ROLE_UUID, er.get("uuid"));
		assertEquals("Supervising provider", er.get("display"));
	}

	@Test
	@SuppressWarnings("unchecked")
	public void setMine_set_clear_and400s() {
		SimpleObject r = controller.setMine(body("supervisor", "prov-doc"));
		assertEquals("prov-doc", ((Map<String, Object>) r.get("supervisor")).get("uuid"));
		assertNull(r.get("reason"));
		assertTrue(calls.contains("setMySupervisor[prov-doc]"));
		Map<String, Object> ref = new LinkedHashMap<String, Object>();
		ref.put("uuid", "prov-doc");
		controller.setMine(body("supervisor", ref)); // {"supervisor": {"uuid": ...}} works too
		r = controller.setMine(body("supervisor", null));
		assertNull(r.get("supervisor"));
		assertEquals("notSet", r.get("reason"));
		assertTrue(calls.contains("setMySupervisor[null]"));
		failNext = new ValidationException("Ben Nurse cannot be a supervising doctor (...)");
		try {
			controller.setMine(body("supervisor", "prov-nurse"));
			fail("expected 400");
		}
		catch (IllegalRequestException expected) {
			assertTrue(expected.getMessage().contains("cannot be a supervising doctor"));
		}
		expect400(() -> controller.setMine(new SimpleObject()));
		expect400(() -> controller.setMine(body("user", "someone-else")));
		expect400(() -> controller.setMine(body("supervisor", 5)));
	}

	// ── the REST conversion + the advice (TASK-0070 1.4.1 style) ───────────────────────────────────────────────

	/** Same base class / newDelegate as EncounterResource1_8; encounterProviders set like EncounterResource1_9. */
	public static class MiniEncounterResource extends DataDelegatingCrudResource<Encounter> {

		static final Map<String, Object> REFS = new LinkedHashMap<String, Object>();

		@Override
		public Encounter newDelegate() {
			Encounter e = new Encounter();
			e.setOrders(new LinkedHashSet<Order>());
			return e;
		}

		/** EncounterResource1_9.setEncounterProviders: adds each EncounterProvider WITHOUT ep.setEncounter(e). */
		@PropertySetter("encounterProviders")
		@SuppressWarnings("unchecked")
		public static void setEncounterProviders(Encounter instance, Object value) {
			for (Object row : (List<Object>) value) {
				Map<String, Object> m = (Map<String, Object>) row;
				EncounterProvider ep = new EncounterProvider();
				ep.setProvider((Provider) REFS.get(m.get("provider")));
				ep.setEncounterRole((EncounterRole) REFS.get(m.get("encounterRole")));
				instance.getEncounterProviders().add(ep);
			}
		}

		@Override
		public DelegatingResourceDescription getCreatableProperties() {
			DelegatingResourceDescription d = new DelegatingResourceDescription();
			d.addProperty("uuid");
			d.addProperty("encounterProviders");
			return d;
		}

		@Override
		public DelegatingResourceDescription getRepresentationDescription(Representation rep) {
			return null;
		}

		@Override
		public Encounter save(Encounter delegate) {
			throw new AssertionError("not used");
		}

		@Override
		public Encounter getByUniqueId(String uniqueId) {
			return null;
		}

		@Override
		protected void delete(Encounter delegate, String reason, RequestContext context) {
		}

		@Override
		public void purge(Encounter delegate, RequestContext context) {
		}
	}

	private static Map<String, Object> ep(String provider, String role) {
		Map<String, Object> m = new LinkedHashMap<String, Object>();
		m.put("provider", provider);
		m.put("encounterRole", role);
		return m;
	}

	@Test
	public void restConvertedEncounter_throughTheAdvice_checksTheSupervisorRole() {
		Context.setUserContext(new UserContext(null) {

			@Override
			public boolean hasPrivilege(String privilege) {
				return true;
			}
		});
		Provider mid = provider("prov-mid", "Mia", "Okoro", "MID-1");
		EncounterRole clinician = new EncounterRole();
		clinician.setUuid("clinician");
		MiniEncounterResource.REFS.put("prov-doc", doctor);
		MiniEncounterResource.REFS.put("prov-mid", mid);
		MiniEncounterResource.REFS.put("clinician", clinician);
		MiniEncounterResource.REFS.put(role.getUuid(), role);

		Map<String, Object> payload = new LinkedHashMap<String, Object>();
		payload.put("uuid", "enc-1");
		payload.put("encounterProviders",
		    new ArrayList<Object>(Arrays.asList(ep("prov-mid", "clinician"), ep("prov-doc", role.getUuid()))));
		Encounter withSupervisor = PendingOrderController.convertEncounter(new MiniEncounterResource(), payload);
		withSupervisor.addOrder(new TestOrder());
		assertEquals(2, withSupervisor.getEncounterProviders().size());
		for (EncounterProvider x : withSupervisor.getEncounterProviders()) {
			assertNull("REST conversion leaves no back-link", x.getEncounter());
		}
		payload.put("uuid", "enc-2"); // Encounter.equals compares uuids
		payload.put("encounterProviders", new ArrayList<Object>(Collections.singletonList(ep("prov-mid", "clinician"))));
		Encounter without = PendingOrderController.convertEncounter(new MiniEncounterResource(), payload);
		without.addOrder(new TestOrder());

		// the rule as the service applies it: a provider in the supervisor role (eligibility stubbed: the doctor)
		final List<Encounter> saved = new ArrayList<Encounter>();
		SupervisorService rules = (SupervisorService) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { SupervisorService.class }, (proxy, method, args) -> {
			    if ("checkEncounterSave".equals(method.getName())) {
				    Encounter e = (Encounter) args[0];
				    for (EncounterProvider x : e.getEncounterProviders()) {
					    if (x.getEncounterRole() == role && x.getProvider() == doctor) {
						    return null;
					    }
				    }
				    throw new ValidationException("Choose your supervising doctor first.");
			    }
			    throw new UnsupportedOperationException(method.getName());
		    });
		SupervisorGuard guard = new SupervisorGuard() {

			@Override
			protected SupervisorService rules() {
				return rules;
			}
		};
		EncounterService target = (EncounterService) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { EncounterService.class }, (proxy, method, args) -> {
			    saved.add((Encounter) args[0]);
			    return args[0];
		    });
		ProxyFactory pf = new ProxyFactory(target);
		pf.addInterface(EncounterService.class);
		pf.addAdvice(guard);
		EncounterService es = (EncounterService) pf.getProxy();
		es.saveEncounter(withSupervisor);
		try {
			es.saveEncounter(without);
			fail("expected 400");
		}
		catch (ValidationException expected) {
			assertFalse(saved.contains(without));
		}
		assertEquals(1, saved.size());
		assertTrue(saved.get(0) == withSupervisor);
	}

	// ── TASK-0083: GET /supervisor/signed ─────────────────────────────────────────────────────────────────────

	private SupervisorService.SupervisedPage page() {
		org.openmrs.Patient patient = new org.openmrs.Patient(7);
		patient.setUuid("pat-7");
		patient.addName(new PersonName("Zara", null, "Synthetic"));
		org.openmrs.PatientIdentifier id = new org.openmrs.PatientIdentifier();
		id.setIdentifier("100-7");
		id.setPreferred(true);
		patient.addIdentifier(id);
		Encounter e = new Encounter();
		e.setUuid("enc-1");
		e.setPatient(patient);
		e.setEncounterDatetime(new java.util.Date(1_800_000_000_000L));
		org.openmrs.EncounterType t = new org.openmrs.EncounterType("Visit Note", "x");
		t.setUuid("d7151f82-c1f3-4152-a605-2f9ea7414a79");
		e.setEncounterType(t);
		org.openmrs.Visit v = new org.openmrs.Visit();
		v.setUuid("visit-1");
		e.setVisit(v);
		org.openmrs.DrugOrder o = new org.openmrs.DrugOrder();
		o.setUuid("ord-1");
		org.openmrs.Drug drug = new org.openmrs.Drug();
		drug.setName("Amoxicillin 500 mg");
		o.setDrug(drug);
		o.setAction(Order.Action.NEW);
		e.addOrder(o);
		org.openmrs.DrugOrder voided = new org.openmrs.DrugOrder();
		voided.setUuid("ord-voided");
		voided.setVoided(true);
		e.addOrder(voided);
		org.openmrs.Obs text = new org.openmrs.Obs();
		text.setValueText("synthetic note text");
		e.addObs(text);
		Provider mid = provider("prov-mid", "Mia", "Okoro", "MID-1");
		EncounterRole clinician = new EncounterRole();
		clinician.setUuid("clin");
		clinician.setName("Clinician");
		EncounterProvider ep = new EncounterProvider();
		ep.setProvider(mid);
		ep.setEncounterRole(clinician);
		return new SupervisorService.SupervisedPage(
		        Collections.singletonList(new SupervisorService.SupervisedEncounter(e, Collections.singletonList(ep), true)),
		        1L, new java.util.Date(1_799_000_000_000L), 0, 25, true);
	}

	@Test
	@SuppressWarnings("unchecked")
	public void task0083_signed_shape_noStore_noNoteText() {
		signedPage = page();
		org.springframework.mock.web.MockHttpServletResponse res = new org.springframework.mock.web.MockHttpServletResponse();
		SimpleObject r = controller.signed(null, null, null, new org.springframework.mock.web.MockHttpServletRequest(),
		    res);
		assertEquals("no-store", res.getHeader("Cache-Control"));
		assertEquals("getSignedUnderMySupervision[null, 0, 0]", calls.get(0));
		assertEquals(Arrays.asList("results", "totalCount", "startIndex", "limit", "since", "configured"),
		    new ArrayList<String>(r.keySet()));
		assertEquals(Long.valueOf(1L), r.get("totalCount"));
		assertEquals("2027-01-03T18:13:20Z", r.get("since"));
		Map<String, Object> row = ((List<Map<String, Object>>) r.get("results")).get(0);
		assertEquals(Arrays.asList("uuid", "encounterDatetime", "encounterType", "kind", "patient", "visit", "location",
		    "signedBy", "orders", "obsCount"), new ArrayList<String>(row.keySet()));
		assertEquals("enc-1", row.get("uuid"));
		assertEquals("orderAndNote", row.get("kind"));
		Map<String, Object> patient = (Map<String, Object>) row.get("patient");
		assertEquals("pat-7", patient.get("uuid"));
		assertEquals("100-7", patient.get("identifier"));
		assertEquals("visit-1", ((Map<String, Object>) row.get("visit")).get("uuid"));
		List<Map<String, Object>> orders = (List<Map<String, Object>>) row.get("orders");
		assertEquals("voided order left out", 1, orders.size());
		assertEquals("Amoxicillin 500 mg", orders.get(0).get("display"));
		assertEquals("NEW", orders.get(0).get("action"));
		Map<String, Object> by = ((List<Map<String, Object>>) row.get("signedBy")).get(0);
		assertEquals("prov-mid", by.get("uuid"));
		assertEquals("Mia Okoro", by.get("display"));
		assertEquals("clin", ((Map<String, Object>) by.get("encounterRole")).get("uuid"));
		assertEquals(Integer.valueOf(1), row.get("obsCount"));
		assertFalse("no obs value / note text in the list", r.toString().contains("synthetic note text"));
	}

	@Test
	public void task0083_signed_params_since_400s_and403() {
		signedPage = page();
		controller.signed("2026-12-20T00:00:00Z", 25, 10, new org.springframework.mock.web.MockHttpServletRequest(),
		    new org.springframework.mock.web.MockHttpServletResponse());
		assertTrue(calls.get(calls.size() - 1).startsWith("getSignedUnderMySupervision["));
		assertTrue(calls.get(calls.size() - 1).endsWith(", 25, 10]"));
		expect400(() -> controller.signed("yesterday", null, null, null, null));
		org.springframework.mock.web.MockHttpServletRequest other = new org.springframework.mock.web.MockHttpServletRequest();
		other.addParameter("supervisor", "prov-doc");
		expect400(() -> controller.signed(null, null, null, other, null)); // only my own supervision
		failNext = new APIAuthenticationException("Privilege required: Get Encounters");
		try {
			controller.signed(null, null, null, null, new org.springframework.mock.web.MockHttpServletResponse());
			fail("expected 403");
		}
		catch (APIAuthenticationException expected) {
			// 403 / 401 by the REST handler
		}
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.fail;

import java.io.File;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Date;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;

import org.junit.After;
import org.junit.Test;
import org.openmrs.Allergies;
import org.openmrs.Concept;
import org.openmrs.ConceptName;
import org.openmrs.Drug;
import org.openmrs.DrugOrder;
import org.openmrs.Encounter;
import org.openmrs.EncounterProvider;
import org.openmrs.EncounterRole;
import org.openmrs.EncounterType;
import org.openmrs.Location;
import org.openmrs.Obs;
import org.openmrs.Order;
import org.openmrs.OrderFrequency;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.Visit;
import org.openmrs.api.EncounterService;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.UserContext;
import org.openmrs.module.agenticmrsepisodes.api.MarService;
import org.openmrs.module.agenticmrsepisodes.api.db.MarDao;
import org.openmrs.module.agenticmrsepisodes.api.guard.MarGuard;
import org.openmrs.module.agenticmrsepisodes.api.impl.MarServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConcepts;
import org.openmrs.module.agenticmrsepisodes.api.mar.MarConfig;
import org.openmrs.module.webservices.rest.web.RequestContext;
import org.openmrs.module.webservices.rest.web.annotation.PropertySetter;
import org.openmrs.module.webservices.rest.web.representation.Representation;
import org.openmrs.module.webservices.rest.web.resource.impl.DataDelegatingCrudResource;
import org.openmrs.module.webservices.rest.web.resource.impl.DelegatingResourceDescription;
import org.springframework.aop.framework.ProxyFactory;

import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * The phone's dose save (TASK-0074 contract: plain POST /encounter) through the real REST conversion code
 * (webservices.rest-omod-common 3.6.0 {@code DelegatingCrudResource.convert}, as PendingOrderEncounterBuilderTest),
 * with setters that do what EncounterResource1_8.setObs / ObsResource1_8 groupMembers do (encounter.addObs on the
 * group, group.addGroupMember on each member, references by uuid), then through the real {@link MarGuard} advice on
 * a Spring AOP proxy of EncounterService into the real {@link MarServiceImpl} rules (knowledgebase content; DAO and
 * Context seams replaced).
 */
public class MarRestConversionTest {

	static final Map<String, Object> REFS = new LinkedHashMap<String, Object>();

	@After
	public void tearDown() {
		Context.clearUserContext();
		REFS.clear();
	}

	public static class MiniEncounterResource extends DataDelegatingCrudResource<Encounter> {

		@Override
		public Encounter newDelegate() {
			Encounter e = new Encounter();
			e.setOrders(new LinkedHashSet<Order>());
			return e;
		}

		@PropertySetter("patient")
		public static void setPatient(Encounter e, Object v) {
			e.setPatient((Patient) ref(v));
		}

		@PropertySetter("visit")
		public static void setVisit(Encounter e, Object v) {
			e.setVisit((Visit) ref(v));
		}

		@PropertySetter("encounterType")
		public static void setEncounterType(Encounter e, Object v) {
			e.setEncounterType((EncounterType) ref(v));
		}

		@PropertySetter("location")
		public static void setLocation(Encounter e, Object v) {
			e.setLocation((Location) ref(v));
		}

		@PropertySetter("encounterDatetime")
		public static void setEncounterDatetime(Encounter e, Object v) {
			e.setEncounterDatetime(MarController.time((String) v, "encounterDatetime"));
		}

		/** EncounterResource1_8.setObs: each obs converted, then instance.addObs(obs) (top level only). */
		@PropertySetter("obs")
		@SuppressWarnings("unchecked")
		public static void setObs(Encounter e, Object v) {
			for (Object o : (List<Object>) v) {
				e.addObs(obs((Map<String, Object>) o));
			}
		}

		/** ObsResource1_8: concept / order by uuid, value by the concept's datatype, groupMembers via addGroupMember. */
		@SuppressWarnings("unchecked")
		static Obs obs(Map<String, Object> m) {
			Obs o = new Obs();
			if (m.get("uuid") != null) {
				o.setUuid((String) m.get("uuid"));
			}
			o.setConcept((Concept) ref(m.get("concept")));
			if (m.get("order") != null) {
				o.setOrder((Order) ref(m.get("order")));
			}
			Object value = m.get("value");
			if (value instanceof Number) {
				o.setValueNumeric(((Number) value).doubleValue());
			} else if (value instanceof String) {
				Object r = REFS.get(value);
				if (r instanceof Concept) {
					o.setValueCoded((Concept) r);
				} else if (((String) value).matches("^\\d{4}-\\d{2}-\\d{2}T.*")) {
					o.setValueDatetime(MarController.time((String) value, "value"));
				} else {
					o.setValueText((String) value);
				}
			}
			if (m.get("groupMembers") != null) {
				for (Object x : (List<Object>) m.get("groupMembers")) {
					o.addGroupMember(obs((Map<String, Object>) x));
				}
			}
			return o;
		}

		static Object ref(Object v) {
			if (!(v instanceof String)) {
				throw new IllegalArgumentException("uuid string expected");
			}
			return REFS.get(v);
		}

		@Override
		public DelegatingResourceDescription getCreatableProperties() {
			DelegatingResourceDescription d = new DelegatingResourceDescription();
			// a phone body may list obs before the patient: the guard must not depend on the order
			for (String p : new String[] { "uuid", "obs", "patient", "visit", "encounterType", "location",
			        "encounterDatetime" }) {
				d.addProperty(p);
			}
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

	// ── the world (synthetic) ──────────────────────────────────────────────────────────────────────────────────

	final Map<String, Concept> concepts = new HashMap<String, Concept>();

	int ids = 1;

	Concept concept(String uuid, String name) {
		Concept c = new Concept(ids++);
		c.setUuid(uuid);
		c.addName(new ConceptName(name, Locale.ENGLISH));
		concepts.put(uuid, c);
		REFS.put(uuid, c);
		return c;
	}

	static String kbJson() throws Exception {
		File d = new File(System.getProperty("user.dir")).getAbsoluteFile();
		while (!new File(d, "knowledgebase/clinical/medication-administration.json").isFile()) {
			d = d.getParentFile();
		}
		ObjectMapper om = new ObjectMapper();
		@SuppressWarnings("unchecked")
		Map<String, Object> m = om.readValue(new String(Files.readAllBytes(
		    new File(d, "knowledgebase/clinical/medication-administration.json").toPath()), StandardCharsets.UTF_8),
		    Map.class);
		m.put("allergy_classes", new ArrayList<Object>());
		return om.writeValueAsString(m);
	}

	final List<String> saved = new ArrayList<String>();

	EncounterService guarded(final MarServiceImpl rules) {
		MarGuard guard = new MarGuard() {

			@Override
			protected MarService rules() {
				return rules;
			}
		};
		EncounterService target = (EncounterService) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { EncounterService.class }, (proxy, method, args) -> {
			    saved.add(((Encounter) args[0]).getUuid());
			    return args[0];
		    });
		ProxyFactory pf = new ProxyFactory(target);
		pf.addInterface(EncounterService.class);
		pf.addAdvice(guard);
		return (EncounterService) pf.getProxy();
	}

	static final byte[] TEST_KEY = "agenticmrs-test-key-not-a-secret".getBytes(java.nio.charset.StandardCharsets.US_ASCII);

	@Test
	public void phone_dose_payload_converted_by_rest_then_checked_by_the_guard() throws Exception {
		Context.setUserContext(new UserContext(null) {

			@Override
			public boolean hasPrivilege(String privilege) {
				return true;
			}
		});
		for (String u : MarConcepts.ALL) {
			concept(u, "c" + u.substring(u.length() - 3));
		}
		Concept oral = concept("160240AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", "Oral administration");
		final EncounterType type = new EncounterType();
		type.setUuid(MarConcepts.ENCOUNTER_TYPE);
		type.setEncounterTypeId(74);
		REFS.put(type.getUuid(), type);
		final Patient patient = new Patient(1);
		patient.setUuid("2c0d6c47-0000-4000-8000-000000000001");
		patient.addName(new PersonName("Zzmar", null, "Testpatient"));
		patient.setBirthdate(new Date(315532800000L)); // 1980
		REFS.put(patient.getUuid(), patient);
		Visit visit = new Visit(1);
		visit.setUuid("7f3e0b5d-0000-4000-8000-000000000001");
		visit.setPatient(patient);
		REFS.put(visit.getUuid(), visit);
		Location ward = new Location(1);
		ward.setUuid("4b1c6e9a-0000-4000-8000-000000000070");
		REFS.put(ward.getUuid(), ward);
		final DrugOrder order = new DrugOrder(100);
		order.setUuid("9d2f1c3a-0000-4000-8000-000000000100");
		order.setPatient(patient);
		Drug drug = new Drug(1);
		drug.setName("Paracetamol 500 mg tablet");
		drug.setStrength("500mg");
		order.setDrug(drug);
		order.setConcept(concept("paracetamol-concept", "Paracetamol"));
		order.setDose(1d);
		order.setRoute(oral);
		OrderFrequency bd = new OrderFrequency();
		bd.setConcept(concept("08c71152-c552-42e7-b094-f510ff44e9cb", "Twice daily"));
		bd.setFrequencyPerDay(2d);
		order.setFrequency(bd);
		order.setDateActivated(MarController.time("2026-12-18T09:00:00+05:30", "x"));
		REFS.put(order.getUuid(), order);
		final Person person = new Person(10);
		person.addName(new PersonName("Asha", null, "Nurse"));
		final User me = new User(10);
		me.setPerson(person);
		final Provider myProvider = new Provider(10);
		myProvider.setPerson(person);
		final EncounterRole administeredBy = new EncounterRole(1);
		administeredBy.setUuid(MarConcepts.ROLE_ADMINISTERED_BY);
		final String json = kbJson();
		final Date now = MarController.time("2026-12-19T08:12:00+05:30", "now");
		final List<String> calls = new ArrayList<String>();

		MarDao dao = new MarDao() {

			@Override
			public <T> T find(Class<T> t, String uuid) {
				Object o = MarConcepts.ROLE_ADMINISTERED_BY.equals(uuid) ? administeredBy : REFS.get(uuid);
				return t.isInstance(o) ? t.cast(o) : null;
			}

			@Override
			public boolean encounterUuidExists(String uuid) {
				return saved.contains(uuid);
			}

			@Override
			public DrugOrder lockDrugOrder(String uuid) {
				calls.add("lock");
				return find(DrugOrder.class, uuid);
			}

			@Override
			public List<RecordRow> records(Collection<Integer> o, Integer g, Collection<Integer> q, Integer et,
			        Integer pid, boolean lock) {
				calls.add("records lock=" + lock);
				return new ArrayList<RecordRow>();
			}

			@Override
			public boolean useNonce(String nonce, Integer userId, Date issuedAt, Date at, Date purgeBefore) {
				calls.add("nonce");
				return true;
			}

			@Override
			public List<DrugOrder> getActiveDrugOrders(Patient p, Date at) {
				return new ArrayList<DrugOrder>(Arrays.asList(order));
			}

			@Override
			public List<DrugOrder> getDrugOrdersSince(Patient p, Date since, Date at) {
				return new ArrayList<DrugOrder>(Arrays.asList(order));
			}

			@Override
			public DrugOrder previousDrugOrder(org.openmrs.Order child) {
				return null; // a NEW order: no revision chain
			}

			@Override
			public List<Provider> getProvidersOf(Person p) {
				return new ArrayList<Provider>(Arrays.asList(myProvider));
			}
		};
		MarServiceImpl rules = new MarServiceImpl() {

			@Override
			protected User currentUser() {
				return me;
			}

			@Override
			protected boolean isSystem(User user) {
				return false;
			}

			@Override
			protected boolean hasPrivilege(String privilege) {
				return MarConcepts.PRIV_ADMINISTER.equals(privilege);
			}

			@Override
			protected Date now() {
				return now;
			}

			@Override
			protected String globalProperty(String name) {
				return MarConfig.GP.equals(name) ? json : null;
			}

			@Override
			protected Allergies allergies(Patient p) {
				Allergies a = new Allergies();
				a.confirmNoKnownAllergies();
				return a;
			}

			@Override
			protected Concept concept(String uuid) {
				return concepts.get(uuid);
			}

			@Override
			protected byte[] labelTokenKey() {
				return TEST_KEY;
			}
		};
		rules.setDao(dao);
		// SEC-1553: the label comes signed by ai-gateway /v1/med-label (TEST key, not a secret)
		String token = org.openmrs.module.agenticmrsepisodes.api.mar.MarLabelToken.sign(TEST_KEY, "{\"engine\":\"medgemma\","
		        + "\"iat\":" + (now.getTime() / 1000L - 20) + ",\"img\":\"" + "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
		        + "\",\"label\":{\"drug_name\":\"Paracetamol\",\"expiry_text\":null,\"strength\":{\"unit\":\"mg\",\"value\":500}},"
		        + "\"legible\":true,\"model\":\"medgemma-2-4b\",\"nonce\":\"0123456789abcdef0123456789abcdef\",\"order\":\""
		        + order.getUuid() + "\",\"patient\":\"" + patient.getUuid() + "\",\"user\":\""
		        + me.getUuid() + "\",\"v\":2}"); // v2 (1.7.4, SEC-1563): bound to the order + patient
		EncounterService es = guarded(rules);

		// the body the phone sends (contract in harness/board/TASK-0074.md)
		Map<String, Object> body = new ObjectMapper().readValue("{"
		        + "\"uuid\":\"e1b2c3d4-0000-4000-8000-000000000001\","
		        + "\"obs\":[{\"concept\":\"" + MarConcepts.GROUP + "\",\"order\":\"" + order.getUuid() + "\","
		        + "\"groupMembers\":["
		        + "{\"concept\":\"" + MarConcepts.OUTCOME + "\",\"value\":\"" + MarConcepts.GIVEN + "\"},"
		        + "{\"concept\":\"" + MarConcepts.SCHEDULED_TIME + "\",\"value\":\"2026-12-19T08:00:00.000+0530\"},"
		        + "{\"concept\":\"" + MarConcepts.DOSE_GIVEN + "\",\"value\":1},"
		        + "{\"concept\":\"" + MarConcepts.TIMING + "\",\"value\":\"" + MarConcepts.LATE + "\"},"
		        + "{\"concept\":\"" + MarConcepts.LABEL_EXTRACTED + "\",\"value\":\"{\\\"token\\\":\\\"" + token
		        + "\\\"}\"}"
		        + "]}],"
		        + "\"patient\":\"" + patient.getUuid() + "\",\"visit\":\"" + visit.getUuid() + "\","
		        + "\"encounterType\":\"" + MarConcepts.ENCOUNTER_TYPE + "\",\"location\":\"" + ward.getUuid() + "\","
		        + "\"encounterDatetime\":\"2026-12-19T08:10:00.000+0530\"}", Map.class);
		Encounter e = PendingOrderController.convertEncounter(new MiniEncounterResource(), body);
		Obs group = e.getAllObs(true).iterator().next();
		for (Obs m : group.getGroupMembers()) {
			assertNull("REST leaves obs.order on the group only", m.getOrder());
		}
		es.saveEncounter(e);
		assertEquals(Arrays.asList("e1b2c3d4-0000-4000-8000-000000000001"), saved);
		assertEquals(Arrays.asList("lock", "records lock=true", "nonce"), calls);
		Map<String, Obs> byConcept = new HashMap<String, Obs>();
		for (Obs m : group.getGroupMembers()) {
			byConcept.put(m.getConcept().getUuid(), m);
			assertEquals("normalised: every member carries obs.order", order, m.getOrder());
			assertEquals(patient, m.getPerson());
		}
		assertEquals("the client's 'Late' was replaced by the server's answer", MarConcepts.ON_TIME,
		    byConcept.get(MarConcepts.TIMING).getValueCoded().getUuid());
		assertEquals(MarConcepts.LABEL_MATCH, byConcept.get(MarConcepts.LABEL_RESULT).getValueCoded().getUuid());
		assertEquals(oral, byConcept.get(MarConcepts.ROUTE_GIVEN).getValueCoded());
		EncounterProvider ep = e.getEncounterProviders().iterator().next();
		assertEquals(myProvider, ep.getProvider());

		// ADR 0014: the same body again (lost reply, Try again) is refused as already saved, never a second dose
		Encounter retry = PendingOrderController.convertEncounter(new MiniEncounterResource(), body);
		try {
			es.saveEncounter(retry);
			fail("retry");
		}
		catch (ValidationException x) {
			assertEquals(MarService.CODE_ALREADY_SAVED, x.getErrors().getGlobalError().getCode());
		}
		assertEquals(1, saved.size());

	}
}

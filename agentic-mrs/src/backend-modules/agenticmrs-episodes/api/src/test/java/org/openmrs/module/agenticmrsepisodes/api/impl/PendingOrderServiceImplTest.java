/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.impl;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.Before;
import org.junit.Test;
import org.openmrs.Concept;
import org.openmrs.DrugOrder;
import org.openmrs.Encounter;
import org.openmrs.EncounterProvider;
import org.openmrs.EncounterRole;
import org.openmrs.Obs;
import org.openmrs.Order;
import org.openmrs.OrderType;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Privilege;
import org.openmrs.Provider;
import org.openmrs.Role;
import org.openmrs.TestOrder;
import org.openmrs.User;
import org.openmrs.Visit;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.PendingOrder;
import org.openmrs.module.agenticmrsepisodes.PendingOrderEvent;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService.CosignResult;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService.DefaultCosigner;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService.EncounterBuilder;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService;
import org.openmrs.module.agenticmrsepisodes.api.db.PendingOrderDao;
import org.openmrs.util.RoleConstants;

/**
 * TASK-0070: submit, duplicate-safe re-POST (ADR 0014), ineligible cosigner = 400, cosign creates orders with the
 * cosigner as orderer and the submitter recorded, edit-and-cosign stores the diff, idempotent cosign, return needs a
 * reason, withdraw, wrong user = 403, missing privilege = 403, cosigner search by last name, default cosigner.
 */
public class PendingOrderServiceImplTest {

	static final String DRUG_UUID = "drug-paracetamol";

	private final Date now = new Date(1_800_000_000_000L);

	private final Map<String, Object> registry = new HashMap<String, Object>();

	private final List<User> users = new ArrayList<User>();

	private final List<Provider> providers = new ArrayList<Provider>();

	private final Map<Integer, Set<String>> userPrivileges = new HashMap<Integer, Set<String>>();

	private final List<PendingOrder> rows = new ArrayList<PendingOrder>();

	private final List<PendingOrderEvent> events = new ArrayList<PendingOrderEvent>();

	private final List<Provider> visitProviders = new ArrayList<Provider>();

	/** The user_property table as the DAO reads it (BUG-0311: the database, not the session's User copy). */
	private final Map<String, String> userProps = new HashMap<String, String>();

	private final List<User> freshUsers = new ArrayList<User>();

	private final List<User> writtenOn = new ArrayList<User>();

	private final List<Role> roles = new ArrayList<Role>();

	private Set<String> privileges;

	private User current;

	private int encounterSaves;

	private Map<String, Object> lastPayload;

	private String submitterRoleGp;

	private final Patient patient = new Patient(7);

	private final Patient otherPatient = new Patient(8);

	private final Visit visit = new Visit(9);

	private User nurse;

	private User doctor;

	private User doctor2;

	private User clerk;

	private User admin;

	private Provider nurseP;

	private Provider doctorP;

	private Provider doctor2P;

	private Provider clerkP;

	private Provider adminP;

	private PendingOrderServiceImpl service;

	private SupervisorServiceImpl supervisorRules;

	private final EncounterRole supervisorRole = new EncounterRole();

	private static final Set<String> SUBMIT = new HashSet<String>(
	        Arrays.asList(PendingOrderService.PRIV_SUBMIT, PendingOrderService.PRIV_GET_ORDERS));

	private static final Set<String> COSIGN = new HashSet<String>(Arrays.asList(PendingOrderService.PRIV_COSIGN,
	    PendingOrderService.PRIV_ADD_ORDERS, PendingOrderService.PRIV_GET_ORDERS));

	private User user(int id, String given, String family, Set<String> privs) {
		Person person = new Person(100 + id);
		person.setUuid("person-" + id);
		person.addName(new PersonName(given, null, family));
		User u = new User(id);
		u.setUuid("user-" + id);
		u.setPerson(person);
		users.add(u);
		userPrivileges.put(id, privs);
		return u;
	}

	private Provider provider(int id, User u) {
		Provider p = new Provider(id);
		p.setUuid("prov-" + id);
		p.setPerson(u.getPerson());
		p.setIdentifier("P" + id);
		p.setRetired(false);
		providers.add(p);
		registry.put(p.getUuid(), p);
		return p;
	}

	@Before
	public void setUp() {
		patient.setUuid("pat-uuid");
		patient.setVoided(false);
		otherPatient.setUuid("other-pat");
		visit.setUuid("visit-uuid");
		visit.setPatient(patient);
		visit.setVoided(false);
		registry.put(patient.getUuid(), patient);
		registry.put(otherPatient.getUuid(), otherPatient);
		registry.put(visit.getUuid(), visit);

		nurse = user(1, "Nia", "Nurse", SUBMIT);
		doctor = user(2, "Ada", "Okafor", COSIGN);
		doctor2 = user(3, "Ben", "Okonkwo", COSIGN);
		clerk = user(4, "Okon", "Clerk", SUBMIT);
		Set<String> adminPrivs = new HashSet<String>(COSIGN);
		adminPrivs.add(PendingOrderService.PRIV_COSIGN_ANY);
		admin = user(5, "Sam", "Root", adminPrivs);
		nurseP = provider(11, nurse);
		doctorP = provider(12, doctor);
		doctor2P = provider(13, doctor2);
		clerkP = provider(14, clerk);
		adminP = provider(15, admin);

		current = nurse;
		privileges = new HashSet<String>(SUBMIT);

		service = new PendingOrderServiceImpl() {

			@Override
			protected User currentUser() {
				return current;
			}

			@Override
			protected Date now() {
				return now;
			}

			@Override
			protected boolean hasPrivilege(String privilege) {
				return privileges.contains(privilege);
			}

			@Override
			protected boolean userHasPrivilege(User user, String privilege) {
				Set<String> p = userPrivileges.get(user.getUserId());
				return p != null && p.contains(privilege);
			}

			@Override
			protected String globalProperty(String name) {
				return PendingOrderService.GP_SUBMITTER_ROLE.equals(name) ? submitterRoleGp : null;
			}

			// BUG-0311: userProperty / rememberCosigner are NOT overridden: they go through the DAO (userProps = the
			// user_property table); only core's UserService write is replaced, and the user it is given is recorded.
			@Override
			protected void writeUserProperty(User user, String key, String value) {
				writtenOn.add(user);
				userProps.put(user.getUserId() + ":" + key, value);
			}

			@Override
			protected Encounter saveEncounter(Encounter encounter) {
				assertSavable(encounter); // the NOT NULL foreign keys MySQL enforces on flush (TASK-0070 defect 2)
				supervisorRules.checkEncounterSave(encounter); // what SupervisorGuard runs on the real saveEncounter
				encounterSaves++; // core assigns order numbers here (needs a Context, so not done in this fake)
				return encounter;
			}

			@Override
			protected String conceptName(Concept c) {
				return c == null ? null : "concept:" + c.getUuid();
			}
		};
		PendingOrderDao fakeDao = new PendingOrderDao() {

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
			public <T> T find(Class<T> type, String uuid) {
				Object o = uuid == null ? null : registry.get(uuid);
				return type.isInstance(o) ? type.cast(o) : null;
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
					boolean match = party == Party.COSIGNER ? ((Collection<?>) who).contains(p.getCosigner())
					        : party == Party.SUBMITTER ? p.getSubmittedBy() == who : p.getPatient() == who;
					if (match && (statuses == null || statuses.isEmpty() || statuses.contains(p.getStatus()))) {
						out.add(p);
					}
				}
				return out;
			}

			@Override
			public long count(Party party, Object who, Collection<String> statuses) {
				return list(party, who, statuses, 0, 0).size();
			}

			@Override
			public List<Provider> getProvidersOf(Person person) {
				List<Provider> out = new ArrayList<Provider>();
				for (Provider p : providers) {
					if (p.getPerson() == person && !p.getRetired()) {
						out.add(p);
					}
				}
				return out;
			}

			@Override
			public String getUserPropertyValue(User user, String key) {
				return user == null || user.getUserId() == null ? null : userProps.get(user.getUserId() + ":" + key);
			}

			@Override
			public User getFreshUser(User user) {
				User fresh = new User(user.getUserId()); // another instance, as a reload in this request's session
				fresh.setUuid(user.getUuid());
				fresh.setPerson(user.getPerson());
				freshUsers.add(fresh);
				return fresh;
			}

			@Override
			public List<User> getUsersOf(Person person) {
				List<User> out = new ArrayList<User>();
				for (User u : users) {
					if (u.getPerson() == person) {
						out.add(u);
					}
				}
				return out;
			}

			@Override
			public List<Role> getAllRoles() {
				return roles;
			}

			@Override
			public List<Provider> searchCosignerCandidates(String prefix, boolean byFamily, Collection<String> roleA,
			        Collection<String> roleB, int max) {
				List<Provider> out = new ArrayList<Provider>();
				for (Provider p : providers) {
					PersonName n = p.getPerson().getPersonName();
					String v = (byFamily ? n.getFamilyName() : n.getGivenName()).toLowerCase();
					if (v.startsWith(prefix)) {
						out.add(p);
					}
				}
				Collections.sort(out, (a, b) -> a.getPerson().getPersonName().getFamilyName()
				        .compareTo(b.getPerson().getPersonName().getFamilyName()));
				return out;
			}

			@Override
			public List<Provider> getVisitProviders(Visit v) {
				return v == visit ? visitProviders : Collections.<Provider> emptyList();
			}

			@Override
			public EncounterRole getEncounterRoleByName(String name) {
				return null;
			}
		};
		service.setDao(fakeDao);
		// TASK-0071: the real supervisor rules on the same fake data (the encounter save advice is emulated in the fake
		// saveEncounter above, which calls checkEncounterSave like SupervisorGuard does)
		supervisorRules = new SupervisorServiceImpl() {

			@Override
			protected User currentUser() {
				return current;
			}

			@Override
			protected boolean isSystem(User user) {
				return false;
			}

			@Override
			protected boolean hasPrivilege(String privilege) {
				return privileges.contains(privilege);
			}

			@Override
			protected boolean userHasPrivilege(User user, String privilege) {
				Set<String> p = userPrivileges.get(user.getUserId());
				return p != null && p.contains(privilege);
			}

			@Override
			protected String globalProperty(String name) {
				return SupervisorService.GP_ENCOUNTER_ROLE.equals(name) ? SupervisorService.DEFAULT_ENCOUNTER_ROLE_UUID
				        : null;
			}
		};
		supervisorRules.setDao(fakeDao);
		service.setSupervisorService(supervisorRules);
		supervisorRole.setUuid(SupervisorService.DEFAULT_ENCOUNTER_ROLE_UUID);
		supervisorRole.setName(SupervisorService.ROLE_NAME);
		registry.put(supervisorRole.getUuid(), supervisorRole);
	}

	// ── fixtures ───────────────────────────────────────────────────────────────────────────────────────────────

	static Map<String, Object> drugLine(Object dose) {
		Map<String, Object> o = new LinkedHashMap<String, Object>();
		o.put("uuid", "client-order-1");
		o.put("patient", "pat-uuid");
		o.put("careSetting", "outpatient");
		o.put("orderer", "prov-11");
		o.put("action", "NEW");
		o.put("type", "drugorder");
		o.put("drug", DRUG_UUID);
		o.put("dosingType", "org.openmrs.SimpleDosingInstructions");
		o.put("dose", dose);
		o.put("doseUnits", "mg");
		o.put("route", "oral");
		o.put("frequency", "bd");
		o.put("duration", 5);
		o.put("durationUnits", "days");
		o.put("quantity", 10);
		o.put("quantityUnits", "tablet");
		o.put("numRefills", 0);
		return o;
	}

	static Map<String, Object> labLine() {
		Map<String, Object> o = new LinkedHashMap<String, Object>();
		o.put("patient", "pat-uuid");
		o.put("careSetting", "outpatient");
		o.put("orderer", "prov-11");
		o.put("action", "NEW");
		o.put("type", "testorder");
		o.put("concept", "cbc");
		o.put("urgency", "ROUTINE");
		return o;
	}

	static Map<String, Object> basket(Object dose) {
		Map<String, Object> b = new LinkedHashMap<String, Object>();
		b.put("uuid", "client-encounter-1");
		b.put("patient", "pat-uuid");
		b.put("encounterType", "order-encounter-type");
		b.put("visit", "visit-uuid");
		List<Object> eps = new ArrayList<Object>();
		Map<String, Object> ep = new LinkedHashMap<String, Object>();
		ep.put("provider", "prov-11");
		ep.put("encounterRole", "clinician-role");
		eps.add(ep);
		b.put("encounterProviders", eps);
		b.put("obs", new ArrayList<Object>());
		b.put("orders", new ArrayList<Object>(Arrays.asList(drugLine(dose), labLine())));
		return b;
	}

	private PendingOrder submitAsNurse(String clientUuid) {
		current = nurse;
		privileges = new HashSet<String>(SUBMIT);
		return service.submit(clientUuid, null, "prov-12", basket(1), "please review", null);
	}

	private void as(User u, Set<String> privs) {
		current = u;
		privileges = new HashSet<String>(privs);
	}

	/**
	 * Leaves the encounter in the state the REST conversion leaves it (webservices.rest 3.6.0, bytecode checked):
	 * {@code EncounterResource1_8.newDelegate} = new Encounter + empty order set; {@code EncounterResource1_9
	 * .setEncounterProviders} adds each converted EncounterProvider to the set WITHOUT a back-link (encounter null;
	 * only {@code EncounterResource1_9.save} links them); orders go through {@code Encounter.addOrder}. Orderer /
	 * patient taken from the payload.
	 */
	private final EncounterBuilder builder = new EncounterBuilder() {

		@Override
		@SuppressWarnings("unchecked")
		public Encounter build(Map<String, Object> payload) {
			lastPayload = payload;
			Encounter e = new Encounter();
			e.setOrders(new LinkedHashSet<Order>());
			e.setPatient((Patient) registry.get(payload.get("patient")));
			for (Object row : (List<Object>) payload.get("encounterProviders")) {
				Map<String, Object> m = (Map<String, Object>) row;
				EncounterProvider ep = new EncounterProvider();
				ep.setProvider((Provider) registry.get(m.get("provider")));
				ep.setEncounterRole(encounterRole((String) m.get("encounterRole")));
				e.getEncounterProviders().add(ep); // as the REST setter does: no ep.setEncounter(e)
			}
			for (Object row : (List<Object>) payload.get("orders")) {
				Map<String, Object> o = (Map<String, Object>) row;
				Order ord = "drugorder".equals(o.get("type")) ? new DrugOrder() : new TestOrder();
				ord.setOrderer((Provider) registry.get(o.get("orderer")));
				ord.setPatient((Patient) registry.get(o.get("patient")));
				e.addOrder(ord);
			}
			return e;
		}
	};

	private EncounterRole encounterRole(String uuid) {
		Object r = registry.get(uuid);
		if (r instanceof EncounterRole) {
			return (EncounterRole) r;
		}
		EncounterRole role = new EncounterRole();
		role.setUuid(uuid);
		registry.put(uuid, role);
		return role;
	}

	/** What the DB refuses on flush: encounter_provider / orders rows without encounter_id, provider or role. */
	static void assertSavable(Encounter e) {
		for (EncounterProvider ep : e.getEncounterProviders()) {
			if (ep.getEncounter() != e) {
				throw new IllegalStateException("encounter_provider: Column 'encounter_id' cannot be null");
			}
			if (ep.getProvider() == null || ep.getEncounterRole() == null) {
				throw new IllegalStateException("encounter_provider: provider / encounter role missing");
			}
		}
		for (Order o : e.getOrders()) {
			if (o.getEncounter() != e) {
				throw new IllegalStateException("orders: Column 'encounter_id' cannot be null");
			}
		}
	}

	private static void expect400(Runnable r) {
		try {
			r.run();
			fail("expected 400 (ValidationException)");
		}
		catch (ValidationException expected) {
			// 400
		}
	}

	private static String expect403(Runnable r) {
		try {
			r.run();
			fail("expected 403 (APIAuthenticationException)");
			return null;
		}
		catch (APIAuthenticationException expected) {
			return expected.getMessage();
		}
	}

	// ── submit ─────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void submit_storesPendingRow_eventAndLastCosigner() {
		PendingOrder p = submitAsNurse("client-pending-1");
		assertEquals(1, rows.size());
		assertEquals("client-pending-1", p.getUuid());
		assertEquals(PendingOrder.PENDING, p.getStatus());
		assertSame(patient, p.getPatient());
		assertSame(visit, p.getVisit());
		assertSame(nurse, p.getSubmittedBy());
		assertSame(nurseP, p.getSubmitterProvider());
		assertSame(doctorP, p.getCosigner());
		assertEquals("please review", p.getNote());
		assertEquals(now, p.getDateSubmitted());
		Map<String, Object> stored = BasketJson.parse(p.getBasketJson());
		assertEquals(2, ((List<?>) stored.get("orders")).size());
		assertEquals(1, events.size());
		assertEquals(PendingOrderEvent.SUBMITTED, events.get(0).getAction());
		assertSame(nurse, events.get(0).getUser());
		assertEquals("prov-12", userProps.get("1:" + PendingOrderService.LAST_COSIGNER_PROPERTY));
		assertEquals(0, encounterSaves); // nothing is an order yet
	}

	@Test
	public void submit_rePostWithSameClientUuid_returnsSameRow_nothingWritten() {
		PendingOrder first = submitAsNurse("client-pending-1");
		PendingOrder again = submitAsNurse("client-pending-1");
		assertSame(first, again);
		assertEquals(1, rows.size());
		assertEquals(1, events.size());
		// the same uuid from another user is refused
		as(clerk, SUBMIT);
		expect400(() -> service.submit("client-pending-1", null, "prov-12", basket(1), null, null));
	}

	@Test
	public void submit_ineligibleCosigner_is400() {
		as(nurse, SUBMIT);
		try {
			service.submit(null, null, "prov-14", basket(1), null, null); // clerk: no Cosign Orders / Add Orders
			fail("expected 400");
		}
		catch (ValidationException e) {
			assertTrue(e.getMessage().contains("cannot cosign"));
		}
		expect400(() -> service.submit(null, null, "prov-11", basket(1), null, null)); // self
		expect400(() -> service.submit(null, null, "no-such-provider", basket(1), null, null));
		doctorP.setRetired(true);
		expect400(() -> service.submit(null, null, "prov-12", basket(1), null, null));
		assertTrue(rows.isEmpty());
	}

	@Test
	public void submit_withoutPrivilege_is403() {
		as(nurse, Collections.singleton(PendingOrderService.PRIV_GET_ORDERS));
		String msg = expect403(() -> service.submit(null, null, "prov-12", basket(1), null, null));
		assertEquals("Privilege required: " + PendingOrderService.PRIV_SUBMIT, msg);
		assertTrue(rows.isEmpty());
	}

	@Test
	@SuppressWarnings("unchecked")
	public void submit_refusesBasketsThatAreNotPlainNewOrders() {
		as(nurse, SUBMIT);
		Map<String, Object> stop = basket(1);
		((Map<String, Object>) ((List<?>) stop.get("orders")).get(0)).put("action", "DISCONTINUE");
		expect400(() -> service.submit(null, null, "prov-12", stop, null, null));
		Map<String, Object> other = basket(1);
		other.put("patient", "other-pat");
		expect400(() -> service.submit(null, "pat-uuid", "prov-12", other, null, null));
		Map<String, Object> withObs = basket(1);
		withObs.put("obs", Arrays.asList(Collections.singletonMap("concept", "x")));
		expect400(() -> service.submit(null, null, "prov-12", withObs, null, null));
		Map<String, Object> extra = basket(1);
		extra.put("diagnoses", new ArrayList<Object>());
		expect400(() -> service.submit(null, null, "prov-12", extra, null, null));
		Map<String, Object> empty = basket(1);
		empty.put("orders", new ArrayList<Object>());
		expect400(() -> service.submit(null, null, "prov-12", empty, null, null));
		assertTrue(rows.isEmpty());
	}

	// ── cosign ─────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	@SuppressWarnings("unchecked")
	public void cosign_createsOrders_withCosignerAsOrderer_andSubmitterRecorded() {
		PendingOrder p = submitAsNurse("client-pending-1");
		as(doctor, COSIGN);
		CosignResult r = service.cosign(p, null, builder);
		assertFalse(r.isAlreadyCosigned());
		assertEquals(1, encounterSaves);
		assertEquals(2, r.getOrders().size());
		for (Order o : r.getOrders()) {
			assertSame(doctorP, o.getOrderer());
			assertSame(patient, o.getPatient());
		}
		// the payload given to the REST converter
		List<Map<String, Object>> eps = (List<Map<String, Object>>) lastPayload.get("encounterProviders");
		assertEquals("prov-12", eps.get(0).get("provider"));
		assertEquals("clinician-role", eps.get(0).get("encounterRole"));
		assertEquals("prov-11", eps.get(1).get("provider"));
		assertEquals(EncounterRole.UNKNOWN_ENCOUNTER_ROLE_UUID, eps.get(1).get("encounterRole"));
		assertFalse(lastPayload.containsKey("uuid"));
		for (Object row : (List<Object>) lastPayload.get("orders")) {
			assertEquals("prov-12", ((Map<String, Object>) row).get("orderer"));
			assertFalse(((Map<String, Object>) row).containsKey("uuid"));
		}
		assertEquals("visit-uuid", lastPayload.get("visit"));
		assertEquals(PendingOrder.COSIGNED, p.getStatus());
		assertSame(doctor, p.getDecidedBy());
		assertSame(doctorP, p.getDecidedProvider());
		assertSame(r.getEncounter(), p.getCosignedEncounter());
		assertEquals(2, BasketJson.parseList(p.getCreatedOrders()).size());
		assertNull(p.getChangesJson());
		assertNull(p.getCosignedBasketJson());
		assertEquals(Arrays.asList(PendingOrderEvent.SUBMITTED, PendingOrderEvent.COSIGNED), actions());
	}

	/** TASK-0070 defect 2: the live 500 "Column 'encounter_id' cannot be null" on every cosign. */
	@Test
	public void cosign_linksEveryEncounterProviderAndOrderToTheEncounter_likeRestSave() {
		PendingOrder p = submitAsNurse(null);
		as(doctor, COSIGN);
		CosignResult r = service.cosign(p, null, builder);
		Encounter enc = r.getEncounter();
		assertEquals(2, enc.getEncounterProviders().size());
		Map<Provider, EncounterProvider> byProvider = new HashMap<Provider, EncounterProvider>();
		for (EncounterProvider ep : enc.getEncounterProviders()) {
			assertSame(enc, ep.getEncounter());
			assertFalse(ep.getVoided());
			byProvider.put(ep.getProvider(), ep);
		}
		assertEquals("clinician-role", byProvider.get(doctorP).getEncounterRole().getUuid());
		assertEquals(EncounterRole.UNKNOWN_ENCOUNTER_ROLE_UUID, byProvider.get(nurseP).getEncounterRole().getUuid());
		assertEquals(2, enc.getOrders().size());
		for (Order o : enc.getOrders()) {
			assertSame(enc, o.getEncounter());
			assertSame(doctorP, o.getOrderer());
		}
		assertEquals(1, encounterSaves);
	}

	@Test
	public void linkToEncounter_setsBackLinks_keepsExistingOnes() {
		Encounter e = new Encounter();
		e.setOrders(new LinkedHashSet<Order>());
		EncounterProvider ep = new EncounterProvider();
		ep.setProvider(doctorP);
		ep.setEncounterRole(encounterRole("r"));
		e.getEncounterProviders().add(ep);
		Order unlinked = new TestOrder();
		e.getOrders().add(unlinked); // a builder that bypassed addOrder
		Obs obs = new Obs();
		Set<Obs> obsSet = new LinkedHashSet<Obs>();
		obsSet.add(obs);
		e.setObs(obsSet);
		try {
			assertSavable(e);
			fail("the REST-shaped encounter must not be savable before the link step");
		}
		catch (IllegalStateException expected) {
			assertTrue(expected.getMessage().contains("encounter_id"));
		}
		PendingOrderServiceImpl.linkToEncounter(e);
		assertSame(e, ep.getEncounter());
		assertSame(e, unlinked.getEncounter());
		assertSame(e, obs.getEncounter());
		assertSavable(e);
	}

	@Test
	@SuppressWarnings("unchecked")
	public void cosign_submitterRoleFromGlobalProperty_whenItExists() {
		EncounterRole role = new EncounterRole(3);
		role.setUuid("submitter-role");
		registry.put("submitter-role", role);
		submitterRoleGp = "submitter-role";
		PendingOrder p = submitAsNurse(null);
		as(doctor, COSIGN);
		service.cosign(p, null, builder);
		List<Map<String, Object>> eps = (List<Map<String, Object>>) lastPayload.get("encounterProviders");
		assertEquals("submitter-role", eps.get(1).get("encounterRole"));
	}

	@Test
	public void cosign_twice_isIdempotent_noSecondEncounter() {
		PendingOrder p = submitAsNurse(null);
		as(doctor, COSIGN);
		CosignResult first = service.cosign(p, null, builder);
		CosignResult second = service.cosign(p, null, builder);
		assertTrue(second.isAlreadyCosigned());
		assertSame(first.getEncounter(), second.getEncounter());
		assertEquals(1, encounterSaves);
		assertEquals(2, events.size());
	}

	@Test
	@SuppressWarnings("unchecked")
	public void editAndCosign_storesTheDiff_andTheBasketOrdered() {
		PendingOrder p = submitAsNurse(null);
		as(doctor, COSIGN);
		Map<String, Object> edited = basket(2.0); // dose 1 -> 2
		CosignResult r = service.cosign(p, edited, builder);
		assertEquals(2, r.getOrders().size());
		Map<String, Object> changes = BasketJson.parse(p.getChangesJson());
		List<Map<String, Object>> changed = (List<Map<String, Object>>) changes.get("changed");
		assertEquals(1, changed.size());
		assertEquals(0, changed.get(0).get("order"));
		assertEquals("dose", changed.get(0).get("field"));
		assertEquals(1, ((Number) changed.get(0).get("from")).intValue());
		assertEquals(2, ((Number) changed.get(0).get("to")).intValue());
		assertNotNull(p.getCosignedBasketJson());
		assertEquals(Arrays.asList(PendingOrderEvent.SUBMITTED, PendingOrderEvent.EDITED, PendingOrderEvent.COSIGNED),
		    actions());
		assertEquals(p.getChangesJson(), events.get(1).getDetail());
		// the edited basket is what was converted
		Map<String, Object> drug = (Map<String, Object>) ((List<Object>) lastPayload.get("orders")).get(0);
		assertEquals(2.0, ((Number) drug.get("dose")).doubleValue(), 0.0);
	}

	@Test
	public void editAndCosign_withNoClinicalChange_isAPlainCosign() {
		PendingOrder p = submitAsNurse(null);
		as(doctor, COSIGN);
		service.cosign(p, basket(1.0), builder); // 1 == 1.0, client uuids / orderer ignored
		assertNull(p.getChangesJson());
		assertEquals(Arrays.asList(PendingOrderEvent.SUBMITTED, PendingOrderEvent.COSIGNED), actions());
	}

	@Test
	public void editAndCosign_cannotSwitchPatient() {
		PendingOrder p = submitAsNurse(null);
		as(doctor, COSIGN);
		Map<String, Object> edited = basket(1);
		edited.put("patient", "other-pat");
		expect400(() -> service.cosign(p, edited, builder));
		assertEquals(PendingOrder.PENDING, p.getStatus());
		assertEquals(0, encounterSaves);
	}

	/** TASK-0071: a mid-level cosigner signs under their supervising doctor, recorded as a third encounter provider. */
	@Test
	@SuppressWarnings("unchecked")
	public void cosign_byMidlevel_needsASupervisor_thenRecordsIt() {
		User mid = user(6, "Mia", "Okoro", COSIGN);
		mid.setRoles(new HashSet<Role>(Collections.singleton(new Role(SupervisorService.ROLE_MIDLEVEL))));
		provider(16, mid);
		current = nurse;
		privileges = new HashSet<String>(SUBMIT);
		PendingOrder p = service.submit(null, null, "prov-16", basket(1), null, null); // a mid-level is a valid cosigner
		as(mid, COSIGN);
		try {
			service.cosign(p, null, builder);
			fail("expected 400");
		}
		catch (ValidationException expected) {
			assertTrue(expected.getMessage(), expected.getMessage().startsWith("Choose your supervising doctor first."));
		}
		assertEquals(0, encounterSaves);
		assertNull(lastPayload); // refused before anything was built
		assertEquals(PendingOrder.PENDING, p.getStatus());
		// a supervisor who is not eligible (the nurse) is refused too
		userProps.put("6:" + SupervisorService.USER_PROPERTY, "prov-11");
		expect400(() -> service.cosign(p, null, builder));
		assertEquals(0, encounterSaves);

		userProps.put("6:" + SupervisorService.USER_PROPERTY, "prov-12");
		CosignResult r = service.cosign(p, null, builder);
		assertEquals(1, encounterSaves);
		List<Map<String, Object>> eps = (List<Map<String, Object>>) lastPayload.get("encounterProviders");
		assertEquals(3, eps.size());
		assertEquals("prov-16", eps.get(0).get("provider")); // the mid-level cosigner = orderer
		assertEquals("prov-11", eps.get(1).get("provider")); // the nurse who submitted
		assertEquals("prov-12", eps.get(2).get("provider")); // the supervising doctor
		assertEquals(SupervisorService.DEFAULT_ENCOUNTER_ROLE_UUID, eps.get(2).get("encounterRole"));
		boolean supervisorOnEncounter = false;
		for (EncounterProvider ep : r.getEncounter().getEncounterProviders()) {
			assertSame(r.getEncounter(), ep.getEncounter());
			if (ep.getProvider() == doctorP) {
				supervisorOnEncounter = ep.getEncounterRole() == supervisorRole;
			}
		}
		assertTrue(supervisorOnEncounter);
		for (Order o : r.getOrders()) {
			assertEquals("prov-16", o.getOrderer().getUuid());
		}
		assertEquals(PendingOrder.COSIGNED, p.getStatus());
	}

	/** TASK-0071: a doctor's cosign is unchanged (two encounter providers, no supervisor needed). */
	@Test
	@SuppressWarnings("unchecked")
	public void cosign_byDoctor_needsNoSupervisor() {
		PendingOrder p = submitAsNurse(null);
		as(doctor, COSIGN);
		service.cosign(p, null, builder);
		assertEquals(2, ((List<Object>) lastPayload.get("encounterProviders")).size());
	}

	/**
	 * BUG-0311 (VERIFY30 part F): session A's copy of the mid-level still holds the doctor, session B cleared it (no
	 * user_property row). The cosign reads the database: 400 "Choose your supervising doctor first", nothing built.
	 * Then B sets doctor 2 while A's copy keeps the first doctor: the cosign records doctor 2.
	 */
	@Test
	@SuppressWarnings("unchecked")
	public void bug0311_cosign_byMidlevel_usesTheSupervisorInTheDatabase_notTheSessionCopy() {
		User mid = user(6, "Mia", "Okoro", COSIGN);
		mid.setRoles(new HashSet<Role>(Collections.singleton(new Role(SupervisorService.ROLE_MIDLEVEL))));
		provider(16, mid);
		current = nurse;
		privileges = new HashSet<String>(SUBMIT);
		PendingOrder p = service.submit(null, null, "prov-16", basket(1), null, null);
		as(mid, COSIGN);
		mid.setUserProperty(SupervisorService.USER_PROPERTY, "prov-12"); // stale: cleared in another session
		try {
			service.cosign(p, null, builder);
			fail("expected 400");
		}
		catch (ValidationException expected) {
			assertTrue(expected.getMessage(), expected.getMessage().startsWith("Choose your supervising doctor first."));
		}
		assertEquals(0, encounterSaves);
		assertNull(lastPayload);
		assertEquals(PendingOrder.PENDING, p.getStatus());

		Provider doctor3P = provider(17, user(7, "Ola", "Okafor", COSIGN));
		userProps.put("6:" + SupervisorService.USER_PROPERTY, doctor3P.getUuid()); // set in another session
		service.cosign(p, null, builder);
		List<Map<String, Object>> eps = (List<Map<String, Object>>) lastPayload.get("encounterProviders");
		assertEquals(3, eps.size());
		assertEquals(doctor3P.getUuid(), eps.get(2).get("provider")); // the database's, not prov-12
		assertEquals(PendingOrder.COSIGNED, p.getStatus());
	}

	/** BUG-0311: the last-used cosigner is read from the database and written on a freshly loaded user. */
	@Test
	public void bug0311_lastCosigner_readFresh_andWrittenOnAFreshUser() {
		as(nurse, SUBMIT);
		nurse.setUserProperty(PendingOrderService.LAST_COSIGNER_PROPERTY, "prov-12"); // stale session copy
		assertNull(service.getDefaultCosigner(null)); // another session's write removed it from the database
		userProps.put("1:" + PendingOrderService.LAST_COSIGNER_PROPERTY, "prov-13"); // another session chose doctor 2
		assertSame(doctor2P, service.getDefaultCosigner(null).getProvider());

		nurse.setUserProperty("defaultLocation", "loc-old");
		submitAsNurse(null); // cosigner prov-12
		assertEquals(1, writtenOn.size());
		assertSame(freshUsers.get(freshUsers.size() - 1), writtenOn.get(0));
		assertFalse(writtenOn.get(0) == nurse); // the session copy is never saved
		assertEquals("prov-12", userProps.get("1:" + PendingOrderService.LAST_COSIGNER_PROPERTY));
		assertEquals("loc-old", nurse.getUserProperty("defaultLocation"));
	}

	@Test
	public void cosign_wrongUser_is403_adminOverrideActsAsOwnProvider() {
		PendingOrder p = submitAsNurse(null);
		as(doctor2, COSIGN); // eligible, but not the named cosigner
		String msg = expect403(() -> service.cosign(p, null, builder));
		assertTrue(msg.contains("named cosigner"));
		expect403(() -> service.returnToSubmitter(p, "no"));
		assertEquals(PendingOrder.PENDING, p.getStatus());

		Set<String> adminPrivs = new HashSet<String>(COSIGN);
		adminPrivs.add(PendingOrderService.PRIV_COSIGN_ANY);
		as(admin, adminPrivs);
		CosignResult r = service.cosign(p, null, builder);
		for (Order o : r.getOrders()) {
			assertSame(adminP, o.getOrderer());
		}
		assertSame(adminP, p.getDecidedProvider());
		assertSame(doctorP, p.getCosigner()); // the named cosigner stays on the row
	}

	@Test
	public void cosign_ownSubmission_is403_evenWithCosignPrivileges() {
		Set<String> both = new HashSet<String>(COSIGN);
		both.add(PendingOrderService.PRIV_SUBMIT);
		both.add(PendingOrderService.PRIV_COSIGN_ANY);
		userPrivileges.put(nurse.getUserId(), both);
		PendingOrder p = submitAsNurse(null);
		as(nurse, both);
		String msg = expect403(() -> service.cosign(p, null, builder));
		assertTrue(msg.contains("your own order"));
	}

	@Test
	public void cosign_withoutCosignOrAddOrders_is403() {
		PendingOrder p = submitAsNurse(null);
		as(doctor, new HashSet<String>(Arrays.asList(PendingOrderService.PRIV_COSIGN, PendingOrderService.PRIV_GET_ORDERS)));
		assertEquals("Privilege required: Add Orders", expect403(() -> service.cosign(p, null, builder)));
		as(doctor, SUBMIT);
		expect403(() -> service.cosign(p, null, builder));
		as(doctor, COSIGN);
		doctorP.setRetired(true); // no provider record left
		expect403(() -> service.cosign(p, null, builder));
		assertEquals(0, encounterSaves);
	}

	@Test
	public void builderMustKeepOrdererAndPatient() {
		PendingOrder p = submitAsNurse(null);
		as(doctor, COSIGN);
		EncounterBuilder sloppy = payload -> {
			Encounter e = builder.build(payload);
			e.getOrders().iterator().next().setOrderer(nurseP);
			return e;
		};
		expect400(() -> service.cosign(p, null, sloppy));
		assertEquals(PendingOrder.PENDING, p.getStatus());
		assertEquals(0, encounterSaves);
	}

	// ── return / withdraw ──────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void return_needsAReason_thenBlocksCosign() {
		PendingOrder p = submitAsNurse(null);
		as(doctor, COSIGN);
		expect400(() -> service.returnToSubmitter(p, "  "));
		expect400(() -> service.returnToSubmitter(p, null));
		assertEquals(PendingOrder.PENDING, p.getStatus());
		service.returnToSubmitter(p, "Dose too high for weight");
		assertEquals(PendingOrder.RETURNED, p.getStatus());
		assertEquals("Dose too high for weight", p.getReturnReason());
		assertSame(doctor, p.getDecidedBy());
		assertEquals(Arrays.asList(PendingOrderEvent.SUBMITTED, PendingOrderEvent.RETURNED), actions());
		assertSame(p, service.returnToSubmitter(p, "again")); // idempotent
		assertEquals(2, events.size());
		expect400(() -> service.cosign(p, null, builder));
		assertEquals(0, encounterSaves);

		// the submitter sees it in their list and resends it as a new pending order
		as(nurse, SUBMIT);
		assertEquals(1, service.getForMeAsSubmitter(Arrays.asList("returned"), 0, 0).size());
		PendingOrder again = service.submit(null, null, "prov-12", basket(1), null, p.getUuid());
		assertSame(p, again.getPreviousPendingOrder());
		as(clerk, SUBMIT);
		expect403(() -> service.submit(null, null, "prov-12", basket(1), null, p.getUuid()));
	}

	@Test
	public void withdraw_bySubmitterOnlyWhilePending() {
		PendingOrder p = submitAsNurse(null);
		as(doctor, new HashSet<String>(Arrays.asList(PendingOrderService.PRIV_SUBMIT)));
		expect403(() -> service.withdraw(p, null));
		as(nurse, SUBMIT);
		service.withdraw(p, "wrong patient");
		assertEquals(PendingOrder.WITHDRAWN, p.getStatus());
		assertEquals("wrong patient", events.get(1).getDetail());
		assertSame(p, service.withdraw(p, null));
		as(doctor, COSIGN);
		expect400(() -> service.cosign(p, null, builder));

		PendingOrder q = submitAsNurse(null);
		as(doctor, COSIGN);
		service.cosign(q, null, builder);
		as(nurse, SUBMIT);
		expect400(() -> service.withdraw(q, null));
	}

	// ── lists ──────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void inboxLists_byCosignerSubmitterPatient() {
		submitAsNurse(null);
		submitAsNurse(null);
		as(doctor, COSIGN);
		assertEquals(2, service.getForMeAsCosigner(Arrays.asList("PENDING"), 0, 0).size());
		assertEquals(2L, service.countForMeAsCosigner(null));
		as(doctor2, COSIGN);
		assertTrue(service.getForMeAsCosigner(null, 0, 0).isEmpty());
		assertEquals(2, service.getForPatient(patient, null, 0, 0).size());
		expect400(() -> service.getForPatient(patient, Arrays.asList("DONE"), 0, 0));
		as(doctor, Collections.singleton(PendingOrderService.PRIV_GET_ORDERS));
		expect403(() -> service.getForMeAsCosigner(null, 0, 0));
		as(doctor, new HashSet<String>(Arrays.asList(PendingOrderService.PRIV_COSIGN)));
		assertEquals("Privilege required: Get Orders", expect403(() -> service.getByUuid("x")));
	}

	// ── cosigner picker ────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void searchCosigners_byLastNamePrefix_eligibleOnly() {
		Role doctorRole = new Role("Organizational: Doctor");
		doctorRole.addPrivilege(new Privilege(PendingOrderService.PRIV_COSIGN));
		doctorRole.addPrivilege(new Privilege(PendingOrderService.PRIV_ADD_ORDERS));
		roles.add(doctorRole);
		as(nurse, SUBMIT);
		List<Provider> oka = service.searchCosigners("OKA", 0);
		assertEquals(Arrays.asList(doctorP), oka);
		// family prefix "ok": Okafor, Okonkwo; then given-name "Okon" Clerk is not eligible, so not listed
		assertEquals(Arrays.asList(doctorP, doctor2P), service.searchCosigners("ok", 0));
		// given name only when the family name does not match
		assertEquals(Arrays.asList(doctorP), service.searchCosigners("ad", 0));
		assertEquals(Arrays.asList(doctorP), service.searchCosigners("ok", 1));
		expect400(() -> service.searchCosigners("o", 0));
		expect400(() -> service.searchCosigners("%_", 0));
		// the caller never sees themself
		as(doctor, COSIGN);
		assertEquals(Arrays.asList(doctor2P), service.searchCosigners("ok", 0));
		as(doctor, Collections.singleton(PendingOrderService.PRIV_GET_ORDERS));
		expect403(() -> service.searchCosigners("ok", 0));
		// no role grants Cosign Orders: nobody is listed
		roles.clear();
		as(nurse, SUBMIT);
		assertTrue(service.searchCosigners("ok", 0).isEmpty());
	}

	@Test
	public void rolesGranting_followsInheritedRoles_authenticatedMeansEveryone() {
		Role orders = new Role("Application: Orders");
		orders.addPrivilege(new Privilege(PendingOrderService.PRIV_ADD_ORDERS));
		Role doctorRole = new Role("Organizational: Doctor");
		doctorRole.setInheritedRoles(new HashSet<Role>(Collections.singleton(orders)));
		doctorRole.addPrivilege(new Privilege(PendingOrderService.PRIV_COSIGN));
		Role nurseRole = new Role("Organizational: Nurse");
		roles.addAll(Arrays.asList(orders, doctorRole, nurseRole));
		assertEquals(new HashSet<String>(Arrays.asList("Application: Orders", "Organizational: Doctor")),
		    new HashSet<String>(service.rolesGranting(PendingOrderService.PRIV_ADD_ORDERS)));
		assertEquals(Collections.singleton("Organizational: Doctor"),
		    new HashSet<String>(service.rolesGranting(PendingOrderService.PRIV_COSIGN)));
		Role authenticated = new Role(RoleConstants.AUTHENTICATED);
		authenticated.addPrivilege(new Privilege(PendingOrderService.PRIV_ADD_ORDERS));
		roles.add(authenticated);
		assertNull(service.rolesGranting(PendingOrderService.PRIV_ADD_ORDERS));
	}

	@Test
	public void roleLabel_prefersDoctor() {
		Role d = new Role("Organizational: Doctor");
		Role m = new Role("Organizational: Mid-level Provider");
		Role app = new Role("Application: Orders");
		doctor.setRoles(new HashSet<Role>(Arrays.asList(app, m, d)));
		doctor2.setRoles(new HashSet<Role>(Arrays.asList(app, m)));
		as(nurse, SUBMIT);
		assertEquals("Doctor", service.roleLabel(doctorP));
		assertEquals("Mid-level Provider", service.roleLabel(doctor2P));
	}

	@Test
	public void defaultCosigner_visitDoctor_elseLastUsed_elseNone() {
		as(nurse, SUBMIT);
		assertNull(service.getDefaultCosigner("visit-uuid"));
		userProps.put("1:" + PendingOrderService.LAST_COSIGNER_PROPERTY, "prov-13");
		DefaultCosigner d = service.getDefaultCosigner(null);
		assertSame(doctor2P, d.getProvider());
		assertEquals("lastUsed", d.getSource());
		visitProviders.addAll(Arrays.asList(nurseP, clerkP, doctorP)); // self and ineligible skipped
		d = service.getDefaultCosigner("visit-uuid");
		assertSame(doctorP, d.getProvider());
		assertEquals("visit", d.getSource());
	}

	@Test
	public void describeBasket_namesFromTheServer() {
		org.openmrs.Drug drug = new org.openmrs.Drug(1);
		drug.setName("Paracetamol 500 mg tablet");
		registry.put(DRUG_UUID, drug);
		as(nurse, SUBMIT);
		List<Map<String, Object>> lines = service.describeBasket(basket(1.0));
		assertEquals("Paracetamol 500 mg tablet", lines.get(0).get("name"));
		assertEquals("1 · 5 · Qty 10", lines.get(0).get("detail")); // unknown unit / route concepts are left out
		assertEquals("testorder", lines.get(1).get("type"));
		assertEquals("Routine", lines.get(1).get("detail"));
	}

	// ── SEC-1473: order fields allow-list + every clinical field in the lines ───────────────────────────────────

	@Test
	@SuppressWarnings("unchecked")
	public void sec1473_smuggledOrderFields_are400_atSubmit_andAtEditAndCosign() {
		as(nurse, SUBMIT);
		for (String[] kv : new String[][] { { "fulfillerStatus", "COMPLETED" }, { "accessionNumber", "A1" },
		        { "scheduledDate", "2026-12-20" }, { "dosingInstructions", "take 10" }, { "orderReason", "x" },
		        { "dateActivated", "2026-01-01" }, { "encounter", "e" }, { "brandName", "b" } }) {
			Map<String, Object> b = basket(1);
			((Map<String, Object>) ((List<?>) b.get("orders")).get(0)).put(kv[0], kv[1]);
			try {
				service.submit(null, null, "prov-12", b, null, null);
				fail("expected 400 for " + kv[0]);
			}
			catch (ValidationException expected) {
				assertTrue(expected.getMessage(), expected.getMessage().contains(kv[0]));
			}
		}
		Map<String, Object> lab = basket(1);
		((Map<String, Object>) ((List<?>) lab.get("orders")).get(1)).put("fulfillerStatus", "COMPLETED");
		expect400(() -> service.submit(null, null, "prov-12", lab, null, null));
		Map<String, Object> labDrugKey = basket(1);
		((Map<String, Object>) ((List<?>) labDrugKey.get("orders")).get(1)).put("dose", 2); // a drug key on a test
		expect400(() -> service.submit(null, null, "prov-12", labDrugKey, null, null));
		Map<String, Object> freeText = basket(1);
		((Map<String, Object>) ((List<?>) freeText.get("orders")).get(0)).put("dosingType",
		    "org.openmrs.FreeTextDosingInstructions");
		expect400(() -> service.submit(null, null, "prov-12", freeText, null, null));
		Map<String, Object> scheduled = basket(1);
		((Map<String, Object>) ((List<?>) scheduled.get("orders")).get(1)).put("urgency", "ON_SCHEDULED_DATE");
		expect400(() -> service.submit(null, null, "prov-12", scheduled, null, null));
		Map<String, Object> wrongType = basket(1);
		((Map<String, Object>) ((List<?>) wrongType.get("orders")).get(1)).put("orderType", "drug-order-type");
		expect400(() -> service.submit(null, null, "prov-12", wrongType, null, null));
		assertTrue(rows.isEmpty());

		// edit and cosign is held to the same list
		PendingOrder p = submitAsNurse(null);
		as(doctor, COSIGN);
		Map<String, Object> edited = basket(2);
		((Map<String, Object>) ((List<?>) edited.get("orders")).get(1)).put("fulfillerStatus", "COMPLETED");
		expect400(() -> service.cosign(p, edited, builder));
		assertEquals(0, encounterSaves);
		// a row stored before 1.5.0 with a smuggled field is refused at plain cosign too (the cosigner can Return it)
		Map<String, Object> legacy = BasketJson.parse(p.getBasketJson());
		((Map<String, Object>) ((List<?>) legacy.get("orders")).get(1)).put("fulfillerStatus", "COMPLETED");
		p.setBasketJson(BasketJson.toJson(legacy));
		expect400(() -> service.cosign(p, null, builder));
		assertEquals(0, encounterSaves);
		assertEquals(PendingOrder.PENDING, p.getStatus());
	}

	@Test
	@SuppressWarnings("unchecked")
	public void sec1473_phoneShapes_areAccepted_otherTestOrderType_andAllergyOverride() {
		org.openmrs.OrderType otherType = new org.openmrs.OrderType();
		otherType.setUuid("other-order-type");
		otherType.setName("Radiology order");
		otherType.setJavaClassName("org.openmrs.TestOrder");
		otherType.setRetired(false);
		registry.put(otherType.getUuid(), otherType);
		as(nurse, SUBMIT);
		Map<String, Object> b = basket(1);
		Map<String, Object> drug = (Map<String, Object>) ((List<?>) b.get("orders")).get(0);
		drug.put("asNeeded", true);
		drug.put("asNeededCondition", "pain");
		drug.put("instructions", "after food");
		drug.put("commentToFulfiller", "Rash only, not anaphylaxis");
		drug.put("numRefills", 1);
		drug.put("urgency", "STAT");
		Map<String, Object> other = (Map<String, Object>) ((List<?>) b.get("orders")).get(1);
		other.put("orderType", "other-order-type");
		other.put("urgency", "STAT");
		other.put("instructions", "Chest X-ray, PA view");
		PendingOrder p = service.submit(null, null, "prov-12", b, null, null);
		org.openmrs.Drug d = new org.openmrs.Drug(1);
		d.setName("Paracetamol 500 mg tablet");
		registry.put(DRUG_UUID, d);
		List<Map<String, Object>> lines = service.describeBasket(BasketJson.parse(p.getBasketJson()));
		assertEquals("1 · 5 · as needed for pain · Qty 10 · 1 refill · STAT · after food · Allergy override: Rash only, "
		        + "not anaphylaxis", lines.get(0).get("detail"));
		// SEC-1485: the "Other" order shows its order type (the fulfiller's queue), named from the db
		assertEquals("Order type: Radiology order · STAT · Chest X-ray, PA view", lines.get(1).get("detail"));
		assertEquals("Radiology order", lines.get(1).get("orderType"));
	}

	// ── SEC-1483: every basket reference is a plain uuid string (an object would be applied by the REST convert) ──

	@Test
	@SuppressWarnings("unchecked")
	public void sec1483_nestedDrugObject_is400_atSubmit_nothingStored() {
		as(nurse, SUBMIT);
		Map<String, Object> b = basket(1);
		Map<String, Object> drug = new LinkedHashMap<String, Object>();
		drug.put("uuid", DRUG_UUID);
		drug.put("name", "renamed by the submitter");
		((Map<String, Object>) ((List<?>) b.get("orders")).get(0)).put("drug", drug);
		try {
			service.submit(null, null, "prov-12", b, null, null);
			fail("expected 400");
		}
		catch (ValidationException expected) {
			assertEquals("orders[0].drug must be a uuid string", expected.getMessage());
		}
		assertTrue(rows.isEmpty());
		assertTrue(events.isEmpty());
		assertEquals(0, encounterSaves);
	}

	@Test
	@SuppressWarnings("unchecked")
	public void sec1483_nestedPreviousOrderObject_is400_atSubmit_andTheOrderIsUntouched() {
		DrugOrder mine = activeDrugOrder("a-order", patient, DRUG_UUID);
		as(nurse, SUBMIT);
		Map<String, Object> b = revise("a-order");
		Map<String, Object> prev = new LinkedHashMap<String, Object>();
		prev.put("uuid", "a-order");
		prev.put("fulfillerStatus", "COMPLETED");
		((Map<String, Object>) ((List<?>) b.get("orders")).get(0)).put("previousOrder", prev);
		try {
			service.submit(null, null, "prov-12", b, null, null);
			fail("expected 400");
		}
		catch (ValidationException expected) {
			assertEquals("orders[0].previousOrder must be a uuid string", expected.getMessage());
		}
		assertTrue(rows.isEmpty());
		assertEquals(null, mine.getFulfillerStatus());
		assertEquals(0, encounterSaves);
	}

	@Test
	@SuppressWarnings("unchecked")
	public void sec1483_everyReferenceKey_objectListNumberOrBlank_is400() {
		as(nurse, SUBMIT);
		Map<String, Object> ref = new LinkedHashMap<String, Object>();
		ref.put("uuid", "x");
		Object[] bad = { ref, Arrays.asList("x"), 7, true, " " };
		for (String k : new String[] { "careSetting", "orderer", "drug", "concept", "doseUnits", "route", "frequency",
		        "durationUnits", "quantityUnits", "previousOrder", "patient", "uuid" }) {
			for (Object v : bad) {
				Map<String, Object> b = basket(1);
				((Map<String, Object>) ((List<?>) b.get("orders")).get(0)).put(k, v);
				expect400(() -> service.submit(null, null, "prov-12", b, null, null));
			}
		}
		for (String k : new String[] { "concept", "orderType" }) {
			Map<String, Object> b = basket(1);
			((Map<String, Object>) ((List<?>) b.get("orders")).get(1)).put(k, ref);
			expect400(() -> service.submit(null, null, "prov-12", b, null, null));
		}
		for (String k : new String[] { "patient", "encounterType", "visit", "location", "uuid" }) {
			Map<String, Object> b = basket(1);
			b.put(k, ref);
			expect400(() -> service.submit(null, null, "prov-12", b, null, null));
		}
		for (String k : new String[] { "provider", "encounterRole" }) {
			Map<String, Object> b = basket(1);
			((Map<String, Object>) ((List<?>) b.get("encounterProviders")).get(0)).put(k, ref);
			expect400(() -> service.submit(null, null, "prov-12", b, null, null));
		}
		Map<String, Object> extraEp = basket(1);
		((Map<String, Object>) ((List<?>) extraEp.get("encounterProviders")).get(0)).put("encounter", "e");
		expect400(() -> service.submit(null, null, "prov-12", extraEp, null, null));
		Map<String, Object> textObj = basket(1);
		((Map<String, Object>) ((List<?>) textObj.get("orders")).get(0)).put("instructions", ref);
		expect400(() -> service.submit(null, null, "prov-12", textObj, null, null));
		Map<String, Object> numText = basket(1);
		((Map<String, Object>) ((List<?>) numText.get("orders")).get(0)).put("quantity", "10");
		expect400(() -> service.submit(null, null, "prov-12", numText, null, null));
		assertTrue(rows.isEmpty());
	}

	@Test
	@SuppressWarnings("unchecked")
	public void sec1483_storedBasketWithObjectReference_is400_atCosign_andAtEditAndCosign_nothingCreated() {
		PendingOrder p = submitAsNurse(null);
		as(doctor, COSIGN);
		// edit and cosign with a nested previousOrder / drug
		Map<String, Object> edited = basket(2);
		Map<String, Object> drug = new LinkedHashMap<String, Object>();
		drug.put("uuid", DRUG_UUID);
		drug.put("name", "x");
		((Map<String, Object>) ((List<?>) edited.get("orders")).get(0)).put("drug", drug);
		expect400(() -> service.cosign(p, edited, builder));
		// a row stored before 1.5.1 with an object reference is refused at plain cosign (the cosigner can Return it)
		Map<String, Object> legacy = BasketJson.parse(p.getBasketJson());
		Map<String, Object> prev = new LinkedHashMap<String, Object>();
		prev.put("uuid", "a-order");
		prev.put("fulfillerStatus", "COMPLETED");
		Map<String, Object> line = (Map<String, Object>) ((List<?>) legacy.get("orders")).get(0);
		line.put("action", "REVISE");
		line.put("previousOrder", prev);
		p.setBasketJson(BasketJson.toJson(legacy));
		try {
			service.cosign(p, null, builder);
			fail("expected 400");
		}
		catch (ValidationException expected) {
			assertEquals("orders[0].previousOrder must be a uuid string", expected.getMessage());
		}
		Map<String, Object> legacyDrug = BasketJson.parse(p.getBasketJson());
		((Map<String, Object>) ((List<?>) legacyDrug.get("orders")).get(0)).remove("previousOrder");
		((Map<String, Object>) ((List<?>) legacyDrug.get("orders")).get(0)).put("action", "NEW");
		((Map<String, Object>) ((List<?>) legacyDrug.get("orders")).get(0)).put("drug", drug);
		p.setBasketJson(BasketJson.toJson(legacyDrug));
		expect400(() -> service.cosign(p, null, builder));
		assertEquals(0, encounterSaves);
		assertEquals(null, lastPayload);
		assertEquals(PendingOrder.PENDING, p.getStatus());
	}

	// ── SEC-1485 (cheap items): urgency normalised, asNeeded a JSON boolean ───────────────────────────────────────

	@Test
	@SuppressWarnings("unchecked")
	public void sec1485_urgencyUpperCased_atSubmit_andAtCosignOfAStoredRow_asNeededMustBeBoolean() {
		as(nurse, SUBMIT);
		Map<String, Object> b = basket(1);
		((Map<String, Object>) ((List<?>) b.get("orders")).get(1)).put("urgency", "stat");
		PendingOrder p = service.submit(null, null, "prov-12", b, null, null);
		assertEquals("STAT", ((Map<String, Object>) ((List<?>) BasketJson.parse(p.getBasketJson()).get("orders")).get(1))
		        .get("urgency"));
		// a row stored before 1.5.1 with "stat": the cosign builds the normalised copy
		Map<String, Object> legacy = BasketJson.parse(p.getBasketJson());
		((Map<String, Object>) ((List<?>) legacy.get("orders")).get(1)).put("urgency", "Stat");
		p.setBasketJson(BasketJson.toJson(legacy));
		as(doctor, COSIGN);
		service.cosign(p, null, builder);
		assertEquals("STAT", ((Map<String, Object>) ((List<?>) lastPayload.get("orders")).get(1)).get("urgency"));

		as(nurse, SUBMIT);
		for (Object v : new Object[] { "True", "true", 1, "yes" }) {
			Map<String, Object> s = basket(1);
			((Map<String, Object>) ((List<?>) s.get("orders")).get(0)).put("asNeeded", v);
			expect400(() -> service.submit(null, null, "prov-12", s, null, null));
		}
		Map<String, Object> ok = basket(1);
		((Map<String, Object>) ((List<?>) ok.get("orders")).get(0)).put("asNeeded", false);
		service.submit(null, null, "prov-12", ok, null, null);
	}

	/** The phone's real shapes (orders.resource.ts buildNewOrderPayload / orderBody, pendingBasket) still pass. */
	@Test
	@SuppressWarnings("unchecked")
	public void sec1483_phonePayloadShapes_stillPass() {
		org.openmrs.OrderType otherType = new org.openmrs.OrderType();
		otherType.setUuid("other-order-type");
		otherType.setJavaClassName("org.openmrs.TestOrder");
		otherType.setRetired(false);
		registry.put(otherType.getUuid(), otherType);
		as(nurse, SUBMIT);
		Map<String, Object> b = basket(1);
		b.remove("uuid"); // pendingBasket keeps the encounter uuid only on /encounter; both are fine
		b.put("location", null); // absent / null references are allowed
		Map<String, Object> drug = (Map<String, Object>) ((List<?>) b.get("orders")).get(0);
		drug.put("dosingType", "org.openmrs.SimpleDosingInstructions");
		drug.put("asNeeded", false);
		drug.put("numRefills", 0);
		drug.put("commentToFulfiller", "Allergy alert overridden (Penicillins): rash only");
		Map<String, Object> other = new LinkedHashMap<String, Object>();
		other.put("patient", "pat-uuid");
		other.put("careSetting", ((Map<String, Object>) ((List<?>) b.get("orders")).get(1)).get("careSetting"));
		other.put("orderer", "prov-11");
		other.put("action", "NEW");
		other.put("type", "testorder");
		other.put("concept", "other-concept");
		other.put("orderType", "other-order-type");
		other.put("urgency", "ROUTINE");
		other.put("instructions", "Ultrasound abdomen");
		((List<Object>) b.get("orders")).add(other);
		PendingOrder p = service.submit(null, null, "prov-12", b, null, null);
		assertEquals(PendingOrder.PENDING, p.getStatus());
		as(doctor, COSIGN);
		service.cosign(p, null, builder);
		assertEquals(1, encounterSaves);
	}

	// ── SEC-1474: REVISE must replace an active order of THIS patient, same kind and orderable ───────────────────

	private DrugOrder activeDrugOrder(String uuid, Patient who, String drugUuid) {
		DrugOrder o = new DrugOrder(500 + registry.size());
		o.setUuid(uuid);
		o.setPatient(who);
		org.openmrs.Drug drug = new org.openmrs.Drug(2);
		drug.setUuid(drugUuid);
		drug.setName("Paracetamol 500 mg tablet");
		o.setDrug(drug);
		o.setDose(1.0);
		o.setDateActivated(new Date(now.getTime() - 86_400_000L));
		o.setVoided(false);
		o.setAction(Order.Action.NEW);
		registry.put(uuid, o);
		return o;
	}

	@SuppressWarnings("unchecked")
	private Map<String, Object> revise(String previous) {
		Map<String, Object> b = basket(2);
		Map<String, Object> drug = (Map<String, Object>) ((List<?>) b.get("orders")).get(0);
		drug.put("action", "REVISE");
		drug.put("previousOrder", previous);
		return b;
	}

	@Test
	public void sec1474_revise_ofAnotherPatientsOrder_is400() {
		activeDrugOrder("b-order", otherPatient, DRUG_UUID);
		as(nurse, SUBMIT);
		try {
			service.submit(null, null, "prov-12", revise("b-order"), null, null);
			fail("expected 400");
		}
		catch (ValidationException expected) {
			assertTrue(expected.getMessage(), expected.getMessage().contains("another patient's order"));
		}
		assertTrue(rows.isEmpty());
	}

	@Test
	@SuppressWarnings("unchecked")
	public void sec1474_revise_mustBeActive_sameKind_sameOrderable_andNotOnNew() {
		as(nurse, SUBMIT);
		expect400(() -> service.submit(null, null, "prov-12", revise("unknown"), null, null));
		DrugOrder stopped = activeDrugOrder("stopped", patient, DRUG_UUID);
		stopped.setAutoExpireDate(new Date(now.getTime() - 1000L));
		expect400(() -> service.submit(null, null, "prov-12", revise("stopped"), null, null));
		DrugOrder voided = activeDrugOrder("voided", patient, DRUG_UUID);
		voided.setVoided(true);
		expect400(() -> service.submit(null, null, "prov-12", revise("voided"), null, null));
		activeDrugOrder("other-drug", patient, "drug-ibuprofen");
		expect400(() -> service.submit(null, null, "prov-12", revise("other-drug"), null, null));
		TestOrder test = new TestOrder();
		test.setUuid("a-test");
		test.setPatient(patient);
		test.setDateActivated(new Date(now.getTime() - 1000L));
		registry.put("a-test", test);
		expect400(() -> service.submit(null, null, "prov-12", revise("a-test"), null, null));
		Map<String, Object> newWithPrev = basket(1);
		((Map<String, Object>) ((List<?>) newWithPrev.get("orders")).get(0)).put("previousOrder", "x");
		expect400(() -> service.submit(null, null, "prov-12", newWithPrev, null, null));
		assertTrue(rows.isEmpty());
	}

	@Test
	public void sec1474_revise_ofOwnActiveOrder_isAccepted_linesSayWhatIsReplaced_andCosignRechecks() {
		DrugOrder mine = activeDrugOrder("a-order", patient, DRUG_UUID);
		org.openmrs.Drug d = new org.openmrs.Drug(1);
		d.setName("Paracetamol 500 mg tablet");
		registry.put(DRUG_UUID, d);
		as(nurse, SUBMIT);
		PendingOrder p = service.submit(null, null, "prov-12", revise("a-order"), null, null);
		Map<String, Object> line = service.describeBasket(BasketJson.parse(p.getBasketJson())).get(0);
		assertEquals("REVISE", line.get("action"));
		assertEquals("Paracetamol 500 mg tablet (1)", line.get("replaces"));
		assertTrue((String) line.get("detail"), ((String) line.get("detail")).endsWith(" · replaces Paracetamol 500 mg tablet (1)"));
		// the order was stopped meanwhile: cosign = 400, nothing created
		mine.setAutoExpireDate(new Date(now.getTime() - 1000L));
		as(doctor, COSIGN);
		expect400(() -> service.cosign(p, null, builder));
		assertEquals(0, encounterSaves);
		mine.setAutoExpireDate(null);
		service.cosign(p, null, builder);
		assertEquals(1, encounterSaves);
	}

	private List<String> actions() {
		List<String> out = new ArrayList<String>();
		for (PendingOrderEvent e : events) {
			out.add(e.getAction());
		}
		return out;
	}
}

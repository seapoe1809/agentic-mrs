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
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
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
import org.openmrs.EncounterType;
import org.openmrs.Obs;
import org.openmrs.Order;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Privilege;
import org.openmrs.Provider;
import org.openmrs.Role;
import org.openmrs.TestOrder;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.EncounterService;
import org.openmrs.api.OrderService;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService.MySupervisor;
import org.openmrs.module.agenticmrsepisodes.api.db.PendingOrderDao;
import org.openmrs.module.agenticmrsepisodes.api.guard.SupervisorGuard;
import org.openmrs.util.RoleConstants;
import org.springframework.aop.framework.ProxyFactory;
import org.springframework.validation.ObjectError;

/**
 * TASK-0071 (ADR 0016): supervisor candidates, me/supervisor set / get / ineligible, and the save rule run through the
 * real config.xml advice class ({@link SupervisorGuard}) on Spring AOP proxies of EncounterService / OrderService, the
 * same proxy mechanism core uses for Context.addAdvice. Encounters are shaped as the REST conversion leaves them
 * (EncounterProviders without a back-link, TASK-0070 defect 2).
 */
public class SupervisorServiceImplTest {

	static final String ROLE_UUID = SupervisorService.DEFAULT_ENCOUNTER_ROLE_UUID;

	static final String VISIT_NOTE = "d7151f82-c1f3-4152-a605-2f9ea7414a79";

	static final String VITALS = "67a71486-1a54-468f-ac3e-7091a9a79584";

	private final Map<String, Object> registry = new HashMap<String, Object>();

	private final List<User> users = new ArrayList<User>();

	private final List<Provider> providers = new ArrayList<Provider>();

	private final Map<Integer, Set<String>> userPrivileges = new HashMap<Integer, Set<String>>();

	/** The user_property table as the DAO reads it (BUG-0311: the database, not the session's User copy). */
	private final Map<String, String> userProps = new HashMap<String, String>();

	private final List<User> freshUsers = new ArrayList<User>();

	private final List<User> writtenOn = new ArrayList<User>();

	private final Map<String, String> gps = new HashMap<String, String>();

	private final List<Role> roles = new ArrayList<Role>();

	private final List<String> calls = new ArrayList<String>();

	private Set<String> privileges;

	/** TASK-0083: the encounters the fake DAO's supervised-list query searches, and the calls it got. */
	private final List<Encounter> stored = new ArrayList<Encounter>();

	private final List<String> listCalls = new ArrayList<String>();

	private Date clock;

	private User current;

	private boolean system;

	private final Role midlevelRole = new Role(SupervisorService.ROLE_MIDLEVEL);

	private final Role doctorRole = new Role("Organizational: Doctor");

	private final EncounterRole supervisorRole = new EncounterRole();

	private final EncounterRole clinicianRole = new EncounterRole();

	private User doctor;

	private User doctor2;

	private User midlevel;

	private User midlevel2;

	private User nurse;

	private User admin;

	private Provider doctorP;

	private Provider doctor2P;

	private Provider midlevelP;

	private Provider midlevel2P;

	private Provider nurseP;

	private Provider adminP;

	private SupervisorServiceImpl service;

	private SupervisorGuard guard;

	private static final Set<String> COSIGN = new HashSet<String>(
	        Arrays.asList(PendingOrderService.PRIV_COSIGN, PendingOrderService.PRIV_ADD_ORDERS));

	private User user(int id, String given, String family, Set<String> privs, Role... rs) {
		Person person = new Person(100 + id);
		person.setUuid("person-" + id);
		person.addName(new PersonName(given, null, family));
		User u = new User(id);
		u.setUuid("user-" + id);
		u.setPerson(person);
		u.setRoles(new HashSet<Role>(Arrays.asList(rs)));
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
		doctorRole.addPrivilege(new Privilege(PendingOrderService.PRIV_COSIGN));
		doctorRole.addPrivilege(new Privilege(PendingOrderService.PRIV_ADD_ORDERS));
		midlevelRole.addPrivilege(new Privilege(PendingOrderService.PRIV_COSIGN));
		midlevelRole.addPrivilege(new Privilege(PendingOrderService.PRIV_ADD_ORDERS));
		roles.addAll(Arrays.asList(doctorRole, midlevelRole));
		supervisorRole.setUuid(ROLE_UUID);
		supervisorRole.setName(SupervisorService.ROLE_NAME);
		supervisorRole.setRetired(false);
		clinicianRole.setUuid("clinician-role");
		registry.put(ROLE_UUID, supervisorRole);
		registry.put("clinician-role", clinicianRole);
		gps.put(SupervisorService.GP_ENCOUNTER_ROLE, ROLE_UUID);

		doctor = user(1, "Ada", "Okafor", COSIGN, doctorRole);
		doctor2 = user(2, "Ben", "Okonkwo", COSIGN, doctorRole);
		midlevel = user(3, "Mia", "Okoro", COSIGN, midlevelRole);
		midlevel2 = user(4, "Max", "Okeke", COSIGN, midlevelRole);
		nurse = user(5, "Nia", "Okon", Collections.singleton(PendingOrderService.PRIV_SUBMIT));
		// a super user: holds every privilege, and hasRole(anything) without ignoreSuperUser is true
		admin = user(6, "Sam", "Okwu", COSIGN, new Role(RoleConstants.SUPERUSER));
		doctorP = provider(11, doctor);
		doctor2P = provider(12, doctor2);
		midlevelP = provider(13, midlevel);
		midlevel2P = provider(14, midlevel2);
		nurseP = provider(15, nurse);
		adminP = provider(16, admin);
		as(midlevel, COSIGN);

		service = new SupervisorServiceImpl() {

			@Override
			protected User currentUser() {
				return current;
			}

			@Override
			protected boolean isSystem(User user) {
				return system;
			}

			@Override
			protected Date now() {
				return clock != null ? clock : super.now();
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
				return gps.get(name);
			}

			// BUG-0311: userProperty / storeUserProperty are NOT overridden: they go through the DAO (userProps = the
			// user_property table); only core's UserService write is replaced, and the user it is given is recorded.
			@Override
			protected void writeUserProperty(User user, String key, String value) {
				writtenOn.add(user);
				String k = user.getUserId() + ":" + key;
				if (value == null) {
					userProps.remove(k);
				} else {
					userProps.put(k, value);
				}
			}
		};
		service.setDao(fakeDao());
		guard = new SupervisorGuard() {

			@Override
			protected SupervisorService rules() {
				calls.add("rules");
				return service;
			}
		};
	}

	PendingOrderDao fakeDao() {
		return new PendingOrderDao() {

			@Override
			public <T> T find(Class<T> type, String uuid) {
				Object o = uuid == null ? null : registry.get(uuid);
				return type.isInstance(o) ? type.cast(o) : null;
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
			public List<Provider> getProvidersOf(Person person) {
				List<Provider> out = new ArrayList<Provider>();
				for (Provider p : providers) {
					if (p.getPerson() == person && !Boolean.TRUE.equals(p.getRetired())) {
						out.add(p);
					}
				}
				return out;
			}

			/** In memory, the same rule as PendingOrderDao.supervisedHql (the HQL itself runs in the H2 IT). */
			List<Encounter> supervised(Collection<Provider> mine, EncounterRole role, Date since) {
				List<Encounter> out = new ArrayList<Encounter>();
				for (Encounter e : stored) {
					if (Boolean.TRUE.equals(e.getVoided()) || e.getEncounterDatetime().before(since)) {
						continue;
					}
					for (EncounterProvider ep : e.getEncounterProviders()) {
						if (!Boolean.TRUE.equals(ep.getVoided()) && ep.getEncounterRole() == role
						        && mine.contains(ep.getProvider())) {
							out.add(e);
							break;
						}
					}
				}
				Collections.sort(out, (a, b) -> b.getEncounterDatetime().compareTo(a.getEncounterDatetime()));
				return out;
			}

			@Override
			public List<Encounter> listSupervisedEncounters(Collection<Provider> mine, EncounterRole role, Date since,
			        int start, int limit) {
				listCalls.add("list " + mine.size() + " " + since.getTime() + " " + start + " " + limit);
				List<Encounter> all = supervised(mine, role, since);
				return all.subList(Math.min(start, all.size()), Math.min(start + limit, all.size()));
			}

			@Override
			public long countSupervisedEncounters(Collection<Provider> mine, EncounterRole role, Date since) {
				listCalls.add("count " + mine.size() + " " + since.getTime());
				return supervised(mine, role, since).size();
			}

			@Override
			public EncounterRole getEncounterRoleByName(String name) {
				for (Object o : registry.values()) {
					if (o instanceof EncounterRole && name.equals(((EncounterRole) o).getName())) {
						return (EncounterRole) o;
					}
				}
				return null;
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
		};
	}

	private void as(User u, Set<String> privs) {
		current = u;
		privileges = new HashSet<String>(privs);
	}

	// ── fixtures: encounters as the REST conversion leaves them ────────────────────────────────────────────────

	private Encounter encounter(String typeUuid) {
		Encounter e = new Encounter();
		e.setOrders(new LinkedHashSet<Order>());
		if (typeUuid != null) {
			EncounterType t = new EncounterType();
			t.setUuid(typeUuid);
			e.setEncounterType(t);
		}
		addProvider(e, midlevelP, clinicianRole);
		return e;
	}

	private static void addProvider(Encounter e, Provider p, EncounterRole role) {
		EncounterProvider ep = new EncounterProvider();
		ep.setProvider(p);
		ep.setEncounterRole(role);
		e.getEncounterProviders().add(ep); // as EncounterResource1_9.setEncounterProviders: no back-link
	}

	private Encounter orderEncounter() {
		Encounter e = encounter("39da3525-afe4-45ff-8977-c53b7b359158");
		Order o = new DrugOrder();
		o.setOrderer(midlevelP);
		e.addOrder(o);
		return e;
	}

	private Encounter noteEncounter() {
		Encounter e = encounter(VISIT_NOTE);
		Obs text = new Obs();
		text.setConcept(new Concept(162169));
		text.setValueText("Seen with cough, plan below.");
		e.addObs(text);
		return e;
	}

	private final List<Encounter> saved = new ArrayList<Encounter>();

	private OrderService orderProxy;

	/** EncounterService behind the real advice; its saveEncounter calls OrderService.saveOrder per new order, as core. */
	private EncounterService encounterService() {
		final OrderService orders = orderService();
		InvocationHandler h = (proxy, method, args) -> {
			if ("saveEncounter".equals(method.getName())) {
				Encounter e = (Encounter) args[0];
				for (Order o : e.getOrders()) {
					if (o.getOrderId() == null) {
						orders.saveOrder(o, null);
					}
				}
				saved.add(e);
				return e;
			}
			throw new UnsupportedOperationException(method.getName());
		};
		EncounterService target = (EncounterService) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { EncounterService.class }, h);
		ProxyFactory pf = new ProxyFactory(target);
		pf.addInterface(EncounterService.class);
		pf.addAdvice(guard);
		return (EncounterService) pf.getProxy();
	}

	private final List<Order> savedOrders = new ArrayList<Order>();

	private OrderService orderService() {
		if (orderProxy != null) {
			return orderProxy;
		}
		InvocationHandler h = (proxy, method, args) -> {
			String m = method.getName();
			if ("saveOrder".equals(m)) {
				savedOrders.add((Order) args[0]);
				return args[0];
			}
			if ("discontinueOrder".equals(m)) {
				return new DrugOrder();
			}
			throw new UnsupportedOperationException(m);
		};
		OrderService target = (OrderService) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { OrderService.class }, h);
		ProxyFactory pf = new ProxyFactory(target);
		pf.addInterface(OrderService.class);
		pf.addAdvice(guard);
		orderProxy = (OrderService) pf.getProxy();
		return orderProxy;
	}

	private static ValidationException expect400(Runnable r) {
		try {
			r.run();
			fail("expected 400 (ValidationException)");
			return null;
		}
		catch (ValidationException expected) {
			return expected;
		}
	}

	private static void expect403(Runnable r) {
		try {
			r.run();
			fail("expected 403 (APIAuthenticationException)");
		}
		catch (APIAuthenticationException expected) {
			// 403
		}
	}

	private static String code(ValidationException e) {
		List<ObjectError> g = e.getErrors().getGlobalErrors();
		assertEquals(1, g.size());
		assertEquals(e.getMessage(), g.get(0).getDefaultMessage()); // REST puts this into globalErrors[0].message
		return g.get(0).getCode();
	}

	// ── who is a mid-level ─────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void midLevel_isTheRoleClosure_superUserIsNot() {
		assertTrue(service.isMidLevel(midlevel));
		assertFalse(service.isMidLevel(doctor));
		assertFalse(service.isMidLevel(nurse));
		assertTrue("core hasRole(r) is true for a super user...", admin.hasRole(SupervisorService.ROLE_MIDLEVEL));
		assertFalse("...so the rule must ignore super-user status", service.isMidLevel(admin));
		Role clinicMidlevel = new Role("Organizational: Clinic Mid-level");
		clinicMidlevel.setInheritedRoles(new HashSet<Role>(Collections.singleton(midlevelRole)));
		User inherited = user(7, "Ina", "Herit", COSIGN, clinicMidlevel);
		assertTrue(service.isMidLevel(inherited));
		assertFalse(service.isMidLevel(null));
	}

	// ── candidates ─────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void candidates_byLastNamePrefix_doctorsOnly_neverMidLevelsOrYourself() {
		// "ok" matches every family name here; mid-levels (Okoro, Okeke) hold the cosign privileges but are excluded,
		// the nurse (Okon) has no Cosign Orders; the super user is eligible (not a mid-level)
		assertEquals(Arrays.asList(doctorP, doctor2P, adminP), service.searchCandidates("ok", 0));
		assertEquals(Arrays.asList(doctorP), service.searchCandidates("OKA", 0));
		assertEquals(Arrays.asList(doctorP), service.searchCandidates("ok", 1));
		// given-name prefix after family-name prefix
		assertEquals(Arrays.asList(doctorP), service.searchCandidates("ad", 0));
		// as a doctor: never yourself
		as(doctor, COSIGN);
		assertEquals(Arrays.asList(doctor2P, adminP), service.searchCandidates("ok", 0));
		expect400(() -> service.searchCandidates("o", 0));
		expect400(() -> service.searchCandidates("%_", 0));
		as(nurse, Collections.singleton(PendingOrderService.PRIV_SUBMIT));
		expect403(() -> service.searchCandidates("ok", 0));
		// no role grants Cosign Orders: nobody
		roles.clear();
		as(midlevel, COSIGN);
		assertTrue(service.searchCandidates("ok", 0).isEmpty());
	}

	/** TASK-0085: a doctor an admin marked not credentialed / deactivated is not offered as supervising doctor. */
	@Test
	public void task0085_candidates_leaveOutBlockedProviders_expiredLicenceStillListed() {
		org.openmrs.ProviderAttributeType t = new org.openmrs.ProviderAttributeType();
		t.setUuid(org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks.ORDERING_ATTRIBUTE_UUID);
		org.openmrs.ProviderAttribute a = new org.openmrs.ProviderAttribute();
		a.setAttributeType(t);
		a.setValueReferenceInternal("not_credentialed");
		doctorP.addAttribute(a);
		org.openmrs.ProviderAttributeType status = new org.openmrs.ProviderAttributeType();
		status.setUuid("a9e1c005-0000-4000-8000-000000000008");
		org.openmrs.ProviderAttribute expired = new org.openmrs.ProviderAttribute();
		expired.setAttributeType(status);
		expired.setValueReferenceInternal("expired");
		doctor2P.addAttribute(expired); // Credential Status expired: alerts only, still a candidate
		assertEquals(Arrays.asList(doctor2P, adminP), service.searchCandidates("ok", 0));
	}

	@Test
	public void candidates_max20() {
		for (int i = 0; i < 25; i++) {
			provider(200 + i, user(200 + i, "Doc" + i, "Okay" + i, COSIGN, doctorRole));
		}
		assertEquals(PendingOrderService.MAX_COSIGNERS, service.searchCandidates("ok", 0).size());
		assertEquals(PendingOrderService.MAX_COSIGNERS, service.searchCandidates("ok", 500).size());
	}

	// ── me/supervisor ──────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void mySupervisor_set_get_clear() {
		MySupervisor m = service.getMySupervisor();
		assertNull(m.getProvider());
		assertEquals(MySupervisor.NOT_SET, m.getReason());
		assertTrue(m.isRequired());
		m = service.setMySupervisor("prov-11");
		assertSame(doctorP, m.getProvider());
		assertEquals("prov-11", userProps.get("3:" + SupervisorService.USER_PROPERTY));
		assertSame(doctorP, service.getMySupervisor().getProvider());
		assertNull(service.getMySupervisor().getReason());
		m = service.setMySupervisor(null);
		assertNull(m.getProvider());
		assertFalse(userProps.containsKey("3:" + SupervisorService.USER_PROPERTY));
		// a doctor may call it too; nothing is required of them
		as(doctor, COSIGN);
		assertFalse(service.getMySupervisor().isRequired());
	}

	@Test
	public void mySupervisor_ineligible_unknown_self_are400_andNothingStored() {
		ValidationException e = expect400(() -> service.setMySupervisor("prov-14")); // another mid-level
		assertTrue(e.getMessage(), e.getMessage().contains("cannot be a supervising doctor"));
		expect400(() -> service.setMySupervisor("prov-15")); // a nurse
		expect400(() -> service.setMySupervisor("prov-13")); // yourself
		expect400(() -> service.setMySupervisor("nope"));
		doctorP.setRetired(true);
		expect400(() -> service.setMySupervisor("prov-11"));
		assertTrue(userProps.isEmpty());
	}

	@Test
	public void mySupervisor_storedButNoLongerEligible_isNotReturned() {
		service.setMySupervisor("prov-11");
		userPrivileges.put(1, Collections.singleton(PendingOrderService.PRIV_ADD_ORDERS)); // lost Cosign Orders
		MySupervisor m = service.getMySupervisor();
		assertNull(m.getProvider());
		assertEquals(MySupervisor.NOT_ELIGIBLE, m.getReason());
	}

	// ── save enforcement through the real advice ───────────────────────────────────────────────────────────────

	@Test
	public void midlevel_orderEncounter_withoutSupervisor_isRefused_nothingSaved() {
		ValidationException e = expect400(() -> encounterService().saveEncounter(orderEncounter()));
		assertEquals(SupervisorService.CODE_REQUIRED, code(e));
		assertTrue(e.getMessage().startsWith("Choose your supervising doctor first."));
		assertTrue(saved.isEmpty());
		assertTrue(savedOrders.isEmpty());
	}

	@Test
	public void midlevel_orderEncounter_withEligibleSupervisor_isSaved_oneCheckPerSave() {
		Encounter e = orderEncounter();
		addProvider(e, doctorP, supervisorRole);
		encounterService().saveEncounter(e);
		assertEquals(Collections.singletonList(e), saved);
		assertEquals(1, savedOrders.size()); // core's nested saveOrder ran
		assertEquals(Collections.singletonList("rules"), calls); // and was not re-checked
	}

	@Test
	public void midlevel_supervisorMustBeEligible_andInTheSupervisorRole() {
		Encounter peer = orderEncounter();
		addProvider(peer, midlevel2P, supervisorRole);
		assertEquals(SupervisorService.CODE_INELIGIBLE, code(expect400(() -> encounterService().saveEncounter(peer))));
		Encounter self = orderEncounter();
		addProvider(self, midlevelP, supervisorRole);
		assertEquals(SupervisorService.CODE_INELIGIBLE, code(expect400(() -> encounterService().saveEncounter(self))));
		Encounter wrongRole = orderEncounter();
		addProvider(wrongRole, doctorP, clinicianRole); // the doctor is there, but not as supervising provider
		assertEquals(SupervisorService.CODE_REQUIRED, code(expect400(() -> encounterService().saveEncounter(wrongRole))));
		Encounter voided = orderEncounter();
		addProvider(voided, doctorP, supervisorRole);
		for (EncounterProvider ep : voided.getEncounterProviders()) {
			if (ep.getProvider() == doctorP) {
				ep.setVoided(true);
			}
		}
		assertEquals(SupervisorService.CODE_REQUIRED, code(expect400(() -> encounterService().saveEncounter(voided))));
		// one ineligible + one eligible supervisor: fine
		Encounter both = orderEncounter();
		addProvider(both, midlevel2P, supervisorRole);
		addProvider(both, doctor2P, supervisorRole);
		encounterService().saveEncounter(both);
		assertTrue(saved.contains(both));
		assertTrue(saved.size() == 1);
	}

	@Test
	public void doctor_and_superUser_areUnaffected() {
		as(doctor, COSIGN);
		encounterService().saveEncounter(orderEncounter());
		encounterService().saveEncounter(noteEncounter());
		as(admin, COSIGN);
		encounterService().saveEncounter(orderEncounter());
		as(nurse, Collections.singleton(PendingOrderService.PRIV_SUBMIT));
		encounterService().saveEncounter(noteEncounter());
		assertEquals(4, saved.size());
	}

	@Test
	public void daemon_and_anonymous_saves_areUnaffected() {
		system = true;
		encounterService().saveEncounter(orderEncounter());
		system = false;
		current = null;
		encounterService().saveEncounter(orderEncounter());
		assertEquals(2, saved.size());
	}

	/** Decision (ADR 0016): §6 says "orders, notes"; vitals are measurements, not a signature, so no supervisor. */
	@Test
	public void midlevel_obsOnlyVitalsEncounter_needsNoSupervisor() {
		Encounter vitals = encounter(VITALS);
		Obs pulse = new Obs();
		pulse.setConcept(new Concept(5087));
		pulse.setValueNumeric(72d);
		vitals.addObs(pulse);
		encounterService().saveEncounter(vitals);
		encounterService().saveEncounter(encounter(null)); // no type, no orders
		assertEquals(2, saved.size());
	}

	@Test
	public void midlevel_note_new_or_edited_needsSupervisor_voidAndUntouchedDoNot() {
		assertEquals(SupervisorService.CODE_REQUIRED,
		    code(expect400(() -> encounterService().saveEncounter(noteEncounter()))));
		Encounter hand = encounter("4592c604-55b6-4bf0-b90b-edb176d3261b"); // Hand-over (SBAR), empty
		expect400(() -> encounterService().saveEncounter(hand));
		Encounter ok = noteEncounter();
		addProvider(ok, doctorP, supervisorRole);
		encounterService().saveEncounter(ok);
		assertEquals(1, saved.size());

		// an existing note (saved before cycle 5, no supervisor)
		Encounter old = noteEncounter();
		old.setEncounterId(500);
		for (Obs o : old.getAllObs(true)) {
			o.setObsId(900);
		}
		encounterService().saveEncounter(old); // nothing new: passes (e.g. an obs voided)
		Obs added = new Obs();
		added.setConcept(new Concept(162169));
		added.setValueText("Addendum");
		old.addObs(added);
		expect400(() -> encounterService().saveEncounter(old)); // an edit = new obs = a new signature
		Encounter voided = noteEncounter();
		voided.setVoided(true);
		encounterService().saveEncounter(voided); // the void path
		assertEquals(3, saved.size());
	}

	@Test
	public void noteTypes_comeFromTheGlobalProperty_emptyMeansOrdersOnly() {
		gps.put(SupervisorService.GP_NOTE_TYPES, "");
		encounterService().saveEncounter(noteEncounter());
		expect400(() -> encounterService().saveEncounter(orderEncounter()));
		gps.put(SupervisorService.GP_NOTE_TYPES, VITALS);
		Encounter vitals = encounter(VITALS);
		expect400(() -> encounterService().saveEncounter(vitals));
	}

	@Test
	public void supervisorRole_fromGp_elseByName_elseNotConfigured() {
		gps.remove(SupervisorService.GP_ENCOUNTER_ROLE);
		assertSame(supervisorRole, service.getSupervisorEncounterRole()); // by name
		gps.put(SupervisorService.GP_ENCOUNTER_ROLE, "unknown-uuid");
		assertSame(supervisorRole, service.getSupervisorEncounterRole());
		supervisorRole.setName("Renamed");
		assertNull(service.getSupervisorEncounterRole());
		Encounter e = orderEncounter();
		addProvider(e, doctorP, supervisorRole);
		assertEquals(SupervisorService.CODE_NOT_CONFIGURED, code(expect400(() -> encounterService().saveEncounter(e))));
		as(doctor, COSIGN);
		encounterService().saveEncounter(orderEncounter()); // a doctor never needs the role
		gps.put(SupervisorService.GP_ENCOUNTER_ROLE, ROLE_UUID);
		supervisorRole.setRetired(true);
		assertNull(service.getSupervisorEncounterRole());
	}

	// ── the order paths (POST /order, discontinue) ─────────────────────────────────────────────────────────────

	@Test
	public void midlevel_newOrder_intoAnEncounterWithoutSupervisor_isRefused() {
		Encounter doctorsEncounter = encounter(null);
		doctorsEncounter.setEncounterId(77);
		Order o = new TestOrder();
		o.setEncounter(doctorsEncounter);
		assertEquals(SupervisorService.CODE_REQUIRED, code(expect400(() -> orderService().saveOrder(o, null))));
		assertTrue(savedOrders.isEmpty());
		addProvider(doctorsEncounter, doctorP, supervisorRole);
		orderService().saveOrder(o, null);
		assertEquals(1, savedOrders.size());
		// an existing order re-saved (core updates) is not a new signature
		Encounter bare = encounter(null);
		Order existing = new TestOrder();
		existing.setOrderId(9);
		existing.setEncounter(bare);
		orderService().saveOrder(existing, null);
		assertEquals(2, savedOrders.size());
		// discontinue into an encounter without a supervisor
		expect400(() -> orderService().discontinueOrder(existing, "stop", null, midlevelP, bare));
		addProvider(bare, doctorP, supervisorRole);
		orderService().discontinueOrder(existing, "stop", null, midlevelP, bare);
		// a doctor posting an order: unaffected
		as(doctor, COSIGN);
		Order d = new TestOrder();
		d.setEncounter(encounter(null));
		orderService().saveOrder(d, null);
		assertEquals(3, savedOrders.size());
	}

	@Test
	public void guard_passesOtherMethodsThrough() throws Throwable {
		as(midlevel, COSIGN);
		try {
			encounterService().getEncounter(1);
			fail("the fake target should have been reached");
		}
		catch (UnsupportedOperationException reached) {
			assertTrue(calls.isEmpty());
		}
	}

	// ── the cosign path helper ─────────────────────────────────────────────────────────────────────────────────

	@Test
	public void requireSupervisorFor_midlevelOnly() {
		assertNull(service.requireSupervisorFor(doctor));
		assertNull(service.requireSupervisorFor(admin));
		assertEquals(SupervisorService.CODE_REQUIRED, code(expect400(() -> service.requireSupervisorFor(midlevel))));
		userProps.put("3:" + SupervisorService.USER_PROPERTY, "prov-14"); // stored, then became ineligible
		assertEquals(SupervisorService.CODE_INELIGIBLE, code(expect400(() -> service.requireSupervisorFor(midlevel))));
		userProps.put("3:" + SupervisorService.USER_PROPERTY, "prov-11");
		assertSame(doctorP, service.requireSupervisorFor(midlevel));
		gps.remove(SupervisorService.GP_ENCOUNTER_ROLE);
		supervisorRole.setName("x");
		assertEquals(SupervisorService.CODE_NOT_CONFIGURED,
		    code(expect400(() -> service.requireSupervisorFor(midlevel))));
	}

	// ── BUG-0311: the supervisor is read from the database, not from the session's sign-in copy of the user ─────

	private static final String KEY = SupervisorService.USER_PROPERTY;

	@Test
	public void bug0311_clearedInAnotherSession_isSeen_getAndCosignHelper() {
		midlevel.setUserProperty(KEY, "prov-11"); // session A's copy, loaded when the doctor was set
		// session B cleared it: the row is gone (userProps has no entry)
		MySupervisor m = service.getMySupervisor();
		assertNull(m.getProvider());
		assertEquals(MySupervisor.NOT_SET, m.getReason());
		assertEquals(SupervisorService.CODE_REQUIRED, code(expect400(() -> service.requireSupervisorFor(midlevel))));
		assertEquals("prov-11", midlevel.getUserProperty(KEY)); // the copy is stale; the server ignored it
	}

	@Test
	public void bug0311_setOrChangedInAnotherSession_isSeen() {
		assertNull(PendingOrderServiceImpl.trim(midlevel.getUserProperty(KEY))); // session A's copy: none
		userProps.put("3:" + KEY, "prov-11"); // session B set the doctor
		assertSame(doctorP, service.getMySupervisor().getProvider());
		assertSame(doctorP, service.requireSupervisorFor(midlevel));
		midlevel.setUserProperty(KEY, "prov-11"); // A's copy has the doctor; B changed it to doctor 2
		userProps.put("3:" + KEY, "prov-12");
		assertSame(doctor2P, service.getMySupervisor().getProvider());
		assertSame(doctor2P, service.requireSupervisorFor(midlevel));
		userProps.put("3:" + KEY, "prov-14"); // B picked someone who is (now) ineligible
		assertEquals(MySupervisor.NOT_ELIGIBLE, service.getMySupervisor().getReason());
		assertEquals(SupervisorService.CODE_INELIGIBLE, code(expect400(() -> service.requireSupervisorFor(midlevel))));
	}

	@Test
	public void bug0311_write_usesAFreshlyLoadedUser_notTheSessionCopy() {
		midlevel.setUserProperty("defaultLocation", "loc-old"); // stale copy of another property
		service.setMySupervisor("prov-11");
		assertEquals(1, writtenOn.size());
		assertSame(freshUsers.get(0), writtenOn.get(0));
		assertFalse(writtenOn.get(0) == midlevel);
		assertEquals(Integer.valueOf(3), writtenOn.get(0).getUserId());
		assertEquals("prov-11", userProps.get("3:" + KEY));
		service.setMySupervisor(null);
		assertEquals(2, writtenOn.size());
		assertFalse(writtenOn.get(1) == midlevel);
		assertFalse(userProps.containsKey("3:" + KEY));
		assertEquals("loc-old", midlevel.getUserProperty("defaultLocation")); // the session copy was not saved
	}

	@Test
	public void bug0311_saveGuard_doesNotReadTheUserProperty() {
		// the encounter save rule checks the encounter's own Supervising-provider entry; a stale or fresh property
		// changes nothing there (the phone sends the supervisor, the server re-checks eligibility)
		midlevel.setUserProperty(KEY, "prov-11");
		assertEquals(SupervisorService.CODE_REQUIRED,
		    code(expect400(() -> encounterService().saveEncounter(orderEncounter()))));
	}
	// ── TASK-0083: GET /supervisor/signed ("Signed under my supervision") ────────────────────────────────────

	static final long HOUR = 60L * 60 * 1000;

	static final Set<String> READ = Collections.singleton("Get Encounters");

	private Encounter signed(Encounter e, Provider supervisor, long hoursAgo) {
		e.setUuid("enc-" + stored.size());
		e.setEncounterDatetime(new Date(clock.getTime() - hoursAgo * HOUR));
		addProvider(e, supervisor, supervisorRole);
		stored.add(e);
		return e;
	}

	private void world() {
		clock = new Date(1_800_000_000_000L);
		signed(noteEncounter(), doctorP, 5); // enc-0: note by midlevel under doctor
		signed(orderEncounter(), doctorP, 1); // enc-1: newest, order under doctor
		signed(orderEncounter(), doctor2P, 2); // enc-2: doctor 2's
		signed(orderEncounter(), doctorP, 24 * 8); // enc-3: 8 days ago (outside the default 7 days)
	}

	@Test
	public void task0083_signed_onlyMyOwnSupervision_newestFirst_signerAndNoteFlag() {
		world();
		as(doctor, READ);
		SupervisorService.SupervisedPage page = service.getSignedUnderMySupervision(null, 0, 0);
		assertTrue(page.isConfigured());
		assertEquals(2, page.getTotalCount());
		assertEquals(2, page.getResults().size());
		assertEquals("enc-1", page.getResults().get(0).getEncounter().getUuid());
		assertEquals("enc-0", page.getResults().get(1).getEncounter().getUuid());
		assertFalse(page.getResults().get(0).isNote());
		assertTrue(page.getResults().get(1).isNote());
		for (SupervisorService.SupervisedEncounter row : page.getResults()) {
			assertEquals(1, row.getSignedBy().size()); // the mid-level, not the supervisor entry
			assertSame(midlevelP, row.getSignedBy().get(0).getProvider());
		}
		as(doctor2, READ);
		page = service.getSignedUnderMySupervision(null, 0, 0);
		assertEquals(1, page.getTotalCount());
		assertEquals("enc-2", page.getResults().get(0).getEncounter().getUuid());
		as(nurse, READ); // never a supervisor: empty, not an error
		assertEquals(0, service.getSignedUnderMySupervision(null, 0, 0).getTotalCount());
	}

	@Test
	public void task0083_signed_window_default7_clamp90_paging() {
		world();
		as(doctor, READ);
		SupervisorService.SupervisedPage page = service.getSignedUnderMySupervision(null, -3, 0);
		assertEquals(clock.getTime() - 7 * 24 * HOUR, page.getSince().getTime());
		assertEquals(0, page.getStartIndex());
		assertEquals(SupervisorService.SIGNED_PAGE, page.getLimit());
		page = service.getSignedUnderMySupervision(new Date(clock.getTime() - 200 * 24 * HOUR), 0, 500);
		assertEquals("clamped to 90 days", clock.getTime() - 90 * 24 * HOUR, page.getSince().getTime());
		assertEquals(SupervisorService.SIGNED_MAX_PAGE, page.getLimit());
		assertEquals(3, page.getTotalCount()); // + the 8-day-old one
		page = service.getSignedUnderMySupervision(new Date(clock.getTime() - 30 * 24 * HOUR), 1, 1);
		assertEquals(3, page.getTotalCount());
		assertEquals(1, page.getResults().size());
		assertEquals("enc-0", page.getResults().get(0).getEncounter().getUuid());
		listCalls.clear();
		page = service.getSignedUnderMySupervision(new Date(clock.getTime() - 30 * 24 * HOUR), 3, 25);
		assertEquals(3, page.getTotalCount());
		assertTrue(page.getResults().isEmpty());
		assertEquals("past the end: count only, no list query", 1, listCalls.size());
	}

	@Test
	public void task0083_signed_privilegeAndSignIn() {
		world();
		as(doctor, COSIGN); // a doctor without Get Encounters
		try {
			service.getSignedUnderMySupervision(null, 0, 0);
			fail("expected 403");
		}
		catch (APIAuthenticationException expected) {
			assertTrue(expected.getMessage().contains("Get Encounters"));
		}
		current = null;
		try {
			service.getSignedUnderMySupervision(null, 0, 0);
			fail("expected 401");
		}
		catch (APIAuthenticationException expected) {
			// not logged in
		}
		assertTrue("nothing queried", listCalls.isEmpty());
	}

	@Test
	public void task0083_signed_roleNotSetUp_orNoProvider_isEmpty_noQuery() {
		world();
		as(doctor, READ);
		supervisorRole.setRetired(true);
		SupervisorService.SupervisedPage page = service.getSignedUnderMySupervision(null, 0, 0);
		assertFalse(page.isConfigured());
		assertEquals(0, page.getTotalCount());
		supervisorRole.setRetired(false);
		doctorP.setRetired(true); // the doctor's only provider record is retired
		page = service.getSignedUnderMySupervision(null, 0, 0);
		assertTrue(page.isConfigured());
		assertEquals(0, page.getTotalCount());
		assertTrue(listCalls.isEmpty());
	}
}

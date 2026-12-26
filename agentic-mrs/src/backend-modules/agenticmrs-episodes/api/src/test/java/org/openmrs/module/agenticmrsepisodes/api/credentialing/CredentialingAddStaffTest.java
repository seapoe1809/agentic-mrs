/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

import org.junit.Before;
import org.junit.Test;
import org.openmrs.Person;
import org.openmrs.PersonAttributeType;
import org.openmrs.PersonName;
import org.openmrs.Privilege;
import org.openmrs.Provider;
import org.openmrs.ProviderAttribute;
import org.openmrs.ProviderAttributeType;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.NewStaff;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.NewStaffValues;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.Ordering;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialHistory;
import org.springframework.validation.ObjectError;

/**
 * TASK-0088: "Add staff member" (person + login + provider) with the seams of the service: the allow-listed persona
 * role only, admin-class refusal, forced password change, the duplicate / username checks, ordering starting "not
 * credentialed", the history rows and the replay of a client uuid. Synthetic staff only.
 */
public class CredentialingAddStaffTest {

	static final LocalDate TODAY = LocalDate.of(2026, 12, 24);

	static final ZoneId ZONE = ZoneId.systemDefault();

	static final String U1 = "6f1c3a2e-0088-4b30-9a01-0000000000a1";

	final Set<String> privileges = new HashSet<String>(
	        Arrays.asList(CredentialingService.PRIV_VIEW, CredentialingService.PRIV_MANAGE));

	final List<CredentialHistory> history = new ArrayList<CredentialHistory>();

	final List<Provider> providers = new ArrayList<Provider>();

	final List<Person> persons = new ArrayList<Person>();

	final List<User> users = new ArrayList<User>();

	final Map<String, String> passwords = new HashMap<String, String>();

	final Set<String> takenUsernames = new HashSet<String>(Arrays.asList("admin", "daemon"));

	final Map<String, Role> roles = new HashMap<String, Role>();

	final Map<String, ProviderAttributeType> types = new HashMap<String, ProviderAttributeType>();

	final PersonAttributeType phoneType = new PersonAttributeType();

	boolean phoneTypeMissing;

	/** 1.9.4: calls of the daemon block and whether the writes ran inside it. */
	int systemBlocks;

	boolean inSystem;

	final List<String> writesOutsideTheBlock = new ArrayList<String>();

	RuntimeException createUserFails;

	int locks;

	Role roleInsideTheBlock;

	String identifierTakenInsideTheBlock;

	User current;

	Provider existing;

	CredentialingServiceImpl service;

	static Date d(LocalDate l) {
		return Date.from(l.atStartOfDay(ZONE).toInstant());
	}

	Role role(String uuid, String name, String... privs) {
		Role r = new Role(name);
		r.setUuid(uuid);
		for (String p : privs) {
			r.addPrivilege(new Privilege(p));
		}
		roles.put(uuid, r);
		return r;
	}

	ProviderAttributeType type(String uuid) {
		ProviderAttributeType t = new ProviderAttributeType();
		t.setUuid(uuid);
		types.put(uuid, t);
		return t;
	}

	@Before
	public void setUp() {
		CredentialingConfig cfg = CredentialingConfig.parse(CredTestKb.json(null));
		for (String u : cfg.providerAttributes.values()) {
			type(u);
		}
		type(CredentialChecks.ORDERING_ATTRIBUTE_UUID);
		type(CredentialingService.CATEGORY_ATTRIBUTE_UUID);
		phoneType.setUuid(CredentialingService.PHONE_ATTRIBUTE_UUID);
		phoneType.setName("Telephone Number");
		Role summary = new Role("Application: Uses Patient Summary");
		summary.addPrivilege(new Privilege("Get Patients"));
		Role doctor = role("4ef1f0f9-fee6-414b-910d-28e17df345c2", "Organizational: Doctor", "Add Orders");
		doctor.setInheritedRoles(new HashSet<Role>(Arrays.asList(summary)));
		role("2749cd1b-251a-4d8b-bc35-0165f2b1af3e", "Organizational: Nurse", "Add Observations");
		Person ap = new Person(1);
		ap.addName(new PersonName("Cred", null, "Entialer"));
		current = new User(1);
		current.setUuid("user-1");
		current.setUsername("persona-credentialer");
		current.setPerson(ap);
		existing = new Provider(5);
		existing.setUuid("prov-5");
		existing.setIdentifier("AMRS-DR-0001");
		Person ep = new Person(5);
		ep.addName(new PersonName("Ada", null, "Okafor"));
		ep.setBirthdate(d(LocalDate.of(1980, 5, 1)));
		existing.setPerson(ep);
		existing.setRetired(false);
		providers.add(existing);
		takenUsernames.add("ada.okafor");
		final String gp = CredTestKb.json(null);
		service = new CredentialingServiceImpl() {

			@Override
			protected boolean hasPrivilege(String privilege) {
				return privileges.contains(privilege);
			}

			@Override
			protected User currentUser() {
				return current;
			}

			@Override
			protected String globalProperty(String name) {
				return CredentialingConfig.GP.equals(name) ? gp : null;
			}

			@Override
			protected ZoneId zone() {
				return ZONE;
			}

			@Override
			public LocalDate today() {
				return TODAY;
			}

			@Override
			protected Date nowDate() {
				return d(TODAY);
			}

			@Override
			protected ProviderAttributeType attributeType(String uuid) {
				return types.get(uuid);
			}

			@Override
			protected String serialize(ProviderAttributeType type, Object value) {
				return String.valueOf(value);
			}

			@Override
			protected void saveProvider(Provider p) {
				org.junit.Assert.fail("TASK-0088 never goes through core saveProvider (validator min occurs)");
			}

			@Override
			protected List<Provider> providersByIdentifier(String identifier) {
				List<Provider> out = new ArrayList<Provider>();
				if (inSystem && identifier.equals(identifierTakenInsideTheBlock)) {
					out.add(existing);
				}
				for (Provider p : providers) {
					if (p.getIdentifier().equalsIgnoreCase(identifier)) {
						out.add(p);
					}
				}
				return out;
			}

			@Override
			protected List<Provider> providersByName(String given, String family) {
				List<Provider> out = new ArrayList<Provider>();
				for (Provider p : providers) {
					PersonName n = p.getPerson().getPersonName();
					if (n.getGivenName().equalsIgnoreCase(given) && n.getFamilyName().equalsIgnoreCase(family)) {
						out.add(p);
					}
				}
				return out;
			}

			@Override
			protected boolean usernameTaken(String username) {
				return takenUsernames.contains(username);
			}

			@Override
			protected List<User> usersOfPerson(Person person) {
				List<User> out = new ArrayList<User>();
				for (User u : users) {
					if (u.getPerson() == person) {
						out.add(u);
					}
				}
				return out;
			}

			@Override
			protected Role roleByUuid(String uuid) {
				return inSystem && roleInsideTheBlock != null ? roleInsideTheBlock : roles.get(uuid);
			}

			@Override
			protected org.openmrs.ProviderRole providerRoleByUuid(String uuid) {
				return null;
			}

			@Override
			protected PersonAttributeType personAttributeType(String uuid, String name) {
				return !phoneTypeMissing && CredentialingService.PHONE_ATTRIBUTE_UUID.equals(uuid) ? phoneType : null;
			}

			@Override
			protected <T> T asSystem(java.util.concurrent.Callable<T> work) {
				systemBlocks++;
				inSystem = true;
				try {
					return work.call();
				}
				catch (RuntimeException e) {
					throw e;
				}
				catch (Exception e) {
					throw new IllegalStateException(e);
				}
				finally {
					inSystem = false;
				}
			}

			@Override
			protected void lockStaffAdds() {
				assertTrue("BUG-0438: locked inside the block", inSystem);
				assertEquals("BUG-0438: locked before any write", 0, persons.size());
				locks++;
			}

			@Override
			protected int maxUserId() {
				assertTrue("BUG-0438: read under the lock", locks > 0);
				return 186;
			}

			@Override
			protected void savePerson(Person person) {
				if (!inSystem) {
					writesOutsideTheBlock.add("person");
				}
				person.setUuid("person-new-" + persons.size());
				persons.add(person);
			}

			@Override
			protected void insertProvider(Provider provider, List<ProviderAttribute> attributes) {
				if (!inSystem) {
					writesOutsideTheBlock.add("provider");
				}
				assertEquals(1, persons.size()); // person first
				providers.add(provider);
			}

			@Override
			protected void createUser(User user, String password, Role role) {
				if (!inSystem) {
					writesOutsideTheBlock.add("login");
				}
				if (createUserFails != null) {
					throw createUserFails;
				}
				assertTrue("provider before login", providers.size() > 1);
				user.setUuid("user-new-" + users.size());
				users.add(user);
				takenUsernames.add(user.getUsername());
				passwords.put(user.getUsername(), password);
			}
		};
		service.setDao(new CredentialingDao() {

			@Override
			public Provider getProvider(String uuid) {
				for (Provider p : providers) {
					if (uuid.equals(p.getUuid())) {
						return p;
					}
				}
				return null;
			}

			@Override
			public void addHistory(CredentialHistory h) {
				if (!inSystem) {
					writesOutsideTheBlock.add("history");
				}
				history.add(h);
			}

			@Override
			public List<CredentialHistory> getHistory(String kind, String uuid) {
				List<CredentialHistory> out = new ArrayList<CredentialHistory>();
				for (CredentialHistory h : history) {
					if (h.getRecordKind().equals(kind) && h.getRecordUuid().equals(uuid)) {
						out.add(h);
					}
				}
				return out;
			}
		});
	}

	NewStaffValues values() {
		NewStaffValues v = new NewStaffValues();
		v.givenName = "Zara";
		v.familyName = "Testwell";
		v.identifier = "AMRS-DR-0088";
		v.persona = "doctor";
		return v;
	}

	static Set<String> codes(Runnable r) {
		try {
			r.run();
			fail("expected 400");
			return null;
		}
		catch (ValidationException e) {
			Set<String> s = new TreeSet<String>();
			for (ObjectError o : e.getErrors().getGlobalErrors()) {
				s.add(o.getCode().replace(CredentialChecks.PREFIX, ""));
			}
			return s;
		}
	}

	static String attr(Provider p, String typeUuid) {
		for (ProviderAttribute a : p.getActiveAttributes()) {
			if (typeUuid.equals(a.getAttributeType().getUuid())) {
				return String.valueOf(a.getValue());
			}
		}
		return null;
	}

	String rows() {
		StringBuilder b = new StringBuilder();
		for (CredentialHistory h : history) {
			b.append(h.getAction()).append('/').append(h.getField()).append(':').append(h.getOldValue()).append("->")
			        .append(h.getNewValue()).append(';');
		}
		return b.toString();
	}

	@Test
	public void task0088_credentialer_addsPersonProviderAndLogin_orderingOff_forcedChange_history() {
		NewStaffValues v = values();
		v.phone = "+91 98765 43210";
		NewStaff s = service.addStaff(v);
		assertTrue(s.created);
		// person
		Person person = persons.get(0);
		assertEquals("Zara", person.getPersonName().getGivenName());
		assertEquals("U", person.getGender());
		assertNull(person.getBirthdate());
		assertEquals("+91 98765 43210", person.getAttribute(phoneType).getValue());
		// provider: linked to the person, starts not credentialed, category from the persona, status pending
		Provider p = s.provider;
		assertSame(person, p.getPerson());
		assertEquals("AMRS-DR-0088", p.getIdentifier());
		assertSame(current, p.getCreator());
		assertEquals("not_credentialed", attr(p, CredentialChecks.ORDERING_ATTRIBUTE_UUID));
		assertEquals("Doctor", attr(p, CredentialingService.CATEGORY_ATTRIBUTE_UUID));
		assertEquals("not_credentialed", CredentialChecks.orderingState(p));
		assertFalse(CredentialChecks.canOrder(p));
		// login: same person, exactly the chosen role, forced change, approval text, generated password
		User u = s.user;
		assertSame(person, u.getPerson());
		assertEquals("zara.testwell", u.getUsername());
		assertEquals(1, u.getRoles().size());
		assertEquals("Organizational: Doctor", u.getRoles().iterator().next().getRole());
		assertEquals("true", u.getUserProperty(StaffAccounts.FORCE_PASSWORD_PROPERTY));
		assertTrue(u.getUserProperty(StaffAccounts.APPROVAL_PROPERTY).contains("persona-credentialer"));
		assertEquals("doctor", s.persona);
		assertEquals(passwords.get("zara.testwell"), s.temporaryPassword);
		assertTrue(s.temporaryPassword.matches("^(?=.*[A-Z])(?=.*[a-z])(?=.*[0-9])[A-Za-z0-9]{16}$"));
		assertTrue(s.warnings.isEmpty());
		// history (kind provider): Added + ordering off with its reason; never the password
		assertEquals("create/identifier:null->AMRS-DR-0088;create/name:null->Zara Testwell;create/category:null->Doctor;"
		        + "create/username:null->zara.testwell;create/role:null->Organizational: Doctor;"
		        + "ordering/orderingPrivileges:null->not_credentialed;ordering/reason:null->"
		        + CredentialingServiceImpl.NEW_STAFF_REASON + ";",
		    rows());
		assertFalse(rows().contains(s.temporaryPassword));
		Ordering o = service.getOrdering(p);
		assertEquals("not_credentialed", o.state);
		assertEquals(CredentialingServiceImpl.NEW_STAFF_REASON, o.reason);
		assertSame(current, o.changedBy);
	}

	@Test
	public void task0088_adminAndUnknownPersonas_refused_nothingWritten() {
		for (String persona : new String[] { "super_admin", "admin", "System Developer", "Organizational: Doctor",
		        "4ef1f0f9-fee6-414b-910d-28e17df345c2" }) {
			NewStaffValues v = values();
			v.persona = persona;
			assertEquals(persona, new TreeSet<String>(Arrays.asList("roleNotAllowed")), codes(() -> service.addStaff(v)));
		}
		// an allow-listed role that was edited to inherit an admin role / to hold an admin privilege is refused too
		Role nurse = roles.get("2749cd1b-251a-4d8b-bc35-0165f2b1af3e");
		nurse.setInheritedRoles(new HashSet<Role>(Arrays.asList(new Role("Privilege Level: Full"))));
		NewStaffValues v = values();
		v.persona = "nurse";
		assertEquals("[roleNotAllowed]", codes(() -> service.addStaff(v)).toString());
		nurse.setInheritedRoles(new HashSet<Role>());
		nurse.addPrivilege(new Privilege("Add Users"));
		assertEquals("[roleNotAllowed]", codes(() -> service.addStaff(v)).toString());
		assertTrue(persons.isEmpty());
		assertTrue(users.isEmpty());
		assertTrue(history.isEmpty());
	}

	@Test
	public void task0088_withoutManageCredentials_403_nothingWritten() {
		privileges.remove(CredentialingService.PRIV_MANAGE);
		try {
			service.addStaff(values());
			fail("expected 403");
		}
		catch (APIAuthenticationException e) {
			// expected
		}
		try {
			service.suggestUsername("A", "B");
			fail("expected 403");
		}
		catch (APIAuthenticationException e) {
			// expected
		}
		assertTrue(persons.isEmpty());
		assertTrue(users.isEmpty());
	}

	@Test
	public void task0088_usernameClash_400_withSuggestion_andDefaultUsernameSkipsTakenOnes() {
		NewStaffValues v = values();
		v.username = "Ada.Okafor";
		v.givenName = "Ada";
		v.familyName = "Okafor";
		v.birthdate = LocalDate.of(1990, 1, 1); // different birth date: not a duplicate
		try {
			service.addStaff(v);
			fail("expected 400");
		}
		catch (StaffAddException e) {
			assertEquals(CredentialChecks.PREFIX + "usernameTaken", e.getErrors().getGlobalError().getCode());
			assertEquals("ada.okafor2", e.suggestion);
		}
		assertTrue(users.isEmpty());
		v.username = null;
		NewStaff s = service.addStaff(v);
		assertEquals("ada.okafor2", s.user.getUsername());
		assertEquals("ada.okafor3", service.suggestUsername("Ada", "Okafor"));
		assertEquals("jose.nunez", StaffAccounts.usernameBase(" José ", "Núñez"));
		assertEquals("staff", StaffAccounts.usernameBase("李", "王"));
	}

	@Test
	public void task0088_duplicateIdentifier_400_caseInsensitive() {
		NewStaffValues v = values();
		v.identifier = "amrs-dr-0001";
		assertEquals("[duplicateIdentifier]", codes(() -> service.addStaff(v)).toString());
		assertTrue(persons.isEmpty());
	}

	@Test
	public void task0088_sameNameAndBirthdate_warns_untilConfirmed() {
		NewStaffValues v = values();
		v.givenName = "ada";
		v.familyName = "OKAFOR";
		v.username = "ada.o";
		v.birthdate = LocalDate.of(1980, 5, 1);
		try {
			service.addStaff(v);
			fail("expected possibleDuplicate");
		}
		catch (StaffAddException e) {
			assertEquals(CredentialChecks.PREFIX + "possibleDuplicate", e.getErrors().getGlobalError().getCode());
			assertEquals(Arrays.asList(existing), e.duplicates);
		}
		// no birth date on the new one: still a possible duplicate
		v.birthdate = null;
		assertEquals("[possibleDuplicate]", codes(() -> service.addStaff(v)).toString());
		assertTrue(persons.isEmpty());
		v.confirmDuplicate = true;
		NewStaff s = service.addStaff(v);
		assertTrue(s.created);
		assertEquals("possibleDuplicateConfirmed", s.warnings.get(0).code);
	}

	@Test
	public void task0088_fieldRules_allReportedTogether() {
		NewStaffValues v = new NewStaffValues();
		assertEquals("[required]", codes(() -> service.addStaff(v)).toString());
		NewStaffValues w = values();
		w.gender = "X";
		w.birthdate = TODAY.plusDays(1);
		w.email = "not-an-email";
		w.phone = "call me";
		w.username = "9bad";
		w.givenName = "<script>";
		w.identifier = "AMRS DR\n1";
		assertEquals("[invalid]", codes(() -> service.addStaff(w)).toString());
		try {
			service.addStaff(w);
		}
		catch (ValidationException e) {
			assertEquals(7, e.getErrors().getGlobalErrorCount());
		}
		assertTrue(persons.isEmpty());
	}

	@Test
	public void task0088_notConfigured_roleNotAvailable_contactWarning() {
		types.remove(CredentialChecks.ORDERING_ATTRIBUTE_UUID);
		assertEquals("[notConfigured]", codes(() -> service.addStaff(values())).toString());
		type(CredentialChecks.ORDERING_ATTRIBUTE_UUID);
		NewStaffValues v = values();
		v.persona = "credentialer"; // roles v13 not applied on this server
		assertEquals("[roleNotAvailable]", codes(() -> service.addStaff(v)).toString());
		assertTrue(persons.isEmpty());
		phoneTypeMissing = true;
		NewStaffValues w = values();
		w.persona = "nurse";
		w.phone = "12345";
		w.email = "zara@example.org";
		w.category = "Staff Nurse";
		NewStaff s = service.addStaff(w);
		assertEquals(2, s.warnings.size());
		assertEquals("contactNotStored", s.warnings.get(0).code);
		assertEquals("Staff Nurse", attr(s.provider, CredentialingService.CATEGORY_ATTRIBUTE_UUID));
		assertEquals("Organizational: Nurse", s.user.getRoles().iterator().next().getRole());
	}

	@Test
	public void task0088_sameClientUuid_returnsStored_noPassword_noWrite_otherIdentifier400() {
		NewStaffValues v = values();
		v.uuid = U1;
		NewStaff first = service.addStaff(v);
		assertEquals(U1, first.provider.getUuid());
		int rows = history.size();
		NewStaff again = service.addStaff(v);
		assertFalse(again.created);
		assertSame(first.provider, again.provider);
		assertSame(first.user, again.user);
		assertEquals("doctor", again.persona);
		assertNull(again.temporaryPassword);
		assertEquals(rows, history.size());
		assertEquals(1, users.size());
		NewStaffValues w = values();
		w.uuid = U1;
		w.identifier = "AMRS-DR-9999";
		assertEquals("[uuidUsed]", codes(() -> service.addStaff(w)).toString());
	}

	@Test
	public void task0088_temporaryPassword_policy_andRandom() {
		Set<String> seen = new HashSet<String>();
		for (int i = 0; i < 200; i++) {
			String p = StaffAccounts.temporaryPassword();
			assertTrue(p, p.matches("^(?=.*[A-Z])(?=.*[a-z])(?=.*[2-9])[A-HJ-NP-Za-km-z2-9]{16}$"));
			seen.add(p);
		}
		assertEquals(200, seen.size());
		assertNotEquals(StaffAccounts.temporaryPassword(), StaffAccounts.temporaryPassword());
		assertNotNull(StaffAccounts.persona(" Lab_Tech "));
		assertNull(StaffAccounts.persona("super_admin"));
		assertEquals(7, StaffAccounts.PERSONAS.size());
		assertEquals(new HashSet<String>(Arrays.asList("Get Patients", "Add Orders")),
		    StaffAccounts.privilegesOf(roles.get("4ef1f0f9-fee6-414b-910d-28e17df345c2")));
	}

	// ── 1.9.4: the writes run in the daemon block (core 2.9 ignores lent privileges for role assignment) ─────────

	@Test
	public void task0094_writesRunInOneSystemBlock_callerRecordedEverywhere() {
		NewStaffValues v = values();
		v.phone = "+91 98765 43210";
		NewStaff s = service.addStaff(v);
		assertEquals(1, systemBlocks);
		assertEquals("[]", writesOutsideTheBlock.toString());
		Person person = persons.get(0);
		assertSame(current, person.getPersonCreator());
		assertSame(current, person.getPersonName().getCreator());
		assertSame(current, person.getAttribute(phoneType).getCreator());
		assertSame(current, s.provider.getCreator());
		for (ProviderAttribute a : s.provider.getActiveAttributes()) {
			assertSame(current, a.getCreator());
		}
		assertSame(current, s.user.getCreator());
		assertEquals(7, history.size());
		for (CredentialHistory h : history) {
			assertSame(h.getField(), current, h.getChangedBy());
		}
		assertTrue(s.user.getUserProperty(StaffAccounts.APPROVAL_PROPERTY)
		        .startsWith("joiner: added in credentialing by persona-credentialer on 2026-12-24"));
	}

	@Test
	public void task0094_validationRefusals_neverOpenTheBlock() {
		NewStaffValues v = values();
		v.persona = "super_admin";
		assertEquals("[roleNotAllowed]", codes(() -> service.addStaff(v)).toString());
		NewStaffValues w = values();
		w.identifier = "amrs-dr-0001";
		assertEquals("[duplicateIdentifier]", codes(() -> service.addStaff(w)).toString());
		privileges.remove(CredentialingService.PRIV_MANAGE);
		try {
			service.addStaff(values());
			fail("expected 403");
		}
		catch (APIAuthenticationException e) {
			// expected
		}
		assertEquals(0, systemBlocks);
	}

	@Test
	public void task0094_insideTheBlock_adminClassAndIdentifierCheckedAgain() {
		// the role was edited to inherit an admin role between the check and the block
		Role edited = new Role("Organizational: Doctor");
		edited.setUuid("4ef1f0f9-fee6-414b-910d-28e17df345c2");
		edited.setInheritedRoles(new HashSet<Role>(Arrays.asList(new Role("System Developer"))));
		roleInsideTheBlock = edited;
		assertEquals("[roleNotAllowed]", codes(() -> service.addStaff(values())).toString());
		roleInsideTheBlock = null;
		// another credentialer stored the identifier meanwhile
		identifierTakenInsideTheBlock = "AMRS-DR-0088";
		assertEquals("[duplicateIdentifier]", codes(() -> service.addStaff(values())).toString());
		assertEquals(2, systemBlocks);
		assertTrue(persons.isEmpty());
		assertTrue(users.isEmpty());
		assertTrue(history.isEmpty());
	}

	/** What the real transaction does on a refusal: nothing of the attempt stays. */
	void rollback() {
		persons.clear();
		providers.retainAll(Arrays.asList(existing));
		users.clear();
		history.clear();
	}

	@Test
	public void task0094_coreRefusal_isTheContractCode_saveFailed_noInternalText() {
		createUserFails = new org.openmrs.api.APIException(
		        "You must have the following privileges in order to assign them: Add Orders");
		try {
			service.addStaff(values());
			fail("expected 400");
		}
		catch (ValidationException e) {
			assertEquals(CredentialChecks.PREFIX + "saveFailed", e.getErrors().getGlobalError().getCode());
			assertEquals(CredentialingServiceImpl.SAVE_FAILED_MESSAGE, e.getErrors().getGlobalError().getDefaultMessage());
			assertFalse(e.getMessage().contains("privileges"));
		}
		rollback();
		createUserFails = new org.openmrs.api.context.ContextAuthenticationException(
		        "Privileges required: Edit Users, Add Users");
		assertEquals("[saveFailed]", codes(() -> service.addStaff(values())).toString());
		rollback();
		createUserFails = new org.openmrs.api.db.DAOException("Username zara.testwell or system id x is already in use.");
		assertEquals("[saveFailed]", codes(() -> service.addStaff(values())).toString());
		rollback();
		createUserFails = new org.openmrs.api.ShortPasswordException("too short");
		try {
			service.addStaff(values());
			fail("expected 400");
		}
		catch (ValidationException e) {
			assertEquals(CredentialChecks.PREFIX + "saveFailed", e.getErrors().getGlobalError().getCode());
			assertEquals(CredentialingServiceImpl.PASSWORD_REFUSED_MESSAGE, e.getErrors().getGlobalError()
			        .getDefaultMessage());
		}
		rollback();
		// the module's own 400 / 403 pass through unchanged
		createUserFails = new APIAuthenticationException("no");
		try {
			service.addStaff(values());
			fail("expected 403");
		}
		catch (APIAuthenticationException e) {
			assertEquals("no", e.getMessage());
		}
	}

	/** BUG-0438: own number range ("S..."), a used id is skipped. */
	@Test
	public void bug0438_systemId_isOutsideCoresRange_andSkipsAUsedOne() {
		locks = 1;
		String first = service.newSystemId();
		assertTrue(first, first.matches("S187-[0-9]"));
		takenUsernames.add(first);
		assertTrue(service.newSystemId().matches("S188-[0-9]"));
	}
}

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
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Privilege;
import org.openmrs.Provider;
import org.openmrs.ProviderAttribute;
import org.openmrs.ProviderAttributeType;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.UserService;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.UsernamePasswordCredentials;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.customdatatype.datatype.DateDatatype;
import org.openmrs.customdatatype.datatype.FreeTextDatatype;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingConfig;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingDao;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.LicenceGap;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.StaffAccounts;
import org.openmrs.module.agenticmrsepisodes.credentialing.Credential;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialHistory;
import org.openmrs.module.agenticmrsepisodes.web.controller.MySettingsController;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.v1_0.controller.jupiter.RestControllerTestUtils;
import org.openmrs.validator.ValidateUtil;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * BUG-0460 on real core (H2): the provider attribute types with the min occurs of the knowledgebase (category, licence
 * number, authority, expiry, credential status = 1) and a staff member stored as "Add staff member" does, without the
 * three licence attributes. Core refuses every save of that provider; the module's own writes must work, and must still
 * refuse everything else core refuses. Also the persona of BUG-0435 from real logins. Synthetic data only.
 */
public class ReactivateStaffTest extends RestControllerTestUtils {

	static final String PASSWORD = "Synthetic123";

	static final String CATEGORY = CredentialingService.CATEGORY_ATTRIBUTE_UUID;

	static final String STATUS = "a9e1c005-0000-4000-8000-000000000008";

	static final String NUMBER = "a9e1c005-0000-4000-8000-000000000004";

	static final String ORDERING = CredentialChecks.ORDERING_ATTRIBUTE_UUID;

	static final String NPUB = "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg";

	@Autowired
	DbSessionFactory sessions;

	final List<CredentialHistory> history = new ArrayList<CredentialHistory>();

	final List<Credential> credentials = new ArrayList<Credential>();

	CredentialingServiceImpl service;

	CredentialingDao dao;

	String staff;

	String credentialer;

	String viewer;

	@BeforeEach
	@SuppressWarnings("unchecked")
	public void world() throws Exception {
		Map<String, Object> att = CredentialProviderSummaryTest.kb("attribute-types.json");
		for (Map<String, Object> x : (List<Map<String, Object>>) att.get("types")) {
			type((String) x.get("uuid"), (String) x.get("name"), (Integer) x.get("min"), (Integer) x.get("max"),
			    "Date".equals(x.get("datatype")));
		}
		type("a9e1c021-0000-4000-8000-000000000001", "Nostr public key", 0, 1, false);
		final String gp = CredentialProviderSummaryTest.configJson(att);
		service = new CredentialingServiceImpl() {

			@Override
			protected String globalProperty(String name) {
				return CredentialingConfig.GP.equals(name) ? gp : null;
			}
		};
		// the credentialing tables are not mapped in this core context: those two lists are in memory
		dao = new CredentialingDao() {

			@Override
			public void addHistory(CredentialHistory h) {
				history.add(h);
			}

			@Override
			public List<CredentialHistory> getHistory(String kind, String uuid) {
				return new ArrayList<CredentialHistory>(history);
			}

			@Override
			public List<Credential> getCredentials(Provider p) {
				return new ArrayList<Credential>(credentials);
			}

			@Override
			public <T> T save(T e) {
				if (e instanceof Credential) {
					credentials.add((Credential) e);
					return e;
				}
				return super.save(e);
			}
		};
		dao.setSessionFactory(sessions);
		service.setDao(dao);
		role("5c0a1f57-0086-4a10-9a01-000000000001", "it-credentialer", CredentialingService.PRIV_VIEW,
		    CredentialingService.PRIV_MANAGE);
		role(null, "it-viewer", CredentialingService.PRIV_VIEW);
		role(StaffAccounts.persona("clerk").roleUuid, "it-clerk");
		staff = staff("clerk", "it-clerk", CATEGORY, "Registration Clerk", STATUS, "pending", ORDERING, "not_credentialed");
		credentialer = staff("credentialer", "it-credentialer", CATEGORY, "Credentialer", STATUS, "pending");
		viewer = staff("viewer", "it-viewer", CATEGORY, "Nurse", STATUS, "pending");
		fresh();
	}

	void type(String uuid, String name, int min, int max, boolean date) {
		ProviderAttributeType t = new ProviderAttributeType();
		t.setUuid(uuid);
		t.setName(name);
		t.setMinOccurs(min);
		t.setMaxOccurs(max);
		t.setDatatypeClassname(date ? DateDatatype.class.getName() : FreeTextDatatype.class.getName());
		Context.getProviderService().saveProviderAttributeType(t);
	}

	void role(String uuid, String name, String... privileges) {
		UserService us = Context.getUserService();
		Role r = new Role(name, "x");
		if (uuid != null) {
			r.setUuid(uuid);
		}
		for (String p : privileges) {
			Privilege x = us.getPrivilege(p);
			r.addPrivilege(x != null ? x : us.savePrivilege(new Privilege(p, "x")));
		}
		us.saveRole(r);
	}

	/** Person and login through core, provider through the module DAO (as Add staff); returns the provider uuid. */
	String staff(String name, String role, String... attributes) {
		Person person = new Person();
		person.setGender("F");
		person.addName(new PersonName("Zz" + name, null, "Synthetic"));
		User u = new User(person);
		u.setUsername("it-" + name);
		u.addRole(Context.getUserService().getRole(role));
		Context.getUserService().createUser(u, PASSWORD);
		Provider p = new Provider();
		p.setPerson(person);
		p.setIdentifier("AMRS-IT-" + name);
		dao.save(p);
		for (int i = 0; i < attributes.length; i += 2) {
			add(p, attributes[i], attributes[i + 1]);
		}
		return p.getUuid();
	}

	void add(Provider p, String type, String value) {
		ProviderAttribute a = new ProviderAttribute();
		a.setAttributeType(Context.getProviderService().getProviderAttributeTypeByUuid(type));
		a.setValueReferenceInternal(value);
		a.setCreator(Context.getAuthenticatedUser());
		a.setDateCreated(new java.util.Date());
		a.setProvider(p);
		p.addAttribute(a);
		dao.save(a);
	}

	void fresh() {
		Context.flushSession();
		Context.clearSession();
	}

	void as(String name) {
		fresh();
		Context.logout();
		Context.authenticate(new UsernamePasswordCredentials("it-" + name, PASSWORD));
	}

	Provider provider() {
		return dao.getProvider(staff);
	}

	String row(String text) {
		Context.flushSession();
		try (PreparedStatement s = getConnection().prepareStatement(text)) {
			s.setString(1, staff);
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
		catch (Exception e) {
			throw new IllegalStateException(e);
		}
	}

	String attributes() {
		return row("select t.name, a.value_reference, a.voided, a.uuid from provider_attribute a join provider_attribute_type t"
		        + " on t.provider_attribute_type_id = a.attribute_type_id join provider p on p.provider_id = a.provider_id"
		        + " where p.uuid = ? order by a.provider_attribute_id");
	}

	String login() {
		return row("select u.uuid, u.username, u.retired, u.date_changed, (select count(*) from user_role r where"
		        + " r.user_id = u.user_id) from users u join provider p on p.person_id = u.person_id where p.uuid = ?");
	}

	String retired() {
		return row("select retired, retired_by, date_retired, retire_reason from provider where uuid = ?");
	}

	/** Deactivated by the credentialer, then reactivated: everything as before, whatever the ordering state was. */
	void offAndOn(String state) {
		as("credentialer");
		String attributes = attributes();
		String login = login();
		String active = retired();
		history.clear();
		assertEquals(state, service.getOrdering(provider()).state);
		assertEquals("deactivated", service.deactivateProvider(provider(), "Left").state);
		fresh();
		assertTrue(retired().startsWith("TRUE|"), retired());
		assertEquals(login, login(), "deactivate does not touch the login");
		CredentialingService.Ordering on = service.reactivateProvider(provider(), "Returned to work");
		assertEquals(state, on.state);
		fresh();
		assertEquals(active, retired());
		assertEquals("FALSE|null|null|null|;", retired());
		assertEquals(attributes, attributes(), "no attribute added, changed or removed");
		assertEquals(login, login(), "reactivate does not touch the login");
		assertEquals(state, service.getOrdering(provider()).state);
		assertEquals("active".equals(state), CredentialChecks.canOrder(provider()));
		assertEquals(4, history.size());
		assertEquals("reactivate active false true", history.get(2).getAction() + " " + history.get(2).getField() + " "
		        + history.get(2).getOldValue() + " " + history.get(2).getNewValue());
		assertEquals("Returned to work", history.get(3).getNewValue());
		assertEquals("it-credentialer", history.get(2).getChangedBy().getUsername());
		assertEquals("it-credentialer|;", row("select u.username from provider p join users u on u.user_id = p.changed_by"
		        + " where p.uuid = ?"));
	}

	@Test
	public void coreRefusesThisProvider_theCauseOfTheBug() {
		ValidationException e = assertThrows(ValidationException.class,
		    () -> Context.getProviderService().saveProvider(provider()));
		assertEquals(3, e.getErrors().getErrorCount(), String.valueOf(e.getErrors()));
	}

	@Test
	public void deactivateThenReactivate_notCredentialedStaysNotCredentialed() {
		offAndOn("not_credentialed");
	}

	@Test
	public void deactivateThenReactivate_credentialedStaysCredentialed_andTheMarksWork() {
		as("credentialer");
		assertEquals("active", service.setOrderingPrivileges(provider(), "credentialed", "Licence seen").state);
		offAndOn("active");
		assertEquals("not_credentialed", service.setOrderingPrivileges(provider(), "not_credentialed", "Lapsed").state);
		offAndOn("not_credentialed");
	}

	@Test
	public void deactivateThenReactivate_someLicenceFieldsPresent() {
		add(provider(), NUMBER, "TEST-1");
		offAndOn("not_credentialed");
	}

	/** {@code broken} is stored first; the reactivation must be refused by core and the provider stays deactivated. */
	void refused(int errors) {
		as("credentialer");
		service.deactivateProvider(provider(), "Left");
		history.clear();
		String before = retired();
		ValidationException e = assertThrows(ValidationException.class,
		    () -> service.reactivateProvider(provider(), "Returned to work"));
		assertEquals(errors, e.getErrors().getErrorCount(), String.valueOf(e.getErrors()));
		Context.clearSession(); // the request's rollback
		assertEquals(before, retired());
		assertTrue(history.isEmpty());
	}

	@Test
	public void refused_whenAnotherRequiredAttributeIsMissing() {
		staff = staff("nocategory", "it-viewer", STATUS, "pending");
		refused(4);
	}

	@Test
	public void refused_whenAnAttributeOccursTooOften() {
		add(provider(), CATEGORY, "Nurse");
		refused(4);
	}

	@Test
	public void refused_whenOnlyAnotherRequiredAttributeIsMissing() {
		staff = staff("licensed", "it-viewer", CATEGORY, "Nurse", NUMBER, "T-1", "a9e1c005-0000-4000-8000-000000000005",
		    "Test Board", "a9e1c005-0000-4000-8000-000000000006", "2030-01-01");
		refused(1);
	}

	@Test
	public void privilegesAndTheSelfRefusal_asBefore() {
		as("credentialer");
		service.deactivateProvider(provider(), "Left");
		as("viewer");
		assertThrows(APIAuthenticationException.class, () -> service.reactivateProvider(provider(), "x"));
		as("clerk");
		assertThrows(APIAuthenticationException.class, () -> service.reactivateProvider(provider(), "x"));
		as("credentialer");
		final Provider me = dao.getProvider(credentialer);
		ValidationException e = assertThrows(ValidationException.class, () -> service.reactivateProvider(me, "x"));
		assertEquals("agenticmrs.credentialing.selfChange", e.getErrors().getGlobalError().getCode());
		assertThrows(ValidationException.class, () -> service.reactivateProvider(provider(), " "));
		assertTrue(retired().startsWith("TRUE|"));
	}

	CredentialingService.CredentialValues licence() {
		CredentialingService.CredentialValues v = new CredentialingService.CredentialValues();
		v.type = "medical_licence";
		v.number = "TEST-MED-0460";
		v.issuingAuthority = "Testland Medical Board";
		v.jurisdiction = "Testland";
		v.issuedOn = LocalDate.of(2024, 1, 15);
		v.expiresOn = LocalDate.now().plusYears(2);
		v.status = "active";
		return v;
	}

	/** Saving an NPI writes only the NPI attribute: core still finds the licence attributes missing. */
	@Test
	public void npiAndLicence_ofStaffWithoutLicenceAttributes_areSaved() {
		as("credentialer");
		CredentialingService.CredentialValues v = new CredentialingService.CredentialValues();
		v.type = "npi";
		v.number = "1234567893";
		v.status = "active";
		service.saveCredential(null, provider(), v);
		fresh();
		assertTrue(attributes().contains("NPI|1234567893|FALSE|"), attributes());
		service.saveCredential(null, provider(), licence());
		fresh();
		assertTrue(attributes().contains("Registration/Licence No.|TEST-MED-0460|FALSE|"), attributes());
		assertFalse(LicenceGap.isOnlyProblem(provider()), "complete now: core's own path again");
	}

	@Test
	public void messageKey_ofStaffWithoutLicenceAttributes_isSaved_otherFaultsStillRefused() {
		as("clerk");
		SimpleObject body = new SimpleObject();
		body.add("npub", NPUB);
		assertEquals(1, new MySettingsController().setNpub(body).<Object> get("updated"));
		assertFalse(ValidateUtil.isValidationDisabledForThread());
		fresh();
		assertTrue(attributes().contains("Nostr public key|" + NPUB + "|FALSE|"), attributes());
		authenticate();
		staff = staff("nocategory", "it-clerk", STATUS, "pending");
		as("nocategory");
		assertThrows(ValidationException.class, () -> new MySettingsController().setNpub(body));
		assertFalse(ValidateUtil.isValidationDisabledForThread());
	}

	@Test
	public void bug0435_persona_onlyWhenCertain_andOnlyWithViewCredentials() {
		as("viewer");
		assertEquals("clerk", service.getPersona(provider()));
		assertNull(service.getPersona(dao.getProvider(viewer)), "not a persona role");
		assertEquals("credentialer", service.getPersona(dao.getProvider(credentialer)));
		as("clerk");
		assertThrows(APIAuthenticationException.class, () -> service.getPersona(provider()));
		// a second active login: not certain; once it is retired: certain again
		Context.logout();
		authenticate();
		UserService us = Context.getUserService();
		User second = new User(provider().getPerson());
		second.setUsername("it-clerk2");
		second.addRole(us.getRole("it-credentialer"));
		us.createUser(second, PASSWORD);
		as("viewer");
		assertNull(service.getPersona(provider()), "two logins");
		Context.logout();
		authenticate();
		us.retireUser(us.getUserByUsername("it-clerk2"), "left");
		as("viewer");
		assertEquals("clerk", service.getPersona(provider()));
		// several roles, then no active login
		Context.logout();
		authenticate();
		User u = us.getUserByUsername("it-clerk");
		u.addRole(us.getRole("it-viewer"));
		us.saveUser(u);
		as("viewer");
		assertNull(service.getPersona(provider()), "two roles");
		Context.logout();
		authenticate();
		us.retireUser(us.getUserByUsername("it-clerk"), "left");
		as("viewer");
		assertNull(service.getPersona(provider()), "no active login");
		Context.logout();
		assertThrows(APIAuthenticationException.class, () -> service.getPersona(provider()));
	}
}

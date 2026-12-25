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
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.List;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.openmrs.Encounter;
import org.openmrs.EncounterRole;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Privilege;
import org.openmrs.Provider;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.EncounterService;
import org.openmrs.api.UserService;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.UsernamePasswordCredentials;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService.SupervisedEncounter;
import org.openmrs.module.agenticmrsepisodes.api.SupervisorService.SupervisedPage;
import org.openmrs.module.agenticmrsepisodes.api.db.PendingOrderDao;
import org.openmrs.module.agenticmrsepisodes.api.impl.SupervisorServiceImpl;
import org.openmrs.module.webservices.rest.web.v1_0.controller.jupiter.RestControllerTestUtils;
import org.openmrs.util.PrivilegeConstants;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * TASK-0083 on real core (H2, standard test dataset): the "Signed under my supervision" HQL
 * ({@code PendingOrderDao.supervisedHql}) returns only encounters on which the signed-in doctor's own provider is a
 * non-voided "Supervising provider" encounter provider; voided encounters and voided supervisor entries are left out;
 * newest first; the since window and paging hold; another doctor sees none of them; Get Encounters is required.
 * Synthetic users only; the test transaction is rolled back.
 */
public class SupervisedListTest extends RestControllerTestUtils {

	static final String PASSWORD = "Synthetic123";

	static final long HOUR = 60L * 60 * 1000;

	@Autowired
	DbSessionFactory sessionFactory;

	SupervisorServiceImpl service;

	EncounterRole supervising;

	EncounterRole clinician;

	Provider doctorP;

	Provider doctor2P;

	Provider midlevelP;

	@BeforeEach
	public void world() throws Exception {
		EncounterService es = Context.getEncounterService();
		supervising = new EncounterRole();
		supervising.setUuid(SupervisorService.DEFAULT_ENCOUNTER_ROLE_UUID);
		supervising.setName(SupervisorService.ROLE_NAME);
		supervising = es.saveEncounterRole(supervising);
		clinician = new EncounterRole();
		clinician.setName("it-clinician");
		clinician = es.saveEncounterRole(clinician);
		doctorP = provider(user("doctor", true));
		doctor2P = provider(user("doctor2", true));
		provider(user("noread", false));
		midlevelP = provider(user("midlevel", true));
		PendingOrderDao dao = new PendingOrderDao();
		dao.setSessionFactory(sessionFactory);
		service = new SupervisorServiceImpl();
		service.setDao(dao);
		Context.flushSession();
	}

	/** A synthetic login; {@code reads} = every Get / View privilege (else only Add Orders). */
	Person user(String name, boolean reads) throws Exception {
		UserService us = Context.getUserService();
		Role role = new Role("it-" + name, "x");
		List<String> privileges = new ArrayList<String>(Arrays.asList("Add Orders"));
		if (reads) {
			for (Field f : PrivilegeConstants.class.getFields()) {
				String v = f.getType() == String.class ? (String) f.get(null) : "";
				if (v.startsWith("Get ") || v.startsWith("View ")) {
					privileges.add(v);
				}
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
		return person;
	}

	Provider provider(Person person) {
		Provider p = new Provider();
		p.setPerson(person);
		p.setIdentifier("it-" + person.getPersonName().getGivenName());
		return Context.getProviderService().saveProvider(p);
	}

	/** As the admin: an encounter of patient 2 signed by the mid-level with {@code supervisor} recorded. */
	Encounter signed(Provider supervisor, long hoursAgo) {
		EncounterService es = Context.getEncounterService();
		Encounter e = new Encounter();
		e.setPatient(Context.getPatientService().getPatient(2));
		e.setEncounterType(es.getEncounterType(1));
		e.setLocation(Context.getLocationService().getLocation(1));
		e.setEncounterDatetime(new Date(System.currentTimeMillis() - hoursAgo * HOUR));
		e.addProvider(clinician, midlevelP);
		e.addProvider(supervising, supervisor);
		return es.saveEncounter(e);
	}

	void as(String name) {
		Context.flushSession();
		Context.clearSession();
		Context.logout();
		Context.authenticate(new UsernamePasswordCredentials("it-" + name, PASSWORD));
	}

	static List<String> uuids(SupervisedPage page) {
		List<String> out = new ArrayList<String>();
		for (SupervisedEncounter s : page.getResults()) {
			out.add(s.getEncounter().getUuid());
		}
		return out;
	}

	@Test
	public void ownSupervisionOnly_newestFirst_voidedLeftOut_windowAndPaging() {
		Encounter older = signed(doctorP, 5);
		Encounter newest = signed(doctorP, 1);
		Encounter other = signed(doctor2P, 2);
		Encounter eightDays = signed(doctorP, 24 * 8);
		Encounter voided = signed(doctorP, 3);
		Context.getEncounterService().voidEncounter(voided, "it");
		Encounter unlinked = signed(doctorP, 4);
		unlinked.removeProvider(supervising, doctorP); // core voids the encounter provider
		Context.getEncounterService().saveEncounter(unlinked);

		as("doctor");
		SupervisedPage page = service.getSignedUnderMySupervision(null, 0, 0);
		assertTrue(page.isConfigured());
		assertEquals(Arrays.asList(newest.getUuid(), older.getUuid()), uuids(page));
		assertEquals(2, page.getTotalCount());
		SupervisedEncounter row = page.getResults().get(0);
		assertEquals(1, row.getSignedBy().size());
		assertEquals(midlevelP.getUuid(), row.getSignedBy().get(0).getProvider().getUuid());

		Date month = new Date(System.currentTimeMillis() - 30 * 24 * HOUR);
		page = service.getSignedUnderMySupervision(month, 0, 0);
		assertEquals(Arrays.asList(newest.getUuid(), older.getUuid(), eightDays.getUuid()), uuids(page));
		page = service.getSignedUnderMySupervision(month, 1, 1);
		assertEquals(3, page.getTotalCount());
		assertEquals(Arrays.asList(older.getUuid()), uuids(page));

		as("doctor2");
		page = service.getSignedUnderMySupervision(month, 0, 0);
		assertEquals(Arrays.asList(other.getUuid()), uuids(page));
		assertFalse(uuids(page).contains(newest.getUuid()));

		as("midlevel"); // the signer is not the supervisor: nothing
		assertEquals(0, service.getSignedUnderMySupervision(month, 0, 0).getTotalCount());
	}

	@Test
	public void getEncountersRequired() {
		signed(doctorP, 1);
		as("noread");
		assertThrows(APIAuthenticationException.class, () -> service.getSignedUnderMySupervision(null, 0, 0));
	}
}

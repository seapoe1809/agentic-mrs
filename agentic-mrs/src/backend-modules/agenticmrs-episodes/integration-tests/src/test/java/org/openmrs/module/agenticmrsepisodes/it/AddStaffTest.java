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
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.openmrs.GlobalProperty;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Privilege;
import org.openmrs.Provider;
import org.openmrs.ProviderAttributeType;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.APIException;
import org.openmrs.api.UserService;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.Daemon;
import org.openmrs.api.context.UsernamePasswordCredentials;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.customdatatype.datatype.FreeTextDatatype;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingConfig;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingDao;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.NewStaff;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.NewStaffValues;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.StaffAccounts;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.StaffAddException;
import org.openmrs.module.agenticmrsepisodes.api.session.ForcePasswordAdvice;
import org.openmrs.module.agenticmrsepisodes.credentialing.Credential;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialHistory;
import org.openmrs.module.webservices.rest.web.v1_0.controller.jupiter.RestControllerTestUtils;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * TASK-0088 on real core (H2, standard test dataset): a credentialer who holds ONLY View + Manage Credentials adds a
 * staff member: person (core PersonService), provider (module DAO, real Hibernate) and login (core UserService)
 * linked to the same person, exactly the chosen persona role, forcePassword set, ordering "not credentialed"; the new
 * login signs in with the temporary password. Admin roles refused, a nurse 403, signed out 401, username clash 400,
 * identifier / name duplicates. The credentialing tables are not mapped in this core context, so only the history list
 * is in memory. Synthetic data only; the test transaction is rolled back.
 * <p>
 * 1.9.4: the writes run in the service's daemon block. A real core daemon thread has its own session and cannot see
 * this test's uncommitted rows, so {@link #asDaemon} runs the block on the test thread with core's own daemon marker
 * set (the ThreadLocal {@code Daemon.isDaemonThread} that {@code Daemon.runInDaemonThread} sets): every core check that
 * looks at it (Context.hasPrivilege, getAuthenticatedUser = the daemon user, core 2.9's RoleAssignments and
 * RoleWriteGuardListener) behaves as in production. Run with -DopenmrsPlatformVersion=2.9.0-SNAPSHOT for the live
 * core's role-assignment guard (the 1.9.3 live failure is reproduced by {@link #core29_refusesTheLentPrivilegeWay}).
 */
public class AddStaffTest extends RestControllerTestUtils {

	static final String PASSWORD = "Synthetic123";

	static final String DOCTOR_ROLE = "4ef1f0f9-fee6-414b-910d-28e17df345c2";

	static final String NURSE_ROLE = "2749cd1b-251a-4d8b-bc35-0165f2b1af3e";

	@Autowired
	DbSessionFactory dbSessions;

	final List<CredentialHistory> history = Collections.synchronizedList(new ArrayList<CredentialHistory>());

	CredentialingServiceImpl service;

	String gp;

	int daemonBlocks;

	String nextPassword;

	/** BUG-0438: the block runs in a real core daemon thread: own session, own transaction, committed rows. */
	boolean realDaemon;

	/** Runs in the add-staff transaction, after person, provider and login are written, before the commit. */
	Runnable beforeCommit;

	boolean committed;

	void type(String uuid, String name) {
		ProviderAttributeType t = new ProviderAttributeType();
		t.setUuid(uuid);
		t.setName(name);
		t.setMinOccurs(0);
		t.setMaxOccurs(1);
		t.setDatatypeClassname(FreeTextDatatype.class.getName());
		Context.getProviderService().saveProviderAttributeType(t);
	}

	Privilege privilege(String name) {
		UserService us = Context.getUserService();
		Privilege x = us.getPrivilege(name);
		return x != null ? x : us.savePrivilege(new Privilege(name, "x"));
	}

	Role role(String uuid, String name, String... privileges) {
		Role r = new Role(name, "x");
		if (uuid != null) {
			r.setUuid(uuid);
		}
		for (String p : privileges) {
			r.addPrivilege(privilege(p));
		}
		return Context.getUserService().saveRole(r);
	}

	void login(String name, Role role) {
		Person person = new Person();
		person.setGender("F");
		person.addName(new PersonName("Zz" + name, null, "Synthetic"));
		User u = new User(person);
		u.setUsername("it-" + name);
		u.addRole(role);
		Context.getUserService().createUser(u, PASSWORD);
	}

	void as(String name) {
		Context.logout();
		Context.authenticate(new UsernamePasswordCredentials("it-" + name, PASSWORD));
	}

	@BeforeEach
	public void world() throws Exception {
		gp = CredentialProviderSummaryTest.configJson(CredentialProviderSummaryTest.kb("attribute-types.json"));
		type(CredentialChecks.ORDERING_ATTRIBUTE_UUID, "Ordering Privileges");
		type(CredentialingService.CATEGORY_ATTRIBUTE_UUID, "Staff Category");
		type("a9e1c005-0000-4000-8000-000000000008", "Credential Status");
		// the persona roles (roles v13 uuids); the doctor role holds privileges the credentialer does not
		Role summary = role(null, "Application: Uses Patient Summary", "Get Patients", "Get Encounters");
		Role doctor = role(DOCTOR_ROLE, "Organizational: Doctor", "Add Orders", "Edit Orders", "Add Encounters");
		doctor.setInheritedRoles(new HashSet<Role>(Arrays.asList(summary)));
		Context.getUserService().saveRole(doctor);
		role(NURSE_ROLE, "Organizational: Nurse", "Add Observations");
		login("credentialer", role(null, "it-credentialer", CredentialingService.PRIV_VIEW, CredentialingService.PRIV_MANAGE));
		login("nurse", role(null, "it-nurse-reader", CredentialingService.PRIV_VIEW, "Get Patients"));
		// an existing staff member
		Person p = new Person();
		p.setGender("M");
		p.addName(new PersonName("Ada", null, "Okafor"));
		Context.getPersonService().savePerson(p);
		Provider existing = new Provider();
		existing.setPerson(p);
		existing.setIdentifier("AMRS-IT-0001");
		Context.getProviderService().saveProvider(existing);
		// the row add staff locks on (BUG-0438); on a server the Initializer writes it
		Context.getAdministrationService().saveGlobalProperty(new GlobalProperty(CredentialingConfig.GP, "it"));
		Context.flushSession();
		Context.clearSession();
		service = new CredentialingServiceImpl() {

			@Override
			protected String globalProperty(String name) {
				return CredentialingConfig.GP.equals(name) ? gp : null;
			}

			@Override
			protected String newPassword() {
				return nextPassword != null ? nextPassword : super.newPassword();
			}

			@Override
			protected <T> T asSystem(Callable<T> work) {
				daemonBlocks++;
				if (realDaemon) {
					return inCoreDaemonThread(() -> inTransaction(work));
				}
				return asDaemon(() -> inTransaction(work));
			}
		};
		CredentialingDao dao = new CredentialingDao() {

			@Override
			public void addHistory(CredentialHistory h) {
				history.add(h);
				if (beforeCommit != null && "username".equals(h.getField())) {
					beforeCommit.run();
				}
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

			@Override
			public List<Credential> getCredentials(Provider p) {
				return new ArrayList<Credential>();
			}
		};
		dao.setSessionFactory(dbSessions);
		service.setDao(dao);
	}

	@SuppressWarnings("unchecked")
	static ThreadLocal<Object> daemonLocal(String name) throws Exception {
		Field f = Daemon.class.getDeclaredField(name);
		f.setAccessible(true);
		return (ThreadLocal<Object>) f.get(null);
	}

	/** Runs {@code c} with core's daemon-thread marker set on this thread (see the class comment); always cleared. */
	static <T> T asDaemon(Callable<T> c) {
		try {
			daemonLocal("isDaemonThread").set(Boolean.TRUE);
			try {
				return c.call();
			}
			finally {
				daemonLocal("isDaemonThread").remove();
				daemonLocal("daemonThreadUser").remove();
			}
		}
		catch (RuntimeException e) {
			throw e;
		}
		catch (Exception e) {
			throw new IllegalStateException(e);
		}
	}

	/** What {@code Daemon.runInDaemonThread(callable, token)} runs once the module token is accepted. */
	@SuppressWarnings("unchecked")
	static <T> T inCoreDaemonThread(Callable<T> c) {
		try {
			Method m = Daemon.class.getDeclaredMethod("runInDaemonThreadInternal", Callable.class);
			m.setAccessible(true);
			return ((Future<T>) m.invoke(null, c)).get(60, TimeUnit.SECONDS);
		}
		catch (ExecutionException e) {
			throw e.getCause() instanceof RuntimeException ? (RuntimeException) e.getCause()
			        : new IllegalStateException(e.getCause());
		}
		catch (Exception e) {
			throw new IllegalStateException(e);
		}
	}

	@AfterEach
	public void dropCommittedRows() {
		if (committed) {
			deleteAllData(); // the next test loads the standard dataset again
		}
	}

	@AfterEach
	public void notDaemon() {
		assertFalse(Daemon.isDaemonThread(), "the daemon marker never outlives the block");
	}

	static boolean core29RoleGuard() {
		try {
			Class.forName("org.openmrs.api.db.hibernate.RoleWriteGuardListener");
			return true;
		}
		catch (ClassNotFoundException e) {
			return false;
		}
	}

	String row(String text, Object... values) {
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
		catch (Exception e) {
			throw new IllegalStateException(e);
		}
	}

	String counts() {
		Context.flushSession();
		return row("select (select count(*) from person), (select count(*) from provider), (select count(*) from users)");
	}

	NewStaffValues values() {
		NewStaffValues v = new NewStaffValues();
		v.givenName = "Zara";
		v.familyName = "Testwell";
		v.gender = "F";
		v.birthdate = LocalDate.of(1990, 2, 3);
		v.identifier = "AMRS-IT-0088";
		v.persona = "doctor";
		v.username = "zara.testwell";
		return v;
	}

	static String code(ValidationException e) {
		return e.getErrors().getGlobalError().getCode().replace(CredentialChecks.PREFIX, "");
	}

	@Test
	public void credentialer_createsPersonLoginAndProvider_oneRole_forcedChange_notCredentialed_signsIn() {
		as("credentialer");
		assertFalse(Context.hasPrivilege("Add Users"));
		assertFalse(Context.hasPrivilege("Add People"));
		assertFalse(Context.hasPrivilege("Manage Providers"));
		String before = counts();
		NewStaff s = service.addStaff(values());
		Context.flushSession();
		assertFalse(Context.hasPrivilege("Add Users"), "lent privileges are given back");
		assertFalse(Context.hasPrivilege("Add Orders"));
		String[] b = before.replace(";", "").split("\\|");
		assertEquals((Integer.parseInt(b[0]) + 1) + "|" + (Integer.parseInt(b[1]) + 1) + "|" + (Integer.parseInt(b[2]) + 1)
		        + "|;", counts(), "one person, one provider, one login");
		String person = s.provider.getPerson().getUuid();
		// all in the OpenMRS DB, linked by person
		assertEquals("AMRS-IT-0088|" + person + "|;", row("select pr.identifier, pe.uuid from provider pr"
		        + " join person pe on pe.person_id = pr.person_id where pr.uuid = ? and pr.retired = false",
		    s.provider.getUuid()));
		assertEquals("zara.testwell|" + person + "|;", row("select u.username, pe.uuid from users u"
		        + " join person pe on pe.person_id = u.person_id where u.uuid = ?", s.user.getUuid()));
		assertEquals("Zara|Testwell|F|1990-02-03|;", row("select n.given_name, n.family_name, pe.gender,"
		        + " cast(pe.birthdate as date) from person pe join person_name n on n.person_id = pe.person_id"
		        + " where pe.uuid = ?", person));
		// exactly the chosen role
		assertEquals("Organizational: Doctor|;", row("select ur.role from user_role ur join users u on"
		        + " u.user_id = ur.user_id where u.uuid = ?", s.user.getUuid()));
		assertEquals("true|;", row("select p.property_value from user_property p join users u on u.user_id = p.user_id"
		        + " where u.uuid = ? and p.property = ?", s.user.getUuid(), StaffAccounts.FORCE_PASSWORD_PROPERTY));
		assertTrue(row("select p.property_value from user_property p join users u on u.user_id = p.user_id"
		        + " where u.uuid = ? and p.property = ?", s.user.getUuid(), StaffAccounts.APPROVAL_PROPERTY)
		        .contains("it-credentialer"));
		// ordering starts off; category stored
		String attr = "select a.value_reference from provider_attribute a join provider p on p.provider_id ="
		        + " a.provider_id join provider_attribute_type t on t.provider_attribute_type_id = a.attribute_type_id"
		        + " where p.uuid = ? and t.uuid = ?";
		assertEquals("not_credentialed|;", row(attr, s.provider.getUuid(), CredentialChecks.ORDERING_ATTRIBUTE_UUID));
		assertEquals("Doctor|;", row(attr, s.provider.getUuid(), CredentialingService.CATEGORY_ATTRIBUTE_UUID));
		assertEquals("pending|;", row(attr, s.provider.getUuid(), "a9e1c005-0000-4000-8000-000000000008"));
		// 1.9.4: one daemon block; the caller (not the daemon user) is the creator of every row and in the history
		assertEquals(1, daemonBlocks);
		assertEquals("it-credentialer|it-credentialer|it-credentialer|it-credentialer|;", row("select"
		        + " (select c.username from users c where c.user_id = pe.creator),"
		        + " (select c.username from users c where c.user_id = n.creator),"
		        + " (select c.username from users c where c.user_id = u.creator),"
		        + " (select c.username from users c where c.user_id = pr.creator)"
		        + " from users u join person pe on pe.person_id = u.person_id join person_name n on n.person_id ="
		        + " pe.person_id join provider pr on pr.person_id = pe.person_id where u.uuid = ?", s.user.getUuid()));
		assertEquals("it-credentialer|;", row("select distinct (select c.username from users c where c.user_id ="
		        + " a.creator) from provider_attribute a join provider p on p.provider_id = a.provider_id where p.uuid = ?",
		    s.provider.getUuid()));
		for (CredentialHistory h : history) {
			assertEquals("it-credentialer", h.getChangedBy().getUsername(), h.getField());
		}
		Context.clearSession();
		Context.logout();
		authenticate(); // read back as admin (the credentialer has no Get Providers)
		Provider stored = Context.getProviderService().getProviderByUuid(s.provider.getUuid());
		assertEquals(CredentialChecks.STATE_NOT_CREDENTIALED, CredentialChecks.orderingState(stored));
		assertEquals(7, history.size()); // 5 "Added" rows + ordering + reason
		// the new login signs in with the temporary password and holds only its role's privileges
		String pw = s.temporaryPassword;
		assertNotNull(pw);
		Context.logout();
		Context.authenticate(new UsernamePasswordCredentials("zara.testwell", pw));
		assertTrue(Context.hasPrivilege("Add Orders"));
		assertTrue(Context.hasPrivilege("Get Patients"));
		assertFalse(Context.hasPrivilege(CredentialingService.PRIV_MANAGE));
		assertFalse(Context.hasPrivilege("Add Users"));
	}

	@Test
	public void adminRoles_refused_nothingWritten() {
		as("credentialer");
		String before = counts();
		for (String persona : new String[] { "super_admin", "System Developer", "admin" }) {
			NewStaffValues v = values();
			v.persona = persona;
			assertEquals("roleNotAllowed", code(assertThrows(ValidationException.class, () -> service.addStaff(v))));
		}
		// an allow-listed role that inherits an admin role on this server is refused too
		Context.logout();
		authenticate();
		Role nurse = Context.getUserService().getRoleByUuid(NURSE_ROLE);
		Role dev = Context.getUserService().getRole("System Developer");
		nurse.setInheritedRoles(new HashSet<Role>(Arrays.asList(dev != null ? dev : role(null, "System Developer"))));
		Context.getUserService().saveRole(nurse);
		Context.flushSession();
		as("credentialer");
		NewStaffValues v = values();
		v.persona = "nurse";
		assertEquals("roleNotAllowed", code(assertThrows(ValidationException.class, () -> service.addStaff(v))));
		assertEquals(before, counts());
	}

	@Test
	public void nurse403_signedOut401_nothingWritten() {
		as("nurse");
		String before = counts();
		assertThrows(APIAuthenticationException.class, () -> service.addStaff(values()));
		Context.logout();
		assertFalse(Context.isAuthenticated()); // the REST layer answers 401 for a signed-out caller
		assertThrows(APIAuthenticationException.class, () -> service.addStaff(values()));
		authenticate();
		assertEquals(before, counts());
	}

	@Test
	public void usernameClash_identifierClash_nameDuplicate_400() {
		as("credentialer");
		String before = counts();
		NewStaffValues taken = values();
		taken.username = "it-nurse";
		StaffAddException e = assertThrows(StaffAddException.class, () -> service.addStaff(taken));
		assertEquals("usernameTaken", code(e));
		assertEquals("zara.testwell", e.suggestion);
		NewStaffValues id = values();
		id.identifier = "amrs-it-0001";
		assertEquals("duplicateIdentifier", code(assertThrows(ValidationException.class, () -> service.addStaff(id))));
		NewStaffValues dup = values();
		dup.givenName = "ADA";
		dup.familyName = "okafor";
		dup.username = "ada.okafor";
		StaffAddException d = assertThrows(StaffAddException.class, () -> service.addStaff(dup));
		assertEquals("possibleDuplicate", code(d));
		assertEquals(1, d.duplicates.size());
		assertEquals(before, counts());
		dup.confirmDuplicate = true;
		NewStaff s = service.addStaff(dup);
		assertEquals("possibleDuplicateConfirmed", s.warnings.get(0).code);
		assertEquals("ada.okafor2", service.suggestUsername("Ada", "Okafor"));
	}

	@Test
	public void corePasswordRuleFailure_surfaces_soTheTransactionRollsBack() {
		as("credentialer");
		nextPassword = "short";
		ValidationException e = assertThrows(ValidationException.class, () -> service.addStaff(values()));
		assertEquals(CredentialingServiceImpl.CODE_SAVE_FAILED, code(e)); // 1.9.4: a contract code, not core's text
		assertFalse(e.getMessage().contains("short"));
	}

	/**
	 * Root cause of the 1.9.3 live failure (core 2.9 only): with Add Users and every privilege of the role lent as proxy
	 * privileges (what 1.9.3 did), core 2.9 still refuses, because its role-assignment check counts only the privileges
	 * of the caller's own roles. Core 2.8 accepted it (the 1.9.3 integration run).
	 */
	@Test
	public void core29_refusesTheLentPrivilegeWay() {
		Assumptions.assumeTrue(core29RoleGuard(), "core 2.9 role-assignment guard not in this core");
		as("credentialer");
		Role doctor = Context.getUserService().getRoleByUuid(DOCTOR_ROLE);
		List<String> lent = new ArrayList<String>(Arrays.asList("Add Users", "Get Users", "Get Roles", "Get People",
		    "Add People", "Get Global Properties"));
		lent.addAll(StaffAccounts.privilegesOf(doctor));
		for (String p : lent) {
			Context.addProxyPrivilege(p);
		}
		try {
			Person person = new Person();
			person.setGender("F");
			person.addName(new PersonName("Zzlent", null, "Synthetic"));
			Context.getPersonService().savePerson(person);
			User u = new User(person);
			u.setUsername("zz.lent");
			u.addRole(doctor);
			APIException e = assertThrows(APIException.class, () -> {
				Context.getUserService().createUser(u, PASSWORD);
				Context.flushSession();
			});
			assertTrue(e.getMessage().contains("User.you.must.have.privileges") || e.getMessage().contains("Add Orders"),
			    e.getMessage());
		}
		finally {
			for (String p : lent) {
				Context.removeProxyPrivilege(p);
			}
		}
	}

	/**
	 * Forced password change on real core: the flag reaches the session user, core's own password change does NOT clear
	 * it, the module's ForcePasswordAdvice (config.xml advice on UserService) does, in the database and on the session.
	 */
	@Test
	public void forcePassword_clearedByTheUsersOwnChange_viaTheModuleAdvice() {
		as("credentialer");
		NewStaff s = service.addStaff(values());
		Context.flushSession();
		String pw = s.temporaryPassword;
		Context.clearSession();
		Context.logout();
		Context.authenticate(new UsernamePasswordCredentials("zara.testwell", pw));
		String prop = "select p.property_value from user_property p join users u on u.user_id = p.user_id"
		        + " where u.username = 'zara.testwell' and p.property = 'forcePassword'";
		assertEquals("true", Context.getAuthenticatedUser().getUserProperty(ForcePasswordAdvice.FORCE_PASSWORD));
		// core alone: the password changes, the flag stays
		Context.getUserService().changePassword(pw, "Interim2345abc");
		Context.flushSession();
		assertEquals("true|;", row(prop));
		ForcePasswordAdvice advice = new ForcePasswordAdvice();
		Context.addAdvice(UserService.class, advice);
		try {
			Context.getUserService().changePassword("Interim2345abc", "NewPassw0rd99x");
			Context.flushSession();
		}
		finally {
			Context.removeAdvice(UserService.class, advice);
		}
		assertEquals("", row(prop));
		assertEquals("", Context.getAuthenticatedUser().getUserProperty(ForcePasswordAdvice.FORCE_PASSWORD));
		Context.logout();
		Context.authenticate(new UsernamePasswordCredentials("zara.testwell", "NewPassw0rd99x"));
		assertEquals("", Context.getAuthenticatedUser().getUserProperty(ForcePasswordAdvice.FORCE_PASSWORD));
		assertTrue(Context.hasPrivilege("Add Orders"));
	}

	// ── BUG-0438: two adds at the same moment (real daemon threads, real transactions, committed rows) ─────────

	void commitTheWorld() throws Exception {
		Context.flushSession();
		getConnection().commit();
		committed = true;
		realDaemon = true;
	}

	/** Both transactions stay open until the other one has written its login too (or 2 s have passed). */
	void overlap() {
		CountDownLatch both = new CountDownLatch(2);
		beforeCommit = () -> {
			both.countDown();
			try {
				both.await(2, TimeUnit.SECONDS);
			}
			catch (InterruptedException e) {
				Thread.currentThread().interrupt();
			}
		};
	}

	/** One request thread: own session, signed in as the credentialer. */
	Callable<NewStaff> request(NewStaffValues v) {
		return () -> {
			Context.openSession();
			try {
				synchronized (AddStaffTest.class) { // core writes a user property at the first sign-in; not what is tested
					Context.authenticate(new UsernamePasswordCredentials("it-credentialer", PASSWORD));
				}
				return service.addStaff(v);
			}
			finally {
				Context.closeSession();
			}
		};
	}

	static <T> List<T> atOnce(List<Callable<T>> calls) throws Exception {
		ExecutorService pool = Executors.newFixedThreadPool(calls.size());
		try {
			List<Future<T>> running = new ArrayList<Future<T>>();
			for (Callable<T> c : calls) {
				running.add(pool.submit(c));
			}
			List<T> out = new ArrayList<T>();
			for (Future<T> f : running) {
				out.add(f.get(60, TimeUnit.SECONDS));
			}
			return out;
		}
		finally {
			pool.shutdownNow();
		}
	}

	NewStaffValues person(String given, String family, String identifier) {
		NewStaffValues v = values();
		v.givenName = given;
		v.familyName = family;
		v.identifier = identifier;
		v.username = null;
		return v;
	}

	/** person, provider, users as committed (a new transaction is not needed: H2 reads committed rows). */
	int[] stored() {
		String[] c = row("select (select count(*) from person), (select count(*) from provider), (select count(*) from users)")
		        .replace(";", "").split("\\|");
		return new int[] { Integer.parseInt(c[0]), Integer.parseInt(c[1]), Integer.parseInt(c[2]) };
	}

	void assertAdded(int[] before, int n) {
		int[] now = stored();
		for (int i = 0; i < 3; i++) {
			assertEquals(before[i] + n, now[i], "person / provider / users, index " + i);
		}
	}

	String systemId(NewStaff s) {
		return row("select system_id from users where uuid = ?", s.user.getUuid()).replace("|;", "");
	}

	void assertSignsIn(NewStaff s) {
		Context.logout();
		Context.authenticate(new UsernamePasswordCredentials(s.user.getUsername(), s.temporaryPassword));
		Context.logout();
		authenticate();
	}

	@Test
	public void bug0438_twoAddsAtOnce_getDifferentSystemIds_andBothLoginsCanBeRetired() throws Exception {
		commitTheWorld();
		int[] before = stored();
		overlap();
		List<NewStaff> s = atOnce(Arrays.asList(request(person("Zoe", "Alphaone", "AMRS-IT-0438")),
		    request(person("Yan", "Betatwo", "AMRS-IT-0439"))));
		assertAdded(before, 2);
		assertNotEquals(systemId(s.get(0)), systemId(s.get(1)), "system ids");
		assertNotNull(s.get(0).temporaryPassword);
		assertNotNull(s.get(1).temporaryPassword);
		assertNotEquals(s.get(0).temporaryPassword, s.get(1).temporaryPassword);
		for (NewStaff x : s) {
			assertSignsIn(x);
			// the live symptom: "Username ... or system id ... is already in use"
			Context.getUserService().retireUser(Context.getUserService().getUserByUuid(x.user.getUuid()), "left");
			Context.flushSession();
		}
		assertEquals("", row("select system_id from users group by system_id having count(*) > 1"));
	}

	@Test
	public void bug0438_twoAddsAtOnce_sameUsername_theSecondIsRefused() throws Exception {
		commitTheWorld();
		int[] before = stored();
		overlap();
		NewStaffValues a = person("Zoe", "Alphaone", "AMRS-IT-0438");
		NewStaffValues b = person("Zoe", "Alphaone", "AMRS-IT-0439");
		a.confirmDuplicate = true;
		b.confirmDuplicate = true;
		List<Object> r = atOnce(Arrays.asList(resultOrRefusal(a), resultOrRefusal(b)));
		int added = 0;
		for (Object x : r) {
			if (x instanceof NewStaff) {
				added++;
				assertSignsIn((NewStaff) x);
			} else {
				assertEquals("usernameTaken", x);
			}
		}
		assertEquals(1, added, "the second one is told to take another username");
		assertAdded(before, 1);
		assertEquals("", row("select username from users where username is not null group by username having count(*) > 1"));
	}

	@Test
	public void bug0438_sameClientUuidAtOnce_oneStaffMember_passwordReturnedOnce() throws Exception {
		commitTheWorld();
		int[] before = stored();
		overlap();
		NewStaffValues a = person("Zoe", "Alphaone", "AMRS-IT-0438");
		a.uuid = "0438aaaa-0000-4000-8000-000000000001";
		NewStaffValues b = person("Zoe", "Alphaone", "AMRS-IT-0438");
		b.uuid = a.uuid;
		List<NewStaff> s = atOnce(Arrays.asList(request(a), request(b)));
		assertAdded(before, 1);
		assertEquals(1, (s.get(0).temporaryPassword == null ? 0 : 1) + (s.get(1).temporaryPassword == null ? 0 : 1));
		assertNotEquals(s.get(0).created, s.get(1).created);
		assertSignsIn(s.get(0).created ? s.get(0) : s.get(1));
	}

	/** Core's own POST /user does not take the module's lock: the two number ranges must not meet. */
	@Test
	public void bug0438_coreUserCreatedDuringAnAdd_hasAnotherSystemId() throws Exception {
		commitTheWorld();
		String[] core = new String[1];
		beforeCommit = () -> {
			try {
				core[0] = atOnce(Arrays.<Callable<String>> asList(() -> inCoreDaemonThread(() -> {
					Person p = new Person();
					p.setGender("F");
					p.addName(new PersonName("Zzcore", null, "Synthetic"));
					User u = new User(p);
					u.setUsername("it-core-user");
					return Context.getUserService().createUser(u, PASSWORD).getSystemId();
				}))).get(0);
			}
			catch (Exception e) {
				throw new IllegalStateException(e);
			}
		};
		NewStaff s = atOnce(Arrays.asList(request(person("Zoe", "Alphaone", "AMRS-IT-0438")))).get(0);
		assertNotNull(core[0]);
		assertNotEquals(core[0], systemId(s));
		assertEquals("", row("select system_id from users group by system_id having count(*) > 1"));
	}

	@Test
	public void bug0438_failureAfterEveryWrite_leavesNoPersonProviderOrLogin_andARetryWorks() throws Exception {
		commitTheWorld();
		int[] before = stored();
		beforeCommit = () -> {
			throw new APIException("synthetic failure before the commit");
		};
		NewStaffValues v = person("Zoe", "Alphaone", "AMRS-IT-0438");
		v.uuid = "0438aaaa-0000-4000-8000-000000000002";
		assertEquals(CredentialingServiceImpl.CODE_SAVE_FAILED, atOnce(Arrays.asList(resultOrRefusal(v))).get(0));
		assertAdded(before, 0);
		beforeCommit = null;
		NewStaff s = atOnce(Arrays.asList(request(v))).get(0);
		assertTrue(s.created);
		assertAdded(before, 1);
		assertSignsIn(s);
	}

	Callable<Object> resultOrRefusal(NewStaffValues v) {
		return () -> {
			try {
				return request(v).call();
			}
			catch (ValidationException e) {
				return code(e);
			}
		};
	}
}

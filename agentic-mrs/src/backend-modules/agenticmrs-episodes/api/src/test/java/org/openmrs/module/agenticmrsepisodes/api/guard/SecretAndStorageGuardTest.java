/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.guard;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.File;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.openmrs.GlobalProperty;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.AdministrationService;
import org.openmrs.api.UserService;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService;
import org.openmrs.module.agenticmrsepisodes.api.secret.UserSecretService;
import org.openmrs.module.agenticmrsepisodes.api.session.SecretUserProperties;

/**
 * 1.8.2: SecretUserPropertyGuard (SEC-1786: a save that silently drops the stored Nostr secret key keeps it; an
 * explicit removal and a new value pass) and StorageDirGuard (SEC-1782: the credential folder GP only inside the app
 * data dir, on every GP save path). Synthetic values only.
 */
public class SecretAndStorageGuardTest {

	@Rule
	public TemporaryFolder tmp = new TemporaryFolder();

	static final String NSEC = SecretUserProperties.NSEC;

	/** The module table agenticmrs_user_secret: user id → key. */
	final Map<Integer, String> table = new HashMap<Integer, String>();

	/** Old core copies still in user_property (changeset -39 not approved yet): user id → value. */
	final Map<Integer, String> copies = new HashMap<Integer, String>();

	User me = new User(7);

	boolean editUsers;

	final SecretUserPropertyGuard secret = new SecretUserPropertyGuard() {

		@Override
		protected UserSecretService secrets() {
			return new UserSecretService() {

				@Override
				public String getSecret(Integer userId, String kind) {
					return table.get(userId);
				}

				@Override
				public void setSecret(Integer userId, String kind, String value) {
					assertEquals(UserSecretService.KIND_NOSTR_NSEC, kind);
					if (value == null || value.trim().isEmpty()) {
						table.remove(userId);
					} else {
						table.put(userId, value);
					}
				}

				@Override
				public boolean removeSecret(Integer userId, String kind) {
					return table.remove(userId) != null;
				}

				@Override
				public String getUserPropertyCopy(Integer userId) {
					return copies.get(userId);
				}

				@Override
				public void onStartup() {
				}

				@Override
				public void onShutdown() {
				}
			};
		}

		@Override
		protected User authenticatedUser() {
			return me;
		}

		@Override
		protected boolean canEditUsers() {
			return editUsers;
		}
	};

	static User user(int id, String... kv) {
		User u = new User(id);
		for (int i = 0; i + 1 < kv.length; i += 2) {
			u.setUserProperty(kv[i], kv[i + 1]);
		}
		return u;
	}

	int call(String method, Class<?>[] types, Object... args) throws Throwable {
		AtomicInteger n = new AtomicInteger();
		secret.invoke(Invocations.of(Invocations.method(UserService.class, method, types), args, n));
		return n.get();
	}

	// ── 1.8.3 SecretUserPropertyGuard (SEC-1790 / SEC-1798): the key never reaches user_property ────────────────

	@Test
	public void saveUser_withTheKey_movesItToTheModuleTable_restIsSaved() throws Throwable {
		User u = user(8, NSEC, "nsec1seedsynthetic", "defaultLocale", "en"); // seed_nostr.py POST /user/{uuid}
		assertEquals(1, call("saveUser", new Class<?>[] { User.class }, u));
		assertFalse(u.getUserProperties().containsKey(NSEC));
		assertEquals("en", u.getUserProperties().get("defaultLocale"));
		assertEquals("nsec1seedsynthetic", table.get(8));
	}

	@Test
	public void saveUser_withoutTheKey_leavesTheTableAlone() throws Throwable {
		table.put(7, "nsec1stored");
		User u = user(7, "defaultLocale", "en"); // a client posted back a map (the key is not in it any more)
		assertEquals(1, call("saveUser", new Class<?>[] { User.class }, u));
		assertFalse(u.getUserProperties().containsKey(NSEC));
		assertEquals("nsec1stored", table.get(7));
	}

	// ── 1.8.4: -39 not approved yet, the old user_property copies stay ───────────────────────────────────────────

	@Test
	public void saveUser_postedBackMapWithoutTheKey_keepsTheOldCopy_noImplicitDelete() throws Throwable {
		copies.put(7, "nsec1oldcopy");
		table.put(7, "nsec1oldcopy");
		User u = user(7, "defaultLocale", "en"); // REST POST /user/{uuid} with the redacted map
		assertEquals(1, call("saveUser", new Class<?>[] { User.class }, u));
		assertEquals("copy put back, so core does not delete the row", "nsec1oldcopy", u.getUserProperties().get(NSEC));
		assertEquals("en", u.getUserProperties().get("defaultLocale"));
		assertEquals("nsec1oldcopy", table.get(7));
	}

	@Test
	public void saveUser_loadedUserCarryingTheOldCopy_neverOverwritesANewerKey() throws Throwable {
		copies.put(7, "nsec1oldcopy");
		table.put(7, "nsec1newerkey"); // the owner set a new key through me/userproperty after the move
		User u = user(7, NSEC, "nsec1oldcopy", "defaultLocale", "fr"); // core loaded the user (account tool: roles only)
		assertEquals(1, call("saveUser", new Class<?>[] { User.class }, u));
		assertEquals("nsec1newerkey", table.get(7));
		assertEquals("unchanged copy left for -39", "nsec1oldcopy", u.getUserProperties().get(NSEC));
	}

	@Test
	public void saveUser_newValueOverAnOldCopy_isARealWrite_goesToTheTable() throws Throwable {
		copies.put(8, "nsec1oldcopy");
		table.put(8, "nsec1oldcopy");
		User u = user(8, NSEC, " nsec1reseeded ");
		assertEquals(1, call("saveUser", new Class<?>[] { User.class }, u));
		assertEquals(" nsec1reseeded ", table.get(8)); // the service trims (UserSecretDaoTest)
		assertFalse(u.getUserProperties().containsKey(NSEC));
	}

	@Test
	public void saveUser_sameValueModuloSpaces_isTheOldCopy() throws Throwable {
		copies.put(8, "nsec1oldcopy");
		User u = user(8, NSEC, "nsec1oldcopy ");
		assertEquals(1, call("saveUser", new Class<?>[] { User.class }, u));
		assertNull(table.get(8));
		assertTrue(u.getUserProperties().containsKey(NSEC));
	}

	@Test
	public void createUser_unsavedUser_hasNoOldCopy_keyGoesToTable() throws Throwable {
		copies.put(null, "never read");
		User u = new User();
		u.setUserProperty(NSEC, "nsec1new");
		AtomicInteger n = new AtomicInteger();
		// createUser(user, password): the saved user comes back with an id
		User saved = new User(11);
		secret.invoke(Invocations.of(Invocations.method(UserService.class, "createUser", User.class, String.class),
		    new Object[] { u, "Synthetic-pass-1" }, n, saved));
		assertEquals(1, n.get());
		assertFalse(u.getUserProperties().containsKey(NSEC));
		assertEquals("nsec1new", table.get(11));
	}

	@Test
	public void setUserProperty_own_storedInTable_coreNotCalled_otherUserNeedsEditUsers() throws Throwable {
		User mine = user(7);
		assertEquals(0, call("setUserProperty", new Class<?>[] { User.class, String.class, String.class }, mine, NSEC,
		    "nsec1mine"));
		assertEquals("nsec1mine", table.get(7));
		assertFalse(mine.getUserProperties().containsKey(NSEC));
		try {
			call("setUserProperty", new Class<?>[] { User.class, String.class, String.class }, user(9), NSEC, "nsec1x");
			fail("another user's key without Edit Users");
		}
		catch (APIAuthenticationException expected) {}
		assertNull(table.get(9));
		editUsers = true;
		call("setUserProperty", new Class<?>[] { User.class, String.class, String.class }, user(9), NSEC, "nsec1x");
		assertEquals("nsec1x", table.get(9));
		assertEquals("other keys pass to core", 1,
		    call("setUserProperty", new Class<?>[] { User.class, String.class, String.class }, mine, "defaultLocale", "fr"));
	}

	@Test
	public void removeUserProperty_ofTheKey_removesFromTable() throws Throwable {
		table.put(7, "nsec1old");
		assertEquals(0, call("removeUserProperty", new Class<?>[] { User.class, String.class }, user(7, NSEC, "nsec1old"), NSEC));
		assertNull(table.get(7));
		try {
			call("removeUserProperty", new Class<?>[] { User.class, String.class }, user(9), NSEC);
			fail();
		}
		catch (APIAuthenticationException expected) {}
	}

	@Test
	public void saveUserProperties_andSaveUserProperty_ownKey_movedOut() throws Throwable {
		Map<String, String> in = new HashMap<String, String>();
		in.put("defaultLocale", "fr");
		in.put(NSEC, "nsec1own");
		Object[] args = new Object[] { in };
		AtomicInteger n = new AtomicInteger();
		secret.invoke(Invocations.of(Invocations.method(UserService.class, "saveUserProperties", Map.class), args, n));
		assertEquals(1, n.get());
		@SuppressWarnings("unchecked")
		Map<String, String> passed = (Map<String, String>) args[0];
		assertFalse(passed.containsKey(NSEC));
		assertEquals("fr", passed.get("defaultLocale"));
		assertEquals("nsec1own", table.get(7));
		assertEquals(0, call("saveUserProperty", new Class<?>[] { String.class, String.class }, NSEC, "nsec1two"));
		assertEquals("nsec1two", table.get(7));
		assertEquals(1, call("saveUserProperties", new Class<?>[] { Map.class }, Collections.singletonMap("a", "b")));
	}

	@Test
	public void isSecret() {
		for (String k : new String[] { NSEC, "x.secret", "apiToken", "smtp.password", "my.privateKey" }) {
			assertTrue(k, SecretUserProperties.isSecret(k));
		}
		for (String k : new String[] { "defaultLocation", "defaultLocale", "agenticmrs.authEpoch", "lastLoginTimestamp",
		        "agenticmrs.defaultSupervisor", null }) {
			assertFalse(String.valueOf(k), SecretUserProperties.isSecret(k));
		}
	}

	// ── StorageDirGuard ────────────────────────────────────────────────────────────────────────────────────────

	File base;

	StorageDirGuard storage() throws Exception {
		base = tmp.newFolder("appdata");
		return new StorageDirGuard() {

			@Override
			protected File appDataDir() {
				return base;
			}
		};
	}

	static final String GP = CredentialingService.GP_STORAGE_DIR;

	int run(StorageDirGuard g, String method, Class<?>[] types, Object... args) throws Throwable {
		AtomicInteger n = new AtomicInteger();
		g.invoke(Invocations.of(Invocations.method(AdministrationService.class, method, types), args, n));
		return n.get();
	}

	@Test
	public void storageGp_outsideRefused_onEverySavePath() throws Throwable {
		StorageDirGuard g = storage();
		String outside = tmp.newFolder("elsewhere").getPath();
		Object[][] calls = { { "saveGlobalProperty", new Class<?>[] { GlobalProperty.class }, new GlobalProperty(GP, outside) },
		        { "setGlobalProperty", new Class<?>[] { String.class, String.class }, GP, outside },
		        { "updateGlobalProperty", new Class<?>[] { String.class, String.class }, GP, "/tmp" },
		        { "saveGlobalProperties", new Class<?>[] { List.class },
		                Arrays.asList(new GlobalProperty("other", "x"), new GlobalProperty(GP, base.getPath())) } };
		for (Object[] c : calls) {
			try {
				run(g, (String) c[0], (Class<?>[]) c[1], Arrays.copyOfRange(c, 2, c.length));
				fail(String.valueOf(c[0]));
			}
			catch (ValidationException expected) {
				assertTrue(expected.getMessage().contains(GP));
			}
		}
	}

	@Test
	public void storageGp_insideOrEmpty_andOtherGps_pass() throws Throwable {
		StorageDirGuard g = storage();
		Class<?>[] two = { String.class, String.class };
		assertEquals(1, run(g, "setGlobalProperty", two, GP, new File(base, "agenticmrs/credentials").getPath()));
		assertEquals(1, run(g, "setGlobalProperty", two, GP, "docs"));
		assertEquals(1, run(g, "setGlobalProperty", two, GP, ""));
		assertEquals(1, run(g, "setGlobalProperty", two, GP, null));
		assertEquals(1, run(g, "setGlobalProperty", two, "some.other.gp", "/etc"));
		assertNull(null);
	}
}

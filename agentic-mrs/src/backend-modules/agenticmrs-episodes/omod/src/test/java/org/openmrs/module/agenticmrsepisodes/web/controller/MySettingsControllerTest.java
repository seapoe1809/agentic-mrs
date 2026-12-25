/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.List;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

import org.junit.Test;
import org.openmrs.Person;
import org.openmrs.Provider;
import org.openmrs.ProviderAttribute;
import org.openmrs.ProviderAttributeType;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ObjectNotFoundException;
import org.springframework.web.bind.annotation.ExceptionHandler;

/** TASK-0058: own user property (whitelist) + own npub, acting only on the authenticated user. */
public class MySettingsControllerTest {

	private static final String TYPE = MySettingsController.DEFAULT_NOSTR_ATTR;

	private static final String NPUB = Bech32.encode("npub", bytes(7));

	private static final String NSEC = Bech32.encode("nsec", bytes(9));

	private final List<String> calls = new ArrayList<String>();

	private final Person myPerson = person(10, "person-me");

	private final Person otherPerson = person(20, "person-other");

	private final User me = user(1, myPerson);

	private final ProviderAttributeType type = new ProviderAttributeType();

	private final List<Provider> providersInDb = new ArrayList<Provider>();

	private User signedIn = me;

	/** 1.8.3: the module secret table (user id → key). */
	private final java.util.Map<Integer, String> secrets = new java.util.HashMap<Integer, String>();

	private final MySettingsController controller = new MySettingsController() {

		@Override
		protected User currentUser() {
			if (signedIn == null) {
				return super.currentUser(); // real check: no user context → 401
			}
			return signedIn;
		}

		@Override
		protected void storeUserProperty(User user, String key, String value) {
			calls.add("prop:" + user.getUserId() + ":" + key + ":" + (value == null ? "<removed>" : "set"));
		}

		@Override
		protected String ownSecret(User user) {
			return secrets.get(user.getUserId());
		}

		@Override
		protected void storeSecret(User user, String value) {
			calls.add("secret:" + user.getUserId() + ":" + (value == null ? "<removed>" : "set"));
			if (value == null) {
				secrets.remove(user.getUserId());
			} else {
				secrets.put(user.getUserId(), value);
			}
		}

		@Override
		protected String npubTypeUuid() {
			return TYPE;
		}

		@Override
		protected ProviderAttributeType npubType(String uuid) {
			return TYPE.equals(uuid) ? type : null;
		}

		@Override
		protected Collection<Provider> providersOf(Person person) {
			calls.add("providersOf:" + person.getUuid());
			List<Provider> out = new ArrayList<Provider>();
			for (Provider p : providersInDb) {
				if (p.getPerson() != null && person.getUuid().equals(p.getPerson().getUuid())) {
					out.add(p);
				}
			}
			return out;
		}

		@Override
		protected void saveProvider(Provider p) {
			calls.add("save:" + p.getUuid());
		}
	};

	{
		type.setUuid(TYPE);
		type.setRetired(false);
	}

	// ── user property ────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void userProperty_whitelistedKeysAreSetOnTheSignedInUser() {
		SimpleObject r = controller.setUserProperty(body("key", "defaultLocation", "value", "44c3efb0-2583-4c80-a79e-1f756a03c0a1"));
		assertEquals("defaultLocation", r.get("key"));
		assertEquals(Boolean.TRUE, r.get("set"));
		controller.setUserProperty(body("key", "defaultLocale", "value", "en_GB"));
		SimpleObject n = controller.setUserProperty(body("key", "agenticmrs.nostr.nsec", "value", NSEC));
		assertFalse("secret value is never echoed", n.containsKey("value"));
		controller.setUserProperty(body("key", "defaultLocation", "value", " "));
		assertEquals("[prop:1:defaultLocation:set, prop:1:defaultLocale:set, secret:1:set,"
		        + " prop:1:defaultLocation:<removed>]",
		    calls.toString());
	}

	@Test
	public void userProperty_otherKeysAre400() {
		for (String key : new String[] { "loginAttempts", "lastLoginTimestamp", "forcePassword", "defaultlocation",
		        "agenticmrs.nostr.npub", "", null }) {
			assert400(() -> controller.setUserProperty(body("key", key, "value", "x")));
		}
		assertTrue(calls.isEmpty());
	}

	@Test
	public void userProperty_badValuesAre400() {
		assert400(() -> controller.setUserProperty(body("key", "defaultLocation", "value", "x'; drop table users;--")));
		assert400(() -> controller.setUserProperty(body("key", "defaultLocale", "value", "english please")));
		assert400(() -> controller.setUserProperty(body("key", "agenticmrs.nostr.nsec", "value", NPUB))); // wrong prefix
		assert400(() -> controller.setUserProperty(body("key", "agenticmrs.nostr.nsec", "value", "nsec1abc")));
		SimpleObject notString = new SimpleObject();
		notString.add("key", "defaultLocale");
		notString.add("value", 5);
		assert400(() -> controller.setUserProperty(notString));
		assertTrue(calls.isEmpty());
	}

	@Test
	public void userProperty_otherUsersDataIsUntouchable() {
		// no field may name a user: any extra field is 400, and the write always goes to the signed-in user
		assert400(() -> controller.setUserProperty(body("key", "defaultLocale", "value", "fr", "user", "other-user-uuid")));
		assert400(() -> controller.setUserProperty(body("key", "defaultLocale", "value", "fr", "uuid", "other-user-uuid")));
		assertTrue(calls.isEmpty());
		signedIn = user(2, otherPerson);
		controller.setUserProperty(body("key", "defaultLocale", "value", "fr"));
		assertEquals("[prop:2:defaultLocale:set]", calls.toString());
	}

	@Test
	public void unauthenticated_is401_andNothingIsWritten() throws Exception {
		signedIn = null;
		try {
			controller.setUserProperty(body("key", "defaultLocale", "value", "fr"));
			fail("expected APIAuthenticationException");
		}
		catch (APIAuthenticationException expected) {
			// APIAuthenticationException is routed to the webservices.rest base handler (401 when not signed in).
			// Calling it needs a running OpenMRS Context (RestConstants static GP lookup), so the unit test checks
			// the mapping; the live 401 is covered by the deploy smoke test.
			Method h = MySettingsController.class.getMethod("apiAuthenticationExceptionHandler", Exception.class,
			    HttpServletRequest.class, HttpServletResponse.class);
			ExceptionHandler eh = h.getAnnotation(ExceptionHandler.class);
			assertArrayEquals(new Class<?>[] { APIAuthenticationException.class }, eh.value());
		}
		try {
			controller.setNpub(body("npub", NPUB));
			fail("expected APIAuthenticationException");
		}
		catch (APIAuthenticationException expected) {
			// ok
		}
		assertTrue(calls.isEmpty());
	}

	// ── npub ─────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void npub_addedOnOwnProviderOnly() {
		Provider mine = provider("prov-me", myPerson);
		Provider theirs = provider("prov-other", otherPerson);
		providersInDb.addAll(Arrays.asList(mine, theirs));
		SimpleObject r = controller.setNpub(body("npub", NPUB, "attributeType", TYPE));
		assertEquals(NPUB, r.get("npub"));
		assertEquals(Arrays.asList("prov-me"), r.get("providers"));
		assertEquals(Integer.valueOf(1), r.get("updated"));
		assertEquals(NPUB, mine.getActiveAttributes(type).get(0).getValueReference());
		assertTrue(theirs.getActiveAttributes().isEmpty());
		assertEquals("[providersOf:person-me, save:prov-me]", calls.toString());
	}

	@Test
	public void npub_replacesExistingInPlace_andSameValueIsNoOp() {
		Provider mine = provider("prov-me", myPerson);
		ProviderAttribute old = new ProviderAttribute();
		old.setAttributeType(type);
		old.setValueReferenceInternal(Bech32.encode("npub", bytes(1)));
		mine.addAttribute(old);
		providersInDb.add(mine);
		controller.setNpub(body("npub", NPUB.toUpperCase()));
		assertEquals(1, mine.getActiveAttributes(type).size());
		assertEquals(NPUB, old.getValueReference());
		SimpleObject again = controller.setNpub(body("npub", NPUB));
		assertEquals(Integer.valueOf(0), again.get("updated"));
		assertEquals("[providersOf:person-me, save:prov-me, providersOf:person-me]", calls.toString());
	}

	@Test
	public void npub_providerOfAnotherPersonIsNeverSaved_evenIfReturned() {
		Provider imposter = provider("prov-other", otherPerson);
		MySettingsController leaky = new MySettingsController() {

			@Override
			protected User currentUser() {
				return me;
			}

			@Override
			protected String npubTypeUuid() {
				return TYPE;
			}

			@Override
			protected ProviderAttributeType npubType(String uuid) {
				return type;
			}

			@Override
			protected Collection<Provider> providersOf(Person person) {
				return Arrays.asList(imposter); // a buggy lookup must not leak a write
			}

			@Override
			protected void saveProvider(Provider p) {
				calls.add("save:" + p.getUuid());
			}
		};
		try {
			leaky.setNpub(body("npub", NPUB));
			fail("expected 404");
		}
		catch (ObjectNotFoundException expected) {
			// ok
		}
		assertTrue(imposter.getActiveAttributes().isEmpty());
		assertTrue(calls.isEmpty());
	}

	@Test
	public void npub_badInputIs400() {
		providersInDb.add(provider("prov-me", myPerson));
		String badChecksum = NPUB.substring(0, NPUB.length() - 1) + (NPUB.endsWith("q") ? "p" : "q");
		String mixedCase = NPUB.substring(0, 10).toUpperCase() + NPUB.substring(10);
		for (String bad : new String[] { null, "", "hello", NSEC, badChecksum, mixedCase, "npub1",
		        Bech32.encode("npub", new byte[31]), "7e7e9c42a91bfef19fa929e5fda1b72e0ebc1a4c1141673e2794234d86addf4e" }) {
			assert400(() -> controller.setNpub(body("npub", bad)));
		}
		assert400(() -> controller.setNpub(body("npub", NPUB, "attributeType", "a9e1c005-0000-4000-8000-000000000001")));
		assert400(() -> controller.setNpub(body("npub", NPUB, "provider", "prov-other")));
		assert400(() -> controller.setNpub(body("npub", NPUB, "value", NPUB)));
		assertTrue(calls.isEmpty());
	}

	@Test
	public void npub_noProviderIs404() {
		try {
			controller.setNpub(body("npub", NPUB));
			fail("expected 404");
		}
		catch (ObjectNotFoundException expected) {
			// ok
		}
	}

	// ── bech32 ───────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void bech32_nip19SpecVector() {
		// NIP-19 example key pair (public test vector, not a real identity)
		byte[] pub = hex("7e7e9c42a91bfef19fa929e5fda1b72e0ebc1a4c1141673e2794234d86addf4e");
		assertEquals("npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg", Bech32.encode("npub", pub));
		assertArrayEquals(pub, Bech32.decode("npub", "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg"));
		assertNull(Bech32.decode("nsec", "npub10elfcs4fr0l0r8af98jlmgdh9c8tcxjvz9qkw038js35mp4dma8qzvjptg"));
		assertArrayEquals(bytes(9), Bech32.decode("nsec", NSEC));
	}

	// ── helpers ──────────────────────────────────────────────────────────────────────────────────────────────

	private interface Call {

		void run();
	}

	private static void assert400(Call c) {
		try {
			c.run();
			fail("expected 400");
		}
		catch (IllegalRequestException expected) {
			// ok
		}
	}

	private static SimpleObject body(Object... kv) {
		SimpleObject o = new SimpleObject();
		for (int i = 0; i < kv.length; i += 2) {
			o.add((String) kv[i], kv[i + 1]);
		}
		return o;
	}

	private static Person person(int id, String uuid) {
		Person p = new Person(id);
		p.setUuid(uuid);
		return p;
	}

	private static User user(int id, Person p) {
		User u = new User(id);
		u.setPerson(p);
		return u;
	}

	private static Provider provider(String uuid, Person p) {
		Provider pr = new Provider();
		pr.setUuid(uuid);
		pr.setPerson(p);
		pr.setRetired(false);
		return pr;
	}

	private static byte[] bytes(int seed) {
		byte[] b = new byte[32];
		for (int i = 0; i < 32; i++) {
			b[i] = (byte) (seed * 31 + i * 7);
		}
		return b;
	}

	private static byte[] hex(String s) {
		byte[] out = new byte[s.length() / 2];
		for (int i = 0; i < out.length; i++) {
			out[i] = (byte) Integer.parseInt(s.substring(2 * i, 2 * i + 2), 16);
		}
		return out;
	}

	// ── 1.8.2 (SEC-1786): own-only reads; the secret key only from messaging-key, no-store ────────────────────

	@Test
	public void messagingKey_ownOnly_noStore() {
		secrets.put(me.getUserId(), NSEC);
		org.springframework.mock.web.MockHttpServletResponse res = new org.springframework.mock.web.MockHttpServletResponse();
		SimpleObject out = controller.messagingKey(res);
		assertEquals(NSEC, out.get("nsec"));
		assertEquals(Boolean.TRUE, out.get("set"));
		assertEquals("no-store", res.getHeader("Cache-Control"));
		signedIn = user(2, otherPerson);
		SimpleObject other = controller.messagingKey(new org.springframework.mock.web.MockHttpServletResponse());
		assertNull("another user gets their own (none), never mine", other.get("nsec"));
		assertEquals(Boolean.FALSE, other.get("set"));
		signedIn = null;
		try {
			controller.messagingKey(new org.springframework.mock.web.MockHttpServletResponse());
			org.junit.Assert.fail();
		}
		catch (APIAuthenticationException expected) {}
	}

	@Test
	public void getUserProperty_allowListOnly() {
		me.setUserProperty("defaultLocation", "loc-1");
		me.setUserProperty(MySettingsController.NSEC_PROPERTY, NSEC);
		org.springframework.mock.web.MockHttpServletResponse res = new org.springframework.mock.web.MockHttpServletResponse();
		SimpleObject out = controller.getUserProperty("defaultLocation", res);
		assertEquals("defaultLocation", out.get("key"));
		assertEquals("loc-1", out.get("value"));
		assertEquals("no-store", res.getHeader("Cache-Control"));
		assertNull(controller.getUserProperty("defaultLocale", null).get("value"));
		for (String bad : new String[] { MySettingsController.NSEC_PROPERTY, "lastLoginTimestamp", "", null }) {
			try {
				controller.getUserProperty(bad, null);
				org.junit.Assert.fail(bad);
			}
			catch (IllegalRequestException expected) {}
		}
	}

	// ── 1.8.3 (SEC-1790 / SEC-1798): the key lives in the module table, not in user_property ─────────────────────

	@Test
	public void messagingKey_readsTheModuleTable_notTheUserProperty() {
		me.setUserProperty(MySettingsController.NSEC_PROPERTY, NSEC); // a stale user property is never served
		assertNull(controller.messagingKey(new org.springframework.mock.web.MockHttpServletResponse()).get("nsec"));
		secrets.put(me.getUserId(), NSEC);
		assertEquals(NSEC, controller.messagingKey(new org.springframework.mock.web.MockHttpServletResponse()).get("nsec"));
	}

	@Test
	public void phoneSavePath_samePostContract_goesToTheModuleTable_removalToo() {
		SimpleObject r = controller.setUserProperty(body("key", "agenticmrs.nostr.nsec", "value", NSEC));
		assertEquals("agenticmrs.nostr.nsec", r.get("key"));
		assertEquals(Boolean.TRUE, r.get("set"));
		assertFalse(r.containsKey("value"));
		assertEquals(NSEC, secrets.get(me.getUserId()));
		assertFalse("never a user property", calls.toString().contains("prop:1:agenticmrs.nostr.nsec"));
		controller.setUserProperty(body("key", "agenticmrs.nostr.nsec", "value", ""));
		assertNull(secrets.get(me.getUserId()));
		assertEquals("[secret:1:set, secret:1:<removed>]", calls.toString());
	}
}

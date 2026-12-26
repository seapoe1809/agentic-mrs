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

import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.ProviderAttribute;
import org.openmrs.ProviderAttributeType;
import org.openmrs.Role;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.UsernamePasswordCredentials;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.customdatatype.datatype.FreeTextDatatype;
import org.openmrs.module.agenticmrsepisodes.api.secret.Bech32;
import org.openmrs.module.agenticmrsepisodes.api.secret.MessagingKeyService;
import org.openmrs.module.agenticmrsepisodes.api.secret.MessagingKeyService.KeyState;
import org.openmrs.module.agenticmrsepisodes.api.secret.MessagingKeyServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.secret.NostrKeys;
import org.openmrs.module.agenticmrsepisodes.api.secret.UserSecretDao;
import org.openmrs.module.agenticmrsepisodes.web.controller.MessagingStaffController;
import org.openmrs.module.agenticmrsepisodes.web.controller.MySettingsController;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.v1_0.controller.jupiter.RestControllerTestUtils;
import org.openmrs.validator.ValidateUtil;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * BUG-0525 / BUG-0526 on real core (H2): the first messaging key wins and the listed address always belongs to it, also
 * for two calls at once (own threads, sessions and transactions, committed rows). The staff read answers the same rows as
 * GET /provider. The table is created as in {@link UserSecretDaoTest}. Generated keys and synthetic people only.
 */
public class MessagingKeyTest extends RestControllerTestUtils {

	static final String PASSWORD = "Synthetic123";

	static final String TYPE = MessagingKeyServiceImpl.DEFAULT_NOSTR_ATTR;

	static final String KEY = "agenticmrs.nostr.nsec";

	@Autowired
	DbSessionFactory sessions;

	@Autowired
	PlatformTransactionManager transactionManager;

	MessagingKeyServiceImpl service;

	MySettingsController controller;

	/** Runs in the transaction, after the key is stored and before its address is listed. */
	Runnable afterPut;

	boolean committed;

	String nurse;

	static String nsec(int n) {
		byte[] b = new byte[32];
		Arrays.fill(b, (byte) n);
		return Bech32.encode("nsec", b);
	}

	static String npub(int n) {
		return NostrKeys.npub(nsec(n));
	}

	@BeforeEach
	public void world() throws Exception {
		sessions.getCurrentSession().doWork(c -> {
			try (java.sql.Statement st = c.createStatement()) {
				st.execute("create table if not exists agenticmrs_user_secret (user_secret_id int auto_increment primary key, user_id int not null, "
				        + "kind varchar(50) not null, secret_value varchar(1024) not null, creator int not null, "
				        + "date_created datetime not null, changed_by int, date_changed datetime, uuid char(38) not null unique, "
				        + "constraint agenticmrs_user_secret_user_kind unique (user_id, kind))");
				st.execute("delete from agenticmrs_user_secret");
			}
		});
		type(TYPE, "Nostr public key", 0);
		type("a9e1c005-0000-4000-8000-000000000004", "Registration/Licence No.", 1);
		nurse = staff("nurse");
		UserSecretDao dao = new UserSecretDao() {

			@Override
			public void put(int userId, String kind, String value, int actorId) {
				super.put(userId, kind, value, actorId);
				if (afterPut != null) {
					afterPut.run();
				}
			}
		};
		dao.setSessionFactory(sessions);
		service = new MessagingKeyServiceImpl();
		service.setDao(dao);
		controller = new MySettingsController() {

			@Override
			protected KeyState storeSecret(User me, String value, boolean replace) {
				return tx(() -> {
					if (value == null) {
						service.remove();
						return null;
					}
					return service.store(value, replace);
				});
			}

			@Override
			protected KeyState publishKey(String npub) {
				return tx(() -> service.publish(npub));
			}
		};
		fresh();
	}

	<T> T tx(Callable<T> c) {
		return new TransactionTemplate(transactionManager).execute(s -> {
			try {
				return c.call();
			}
			catch (RuntimeException e) {
				throw e;
			}
			catch (Exception e) {
				throw new IllegalStateException(e);
			}
		});
	}

	@AfterEach
	public void dropCommittedRows() {
		if (committed) {
			row("select 1");
			deleteAllData();
		}
	}

	void type(String uuid, String name, int min) {
		ProviderAttributeType t = new ProviderAttributeType();
		t.setUuid(uuid);
		t.setName(name);
		t.setMinOccurs(min);
		t.setMaxOccurs(1);
		t.setDatatypeClassname(FreeTextDatatype.class.getName());
		Context.getProviderService().saveProviderAttributeType(t);
	}

	/** Login (no privileges) and provider without the required licence number, as Add staff stores it. */
	String staff(String name) {
		Person person = new Person();
		person.setGender("F");
		person.addName(new PersonName("Zz" + name, null, "Synthetic"));
		Role role = Context.getUserService().saveRole(new Role("it-" + name, "x"));
		User u = new User(person);
		u.setUsername("it-" + name);
		u.addRole(role);
		Context.getUserService().createUser(u, PASSWORD);
		Provider p = new Provider();
		p.setPerson(person);
		p.setIdentifier("AMRS-IT-" + name);
		sessions.getCurrentSession().saveOrUpdate(p);
		return p.getUuid();
	}

	void list(String provider, String npub) {
		Provider p = Context.getProviderService().getProviderByUuid(provider);
		ProviderAttribute a = new ProviderAttribute();
		a.setAttributeType(Context.getProviderService().getProviderAttributeTypeByUuid(TYPE));
		a.setValueReferenceInternal(npub);
		a.setCreator(Context.getAuthenticatedUser());
		a.setDateCreated(new java.util.Date());
		p.addAttribute(a);
		sessions.getCurrentSession().saveOrUpdate(p);
		fresh();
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

	String row(String text, Object... values) {
		Context.flushSession();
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
				}
				return b.toString();
			}
		}
		catch (Exception e) {
			throw new IllegalStateException(e);
		}
	}

	/** The live address rows of a provider. */
	String listed(String provider) {
		return row("select a.value_reference from provider_attribute a join provider p on p.provider_id = a.provider_id join"
		        + " provider_attribute_type t on t.provider_attribute_type_id = a.attribute_type_id where p.uuid = ? and t.uuid = ?"
		        + " and a.voided = false", provider, TYPE);
	}

	String storedAddress() {
		String[] v = row("select secret_value from agenticmrs_user_secret").split("\\|");
		assertEquals(1, v.length, "one key");
		return NostrKeys.npub(v[0]) + "|";
	}

	static SimpleObject body(Object... kv) {
		SimpleObject b = new SimpleObject();
		for (int i = 0; i < kv.length; i += 2) {
			b.add((String) kv[i], kv[i + 1]);
		}
		return b;
	}

	SimpleObject store(int n) {
		return controller.setUserProperty(body("key", KEY, "value", nsec(n)));
	}

	static String code(Throwable t) {
		return ((ValidationException) t).getErrors().getGlobalError().getCode();
	}

	@Test
	public void firstKeyWins_deliberateChange_removal_withoutAnyPrivilege() {
		as("nurse");
		assertEquals("stored", store(1).get("state"));
		fresh();
		assertEquals(npub(1) + "|", listed(nurse));
		SimpleObject second = store(2);
		assertEquals("kept", second.get("state"));
		assertEquals(npub(1), second.get("npub"));
		assertEquals(Boolean.TRUE, second.get("listed"));
		assertEquals(MessagingKeyService.NOT_STORED_KEY,
		    code(assertThrows(ValidationException.class, () -> controller.setNpub(body("npub", npub(2))))));
		fresh();
		assertEquals(npub(1) + "|", listed(nurse));
		assertEquals(npub(1) + "|", storedAddress());
		SimpleObject changed = controller.setUserProperty(body("key", KEY, "value", nsec(3), "replace", true));
		assertEquals("replaced", changed.get("state"));
		fresh();
		assertEquals(npub(3) + "|", listed(nurse));
		assertEquals(npub(3) + "|", storedAddress());
		assertEquals(Boolean.FALSE, controller.setUserProperty(body("key", KEY, "value", null)).get("set"));
		assertEquals("stored", store(4).get("state"));
		fresh();
		assertEquals(npub(4) + "|", listed(nurse));
		assertFalse(ValidateUtil.isValidationDisabledForThread());
	}

	@Test
	public void repair_ownMissingAddressOnly_andAnotherAddressIsLeft() {
		String other = staff("other");
		as("nurse");
		assertEquals(MessagingKeyService.NO_KEY,
		    code(assertThrows(ValidationException.class, () -> controller.setNpub(new SimpleObject()))));
		Context.logout();
		authenticate();
		row("select 1");
		Integer id = Context.getUserService().getUserByUsername("it-nurse").getUserId();
		new Object() {

			void put() {
				UserSecretDao d = new UserSecretDao();
				d.setSessionFactory(sessions);
				d.put(id, "nostr.nsec", nsec(5), id); // stored, never listed (BUG-0526)
			}
		}.put();
		as("nurse");
		SimpleObject r = controller.setNpub(new SimpleObject());
		assertEquals(Arrays.<Object> asList(npub(5), 1, true), Arrays.asList(r.get("npub"), r.get("updated"), r.get("listed")));
		assertEquals(Arrays.asList(nurse), r.get("providers"));
		fresh();
		assertEquals(npub(5) + "|", listed(nurse));
		assertEquals("", listed(other));
		assertEquals(0, controller.setNpub(new SimpleObject()).<Object> get("updated"));
		// an address of another key, as it exists live from BUG-0525
		row("select 1");
		Provider p = service("nurse");
		p.getActiveAttributes().iterator().next().setValueReferenceInternal(npub(6));
		fresh();
		r = controller.setNpub(new SimpleObject());
		assertEquals(Arrays.<Object> asList(npub(5), 0, false), Arrays.asList(r.get("npub"), r.get("updated"), r.get("listed")));
		assertEquals(npub(6) + "|", listed(nurse));
		Context.logout();
		assertThrows(APIAuthenticationException.class, () -> controller.setNpub(new SimpleObject()));
		assertThrows(APIAuthenticationException.class, () -> store(1));
	}

	Provider service(String name) {
		return (Provider) sessions.getCurrentSession().createQuery("from Provider p where p.identifier = :i")
		        .setParameter("i", "AMRS-IT-" + name).uniqueResult();
	}

	// ── two calls at the same moment ──────────────────────────────────────────────────────────────────────────

	void commitTheWorld() throws Exception {
		Context.flushSession();
		getConnection().commit();
		committed = true;
	}

	<T> Callable<T> phone(Callable<T> call) {
		return () -> {
			Context.openSession();
			try {
				synchronized (MessagingKeyTest.class) { // core writes a user property at the first sign-in
					Context.authenticate(new UsernamePasswordCredentials("it-nurse", PASSWORD));
				}
				Provider p = tx(() -> { // this session has seen the provider before the other phone's change
					Provider x = service("nurse");
					x.getActiveAttributes().size();
					return x;
				});
				assertEquals(nurse, p.getUuid());
				ready.countDown();
				ready.await(20, TimeUnit.SECONDS);
				return call.call();
			}
			finally {
				Context.closeSession();
			}
		};
	}

	CountDownLatch ready = new CountDownLatch(2);

	static void sleep(long ms) {
		try {
			Thread.sleep(ms);
		}
		catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		}
	}

	@Test
	public void bug0525_twoPhonesStoreAtOnce_oneKey_andItsAddressIsListed() throws Exception {
		commitTheWorld();
		afterPut = () -> sleep(700);
		List<SimpleObject> r = AddStaffTest.atOnce(Arrays.asList(phone(() -> store(1)), phone(() -> store(2))));
		List<Object> states = new ArrayList<Object>(Arrays.asList(r.get(0).get("state"), r.get(1).get("state")));
		assertTrue(states.contains("stored") && states.contains("kept"), states.toString());
		int winner = "stored".equals(states.get(0)) ? 1 : 2;
		for (SimpleObject x : r) {
			assertEquals(npub(winner), x.get("npub"), "both phones are told the stored key's address");
			assertEquals(Boolean.TRUE, x.get("listed"));
		}
		Context.clearSession();
		assertEquals(npub(winner) + "|", storedAddress());
		assertEquals(npub(winner) + "|", listed(nurse), "one address, the stored key's");
	}

	@Test
	public void bug0526_twoRepairsAtOnce_oneAddress_andAChangeDuringARepairEndsConsistent() throws Exception {
		Integer id = Context.getUserService().getUserByUsername("it-nurse").getUserId();
		UserSecretDao d = new UserSecretDao();
		d.setSessionFactory(sessions);
		d.put(id, "nostr.nsec", nsec(1), id);
		commitTheWorld();
		List<SimpleObject> r = AddStaffTest.atOnce(Arrays.asList(phone(() -> controller.setNpub(new SimpleObject())),
		    phone(() -> controller.setNpub(new SimpleObject()))));
		assertEquals(1, (Integer) r.get(0).get("updated") + (Integer) r.get(1).get("updated"));
		Context.clearSession();
		assertEquals(npub(1) + "|", listed(nurse));
		ready = new CountDownLatch(2);
		afterPut = () -> sleep(700);
		AddStaffTest.atOnce(Arrays.asList(
		    phone(() -> controller.setUserProperty(body("key", KEY, "value", nsec(3), "replace", true))),
		    phone(() -> {
			    sleep(200);
			    return controller.setNpub(new SimpleObject());
		    })));
		Context.clearSession();
		assertEquals(npub(3) + "|", storedAddress());
		assertEquals(npub(3) + "|", listed(nurse));
	}

	// ── GET messagingstaff ────────────────────────────────────────────────────────────────────────────────────

	@Test
	@SuppressWarnings("unchecked")
	public void staffByAddress_sameRowsAsTheStaffList_activeOnly_getProvidersNeeded() throws Exception {
		String second = staff("second");
		String gone = staff("gone");
		list(nurse, npub(1));
		list(second, npub(2));
		list(gone, npub(3));
		Provider g = service("gone");
		g.setRetired(true);
		g.setRetireReason("left");
		fresh();
		MessagingStaffController staff = new MessagingStaffController() {

			@Override
			protected List<Provider> find(Set<String> npubs) {
				return service.getProvidersByNpub(npubs);
			}
		};
		List<Object> rows = (List<Object>) staff.byAddress(Arrays.asList(npub(1), npub(2).toUpperCase(), npub(3), npub(4)))
		        .get("results");
		assertEquals(2, rows.size());
		org.springframework.mock.web.MockHttpServletRequest get = newGetRequest("provider");
		get.addParameter("v", "custom:(uuid,identifier,retired,person:(uuid,display,attributes:(value,voided,"
		        + "attributeType:(uuid,display))),attributes:(value,voided,attributeType:(uuid)))");
		get.addParameter("limit", "100");
		SimpleObject all = deserialize(handle(get));
		int same = 0;
		for (Object x : (List<Object>) all.get("results")) {
			for (Object y : rows) {
				Map<String, Object> mine = (Map<String, Object>) new org.codehaus.jackson.map.ObjectMapper()
				        .readValue(new org.codehaus.jackson.map.ObjectMapper().writeValueAsString(y), Map.class);
				if (((Map<String, Object>) x).get("uuid").equals(mine.get("uuid"))) {
					assertEquals(x, mine);
					same++;
				}
			}
		}
		assertEquals(2, same);
		for (List<String> bad : Arrays.asList(null, new ArrayList<String>(), Arrays.asList("nobody"),
		    java.util.Collections.nCopies(1, nsec(1)))) {
			assertThrows(RuntimeException.class, () -> staff.byAddress(bad));
		}
		List<String> many = new ArrayList<String>();
		for (int i = 1; i <= 51; i++) {
			many.add(npub(i));
		}
		assertThrows(RuntimeException.class, () -> staff.byAddress(many));
		assertEquals(2, ((List<Object>) staff.byAddress(many.subList(0, 50)).get("results")).size());
		org.openmrs.annotation.Authorized a = MessagingKeyService.class.getMethod("getProvidersByNpub",
		    java.util.Collection.class).getAnnotation(org.openmrs.annotation.Authorized.class);
		assertEquals("Get Providers", a.value()[0]);
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.File;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.Before;
import org.junit.Test;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.ProviderAttributeType;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.PendingOrder;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingConfig;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingDao;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.guard.OrderingPrivilegeGuard;
import org.openmrs.module.agenticmrsepisodes.api.impl.SupervisorServiceImpl;
import org.openmrs.module.agenticmrsepisodes.credentialing.Credential;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialApplication;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialDocument;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialHistory;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialReference;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ObjectNotFoundException;

/**
 * TASK-0085 REST: {@code POST /credentialing/provider/{uuid}/ordering | deactivate | reactivate}, {@code GET
 * /provider/{uuid}/history}, the {@code ordering} block on the staff list and detail ({@code includeInactive}),
 * {@code GET /ordering/status}, and the pending-order cosign warning / code pass-through. Real service rules, in-memory
 * DAO, synthetic staff only.
 */
public class OrderingControllerTest {

	static final LocalDate TODAY = LocalDate.of(2026, 12, 24);

	final Set<String> privileges = new HashSet<String>(
	        Arrays.asList(CredentialingService.PRIV_VIEW, CredentialingService.PRIV_MANAGE));

	final List<CredentialHistory> history = new ArrayList<CredentialHistory>();

	final List<Provider> providers = new ArrayList<Provider>();

	User current;

	Provider adminP, doc, leaver;

	CredentialingServiceImpl service;

	CredentialingController controller;

	OrderingStatusController status;

	static Date d(LocalDate l) {
		return Date.from(l.atStartOfDay(ZoneId.systemDefault()).toInstant());
	}

	Provider provider(int id, String given, String family) {
		Person person = new Person(100 + id);
		person.addName(new PersonName(given, null, family));
		Provider p = new Provider(id);
		p.setUuid("prov-" + id);
		p.setIdentifier("AMRS-T-" + id);
		p.setPerson(person);
		p.setRetired(false);
		providers.add(p);
		return p;
	}

	@Before
	public void setUp() throws Exception {
		adminP = provider(1, "Clinic", "Admin");
		doc = provider(12, "Test", "Doctor-One");
		leaver = provider(14, "Old", "Leaver");
		leaver.setRetired(true);
		User admin = new User(1);
		admin.setUuid("user-1");
		admin.setPerson(adminP.getPerson());
		current = admin;
		final String gp = CredentialingControllerTest.kbJson();
		final ProviderAttributeType ordering = new ProviderAttributeType();
		ordering.setUuid(CredentialChecks.ORDERING_ATTRIBUTE_UUID);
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
			public LocalDate today() {
				return TODAY;
			}

			@Override
			protected Date nowDate() {
				return new Date(1_800_000_000_000L);
			}

			@Override
			protected File storeRoot() {
				return new File("target/unused-store");
			}

			@Override
			protected ProviderAttributeType attributeType(String uuid) {
				return ordering.getUuid().equals(uuid) ? ordering : null;
			}

			@Override
			protected String serialize(ProviderAttributeType type, Object value) {
				return String.valueOf(value);
			}

			@Override
			protected List<Provider> providersOfPerson(Person person) {
				List<Provider> out = new ArrayList<Provider>();
				for (Provider p : providers) {
					if (p.getPerson() == person) {
						out.add(p);
					}
				}
				return out;
			}

			@Override
			protected List<Provider> allProviders(String query) {
				return new ArrayList<Provider>(providers);
			}

			@Override
			protected void retireProvider(Provider p, String reason) {
				p.setRetired(true);
				p.setRetireReason(reason);
			}

			@Override
			protected void unretireProvider(Provider p) {
				p.setRetired(false);
				p.setRetireReason(null);
			}
		};
		service.setDao(new CredentialingDao() {

			@Override
			public List<User> getUsersOfPerson(Person person) {
				return new ArrayList<User>(logins);
			}

			@Override
			public Provider getProvider(String uuid) {
				for (Provider p : providers) {
					if (p.getUuid().equals(uuid)) {
						return p;
					}
				}
				return null;
			}

			@Override
			public List<Provider> getProviders(String q) {
				List<Provider> out = new ArrayList<Provider>();
				for (Provider p : providers) {
					if (!p.getRetired()) {
						out.add(p);
					}
				}
				return out;
			}

			@Override
			public List<Credential> getCredentials(Provider p) {
				return new ArrayList<Credential>();
			}

			@Override
			public List<Credential> getCredentialsDue(java.util.Collection<String> st, Date from, Date to) {
				return new ArrayList<Credential>();
			}

			@Override
			public List<CredentialApplication> getApplications(Provider p) {
				return new ArrayList<CredentialApplication>();
			}

			@Override
			public List<CredentialApplication> getApplicationsDue(Date from, Date to) {
				return new ArrayList<CredentialApplication>();
			}

			@Override
			public List<CredentialReference> getReferences(Provider p) {
				return new ArrayList<CredentialReference>();
			}

			@Override
			public List<CredentialDocument> getDocuments(Provider p) {
				return new ArrayList<CredentialDocument>();
			}

			@Override
			public <T> T save(T entity) {
				return entity;
			}

			@Override
			public void addHistory(CredentialHistory h) {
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
		controller = new CredentialingController() {

			@Override
			protected CredentialingService service() {
				return service;
			}
		};
		status = new OrderingStatusController() {

			@Override
			protected CredentialingService service() {
				return service;
			}
		};
	}

	static SimpleObject body(Object... kv) {
		SimpleObject b = new SimpleObject();
		for (int i = 0; i < kv.length; i += 2) {
			b.add((String) kv[i], kv[i + 1]);
		}
		return b;
	}

	static String code(Runnable r) {
		try {
			r.run();
			fail("expected 400");
			return null;
		}
		catch (ValidationException e) {
			return e.getErrors().getGlobalError().getCode();
		}
	}

	@Test
	@SuppressWarnings("unchecked")
	public void task0085_markNotCredentialed_thenDetail_listAndHistory() {
		SimpleObject o = controller.setOrdering("prov-12",
		    body("privileges", "not_credentialed", "reason", "Privileges suspended"));
		assertEquals(false, o.get("canOrder"));
		assertEquals("not_credentialed", o.get("state"));
		assertEquals("not_credentialed", o.get("privileges"));
		assertEquals("Privileges suspended", o.get("reason"));
		assertEquals("user-1", ((Map<String, Object>) o.get("changedBy")).get("uuid"));
		assertTrue(o.get("changedAt") instanceof String);
		Map<String, Object> detail = (Map<String, Object>) controller.provider("prov-12").get("ordering");
		assertEquals("not_credentialed", detail.get("state"));
		List<Map<String, Object>> rows = (List<Map<String, Object>>) controller.providers(null, null).get("results");
		assertEquals(2, rows.size());
		assertEquals("not_credentialed", ((Map<String, Object>) rows.get(1).get("ordering")).get("state"));
		List<Map<String, Object>> all = (List<Map<String, Object>>) controller.providers(null, true).get("results");
		assertEquals(3, all.size());
		assertEquals("deactivated", ((Map<String, Object>) all.get(2).get("ordering")).get("state"));
		List<Map<String, Object>> h = (List<Map<String, Object>>) controller.providerHistory("prov-12").get("results");
		assertEquals(2, h.size());
		assertEquals("ordering", h.get(0).get("action"));
		assertEquals("orderingPrivileges", h.get(0).get("field"));
		assertEquals("credentialed", h.get(0).get("oldValue"));
		assertEquals("not_credentialed", h.get(0).get("newValue"));
		assertEquals("reason", h.get(1).get("field"));
		assertEquals("Privileges suspended", h.get(1).get("newValue"));
		// same value again: 200, no new row
		controller.setOrdering("prov-12", body("privileges", "not_credentialed", "reason", "again"));
		assertEquals(2, history.size());
	}

	@Test
	public void task0085_deactivateAndReactivate() {
		SimpleObject off = controller.deactivate("prov-12", body("reason", "Left the hospital"));
		assertEquals("deactivated", off.get("state"));
		assertEquals("Left the hospital", off.get("reason"));
		assertTrue(doc.getRetired());
		SimpleObject on = controller.reactivate("prov-12", body("reason", "Rejoined"));
		assertEquals("active", on.get("state"));
		assertEquals(true, on.get("canOrder"));
		assertEquals(4, history.size());
	}

	@Test
	public void task0085_errors_403_selfChange_reason_unknownField_404() {
		assertEquals("agenticmrs.credentialing.selfChange",
		    code(() -> controller.setOrdering("prov-1", body("privileges", "not_credentialed", "reason", "x"))));
		assertEquals("agenticmrs.credentialing.selfChange", code(() -> controller.deactivate("prov-1", body("reason", "x"))));
		assertEquals("agenticmrs.credentialing.reasonRequired",
		    code(() -> controller.setOrdering("prov-12", body("privileges", "not_credentialed"))));
		assertEquals("agenticmrs.credentialing.reasonRequired", code(() -> controller.deactivate("prov-12", null)));
		assertEquals("agenticmrs.credentialing.invalid",
		    code(() -> controller.setOrdering("prov-12", body("privileges", "maybe", "reason", "x"))));
		try {
			controller.setOrdering("prov-12", body("privileges", "not_credentialed", "reason", "x", "retired", true));
			fail("unknown field");
		}
		catch (IllegalRequestException expected) {
			// 400
		}
		try {
			controller.deactivate("prov-99", body("reason", "x"));
			fail("404");
		}
		catch (ObjectNotFoundException expected) {
			// 404
		}
		privileges.remove(CredentialingService.PRIV_MANAGE);
		try {
			controller.setOrdering("prov-12", body("privileges", "not_credentialed", "reason", "x"));
			fail("403");
		}
		catch (APIAuthenticationException expected) {
			// 403, before the body is read
		}
		assertTrue(history.isEmpty());
		assertTrue(CredentialChecks.canOrder(doc));
	}

	@Test
	@SuppressWarnings("unchecked")
	public void task0085_orderingStatus_ownState_noPrivilegeNeeded() {
		controller.setOrdering("prov-12", body("privileges", "not_credentialed", "reason", "Not yet credentialed"));
		User me = new User(2);
		me.setPerson(doc.getPerson());
		current = me;
		privileges.clear();
		SimpleObject s = status.status();
		assertEquals(false, s.get("canOrder"));
		assertEquals("not_credentialed", s.get("state"));
		assertEquals("Not yet credentialed", s.get("reason"));
		assertEquals("prov-12", ((Map<String, Object>) s.get("provider")).get("uuid"));
		assertEquals(new ArrayList<Object>(), s.get("notices"));
		current = null;
		try {
			status.status();
			fail("401");
		}
		catch (APIAuthenticationException expected) {
			// 401
		}
	}

	@Test
	@SuppressWarnings("unchecked")
	public void task0085_cosignWarning_whenTheSubmitterIsBlocked_andOrderingCodesKeepTheirCode() {
		PendingOrder p = new PendingOrder();
		p.setSubmitterProvider(doc);
		assertTrue(PendingOrderController.cosignWarnings(p).isEmpty());
		doc.setRetired(true);
		List<Object> w = PendingOrderController.cosignWarnings(p);
		assertEquals(1, w.size());
		assertEquals(OrderingPrivilegeGuard.CODE_SUBMITTER, ((Map<String, Object>) w.get(0)).get("code"));
		assertTrue(String.valueOf(((Map<String, Object>) w.get(0)).get("message")).contains("Your cosign was saved"));
		ValidationException v = SupervisorServiceImpl.failure(OrderingPrivilegeGuard.CODE_COSIGNER, "x can't cosign");
		assertSame("the code reaches error.globalErrors[0].code", v, PendingOrderController.badRequest(v));
		assertTrue(PendingOrderController.badRequest(new ValidationException("plain")) instanceof IllegalRequestException);
		assertTrue(PendingOrderController.cosignWarnings(null).isEmpty());
	}

	final List<User> logins = new ArrayList<User>();

	static User login(String... roleUuids) {
		User u = new User();
		for (String r : roleUuids) {
			org.openmrs.Role role = new org.openmrs.Role(r);
			role.setUuid(r);
			u.addRole(role);
		}
		return u;
	}

	/** BUG-0435: the key is always there; a role key only when it is certain. */
	@Test
	public void bug0435_detailSendsThePersona_orNull() {
		String clerk = org.openmrs.module.agenticmrsepisodes.api.credentialing.StaffAccounts.persona("clerk").roleUuid;
		SimpleObject none = controller.provider("prov-12");
		assertTrue(none.containsKey("persona"));
		assertEquals(null, none.get("persona"));
		logins.add(login(clerk));
		assertEquals("clerk", controller.provider("prov-12").get("persona"));
		logins.set(0, login("some-other-role"));
		assertEquals(null, controller.provider("prov-12").get("persona"));
		logins.set(0, login(clerk, "some-other-role"));
		assertEquals(null, controller.provider("prov-12").get("persona"));
	}
}

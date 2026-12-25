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
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import org.junit.Before;
import org.junit.Test;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.ProviderAttribute;
import org.openmrs.ProviderAttributeType;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.Notice;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.Ordering;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.OrderingStatus;
import org.openmrs.module.agenticmrsepisodes.credentialing.Credential;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialHistory;

/**
 * TASK-0085 (ADR 0022): the admin controls (Ordering Privileges, deactivate / reactivate), their history rows, the
 * self-change refusal, the inactive list, the ordering block and the signed-in user's status with licence / DEA notices
 * that never block. Real knowledgebase config, in-memory DAO, synthetic staff only.
 */
public class CredentialingOrderingTest {

	static final LocalDate TODAY = LocalDate.of(2026, 12, 24);

	static final ZoneId ZONE = ZoneId.systemDefault();

	final Set<String> privileges = new HashSet<String>(
	        Arrays.asList(CredentialingService.PRIV_VIEW, CredentialingService.PRIV_MANAGE));

	final List<CredentialHistory> history = new ArrayList<CredentialHistory>();

	final List<Credential> credentials = new ArrayList<Credential>();

	final List<Object> saved = new ArrayList<Object>();

	final List<Provider> providers = new ArrayList<Provider>();

	final ProviderAttributeType orderingType = new ProviderAttributeType();

	boolean typeMissing;

	User current;

	User admin;

	Provider adminP;

	Provider doc;

	Provider nurse;

	Provider retired;

	CredentialingServiceImpl service;

	static Date d(LocalDate l) {
		return Date.from(l.atStartOfDay(ZONE).toInstant());
	}

	Provider provider(int id, String given, String family) {
		Person person = new Person(100 + id);
		person.setUuid("person-" + id);
		person.addName(new PersonName(given, null, family));
		Provider p = new Provider(id);
		p.setUuid("prov-" + id);
		p.setIdentifier("AMRS-T-" + id);
		p.setPerson(person);
		p.setRetired(false);
		providers.add(p);
		return p;
	}

	User user(int id, Provider p) {
		User u = new User(id);
		u.setUuid("user-" + id);
		u.setPerson(p.getPerson());
		return u;
	}

	@Before
	public void setUp() {
		orderingType.setUuid(CredentialChecks.ORDERING_ATTRIBUTE_UUID);
		orderingType.setName("Ordering Privileges");
		adminP = provider(1, "Clinic", "Admin");
		admin = user(1, adminP);
		doc = provider(12, "Ada", "Okafor");
		nurse = provider(13, "Nia", "Nurse");
		retired = provider(14, "Old", "Leaver");
		retired.setRetired(true);
		current = admin;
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
				return !typeMissing && orderingType.getUuid().equals(uuid) ? orderingType : null;
			}

			@Override
			protected String serialize(ProviderAttributeType type, Object value) {
				return String.valueOf(value);
			}

			@Override
			protected void saveProvider(Provider p) {
				org.junit.Assert.fail("TASK-0085 never goes through core saveProvider (validator min occurs)");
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
				p.setRetiredBy(current);
				p.setDateRetired(d(TODAY));
			}

			@Override
			protected void unretireProvider(Provider p) {
				p.setRetired(false);
				p.setRetireReason(null);
				p.setRetiredBy(null);
				p.setDateRetired(null);
			}
		};
		service.setDao(new CredentialingDao() {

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
			public List<Provider> getProviders(String query) {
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
				List<Credential> out = new ArrayList<Credential>();
				for (Credential c : credentials) {
					if (!Boolean.TRUE.equals(c.getVoided()) && (p == null || c.getProvider() == p)) {
						out.add(c);
					}
				}
				return out;
			}

			@Override
			public <T> T save(T entity) {
				saved.add(entity);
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

	String rows() {
		StringBuilder b = new StringBuilder();
		for (CredentialHistory h : history) {
			b.append(h.getRecordKind()).append('/').append(h.getRecordUuid()).append('/').append(h.getAction()).append('/')
			        .append(h.getField()).append(':').append(h.getOldValue()).append("->").append(h.getNewValue())
			        .append(" by ").append(h.getChangedBy() == null ? null : h.getChangedBy().getUuid()).append(';');
		}
		return b.toString();
	}

	@Test
	public void task0085_markNotCredentialed_writesAttributeAndHistory_thenBackOn() {
		Ordering before = service.getOrdering(doc);
		assertTrue(before.canOrder);
		assertEquals("active", before.state);
		assertEquals("credentialed", before.privileges);
		assertNull(before.changedBy);
		Ordering o = service.setOrderingPrivileges(doc, "not_credentialed", "  Privileges suspended by committee  ");
		assertFalse(o.canOrder);
		assertEquals("not_credentialed", o.state);
		assertEquals("Privileges suspended by committee", o.reason);
		assertSame(admin, o.changedBy);
		assertEquals(d(TODAY), o.changedAt);
		assertFalse(CredentialChecks.canOrder(doc));
		ProviderAttribute a = (ProviderAttribute) saved.get(0);
		assertEquals("not_credentialed", a.getValueReference());
		assertSame(admin, a.getCreator());
		assertEquals("provider/prov-12/ordering/orderingPrivileges:credentialed->not_credentialed by user-1;"
		        + "provider/prov-12/ordering/reason:null->Privileges suspended by committee by user-1;", rows());
		// same value again: 200, nothing written, no history
		service.setOrderingPrivileges(doc, "NOT_CREDENTIALED", "again");
		assertEquals(2, history.size());
		assertEquals(1, saved.size());
		// back on: the old attribute is voided, a new one stored, history says why
		Ordering on = service.setOrderingPrivileges(doc, "credentialed", "Committee restored privileges");
		assertTrue(on.canOrder);
		assertEquals("Committee restored privileges", on.reason);
		assertTrue(a.getVoided());
		assertSame(admin, a.getVoidedBy());
		assertEquals(4, history.size());
		assertEquals("credentialed", CredentialChecks.orderingPrivileges(doc));
	}

	@Test
	public void task0085_absentAttribute_credentialedAgain_isANoOp() {
		Ordering o = service.setOrderingPrivileges(doc, "credentialed", "check");
		assertTrue(o.canOrder);
		assertTrue(history.isEmpty());
		assertTrue(saved.isEmpty());
	}

	@Test
	public void task0085_validation_reasonValueSelfAndConfig() {
		assertEquals("agenticmrs.credentialing.reasonRequired",
		    code(() -> service.setOrderingPrivileges(doc, "not_credentialed", "  ")));
		assertEquals("agenticmrs.credentialing.reasonRequired", code(() -> service.deactivateProvider(doc, null)));
		char[] longText = new char[256];
		Arrays.fill(longText, 'x');
		assertEquals("agenticmrs.credentialing.tooLong",
		    code(() -> service.setOrderingPrivileges(doc, "not_credentialed", new String(longText))));
		assertEquals("agenticmrs.credentialing.invalid", code(() -> service.setOrderingPrivileges(doc, "suspended", "x")));
		assertEquals("agenticmrs.credentialing.selfChange",
		    code(() -> service.setOrderingPrivileges(adminP, "not_credentialed", "x")));
		assertEquals("agenticmrs.credentialing.selfChange", code(() -> service.deactivateProvider(adminP, "x")));
		assertEquals("agenticmrs.credentialing.selfChange", code(() -> service.reactivateProvider(adminP, "x")));
		typeMissing = true;
		assertEquals("agenticmrs.credentialing.notConfigured",
		    code(() -> service.setOrderingPrivileges(doc, "not_credentialed", "x")));
		assertTrue(history.isEmpty());
		assertTrue(saved.isEmpty());
		assertTrue(CredentialChecks.canOrder(doc));
	}

	@Test
	public void task0085_writesNeedManageCredentials_readsView() {
		privileges.remove(CredentialingService.PRIV_MANAGE);
		for (Runnable r : Arrays.<Runnable> asList(() -> service.setOrderingPrivileges(doc, "not_credentialed", "x"),
		    () -> service.deactivateProvider(doc, "x"), () -> service.reactivateProvider(retired, "x"))) {
			try {
				r.run();
				fail("403");
			}
			catch (APIAuthenticationException expected) {
				// 403
			}
		}
		assertTrue(service.getOrdering(doc).canOrder);
		privileges.clear();
		try {
			service.getOrdering(doc);
			fail("403");
		}
		catch (APIAuthenticationException expected) {
			// 403
		}
		assertTrue(history.isEmpty());
		assertFalse(doc.getRetired());
	}

	@Test
	public void task0085_deactivate_thenReactivate_historyAndCoreRetireFields() {
		Ordering off = service.deactivateProvider(doc, "Left the hospital");
		assertFalse(off.canOrder);
		assertEquals("deactivated", off.state);
		assertEquals("Left the hospital", off.reason);
		assertTrue(doc.getRetired());
		assertEquals("Left the hospital", doc.getRetireReason());
		// again: no second row
		service.deactivateProvider(doc, "again");
		assertEquals(2, history.size());
		Ordering on = service.reactivateProvider(doc, "Rejoined");
		assertTrue(on.canOrder);
		assertEquals("Rejoined", on.reason);
		assertEquals("provider/prov-12/deactivate/active:true->false by user-1;"
		        + "provider/prov-12/deactivate/reason:null->Left the hospital by user-1;"
		        + "provider/prov-12/reactivate/active:false->true by user-1;"
		        + "provider/prov-12/reactivate/reason:null->Rejoined by user-1;", rows());
		service.reactivateProvider(doc, "again");
		assertEquals(4, history.size());
	}

	@Test
	public void task0085_retiredElsewhere_showsCoreRetireFields() {
		retired.setRetireReason("retired in the legacy admin UI");
		Ordering o = service.getOrdering(retired);
		assertEquals("deactivated", o.state);
		assertEquals("retired in the legacy admin UI", o.reason);
	}

	@Test
	public void task0085_includeInactive_listsRetiredProvidersAfterTheActiveOnes() {
		assertEquals(Arrays.asList(adminP, doc, nurse), service.getProviders(null));
		assertEquals(Arrays.asList(adminP, doc, nurse), service.getProviders(null, false));
		assertEquals(Arrays.asList(adminP, doc, nurse, retired), service.getProviders(null, true));
	}

	Credential credential(Provider p, String type, String status, LocalDate expires) {
		Credential c = new Credential();
		c.setUuid("cred-" + credentials.size());
		c.setProvider(p);
		c.setType(type);
		c.setStatus(status);
		c.setExpiresOn(expires == null ? null : d(expires));
		credentials.add(c);
		return c;
	}

	@Test
	public void task0085_ownerRule_expiredLicenceAndDea_onlyNotices_canOrderStaysTrue() {
		credential(doc, "medical_licence", "expired", LocalDate.of(2026, 11, 30));
		credential(doc, "dea", "active", LocalDate.of(2026, 12, 1)); // past expiry, not yet swept by the nightly job
		credential(doc, "bls", "expired", LocalDate.of(2026, 1, 1)); // not a licence / DEA: no notice
		current = user(2, doc);
		OrderingStatus s = service.getMyOrderingStatus();
		assertTrue(s.canOrder);
		assertEquals("active", s.state);
		assertSame(doc, s.provider);
		List<String> codes = new ArrayList<String>();
		for (Notice n : s.notices) {
			codes.add(n.code + "@" + n.date);
		}
		assertEquals(Arrays.asList("licenceExpired@2026-11-30", "deaExpired@2026-12-01"), codes);
	}

	@Test
	public void task0085_status_expiringWithinTheFirstThreshold_renewedRecordsSkipped() {
		credential(doc, "medical_licence", "active", LocalDate.of(2027, 2, 1)); // 39 days: within 90
		credential(doc, "dea", "expired", LocalDate.of(2026, 6, 30));
		credential(doc, "dea", "active", LocalDate.of(2029, 6, 30)); // renewed: the old one is superseded
		current = user(2, doc);
		OrderingStatus s = service.getMyOrderingStatus();
		assertEquals(1, s.notices.size());
		assertEquals("licenceExpiring", s.notices.get(0).code);
		assertTrue(s.canOrder);
	}

	@Test
	public void task0085_status_blockedStates_andNoProvider() {
		service.setOrderingPrivileges(nurse, "not_credentialed", "Not yet credentialed");
		current = user(3, nurse);
		OrderingStatus s = service.getMyOrderingStatus();
		assertFalse(s.canOrder);
		assertEquals("not_credentialed", s.state);
		assertEquals("Not yet credentialed", s.reason);
		privileges.clear(); // the status needs no credential privilege
		current = user(4, retired);
		assertEquals("deactivated", service.getMyOrderingStatus().state);
		User nobody = new User(9);
		nobody.setPerson(new Person(999));
		current = nobody;
		OrderingStatus none = service.getMyOrderingStatus();
		assertEquals(CredentialingService.STATE_NO_PROVIDER, none.state);
		assertFalse(none.canOrder);
		current = null;
		try {
			service.getMyOrderingStatus();
			fail("401");
		}
		catch (APIAuthenticationException expected) {
			// 401
		}
	}

	@Test
	public void task0085_orderingProvider_prefersOneThatCanOrder() {
		Provider second = provider(40, "Ada", "Okafor");
		Provider blocked = provider(41, "Ada", "Okafor");
		blocked.setRetired(true);
		assertSame(second, CredentialingServiceImpl.orderingProvider(Arrays.asList(blocked, second)));
		assertSame(blocked, CredentialingServiceImpl.orderingProvider(Collections.singletonList(blocked)));
		assertNull(CredentialingServiceImpl.orderingProvider(Collections.<Provider> emptyList()));
	}
}

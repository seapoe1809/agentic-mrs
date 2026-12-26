/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;

import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.ProviderAttribute;
import org.openmrs.ProviderAttributeType;
import org.openmrs.User;
import org.openmrs.annotation.Authorized;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.Alert;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.ApplicationValues;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.CredentialValues;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.ReferenceValues;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.Saved;
import org.openmrs.module.agenticmrsepisodes.credentialing.Credential;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialApplication;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialDocument;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialHistory;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialReference;
import org.springframework.validation.ObjectError;

/**
 * TASK-0077: the credentialing service on real entities with an in-memory DAO and a temp document store: access
 * (View / Manage), checks on save (all errors at once), duplicate warning, verifiedBy, the Provider summary attribute
 * sync (licence + NPI), the nightly expiry update, alerts (levels, renewal, applications, lookback), upload limits,
 * AI extraction only when accepted, references (mailto + requested) and the not-configured refusal.
 * Synthetic staff only.
 */
public class CredentialingServiceImplTest {

	static final LocalDate TODAY = LocalDate.of(2026, 12, 24);

	static final ZoneId ZONE = ZoneId.of("UTC");

	@Rule
	public TemporaryFolder tmp = new TemporaryFolder();

	final Set<String> privileges = new HashSet<String>(
	        Arrays.asList(CredentialingService.PRIV_VIEW, CredentialingService.PRIV_MANAGE));

	final List<Credential> credentials = new ArrayList<Credential>();

	final List<CredentialApplication> applications = new ArrayList<CredentialApplication>();

	final List<CredentialReference> references = new ArrayList<CredentialReference>();

	final List<CredentialDocument> documents = new ArrayList<CredentialDocument>();

	final List<CredentialHistory> history = new ArrayList<CredentialHistory>();

	final Map<String, ProviderAttributeType> attrTypes = new HashMap<String, ProviderAttributeType>();

	final List<Provider> savedProviders = new ArrayList<Provider>();

	int lookupsWithHalfBuiltAttribute;

	String gp;

	/** 1.8.3: other global properties (the expiry job's last-run record) and the job's clock. */
	final Map<String, String> gps = new HashMap<String, String>();

	final List<String> gpWrites = new ArrayList<String>();

	LocalDateTime now = TODAY.atTime(12, 0);

	final User admin = new User(1);

	final Provider doc = provider(11, "prov-11", "Test", "Doctor-One");

	final Provider nurse = provider(12, "prov-12", "Test", "Nurse-One");

	File root;

	CredentialingServiceImpl service;

	static Provider provider(int id, String uuid, String given, String family) {
		Provider p = new Provider(id);
		p.setUuid(uuid);
		Person person = new Person(100 + id);
		person.addName(new PersonName(given, null, family));
		p.setPerson(person);
		return p;
	}

	static Date d(LocalDate l) {
		return Date.from(l.atStartOfDay(ZONE).toInstant());
	}

	/** SEC-1784 (1.8.4): the shared gateway receipt key the service sees (null = none configured). Synthetic. */
	String receiptKey;

	static final String KEY = "synthetic-test-receipt-key-0123456789abcdef";

	@Before
	public void setUp() throws Exception {
		gp = CredTestKb.json(null);
		admin.setUuid("user-1");
		Person ap = new Person(1);
		ap.addName(new PersonName("Clinic", null, "Admin"));
		admin.setPerson(ap);
		admin.setEmail("admin@example.org");
		root = tmp.newFolder("credentials");
		CredentialingConfig cfg = CredentialingConfig.parse(gp);
		int i = 1;
		for (Map.Entry<String, String> e : cfg.providerAttributes.entrySet()) {
			ProviderAttributeType t = new ProviderAttributeType();
			t.setId(i++);
			t.setUuid(e.getValue());
			t.setName(e.getKey());
			attrTypes.put(e.getValue(), t);
		}
		service = new CredentialingServiceImpl() {

			@Override
			protected String receiptKey() {
				return receiptKey;
			}

			@Override
			protected boolean hasPrivilege(String privilege) {
				return privileges.contains(privilege);
			}

			@Override
			protected User currentUser() {
				return admin;
			}

			@Override
			protected String globalProperty(String name) {
				return CredentialingConfig.GP.equals(name) ? gp : gps.get(name);
			}

			@Override
			protected void saveGlobalProperty(String name, String value) {
				gps.put(name, value);
				gpWrites.add(name);
			}

			@Override
			protected LocalDateTime now() {
				return now;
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
			protected File storeRoot() {
				return root;
			}

			@Override
			protected ProviderAttributeType attributeType(String uuid) {
				// BUG-0380: in the server this lookup is a query that may auto-flush the provider; a half-built
				// attribute (no value reference) on it at this point = the 1.8.1 500
				for (Provider p : new Provider[] { doc, nurse }) {
					for (ProviderAttribute a : p.getAttributes()) {
						try {
							a.getValueReference();
						}
						catch (RuntimeException e) {
							lookupsWithHalfBuiltAttribute++;
						}
					}
				}
				return attrTypes.get(uuid);
			}

			@Override
			protected String serialize(ProviderAttributeType type, Object value) {
				return value instanceof Date ? CredentialingServiceImplTest.ymd(value) : String.valueOf(value);
			}

			@Override
			protected void saveProvider(Provider p) {
				savedProviders.add(p);
			}
		};
		service.setDao(new CredentialingDao() {

			@Override
			public Provider getProvider(String uuid) {
				return doc.getUuid().equals(uuid) ? doc : nurse.getUuid().equals(uuid) ? nurse : null;
			}

			@Override
			public List<Provider> getProviders(String query) {
				return Arrays.asList(doc, nurse);
			}

			<T extends org.openmrs.BaseOpenmrsData> T find(List<T> l, String uuid) {
				for (T x : l) {
					if (x.getUuid().equals(uuid)) {
						return x;
					}
				}
				return null;
			}

			<T extends org.openmrs.BaseOpenmrsData> List<T> of(List<T> l, Provider p,
			        java.util.function.Function<T, Provider> f) {
				List<T> out = new ArrayList<T>();
				for (T x : l) {
					if (!Boolean.TRUE.equals(x.getVoided()) && (p == null || f.apply(x) == p)) {
						out.add(x);
					}
				}
				return out;
			}

			@Override
			public Credential getCredential(String uuid) {
				return find(credentials, uuid);
			}

			@Override
			public List<Credential> getCredentials(Provider p) {
				return of(credentials, p, Credential::getProvider);
			}

			@Override
			public List<Credential> getCredentialsDue(Collection<String> st, Date from, Date to) {
				List<Credential> out = new ArrayList<Credential>();
				for (Credential c : of(credentials, null, Credential::getProvider)) {
					if (st.contains(c.getStatus()) && c.getExpiresOn() != null && !c.getExpiresOn().before(from)
					        && !c.getExpiresOn().after(to)) {
						out.add(c);
					}
				}
				return out;
			}

			@Override
			public List<Credential> getCredentialsPastExpiry(Date today) {
				List<Credential> out = new ArrayList<Credential>();
				for (Credential c : of(credentials, null, Credential::getProvider)) {
					if (("active".equals(c.getStatus()) || "pending".equals(c.getStatus())) && c.getExpiresOn() != null
					        && c.getExpiresOn().before(today)) {
						out.add(c);
					}
				}
				return out;
			}

			@Override
			public CredentialApplication getApplication(String uuid) {
				return find(applications, uuid);
			}

			@Override
			public List<CredentialApplication> getApplications(Provider p) {
				return of(applications, p, CredentialApplication::getProvider);
			}

			@Override
			public List<CredentialApplication> getApplicationsDue(Date from, Date to) {
				List<CredentialApplication> out = new ArrayList<CredentialApplication>();
				for (CredentialApplication a : of(applications, null, CredentialApplication::getProvider)) {
					if (!"denied".equals(a.getStatus()) && !"withdrawn".equals(a.getStatus()) && a.getNextDueOn() != null
					        && !a.getNextDueOn().before(from) && !a.getNextDueOn().after(to)) {
						out.add(a);
					}
				}
				return out;
			}

			@Override
			public CredentialReference getReference(String uuid) {
				return find(references, uuid);
			}

			@Override
			public List<CredentialReference> getReferences(Provider p) {
				return of(references, p, CredentialReference::getProvider);
			}

			@Override
			public CredentialDocument getDocument(String uuid) {
				return find(documents, uuid);
			}

			@Override
			public List<CredentialDocument> getDocuments(Provider p) {
				return of(documents, p, CredentialDocument::getProvider);
			}

			@Override
			public List<CredentialDocument> getDocumentsBySha(Provider p, String sha) {
				List<CredentialDocument> out = new ArrayList<CredentialDocument>();
				for (CredentialDocument x : of(documents, p, CredentialDocument::getProvider)) {
					if (x.getSha256().equals(sha)) {
						out.add(x);
					}
				}
				return out;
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

			@Override
			public <T> T save(T e) {
				if (e instanceof Credential && !credentials.contains(e)) {
					credentials.add((Credential) e);
				} else if (e instanceof CredentialApplication && !applications.contains(e)) {
					applications.add((CredentialApplication) e);
				} else if (e instanceof CredentialReference && !references.contains(e)) {
					references.add((CredentialReference) e);
				} else if (e instanceof CredentialDocument && !documents.contains(e)) {
					documents.add((CredentialDocument) e);
				}
				return e;
			}
		});
	}

	// ── helpers ────────────────────────────────────────────────────────────────────────────────────────────────

	static CredentialValues licence(String number, LocalDate expires) {
		CredentialValues v = new CredentialValues();
		v.type = "medical_licence";
		v.number = number;
		v.issuingAuthority = "Test Medical Board";
		v.jurisdiction = "CA";
		v.issuedOn = LocalDate.of(2024, 1, 1);
		v.expiresOn = expires;
		v.status = "active";
		return v;
	}

	static Set<String> codes(ValidationException e) {
		Set<String> s = new HashSet<String>();
		for (ObjectError o : e.getErrors().getGlobalErrors()) {
			s.add(o.getCode());
		}
		return s;
	}

	static String C(String code) {
		return CredentialChecks.PREFIX + code;
	}

	Object attr(Provider p, String key) {
		String uuid = CredentialingConfig.parse(gp).providerAttributes.get(key);
		for (ProviderAttribute a : p.getActiveAttributes()) {
			if (a.getAttributeType().getUuid().equals(uuid)) {
				return a.getValue();
			}
		}
		return null;
	}

	static String ymd(Object d) {
		SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd");
		f.setTimeZone(java.util.TimeZone.getTimeZone(ZONE));
		return f.format((Date) d);
	}

	Credential add(Provider p, String type, String status, LocalDate expires, String jurisdiction) {
		Credential c = new Credential();
		c.setUuid("cred-" + (credentials.size() + 1));
		c.setProvider(p);
		c.setType(type);
		c.setNumber("N-" + (credentials.size() + 1));
		c.setStatus(status);
		c.setJurisdiction(jurisdiction);
		c.setExpiresOn(expires == null ? null : d(expires));
		c.setVoided(false);
		credentials.add(c);
		return c;
	}

	// ── access ─────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void noViewPrivilege_everyReadRefused() {
		privileges.clear();
		for (Runnable r : new Runnable[] { () -> service.getConfig(), () -> service.getCredentials(doc),
		        () -> service.getAlerts(null), () -> service.getProviders(null), () -> service.getDocuments(doc, null, null),
		        () -> service.getApplications(doc), () -> service.getReferences(doc) }) {
			try {
				r.run();
				fail("must refuse without View Credentials");
			}
			catch (APIAuthenticationException expected) {}
		}
	}

	@Test
	public void viewOnly_writesRefused() {
		privileges.remove(CredentialingService.PRIV_MANAGE);
		assertNotNull(service.getConfig());
		for (Runnable r : new Runnable[] { () -> service.saveCredential(null, doc, licence("MD-1", TODAY.plusYears(1))),
		        () -> service.storeDocument(doc, null, null, null, "a.pdf", new ByteArrayInputStream(new byte[] { 1 })),
		        () -> service.acceptExtraction("x", true, "e", "m", new HashMap<String, Object>(), null, null),
		        () -> service.saveApplication(null, doc, new ApplicationValues()),
		        () -> service.saveReference(null, doc, new ReferenceValues()), () -> service.referenceMailto("x"),
		        () -> service.runExpiryUpdate(), () -> service.voidCredential("x", null),
		        () -> service.runExpiryJob(CredentialingService.TRIGGER_MANUAL, true) }) {
			try {
				r.run();
				fail("must refuse without Manage Credentials");
			}
			catch (APIAuthenticationException expected) {}
		}
		assertTrue(credentials.isEmpty());
	}

	@Test
	public void everyInterfaceMethod_isAuthorized_writesNeedBoth() throws Exception {
		Set<String> writes = new HashSet<String>(Arrays.asList("saveCredential", "voidCredential", "saveApplication",
		    "voidApplication", "saveReference", "voidReference", "markReferenceRequested", "referenceMailto",
		    "storeDocument", "voidDocument", "acceptExtraction", "runExpiryUpdate", "runExpiryJob",
		    "setOrderingPrivileges", "deactivateProvider", "reactivateProvider"));
		for (Method m : CredentialingService.class.getDeclaredMethods()) {
			Authorized a = m.getAnnotation(Authorized.class);
			assertNotNull(m.getName() + " needs @Authorized", a);
			List<String> v = Arrays.asList(a.value());
			if ("getMyOrderingStatus".equals(m.getName())) {
				assertTrue("TASK-0085: any signed-in user, own provider only", v.isEmpty());
				continue;
			}
			assertTrue(m.getName(), v.contains(CredentialingService.PRIV_VIEW));
			if (writes.contains(m.getName())) {
				assertTrue(m.getName(), v.contains(CredentialingService.PRIV_MANAGE) && a.requireAll());
			}
		}
	}

	// ── credentials ────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void save_allErrorsAtOnce_nothingStored() {
		CredentialValues v = licence(null, null);
		v.issuedOn = TODAY.plusDays(3);
		try {
			service.saveCredential(null, doc, v);
			fail();
		}
		catch (ValidationException e) {
			Set<String> c = codes(e);
			assertTrue(c.toString(), c.contains(C("numberRequired")));
			assertTrue(c.contains(C("expiryRequired")));
			assertTrue(c.contains(C("issuedInFuture")));
		}
		assertTrue(credentials.isEmpty());
		assertTrue(savedProviders.isEmpty());
	}

	@Test
	public void save_dea_compactsNumber_andChecksDigit() {
		CredentialValues v = new CredentialValues();
		v.type = "dea";
		v.number = "ab 123-4563";
		v.jurisdiction = "CA";
		v.expiresOn = TODAY.plusYears(2);
		v.status = "active";
		v.deaSchedules = Arrays.asList("2", "3", "2");
		Saved<Credential> s = service.saveCredential("6f1c3a2e-0077-4b30-9a01-0000000000d1", doc, v);
		assertEquals("AB1234563", s.record.getNumber());
		assertEquals("2,3", s.record.getDeaSchedules());
		assertEquals("6f1c3a2e-0077-4b30-9a01-0000000000d1", s.record.getUuid());
		assertTrue(s.created);
		assertTrue("2nd letter B vs Doctor-One", s.warnings.toString().contains("deaNameInitial"));
		v.number = "AB1234564";
		try {
			service.saveCredential(null, doc, v);
			fail();
		}
		catch (ValidationException e) {
			assertTrue(codes(e).contains(C("deaCheckDigit")));
		}
	}

	@Test
	public void save_duplicateActive_isWarning_notBlock() {
		service.saveCredential(null, doc, licence("MD-1", TODAY.plusYears(1)));
		Saved<Credential> second = service.saveCredential(null, doc, licence("MD-2", TODAY.plusYears(2)));
		assertTrue(second.warnings.toString(), second.warnings.toString().contains("duplicateActive"));
		assertEquals(2, credentials.size());
		CredentialValues other = licence("MD-3", TODAY.plusYears(2));
		other.jurisdiction = "NY";
		assertFalse(service.saveCredential(null, doc, other).warnings.toString().contains("duplicateActive"));
		// editing the record itself is not a duplicate of itself
		Credential first = credentials.get(0);
		CredentialValues same = licence("MD-1", TODAY.plusYears(1));
		same.notes = "renewal pending";
		Saved<Credential> edit = service.saveCredential(first.getUuid(), doc, same);
		assertFalse(edit.created);
		assertTrue("still a duplicate of MD-2", edit.warnings.toString().contains("duplicateActive"));
	}

	@Test
	public void save_verifiedBy_isTheSignedInUser() {
		CredentialValues v = licence("MD-1", TODAY.plusYears(1));
		v.verifiedOn = TODAY;
		v.verificationMethod = "primary_source";
		Credential c = service.saveCredential(null, doc, v).record;
		assertSame(admin, c.getVerifiedBy());
		v.verifiedOn = null;
		v.verificationMethod = null;
		c = service.saveCredential(c.getUuid(), doc, v).record;
		assertNull(c.getVerifiedBy());
	}

	@Test
	public void save_cannotMoveToAnotherProvider() {
		Credential c = service.saveCredential(null, doc, licence("MD-1", TODAY.plusYears(1))).record;
		try {
			service.saveCredential(c.getUuid(), nurse, licence("MD-1", TODAY.plusYears(1)));
			fail();
		}
		catch (ValidationException e) {
			assertTrue(codes(e).contains(C("providerChange")));
		}
	}

	@Test
	public void notConfigured_writesRefused() {
		gp = "";
		try {
			service.saveCredential(null, doc, licence("MD-1", TODAY.plusYears(1)));
			fail();
		}
		catch (ValidationException e) {
			assertTrue(codes(e).contains(C("notConfigured")));
		}
		assertNull(service.getConfig());
		assertTrue(service.getAlerts(null).isEmpty());
	}

	@Test
	public void check_holderNameMismatch_warns() {
		CredentialChecks.Result r = service.checkCredential(doc, licence("MD-1", TODAY.plusYears(1)), null,
		    "Someone Else");
		assertTrue(r.ok());
		assertTrue(r.hasWarning("holderNameMismatch"));
		assertFalse(service.checkCredential(doc, licence("MD-1", TODAY.plusYears(1)), null, "DR TEST DOCTOR-ONE")
		        .hasWarning("holderNameMismatch"));
	}

	// ── Provider summary attributes ───────────────────────────────────────────────────────────────────────────

	@Test
	public void licenceSave_updatesProviderAttributes() {
		CredentialValues v = licence("MD-1", LocalDate.of(2028, 3, 31));
		v.verifiedOn = LocalDate.of(2026, 12, 1);
		v.verificationMethod = "primary_source";
		service.saveCredential(null, doc, v);
		assertEquals(1, savedProviders.size());
		assertEquals("MD-1", attr(doc, "license_number"));
		assertEquals("Test Medical Board (CA)", attr(doc, "license_authority"));
		assertEquals("2028-03-31", ymd(attr(doc, "license_expiry")));
		assertEquals("verified", attr(doc, "credential_status"));
		assertEquals("2026-12-01", ymd(attr(doc, "verified_on")));
		// same values again: no provider save
		service.saveCredential(credentials.get(0).getUuid(), doc, v);
		assertEquals(1, savedProviders.size());
	}

	@Test
	public void currentLicence_prefersActive_thenLatestExpiry() {
		service.saveCredential(null, doc, licence("OLD", LocalDate.of(2027, 1, 1)));
		CredentialValues susp = licence("SUSP", LocalDate.of(2030, 1, 1));
		susp.status = "suspended";
		susp.jurisdiction = "NY";
		service.saveCredential(null, doc, susp);
		assertEquals("OLD", attr(doc, "license_number"));
		assertEquals("pending", attr(doc, "credential_status")); // active, not verified
		CredentialValues renewed = licence("NEW", LocalDate.of(2029, 1, 1));
		service.saveCredential(null, doc, renewed);
		assertEquals("NEW", attr(doc, "license_number"));
		assertEquals("2029-01-01", ymd(attr(doc, "license_expiry")));
		// voiding the current one falls back
		service.voidCredential(credentials.get(2).getUuid(), "entered in error");
		assertEquals("OLD", attr(doc, "license_number"));
	}

	@Test
	public void nonLicenceTypes_doNotTouchLicenceAttributes_npiDoes() {
		CredentialValues bls = new CredentialValues();
		bls.type = "bls";
		bls.status = "active";
		bls.expiresOn = TODAY.plusYears(2);
		service.saveCredential(null, nurse, bls);
		assertTrue(savedProviders.isEmpty());
		CredentialValues npi = new CredentialValues();
		npi.type = "npi";
		npi.number = "1234567893";
		npi.status = "active";
		service.saveCredential(null, nurse, npi);
		assertEquals("1234567893", attr(nurse, "npi"));
		assertNull(attr(nurse, "license_number"));
	}

	// ── nightly expiry ─────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void expiryUpdate_marksPastExpiry_andResyncs() {
		CredentialValues v = licence("MD-1", TODAY.plusDays(10));
		service.saveCredential(null, doc, v);
		Credential c = credentials.get(0);
		assertEquals("pending", attr(doc, "credential_status"));
		c.setExpiresOn(d(TODAY.minusDays(1)));
		Credential susp = add(nurse, "bls", "suspended", TODAY.minusDays(5), null);
		Credential future = add(nurse, "acls", "active", TODAY, null);
		assertEquals(1, service.runExpiryUpdate());
		assertEquals("expired", c.getStatus());
		assertSame(admin, c.getChangedBy());
		assertEquals("suspended", susp.getStatus());
		assertEquals("expires at the end of its last day", "active", future.getStatus());
		assertEquals("expired", attr(doc, "credential_status"));
		assertEquals(0, service.runExpiryUpdate());
	}

	// ── 1.8.3: the daily expiry job (once-per-day guard, run time, last-run record) ──────────────────────────────

	Credential pastExpiry() {
		Credential c = add(doc, "medical_licence", "active", TODAY.minusDays(1), "CA");
		c.setIssuingAuthority("Test Medical Board");
		return c;
	}

	@Test
	public void expiryJob_scheduled_onlyAtOrAfterTheRunTime_thenOnceADay() {
		Credential c = pastExpiry();
		now = TODAY.atTime(1, 29, 59);
		CredentialingService.ExpiryRun r = service.runExpiryJob(CredentialingService.TRIGGER_SCHEDULED, false);
		assertFalse(r.ran);
		assertEquals("notDue", r.outcome);
		assertEquals("01:30", r.runTime);
		assertEquals("active", c.getStatus());
		assertTrue("nothing recorded before the run time", gpWrites.isEmpty());

		now = TODAY.atTime(1, 30);
		r = service.runExpiryJob(CredentialingService.TRIGGER_SCHEDULED, false);
		assertTrue(r.ran);
		assertEquals("ran", r.outcome);
		assertEquals(1, r.expired);
		assertEquals(1, r.providers);
		assertEquals("2026-12-24T01:30:00", r.ranAt);
		assertNull(r.previousRun);
		assertEquals("expired", c.getStatus());
		assertEquals("2026-12-24T01:30:00 scheduled expired=1 providers=1", gps.get(CredentialingService.GP_EXPIRY_LAST_RUN));

		Credential later = pastExpiry();
		now = TODAY.atTime(23, 59);
		r = service.runExpiryJob(CredentialingService.TRIGGER_SCHEDULED, false);
		assertEquals("alreadyRanToday", r.outcome);
		assertFalse(r.ran);
		assertEquals("active", later.getStatus());
		assertEquals(1, gpWrites.size());

		now = TODAY.plusDays(1).atTime(1, 30, 5);
		r = service.runExpiryJob(CredentialingService.TRIGGER_SCHEDULED, false);
		assertTrue("next day it runs again", r.ran);
		assertEquals(1, r.expired);
		assertEquals("2026-12-24T01:30:00 scheduled expired=1 providers=1", r.previousRun);
		assertEquals("expired", later.getStatus());
	}

	@Test
	public void expiryJob_restart_sameDay_doesNotRunTwice_downAtRunTime_catchesUp() {
		gps.put(CredentialingService.GP_EXPIRY_LAST_RUN, "2026-12-24T01:30:02 scheduled expired=0 providers=0");
		Credential c = pastExpiry();
		now = TODAY.atTime(9, 0); // a restart later the same day: the record in the database wins
		assertEquals("alreadyRanToday", service.runExpiryJob(CredentialingService.TRIGGER_SCHEDULED, false).outcome);
		assertEquals("active", c.getStatus());
		gps.put(CredentialingService.GP_EXPIRY_LAST_RUN, "2026-12-22T01:30:02 scheduled expired=0 providers=0");
		CredentialingService.ExpiryRun r = service.runExpiryJob(CredentialingService.TRIGGER_SCHEDULED, false);
		assertTrue("server was down at 01:30 yesterday: first check after the run time runs", r.ran);
		assertEquals("expired", c.getStatus());
	}

	@Test
	public void expiryJob_unreadableRecord_runs_legacyTrigger_unknownTriggerRefused() {
		gps.put(CredentialingService.GP_EXPIRY_LAST_RUN, "garbage");
		now = TODAY.atTime(2, 0);
		assertTrue(service.runExpiryJob(CredentialingService.TRIGGER_LEGACY, false).ran);
		assertTrue(gps.get(CredentialingService.GP_EXPIRY_LAST_RUN).startsWith("2026-12-24T02:00:00 legacy-task "));
		try {
			service.runExpiryJob("cron", false);
			fail();
		}
		catch (IllegalArgumentException expected) {}
	}

	@Test
	public void expiryJob_force_skipsTheGuard_andRecordsManual() {
		gps.put(CredentialingService.GP_EXPIRY_LAST_RUN, "2026-12-24T01:30:00 scheduled expired=0 providers=0");
		Credential c = pastExpiry();
		now = TODAY.atTime(0, 10);
		CredentialingService.ExpiryRun r = service.runExpiryJob(CredentialingService.TRIGGER_MANUAL, true);
		assertTrue(r.ran);
		assertEquals("manual", r.trigger);
		assertEquals(1, r.expired);
		assertEquals("expired", c.getStatus());
		assertEquals("2026-12-24T00:10:00 manual expired=1 providers=1", gps.get(CredentialingService.GP_EXPIRY_LAST_RUN));
		assertEquals("a manual run counts as today's run", "alreadyRanToday",
		    service.runExpiryJob(CredentialingService.TRIGGER_SCHEDULED, false).outcome);
	}

	@Test
	public void expiryJob_runTimeFromTheKnowledgebase() {
		gp = CredTestKb.json(r -> CredTestKb.alerts(r).put("expiry_run_time", "03:15"));
		now = TODAY.atTime(2, 0);
		CredentialingService.ExpiryRun r = service.runExpiryJob(CredentialingService.TRIGGER_SCHEDULED, false);
		assertEquals("notDue", r.outcome);
		assertEquals("03:15", r.runTime);
		now = TODAY.atTime(3, 15);
		assertTrue(service.runExpiryJob(CredentialingService.TRIGGER_SCHEDULED, false).ran);
	}

	@Test
	public void expiryJob_notConfigured_defaultTime_stillExpires_noProviderSync() {
		gp = null;
		Credential c = pastExpiry();
		now = TODAY.atTime(1, 30);
		CredentialingService.ExpiryRun r = service.runExpiryJob(CredentialingService.TRIGGER_SCHEDULED, false);
		assertEquals("01:30", r.runTime);
		assertTrue(r.ran);
		assertEquals(1, r.expired);
		assertEquals(0, r.providers);
		assertEquals("expired", c.getStatus());
	}

	@Test
	public void expiryJob_needsViewAndManage() {
		privileges.remove(CredentialingService.PRIV_MANAGE);
		try {
			service.runExpiryJob(CredentialingService.TRIGGER_SCHEDULED, false);
			fail();
		}
		catch (APIAuthenticationException expected) {}
		assertTrue(gpWrites.isEmpty());
	}

	// ── alerts ─────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void alerts_levels_sorted_renewalsAndClosedSkipped() {
		add(doc, "dea", "active", TODAY.plusDays(85), "CA");
		add(doc, "bls", "active", TODAY.plusDays(45), null);
		add(nurse, "acls", "active", TODAY.plusDays(5), null);
		add(nurse, "nursing_licence", "active", TODAY.minusDays(3), "CA"); // effective expired
		add(nurse, "board_certification", "active", TODAY.plusDays(120), null); // beyond 90
		add(doc, "malpractice_insurance", "revoked", TODAY.plusDays(10), null); // not a renewal
		add(doc, "medical_licence", "active", TODAY.plusDays(20), "NY");
		add(doc, "medical_licence", "active", TODAY.plusDays(700), "NY"); // renewed: NY 20-day row is superseded
		add(nurse, "pharmacist_licence", "expired", TODAY.minusDays(400), "CA"); // past the lookback
		CredentialApplication app = new CredentialApplication();
		app.setUuid("app-1");
		app.setProvider(doc);
		app.setKind("recredentialing");
		app.setStatus("approved");
		app.setNextDueOn(d(TODAY.plusDays(55)));
		app.setVoided(false);
		applications.add(app);
		CredentialApplication withdrawn = new CredentialApplication();
		withdrawn.setUuid("app-2");
		withdrawn.setProvider(doc);
		withdrawn.setKind("payer_enrolment");
		withdrawn.setStatus("withdrawn");
		withdrawn.setNextDueOn(d(TODAY.plusDays(10)));
		withdrawn.setVoided(false);
		applications.add(withdrawn);

		List<Alert> a = service.getAlerts(null);
		List<String> got = new ArrayList<String>();
		for (Alert x : a) {
			got.add((x.credential != null ? x.credential.getType() : x.application.getKind()) + ":" + x.level + ":"
			        + x.daysLeft);
		}
		assertEquals(Arrays.asList("nursing_licence:expired:-3", "acls:30:5", "bls:60:45", "recredentialing:60:55",
		    "dea:90:85"), got);
		List<Alert> mine = service.getAlerts(nurse);
		assertEquals(2, mine.size());
	}

	@Test
	public void alerts_thresholdsFollowTheKnowledgebase() {
		add(doc, "bls", "active", TODAY.plusDays(100), null);
		assertTrue(service.getAlerts(null).isEmpty());
		gp = CredTestKb.json(r -> CredTestKb.alerts(r).put("thresholds_days", Arrays.asList(120, 14)));
		assertEquals("120", service.getAlerts(null).get(0).level);
	}

	// ── references ─────────────────────────────────────────────────────────────────────────────────────────────

	CredentialReference ref(String email) {
		ReferenceValues v = new ReferenceValues();
		v.refereeName = "Ref One";
		v.refereeRole = "Chief of Medicine, Test Hospital";
		v.refereeEmail = email;
		v.status = "not_requested";
		return service.saveReference(null, doc, v).record;
	}

	@Test
	public void reference_mailto_and_requested() {
		CredentialReference r = ref("ref.one@example.org");
		CredentialingService.MailtoLink m = service.referenceMailto(r.getUuid());
		assertEquals("ref.one@example.org", m.to);
		assertEquals("Professional reference request for Test Doctor-One", m.subject);
		assertTrue(m.body.startsWith("Dear Ref One,"));
		assertTrue(m.body.contains("Please reply to admin@example.org."));
		assertTrue(m.body.endsWith("Clinic Admin"));
		assertTrue(m.href.startsWith("mailto:ref.one@example.org?subject=Professional%20reference%20request%20for%20Test%20Doctor-One&body=Dear%20Ref%20One%2C%0D%0A"));
		assertEquals("admin@example.org", m.replyTo);
		assertEquals("not_requested", r.getStatus()); // the link saves nothing
		service.markReferenceRequested(r.getUuid(), null);
		assertEquals("requested", r.getStatus());
		assertEquals(d(TODAY), r.getRequestedOn());
		try {
			service.markReferenceRequested(r.getUuid(), TODAY.plusDays(1));
			fail();
		}
		catch (ValidationException expected) {}
	}

	@Test
	public void reference_emailRules() {
		CredentialReference r = ref(null);
		try {
			service.referenceMailto(r.getUuid());
			fail();
		}
		catch (ValidationException e) {
			assertTrue(codes(e).contains(C("noRefereeEmail")));
		}
		ReferenceValues bad = new ReferenceValues();
		bad.refereeName = "X";
		bad.refereeEmail = "a@example.org?bcc=b@example.org";
		bad.status = "requested";
		bad.requestedOn = TODAY;
		bad.receivedOn = TODAY.minusDays(1);
		try {
			service.saveReference(null, doc, bad);
			fail();
		}
		catch (ValidationException e) {
			assertTrue(codes(e).contains(C("badEmail")));
			assertTrue(codes(e).contains(C("receivedBeforeRequested")));
		}
	}

	@Test
	public void application_rules() {
		ApplicationValues v = new ApplicationValues();
		v.kind = "hospital_privileges";
		v.organisation = "Test General Hospital";
		v.status = "submitted";
		v.submittedOn = TODAY.minusDays(10);
		v.decisionOn = TODAY.minusDays(20);
		try {
			service.saveApplication(null, doc, v);
			fail();
		}
		catch (ValidationException e) {
			assertTrue(codes(e).contains(C("decisionBeforeSubmit")));
		}
		v.decisionOn = null;
		v.kind = "golf_membership";
		try {
			service.saveApplication(null, doc, v);
			fail();
		}
		catch (ValidationException e) {
			assertTrue(codes(e).contains(C("unknownKind")));
		}
		v.kind = "hospital_privileges";
		assertTrue(service.saveApplication(null, doc, v).created);
	}

	// ── documents ──────────────────────────────────────────────────────────────────────────────────────────────

	static final byte[] PDF = "%PDF-1.4\nsynthetic licence\n".getBytes(StandardCharsets.US_ASCII);

	Saved<CredentialDocument> upload(Provider p, String kind, String owner, byte[] b) {
		return service.storeDocument(p, kind, owner, "Licence copy", "../scan.pdf", new ByteArrayInputStream(b));
	}

	@Test
	public void upload_pdf_storedOnDisk_withSha_andReadBack() {
		Credential c = service.saveCredential(null, doc, licence("MD-1", TODAY.plusYears(1))).record;
		Saved<CredentialDocument> s = upload(doc, CredentialingService.OWNER_CREDENTIAL, c.getUuid(), PDF);
		CredentialDocument d = s.record;
		assertEquals("application/pdf", d.getMimeType());
		assertEquals("scan.pdf", d.getFileName());
		assertEquals(Long.valueOf(PDF.length), d.getSizeBytes());
		assertEquals(DocumentStore.sha256(PDF), d.getSha256());
		assertEquals("prov-11/" + d.getUuid() + ".pdf", d.getStoragePath());
		assertSame(c, d.getCredential());
		assertTrue(new File(root, d.getStoragePath()).isFile());
		assertArrayEquals(PDF, service.readDocument(d));
		assertTrue(s.warnings.isEmpty());
		assertTrue(upload(doc, null, null, PDF).warnings.toString().contains("duplicateDocument"));
		assertEquals(1, service.getDocuments(doc, CredentialingService.OWNER_CREDENTIAL, c.getUuid()).size());
		assertEquals(2, service.getDocuments(doc, null, null).size());
	}

	@Test
	public void upload_limits() {
		expectUpload(new byte[0], "fileEmpty");
		expectUpload("GIF89a....".getBytes(StandardCharsets.US_ASCII), "fileType");
		expectUpload("<html><script>alert(1)</script>".getBytes(StandardCharsets.US_ASCII), "fileType");
		byte[] big = new byte[10 * 1024 * 1024 + 1];
		System.arraycopy(PDF, 0, big, 0, PDF.length);
		expectUpload(big, "fileTooLarge");
		byte[] max = new byte[10 * 1024 * 1024];
		System.arraycopy(PDF, 0, max, 0, PDF.length);
		assertNotNull(upload(doc, null, null, max).record);
		gp = CredTestKb.json(r -> ((Map<String, Object>) CredTestKb.types(r).get("documents")).put("mime_types",
		    Arrays.asList("application/pdf")));
		expectUpload(new byte[] { (byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 0 }, "fileType");
		gp = CredTestKb.json(r -> ((Map<String, Object>) CredTestKb.types(r).get("documents")).put("max_bytes", 1000));
		expectUpload(max, "fileTooLarge");
	}

	void expectUpload(byte[] b, String code) {
		int before = documents.size();
		try {
			upload(doc, null, null, b);
			fail(code);
		}
		catch (ValidationException e) {
			assertTrue(codes(e).toString(), codes(e).contains(C(code)));
		}
		assertEquals("nothing stored", before, documents.size());
	}

	@Test
	public void upload_ownerMustBeTheSameProvider() {
		Credential c = service.saveCredential(null, nurse, licence("RN-1", TODAY.plusYears(1))).record;
		try {
			upload(doc, CredentialingService.OWNER_CREDENTIAL, c.getUuid(), PDF);
			fail();
		}
		catch (ValidationException e) {
			assertTrue(codes(e).contains(C("ownerMismatch")));
		}
		assertTrue(documents.isEmpty());
	}

	@Test
	public void extraction_storedOnlyWhenAccepted() {
		CredentialDocument d = upload(doc, null, null, PDF).record;
		Map<String, Object> f = new LinkedHashMap<String, Object>();
		f.put("type", "medical_licence");
		f.put("number", "MD-1");
		f.put("holderName", "Test Doctor-One");
		f.put("deaSchedules", Arrays.asList("2"));
		Map<String, Object> conf = new LinkedHashMap<String, Object>();
		conf.put("number", 0.92);
		conf.put("holderName", 0.97);
		for (Boolean acc : new Boolean[] { null, false }) {
			try {
				service.acceptExtraction(d.getUuid(), acc, "medgemma", "medgemma-2", f, conf, null);
				fail();
			}
			catch (ValidationException e) {
				assertTrue(codes(e).contains(C("extractionNotAccepted")));
			}
		}
		assertNull(d.getExtractionJson());
		Map<String, Object> bad = new LinkedHashMap<String, Object>(f);
		bad.put("ssn", "x");
		try {
			service.acceptExtraction(d.getUuid(), true, "medgemma", "medgemma-2", bad, conf, null);
			fail();
		}
		catch (ValidationException e) {
			assertTrue(codes(e).contains(C("extractionInvalid")));
		}
		service.acceptExtraction(d.getUuid(), true, "medgemma", "medgemma-2", f, conf, null);
		assertTrue(d.getExtractionAccepted());
		assertSame(admin, d.getExtractionAcceptedBy());
		// SEC-1784: a document of no credential can only keep the holder name (checked against the staff member)
		assertTrue(d.getExtractionJson(), d.getExtractionJson().contains("\"fields\":{\"holderName\":\"Test Doctor-One\"}"));
		assertTrue(d.getExtractionJson().contains("\"notKept\":[\"type\",\"number\",\"deaSchedules\"]"));
		assertTrue(d.getExtractionJson().contains("0.97"));
		assertFalse("confidence of a field not kept is not stored", d.getExtractionJson().contains("0.92"));
		assertTrue("the extraction never changes credentials", credentials.isEmpty());
	}

	// ── SEC-1784 (1.8.2): kept = equal to the saved credential; gateway sha256 bound to the document ───────────

	@Test
	public void extraction_keptOnlyWhatTheSavedCredentialHolds() {
		CredentialValues v = licence("MD 12-34", TODAY.plusYears(1));
		Credential c = service.saveCredential(null, doc, v).record;
		CredentialDocument d = upload(doc, CredentialingService.OWNER_CREDENTIAL, c.getUuid(), PDF).record;
		Map<String, Object> f = new LinkedHashMap<String, Object>();
		f.put("type", "medical_licence"); // equal
		f.put("number", "md1234"); // equal after compacting
		f.put("issuingAuthority", "test medical board"); // equal ignoring case
		f.put("jurisdiction", "NV"); // the admin typed CA: not kept, whatever the client claims
		f.put("issuedOn", "2024-01-01"); // equal
		f.put("expiresOn", "2030-01-01"); // differs
		f.put("holderName", "Someone Else"); // not the staff member
		Map<String, Object> conf = new LinkedHashMap<String, Object>();
		conf.put("jurisdiction", 0.5);
		conf.put("type", 0.9);
		service.acceptExtraction(d.getUuid(), true, "medgemma", "medgemma-2", f, conf, DocumentStore.sha256(PDF));
		String j = d.getExtractionJson();
		assertTrue(j, j.contains("\"fields\":{\"type\":\"medical_licence\",\"number\":\"md1234\",\"issuingAuthority\":\"test medical board\",\"issuedOn\":\"2024-01-01\"}"));
		assertTrue(j, j.contains("\"notKept\":[\"jurisdiction\",\"expiresOn\",\"holderName\"]"));
		assertTrue(j, j.contains("\"confidence\":{\"type\":0.9}"));
		assertTrue(j, j.contains("\"verifiedAgainst\":\"credential\""));
		assertTrue(j, j.contains("\"gatewaySha256\":\"" + DocumentStore.sha256(PDF) + "\""));
		assertEquals("the credential is unchanged", "CA", c.getJurisdiction());
		// a history row for the extraction
		List<CredentialHistory> h = service.getHistory("document", d.getUuid());
		assertEquals("extraction", h.get(h.size() - 1).getAction());
		// TASK-0089: the history row names the engine and model; the document's own JSON is as before
		String now = h.get(h.size() - 1).getNewValue();
		assertTrue(now, now.startsWith("{\"engine\":\"medgemma\",\"model\":\"medgemma-2\",\"fields\":"));
		assertTrue(j, j.startsWith("{\"fields\":"));
	}

	@Test
	public void extraction_gatewaySha256_mustBeThisDocument() {
		CredentialDocument d = upload(doc, null, null, PDF).record;
		Map<String, Object> f = new LinkedHashMap<String, Object>();
		f.put("holderName", "Test Doctor-One");
		for (String sha : new String[] { DocumentStore.sha256("other".getBytes(StandardCharsets.US_ASCII)), "abc",
		        "' or 1=1" }) {
			try {
				service.acceptExtraction(d.getUuid(), true, "medgemma", "m", f, null, sha);
				fail(sha);
			}
			catch (ValidationException e) {
				assertTrue(codes(e).contains(C("extractionInvalid")));
			}
		}
		assertNull(d.getExtractionJson());
		service.acceptExtraction(d.getUuid(), true, "medgemma", "m", f, null, DocumentStore.sha256(PDF).toUpperCase());
		assertTrue(d.getExtractionJson().contains(DocumentStore.sha256(PDF)));
	}

	// ── SEC-1784 (1.8.4): gateway-signed extraction receipt ───────────────────────────────────────────────────

	ExtractionReceipt receipt(String key, String sha, String engine, String model, long at) {
		return new ExtractionReceipt(sha, engine, model, at, ExtractionReceipt.sign(key, sha, engine, model, at));
	}

	long nowSeconds() {
		return d(TODAY).getTime() / 1000L;
	}

	@Test
	public void receipt_noKeyConfigured_recordSaysClientAsserted() {
		CredentialDocument d = upload(doc, null, null, PDF).record;
		Map<String, Object> f = new LinkedHashMap<String, Object>();
		f.put("holderName", "Test Doctor-One");
		service.acceptExtraction(d.getUuid(), true, "medgemma", "m", f, null, null);
		assertTrue(d.getExtractionJson(), d.getExtractionJson().contains("\"provenance\":\"client-asserted\""));
		assertFalse(d.getExtractionJson().contains("receiptIssuedAt"));
	}

	@Test
	public void receipt_keyConfigured_validReceipt_gatewaySigned_engineAndModelFromTheReceipt() {
		receiptKey = KEY;
		CredentialDocument d = upload(doc, null, null, PDF).record;
		Map<String, Object> f = new LinkedHashMap<String, Object>();
		f.put("holderName", "Test Doctor-One");
		String sha = DocumentStore.sha256(PDF);
		service.acceptExtraction(d.getUuid(), true, "client-says", "whatever", f, null, null,
		    receipt(KEY, sha, "medgemma", "medgemma-2", nowSeconds() - 60));
		String j = d.getExtractionJson();
		assertTrue(j, j.contains("\"provenance\":\"gateway-signed\""));
		assertTrue(j, j.contains("\"receiptIssuedAt\":" + (nowSeconds() - 60)));
		assertTrue(j, j.contains("\"gatewaySha256\":\"" + sha + "\""));
		assertEquals("medgemma", d.getExtractionEngine());
		assertEquals("medgemma-2", d.getExtractionModel());
	}

	@Test
	public void receipt_keyConfigured_missingOrForged_refused_nothingStored() {
		receiptKey = KEY;
		CredentialDocument d = upload(doc, null, null, PDF).record;
		Map<String, Object> f = new LinkedHashMap<String, Object>();
		f.put("holderName", "Test Doctor-One");
		String sha = DocumentStore.sha256(PDF);
		String other = DocumentStore.sha256("other".getBytes(StandardCharsets.US_ASCII));
		long t = nowSeconds();
		Object[][] bad = { { null, "extractionUnsigned" },
		        { receipt("another-key-of-the-client-0123456789abcdef", sha, "e", "m", t), "extractionInvalid" },
		        { receipt(KEY, other, "e", "m", t), "extractionInvalid" },
		        { receipt(KEY, sha, "e", "m", t - ExtractionReceipt.MAX_AGE_SECONDS - 1), "extractionInvalid" },
		        { receipt(KEY, sha, "e", "m", t + ExtractionReceipt.MAX_SKEW_SECONDS + 1), "extractionInvalid" },
		        { new ExtractionReceipt(sha, "e", "m", t, ExtractionReceipt.sign(KEY, sha, "e", "other-model", t)),
		                "extractionInvalid" },
		        { new ExtractionReceipt(sha, "e", "m", t, "zz"), "extractionInvalid" } };
		for (Object[] b : bad) {
			try {
				service.acceptExtraction(d.getUuid(), true, "e", "m", f, null, null, (ExtractionReceipt) b[0]);
				fail(String.valueOf(b[1]));
			}
			catch (ValidationException e) {
				assertTrue(String.valueOf(codes(e)), codes(e).contains(C((String) b[1])));
			}
		}
		assertNull(d.getExtractionJson());
	}

	@Test
	public void receipt_shortKey_isNotUsable_staysClientAsserted() {
		receiptKey = "too-short";
		CredentialDocument d = upload(doc, null, null, PDF).record;
		Map<String, Object> f = new LinkedHashMap<String, Object>();
		f.put("holderName", "Test Doctor-One");
		service.acceptExtraction(d.getUuid(), true, "e", "m", f, null, null, null);
		assertTrue(d.getExtractionJson().contains("client-asserted"));
	}

	@Test
	public void extraction_deaSchedules_keptOnlyWhenTheSameSet() {
		Credential c = add(doc, "medical_licence", "active", TODAY.plusYears(1), "CA");
		c.setDeaSchedules("2,3,4");
		CredentialDocument d = upload(doc, CredentialingService.OWNER_CREDENTIAL, c.getUuid(), PDF).record;
		Map<String, Object> f = new LinkedHashMap<String, Object>();
		f.put("deaSchedules", Arrays.asList("4", "3", "2"));
		service.acceptExtraction(d.getUuid(), true, "e", "m", f, null, null);
		assertTrue(d.getExtractionJson().contains("\"fields\":{\"deaSchedules\":[\"4\",\"3\",\"2\"]}"));
		f.put("deaSchedules", Arrays.asList("2", "3"));
		service.acceptExtraction(d.getUuid(), true, "e", "m", f, null, null);
		assertTrue(d.getExtractionJson().contains("\"notKept\":[\"deaSchedules\"]"));
	}

	// ── SEC-1780 (1.8.2): append-only history ──────────────────────────────────────────────────────────────────

	Map<String, CredentialHistory> rows(String kind, String uuid, String action) {
		Map<String, CredentialHistory> m = new LinkedHashMap<String, CredentialHistory>();
		for (CredentialHistory h : service.getHistory(kind, uuid)) {
			if (h.getAction().equals(action)) {
				m.put(h.getField(), h);
			}
		}
		return m;
	}

	@Test
	public void history_create_update_void_oneRowPerChangedField() {
		Credential c = service.saveCredential(null, doc, licence("MD-1", TODAY.plusYears(1))).record;
		Map<String, CredentialHistory> created = rows("credential", c.getUuid(), "create");
		assertEquals("MD-1", created.get("number").getNewValue());
		assertNull(created.get("number").getOldValue());
		assertEquals(TODAY.plusYears(1).toString(), created.get("expiresOn").getNewValue());
		assertFalse("unset fields have no row", created.containsKey("notes"));
		assertSame(admin, created.get("number").getChangedBy());
		assertEquals(d(TODAY), created.get("number").getChangedAt());
		assertSame(doc, created.get("number").getProvider());
		int before = history.size();
		CredentialValues v = licence("MD-2", TODAY.plusYears(2));
		v.status = "suspended";
		service.saveCredential(c.getUuid(), doc, v);
		Map<String, CredentialHistory> upd = rows("credential", c.getUuid(), "update");
		assertEquals(new HashSet<String>(Arrays.asList("number", "expiresOn", "status")), upd.keySet());
		assertEquals("MD-1", upd.get("number").getOldValue());
		assertEquals("MD-2", upd.get("number").getNewValue());
		assertEquals("active", upd.get("status").getOldValue());
		assertEquals("suspended", upd.get("status").getNewValue());
		assertEquals(before + 3, history.size());
		service.saveCredential(c.getUuid(), doc, v);
		assertEquals("a save without changes writes nothing", before + 3, history.size());
		service.voidCredential(c.getUuid(), "entered in error");
		Map<String, CredentialHistory> vd = rows("credential", c.getUuid(), "void");
		assertEquals("true", vd.get("voided").getNewValue());
		assertEquals("entered in error", vd.get("voidReason").getNewValue());
		assertEquals("history survives the void", 3 + created.size() + 2, service.getHistory("credential", c.getUuid()).size());
	}

	@Test
	public void history_expiry_requested_received_application() {
		service.saveCredential(null, doc, licence("MD-1", TODAY.plusDays(10)));
		Credential c = credentials.get(0);
		c.setExpiresOn(d(TODAY.minusDays(1)));
		service.runExpiryUpdate();
		CredentialHistory e = rows("credential", c.getUuid(), "expiry").get("status");
		assertEquals("active", e.getOldValue());
		assertEquals("expired", e.getNewValue());
		CredentialReference r = ref("ref.one@example.org");
		service.markReferenceRequested(r.getUuid(), null);
		assertEquals("requested", rows("reference", r.getUuid(), "requested").get("status").getNewValue());
		upload(doc, CredentialingService.OWNER_REFERENCE, r.getUuid(), PDF);
		assertEquals("received", rows("reference", r.getUuid(), "received").get("status").getNewValue());
		ApplicationValues a = new ApplicationValues();
		a.kind = CredentialingConfig.parse(gp).applicationKinds.keySet().iterator().next();
		a.status = "draft";
		CredentialApplication app = service.saveApplication(null, doc, a).record;
		a.status = "submitted";
		a.submittedOn = TODAY;
		service.saveApplication(app.getUuid(), doc, a);
		Map<String, CredentialHistory> u = rows("application", app.getUuid(), "update");
		assertEquals("draft", u.get("status").getOldValue());
		assertEquals(TODAY.toString(), u.get("submittedOn").getNewValue());
	}

	@Test
	public void history_needsView() {
		privileges.clear();
		try {
			service.getHistory("credential", "x");
			fail();
		}
		catch (APIAuthenticationException expected) {}
	}

	// ── SEC-1782 / SEC-1783 (1.8.2): storage folder pinned under the app data dir; fixed read error ─────────────

	@Test
	public void storeRoot_onlyInsideTheAppDataDir() throws Exception {
		File base = tmp.newFolder("appdata");
		File outside = tmp.newFolder("elsewhere");
		assertEquals(new File(base, "agenticmrs/credentials").getCanonicalFile(),
		    CredentialingServiceImpl.allowedStoreRoot(base, new File(base, "agenticmrs/credentials").getPath()));
		assertEquals("relative = under the data dir", new File(base, "docs").getCanonicalFile(),
		    CredentialingServiceImpl.allowedStoreRoot(base, "docs"));
		for (String bad : new String[] { outside.getPath(), base.getPath(), base.getPath() + "/../elsewhere", "..",
		        "/tmp", "/usr/local/tomcat/webapps/openmrs", "docs/../../elsewhere", "", "   " }) {
			assertNull(bad, CredentialingServiceImpl.allowedStoreRoot(base, bad));
		}
		File link = new File(base, "link");
		try {
			java.nio.file.Files.createSymbolicLink(link.toPath(), outside.toPath());
			assertNull("a symlink out of the data dir", CredentialingServiceImpl.allowedStoreRoot(base, "link/docs"));
		}
		catch (UnsupportedOperationException | java.io.IOException ignored) {
			// no symlinks on this file system
		}
	}

	CredentialingServiceImpl serviceWithStorageGp(final File base, final String value) {
		return new CredentialingServiceImpl() {

			@Override
			protected boolean hasPrivilege(String privilege) {
				return true;
			}

			@Override
			protected String globalProperty(String name) {
				return CredentialingService.GP_STORAGE_DIR.equals(name) ? value
				        : CredentialingConfig.GP.equals(name) ? gp : null;
			}

			@Override
			protected File appDataDir() {
				return base;
			}
		};
	}

	@Test
	public void storeRoot_gpOutside_refused_withoutNamingAPath() throws Exception {
		File base = tmp.newFolder("appdata2");
		File outside = tmp.newFolder("elsewhere2");
		try {
			serviceWithStorageGp(base, outside.getPath()).storeRoot();
			fail();
		}
		catch (ValidationException e) {
			assertTrue(codes(e).contains(C("notConfigured")));
			assertFalse(e.getMessage().contains(outside.getPath()));
			assertFalse(e.getMessage().contains(base.getPath()));
		}
		assertEquals(new File(base, "agenticmrs/credentials"), serviceWithStorageGp(base, null).storeRoot());
		assertEquals(new File(base, "x").getCanonicalFile(), serviceWithStorageGp(base, "x").storeRoot());
	}

	@Test
	public void readDocument_missingFile_fixedMessage() {
		CredentialDocument d = upload(doc, null, null, PDF).record;
		File f = new File(root, d.getStoragePath());
		assertTrue(f.delete());
		try {
			service.readDocument(d);
			fail();
		}
		catch (org.openmrs.api.APIException e) {
			assertEquals(CredentialingServiceImpl.READ_FAILED, e.getMessage());
			assertFalse(e.getMessage().contains(root.getPath()));
			assertNull("the cause (it names the path) is not passed on", e.getCause());
		}
	}

	/** BUG-0380 (1.8.2): no type lookup while the provider holds a new attribute without its value reference. */
	@Test
	public void providerSummary_noLookupWithAHalfBuiltAttribute_andValueReferencesSet() {
		CredentialValues v = licence("MD-1", TODAY.plusYears(1));
		v.verifiedOn = TODAY.minusDays(1);
		v.verificationMethod = "primary_source";
		service.saveCredential(null, doc, v);
		CredentialValues r = licence("MD-2", TODAY.plusYears(3));
		service.saveCredential(null, doc, r);
		service.voidCredential(credentials.get(1).getUuid(), "test");
		assertEquals("lookups that would auto-flush a half-built attribute", 0, lookupsWithHalfBuiltAttribute);
		for (ProviderAttribute a : doc.getAttributes()) {
			assertNotNull(a.getAttributeType().getName(), a.getValueReference());
		}
		assertEquals("MD-1", attr(doc, "license_number"));
		assertTrue(savedProviders.size() >= 3);
	}

	/** BUG-0383 (1.8.2): an admin without an email gets no "Please reply to ." sentence and no reply-to. */
	@Test
	public void reference_mailto_noAdminEmail_leavesTheReplySentenceOut() {
		admin.setEmail(null);
		CredentialReference r = ref("ref.one@example.org");
		CredentialingService.MailtoLink m = service.referenceMailto(r.getUuid());
		assertNull(m.replyTo);
		assertFalse(m.body, m.body.contains("Please reply to"));
		assertFalse(m.body.contains(" ."));
		assertFalse(m.href.contains("reply%20to"));
		assertTrue(m.body.endsWith("Clinic Admin"));
	}
}

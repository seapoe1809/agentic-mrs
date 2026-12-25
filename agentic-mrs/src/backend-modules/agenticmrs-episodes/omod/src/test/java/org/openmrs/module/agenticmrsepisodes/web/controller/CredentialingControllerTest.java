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
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.Date;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import javax.servlet.ServletOutputStream;
import javax.servlet.WriteListener;
import javax.servlet.http.HttpServletResponse;

import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.openmrs.BaseOpenmrsData;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.ProviderAttributeType;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialExpiryRunner;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingConfig;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingDao;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.ExtractionReceipt;
import org.openmrs.module.agenticmrsepisodes.credentialing.Credential;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialApplication;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialDocument;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialHistory;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialReference;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ObjectNotFoundException;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.SimpleTransactionStatus;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.validation.ObjectError;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.multipart.MultipartException;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.multipart.support.DefaultMultipartHttpServletRequest;

import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * TASK-0077: REST /agenticmrs/credentialing on the real service (its privilege and rule checks) with an in-memory DAO
 * and a temp store: the response shapes of the contract (harness/board/TASK-0077.md), 201 / idempotent client uuid,
 * partial update, 400 / 403 / 404, upload + download headers, alerts counts, mailto; 1.8.1: the multipart upload
 * through an XSSMultipartRequestWrapper-like request. Synthetic staff and files only.
 */
public class CredentialingControllerTest {

	static final LocalDate TODAY = LocalDate.of(2026, 12, 24);

	static final ZoneId ZONE = ZoneId.systemDefault();

	static final String U1 = "6f1c3a2e-0077-4b30-9a01-0000000000c1";

	@Rule
	public TemporaryFolder tmp = new TemporaryFolder();

	final Set<String> privileges = new HashSet<String>(
	        Arrays.asList(CredentialingService.PRIV_VIEW, CredentialingService.PRIV_MANAGE));

	final List<BaseOpenmrsData> rows = new ArrayList<BaseOpenmrsData>();

	final List<CredentialHistory> history = new ArrayList<CredentialHistory>();

	final User admin = new User(1);

	final Provider doc = new Provider(11);

	String gp;

	/** 1.8.3: other global properties (expiry job last-run record). */
	final Map<String, String> gps = new HashMap<String, String>();

	File root;

	CredentialingServiceImpl service;

	CredentialingController controller;

	// ── fixture ────────────────────────────────────────────────────────────────────────────────────────────────

	static File repo() {
		File d = new File(System.getProperty("user.dir")).getAbsoluteFile();
		while (d != null && !new File(d, "knowledgebase/credentialing/credential-types.json").isFile()) {
			d = d.getParentFile();
		}
		return d;
	}

	@SuppressWarnings("unchecked")
	static String kbJson() throws IOException {
		ObjectMapper om = new ObjectMapper();
		File kb = new File(repo(), "knowledgebase/credentialing");
		Map<String, Object> t = om.readValue(new File(kb, "credential-types.json"), Map.class);
		Map<String, Object> a = om.readValue(new File(kb, "alerts.json"), Map.class);
		Map<String, Object> att = om.readValue(new File(kb, "attribute-types.json"), Map.class);
		for (Map<String, Object> m : new Map[] { t, a }) {
			m.remove("description");
			m.remove("sources");
		}
		Map<String, Object> pa = new LinkedHashMap<String, Object>();
		for (Map<String, Object> x : (List<Map<String, Object>>) att.get("types")) {
			if (CredentialingConfig.ATTRIBUTE_KEYS.contains(x.get("key"))) {
				pa.put((String) x.get("key"), x.get("uuid"));
			}
		}
		Map<String, Object> root = new LinkedHashMap<String, Object>();
		root.put("types", t);
		root.put("alerts", a);
		root.put("provider_attributes", pa);
		return om.writeValueAsString(root);
	}

	@SuppressWarnings("unchecked")
	<T extends BaseOpenmrsData> List<T> all(Class<T> c, Provider p) {
		List<T> out = new ArrayList<T>();
		for (BaseOpenmrsData r : rows) {
			if (c.isInstance(r) && !Boolean.TRUE.equals(r.getVoided())) {
				Provider rp = r instanceof Credential ? ((Credential) r).getProvider()
				        : r instanceof CredentialApplication ? ((CredentialApplication) r).getProvider()
				                : r instanceof CredentialReference ? ((CredentialReference) r).getProvider()
				                        : ((CredentialDocument) r).getProvider();
				if (p == null || rp == p) {
					out.add((T) r);
				}
			}
		}
		return out;
	}

	@SuppressWarnings("unchecked")
	<T extends BaseOpenmrsData> T one(Class<T> c, String uuid) {
		for (BaseOpenmrsData r : rows) {
			if (c.isInstance(r) && r.getUuid().equals(uuid)) {
				return (T) r;
			}
		}
		return null;
	}

	@Before
	public void setUp() throws Exception {
		gp = kbJson();
		root = tmp.newFolder("store");
		admin.setUuid("user-1");
		Person ap = new Person(1);
		ap.addName(new PersonName("Clinic", null, "Admin"));
		admin.setPerson(ap);
		admin.setEmail("admin@example.org");
		doc.setUuid("prov-11");
		doc.setIdentifier("AMRS-DR-0001");
		Person dp = new Person(111);
		dp.addName(new PersonName("Test", null, "Doctor-One"));
		doc.setPerson(dp);
		Map<String, ProviderAttributeType> types = new HashMap<String, ProviderAttributeType>();
		for (String u : CredentialingConfig.parse(gp).providerAttributes.values()) {
			ProviderAttributeType t = new ProviderAttributeType();
			t.setUuid(u);
			types.put(u, t);
		}
		service = new CredentialingServiceImpl() {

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
			}

			@Override
			protected LocalDateTime now() {
				return TODAY.atTime(10, 15, 30);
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
				return root;
			}

			@Override
			protected ProviderAttributeType attributeType(String uuid) {
				return types.get(uuid);
			}

			@Override
			protected void saveProvider(Provider p) {
			}
		};
		service.setDao(new CredentialingDao() {

			@Override
			public Provider getProvider(String uuid) {
				return doc.getUuid().equals(uuid) ? doc : null;
			}

			@Override
			public List<Provider> getProviders(String q) {
				return Arrays.asList(doc);
			}

			@Override
			public Credential getCredential(String uuid) {
				return one(Credential.class, uuid);
			}

			@Override
			public List<Credential> getCredentials(Provider p) {
				return all(Credential.class, p);
			}

			@Override
			public List<Credential> getCredentialsPastExpiry(Date day) {
				List<Credential> out = new ArrayList<Credential>();
				for (Credential c : all(Credential.class, null)) {
					if (("active".equals(c.getStatus()) || "pending".equals(c.getStatus())) && c.getExpiresOn() != null
					        && c.getExpiresOn().before(day)) {
						out.add(c);
					}
				}
				return out;
			}

			@Override
			public List<Credential> getCredentialsDue(Collection<String> st, Date from, Date to) {
				List<Credential> out = new ArrayList<Credential>();
				for (Credential c : all(Credential.class, null)) {
					if (st.contains(c.getStatus()) && c.getExpiresOn() != null && !c.getExpiresOn().before(from)
					        && !c.getExpiresOn().after(to)) {
						out.add(c);
					}
				}
				return out;
			}

			@Override
			public CredentialApplication getApplication(String uuid) {
				return one(CredentialApplication.class, uuid);
			}

			@Override
			public List<CredentialApplication> getApplications(Provider p) {
				return all(CredentialApplication.class, p);
			}

			@Override
			public List<CredentialApplication> getApplicationsDue(Date from, Date to) {
				return new ArrayList<CredentialApplication>();
			}

			@Override
			public CredentialReference getReference(String uuid) {
				return one(CredentialReference.class, uuid);
			}

			@Override
			public List<CredentialReference> getReferences(Provider p) {
				return all(CredentialReference.class, p);
			}

			@Override
			public CredentialDocument getDocument(String uuid) {
				return one(CredentialDocument.class, uuid);
			}

			@Override
			public List<CredentialDocument> getDocuments(Provider p) {
				return all(CredentialDocument.class, p);
			}

			@Override
			public List<CredentialDocument> getDocumentsBySha(Provider p, String sha) {
				return new ArrayList<CredentialDocument>();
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
				if (!rows.contains(e)) {
					rows.add((BaseOpenmrsData) e);
				}
				return e;
			}
		});
		runner = new CredentialExpiryRunner() {

			@Override
			protected CredentialingService service() {
				runnerCalls++;
				return service;
			}

			@Override
			protected LocalDate today() {
				return TODAY;
			}
		};
		runner.setTransactionManager(new PlatformTransactionManager() {

			@Override
			public TransactionStatus getTransaction(TransactionDefinition d) {
				txEvents.add("begin");
				return new SimpleTransactionStatus(true);
			}

			@Override
			public void commit(TransactionStatus st) {
				txEvents.add("commit");
			}

			@Override
			public void rollback(TransactionStatus st) {
				txEvents.add("rollback");
			}
		});
		controller = new CredentialingController() {

			@Override
			protected CredentialingService service() {
				return service;
			}

			@Override
			protected CredentialExpiryRunner expiryRunner() {
				return runner;
			}
		};
	}

	CredentialExpiryRunner runner;

	int runnerCalls;

	final List<String> txEvents = new ArrayList<String>();

	/** A response that records status, headers and body (no servlet container in unit tests). */
	static class Resp {

		int status = 200;

		final Map<String, String> headers = new HashMap<String, String>();

		final ByteArrayOutputStream body = new ByteArrayOutputStream();

		String contentType;

		final HttpServletResponse proxy = (HttpServletResponse) Proxy.newProxyInstance(
		    HttpServletResponse.class.getClassLoader(), new Class<?>[] { HttpServletResponse.class }, (p, m, a) -> {
			    switch (m.getName()) {
				    case "setStatus":
					    status = (Integer) a[0];
					    return null;
				    case "setHeader":
					    headers.put((String) a[0], (String) a[1]);
					    return null;
				    case "setContentType":
					    contentType = (String) a[0];
					    return null;
				    case "getOutputStream":
					    return new ServletOutputStream() {

						    @Override
						    public void write(int b) {
							    body.write(b);
						    }

						    @Override
						    public boolean isReady() {
							    return true;
						    }

						    @Override
						    public void setWriteListener(WriteListener l) {
						    }
					    };
				    default:
					    return null;
			    }
		    });
	}

	static SimpleObject body(Object... kv) {
		SimpleObject b = new SimpleObject();
		for (int i = 0; i < kv.length; i += 2) {
			b.add((String) kv[i], kv[i + 1]);
		}
		return b;
	}

	@SuppressWarnings("unchecked")
	static Map<String, Object> map(Object o) {
		return (Map<String, Object>) o;
	}

	@SuppressWarnings("unchecked")
	static List<Object> list(Object o) {
		return (List<Object>) o;
	}

	static Set<String> codes(ValidationException e) {
		Set<String> s = new HashSet<String>();
		for (ObjectError o : e.getErrors().getGlobalErrors()) {
			s.add(o.getCode());
		}
		return s;
	}

	SimpleObject createLicence(Resp r) {
		return controller.createCredential(body("uuid", U1, "provider", "prov-11", "type", "medical_licence", "number",
		    "MD-0001", "issuingAuthority", "Test Medical Board", "jurisdiction", "CA", "issuedOn", "2024-01-01",
		    "expiresOn", "2027-01-20", "verifiedOn", "2026-12-01", "verificationMethod", "primary_source"), r.proxy);
	}

	// ── tests ──────────────────────────────────────────────────────────────────────────────────────────────────

	@Test
	public void config_listsTypesAndLimits() {
		SimpleObject c = controller.config();
		assertEquals(true, c.get("configured"));
		assertEquals("draft", c.get("kbStatus"));
		assertEquals(Arrays.asList(90, 60, 30), map(c.get("alerts")).get("thresholdsDays"));
		assertEquals(10L * 1024 * 1024, map(c.get("documents")).get("maxBytes"));
		boolean dea = false;
		for (Object t : list(c.get("types"))) {
			if ("dea".equals(map(t).get("id"))) {
				dea = true;
				assertEquals(true, map(t).get("schedules"));
				assertEquals("dea", map(t).get("numberCheck"));
			}
		}
		assertTrue(dea);
		gp = "";
		assertEquals(false, controller.config().get("configured"));
	}

	@Test
	public void create_201_rep_idempotent_partialUpdate() {
		Resp r = new Resp();
		SimpleObject c = createLicence(r);
		assertEquals(201, r.status);
		assertEquals(U1, c.get("uuid"));
		assertEquals("State medical licence", c.get("typeLabel"));
		assertEquals("2027-01-20", c.get("expiresOn"));
		assertEquals("active", c.get("status"));
		assertEquals("active", c.get("effectiveStatus"));
		assertEquals((Object) 27L, c.get("daysLeft"));
		assertEquals("30", c.get("alertLevel"));
		assertEquals("user-1", map(c.get("verifiedBy")).get("uuid"));
		assertEquals("Test Doctor-One", map(c.get("provider")).get("display"));
		assertTrue(list(c.get("warnings")).isEmpty());
		// same client uuid again: the stored record, not a second row
		Resp r2 = new Resp();
		SimpleObject again = createLicence(r2);
		assertEquals(200, r2.status);
		assertEquals(U1, again.get("uuid"));
		assertEquals(1, service.getCredentials(doc).size());
		// partial update keeps the other fields
		SimpleObject u = controller.updateCredential(U1, body("expiresOn", "2029-01-31", "notes", "renewed"));
		assertEquals("2029-01-31", u.get("expiresOn"));
		assertEquals("MD-0001", u.get("number"));
		assertEquals("renewed", u.get("notes"));
		assertNull(u.get("alertLevel"));
	}

	@Test
	public void create_errors_are400WithAllCodes() {
		try {
			controller.createCredential(body("provider", "prov-11", "type", "dea", "number", "AB1234564",
			    "jurisdiction", "CA"), new Resp().proxy);
			fail();
		}
		catch (ValidationException e) {
			Set<String> c = codes(e);
			assertTrue(c.toString(), c.contains("agenticmrs.credentialing.deaCheckDigit"));
			assertTrue(c.contains("agenticmrs.credentialing.expiryRequired"));
			assertTrue(c.contains("agenticmrs.credentialing.schedulesRequired"));
		}
	}

	@Test
	public void badShapes_are400_unknown_404() {
		try {
			controller.createCredential(body("provider", "prov-11", "type", "bls", "role", "x"), new Resp().proxy);
			fail();
		}
		catch (IllegalRequestException expected) {}
		try {
			controller.createCredential(body("provider", "prov-11", "type", "bls", "expiresOn", "31/12/2027"),
			    new Resp().proxy);
			fail();
		}
		catch (IllegalRequestException expected) {}
		try {
			controller.createCredential(body("provider", "prov-99", "type", "bls"), new Resp().proxy);
			fail();
		}
		catch (ObjectNotFoundException expected) {}
		try {
			controller.credential("cred-unknown");
			fail();
		}
		catch (ObjectNotFoundException expected) {}
	}

	@Test
	public void withoutPrivilege_403() {
		privileges.clear();
		try {
			controller.config();
			fail();
		}
		catch (APIAuthenticationException expected) {}
		try {
			controller.alerts(null);
			fail();
		}
		catch (APIAuthenticationException expected) {}
		privileges.add(CredentialingService.PRIV_VIEW);
		controller.alerts(null);
		try {
			createLicence(new Resp());
			fail();
		}
		catch (APIAuthenticationException expected) {}
	}

	@Test
	public void check_returnsErrorsAndWarnings_savesNothing() {
		SimpleObject r = controller.checkCredential(body("provider", "prov-11", "type", "npi", "number", "1234567894",
		    "holderName", "Somebody Else"));
		assertEquals("agenticmrs.credentialing.npiCheckDigit", map(list(r.get("errors")).get(0)).get("code"));
		assertEquals("agenticmrs.credentialing.holderNameMismatch", map(list(r.get("warnings")).get(0)).get("code"));
		assertTrue(service.getCredentials(doc).isEmpty());
	}

	@Test
	public void delete_voids_and_404s_after() {
		createLicence(new Resp());
		controller.deleteCredential(U1, "entered in error");
		Credential c = service.getCredential(U1);
		assertTrue(c.getVoided());
		assertEquals("entered in error", c.getVoidReason());
		try {
			controller.credential(U1);
			fail();
		}
		catch (ObjectNotFoundException expected) {}
	}

	@Test
	public void alerts_countsAndRows() {
		createLicence(new Resp());
		SimpleObject a = controller.alerts(null);
		Map<String, Object> counts = map(a.get("counts"));
		assertEquals((Object) 1, counts.get("d30"));
		assertEquals((Object) 0, counts.get("expired"));
		assertEquals((Object) 1, counts.get("total"));
		Map<String, Object> row = map(list(a.get("results")).get(0));
		assertEquals("credential", row.get("kind"));
		assertEquals("30", row.get("level"));
		assertEquals((Object) 27L, row.get("daysLeft"));
		assertEquals("State medical licence", map(row.get("record")).get("label"));
		SimpleObject staff = controller.providers(null, null);
		Map<String, Object> s0 = map(list(staff.get("results")).get(0));
		assertEquals("active", s0.get("status"));
		assertEquals("30", s0.get("alertLevel"));
		assertEquals((Object) 1, map(s0.get("counts")).get("credentials"));
	}

	@Test
	public void upload_download_headers_and_extraction() throws Exception {
		createLicence(new Resp());
		byte[] pdf = "%PDF-1.4\nsynthetic licence\n".getBytes(StandardCharsets.US_ASCII);
		Resp up = new Resp();
		SimpleObject d = controller.store("prov-11", U1, null, null, "Licence", "scan\".pdf", new ByteArrayInputStream(pdf),
		    up.proxy);
		assertEquals(201, up.status);
		assertEquals("application/pdf", d.get("mimeType"));
		assertEquals("credential", map(d.get("owner")).get("kind"));
		assertEquals(U1, map(d.get("owner")).get("uuid"));
		assertTrue(!d.containsKey("storagePath"));
		assertNull(d.get("extraction"));
		String uuid = (String) d.get("uuid");
		Resp down = new Resp();
		controller.download(uuid, down.proxy);
		assertArrayEquals(pdf, down.body.toByteArray());
		assertEquals("application/pdf", down.contentType);
		assertEquals("attachment; filename=\"scan.pdf\"", down.headers.get("Content-Disposition"));
		assertEquals("nosniff", down.headers.get("X-Content-Type-Options"));
		assertEquals("no-store", down.headers.get("Cache-Control"));
		try {
			controller.store("prov-11", U1, "app-x", null, null, "a.pdf", new ByteArrayInputStream(pdf), null);
			fail();
		}
		catch (ValidationException e) {
			assertTrue(codes(e).contains("agenticmrs.credentialing.oneOwnerOnly"));
		}
		try {
			controller.extraction(uuid, body("accepted", "true", "engine", "medgemma", "model", "m", "fields",
			    new HashMap<String, Object>()));
			fail("a string 'true' is not acceptance");
		}
		catch (ValidationException e) {
			assertTrue(codes(e).contains("agenticmrs.credentialing.extractionNotAccepted"));
		}
		Map<String, Object> fields = new LinkedHashMap<String, Object>();
		fields.put("number", "MD-0001");
		SimpleObject x = controller.extraction(uuid,
		    body("accepted", true, "engine", "medgemma", "model", "medgemma-2", "fields", fields));
		assertEquals("MD-0001", map(map(x.get("extraction")).get("fields")).get("number"));
		assertEquals("user-1", map(map(x.get("extraction")).get("acceptedBy")).get("uuid"));
		// tampered file on disk is not served
		Files.write(new File(root, "prov-11/" + uuid + ".pdf").toPath(), "%PDF-x".getBytes(StandardCharsets.US_ASCII));
		try {
			controller.download(uuid, new Resp().proxy);
			fail();
		}
		catch (RuntimeException expected) {}
	}

	// ── 1.8.2: history (SEC-1780), gateway sha256 (SEC-1784), fixed download error (SEC-1783) ─────────────────

	@Test
	public void history_endpoint_listsChangedFields_oldestFirst() {
		createLicence(new Resp());
		controller.updateCredential(U1, body("status", "suspended"));
		SimpleObject h = controller.history("credential", U1);
		List<Object> res = list(h.get("results"));
		assertTrue(res.size() > 3);
		Map<String, Object> last = map(res.get(res.size() - 1));
		assertEquals("update", last.get("action"));
		assertEquals("status", last.get("field"));
		assertEquals("active", last.get("oldValue"));
		assertEquals("suspended", last.get("newValue"));
		assertEquals("user-1", map(last.get("changedBy")).get("uuid"));
		assertNotNull(last.get("changedAt"));
		assertEquals("create", map(res.get(0)).get("action"));
		controller.deleteCredential(U1, "entered in error");
		assertEquals("a removed record keeps its history", "void",
		    map(list(controller.history("credential", U1).get("results")).get(res.size() + 1)).get("action"));
		try {
			controller.history("credential", "6f1c3a2e-0077-4b30-9a01-0000000000ff");
			fail();
		}
		catch (ObjectNotFoundException expected) {}
		privileges.clear();
		try {
			controller.history("credential", U1);
			fail();
		}
		catch (APIAuthenticationException expected) {}
	}

	@Test
	public void extraction_sha256_boundToTheDocument_andNotKeptListed() throws Exception {
		createLicence(new Resp());
		byte[] pdf = "%PDF-1.4\nsynthetic licence two\n".getBytes(StandardCharsets.US_ASCII);
		SimpleObject d = controller.store("prov-11", U1, null, null, null, "b.pdf", new ByteArrayInputStream(pdf), null);
		String uuid = (String) d.get("uuid");
		Map<String, Object> fields = new LinkedHashMap<String, Object>();
		fields.put("number", "MD-0001");
		fields.put("jurisdiction", "NV");
		try {
			controller.extraction(uuid, body("accepted", true, "engine", "e", "model", "m", "fields", fields, "sha256",
			    "0000000000000000000000000000000000000000000000000000000000000000"));
			fail();
		}
		catch (ValidationException e) {
			assertTrue(codes(e).contains("agenticmrs.credentialing.extractionInvalid"));
		}
		SimpleObject x = controller.extraction(uuid, body("accepted", true, "engine", "e", "model", "m", "fields", fields,
		    "sha256", d.get("sha256")));
		Map<String, Object> ex = map(x.get("extraction"));
		assertEquals("MD-0001", map(ex.get("fields")).get("number"));
		assertTrue(!map(ex.get("fields")).containsKey("jurisdiction"));
		assertEquals(Arrays.asList("jurisdiction"), ex.get("notKept"));
		assertEquals(d.get("sha256"), ex.get("sha256"));
		assertEquals("no receipt key in tests", "client-asserted", ex.get("provenance"));
		List<Object> h = list(controller.history("document", uuid).get("results"));
		assertEquals("extraction", map(h.get(h.size() - 1)).get("action"));
	}

	/** SEC-1784 (1.8.4): the receipt object is parsed strictly; the service checks it. */
	@Test
	public void extraction_receipt_parsedStrictly() throws Exception {
		Map<String, Object> r = new LinkedHashMap<String, Object>();
		r.put("sha256", "AB" + zeros(62));
		r.put("engine", "medgemma");
		r.put("model", "medgemma-2");
		r.put("issuedAt", 1766000000L);
		r.put("signature", zeros(64));
		ExtractionReceipt x = CredentialingController.receipt(r);
		assertEquals("ab" + zeros(62), x.sha256);
		assertEquals(1766000000L, x.issuedAt);
		assertEquals("medgemma-2", x.model);
		assertNull(CredentialingController.receipt(null));
		Object[] bad = { "text", Collections.singletonMap("extra", "x"), withAt(r, "1766000000"), withAt(r, 1.5) };
		for (Object b : bad) {
			try {
				CredentialingController.receipt(b);
				fail(String.valueOf(b));
			}
			catch (ValidationException e) {
				assertTrue(codes(e).contains("agenticmrs.credentialing.extractionInvalid"));
			}
		}
	}

	static String zeros(int n) {
		StringBuilder sb = new StringBuilder();
		for (int i = 0; i < n; i++) {
			sb.append('0');
		}
		return sb.toString();
	}

	static Map<String, Object> withAt(Map<String, Object> r, Object at) {
		Map<String, Object> m = new LinkedHashMap<String, Object>(r);
		m.put("issuedAt", at);
		return m;
	}

	@Test
	public void download_missingFile_errorNamesNoPath() throws Exception {
		createLicence(new Resp());
		byte[] pdf = "%PDF-1.4\nsynthetic\n".getBytes(StandardCharsets.US_ASCII);
		String uuid = (String) controller.store("prov-11", U1, null, null, null, "c.pdf", new ByteArrayInputStream(pdf),
		    null).get("uuid");
		assertTrue(new File(root, "prov-11/" + uuid + ".pdf").delete());
		try {
			controller.download(uuid, new Resp().proxy);
			fail();
		}
		catch (RuntimeException e) {
			assertEquals("the stored file of this document cannot be read", e.getMessage());
			assertTrue(!e.getMessage().contains(root.getPath()));
		}
	}

	@Test
	public void reference_mailto_then_requested() {
		Resp r = new Resp();
		SimpleObject ref = controller.createReference(body("provider", "prov-11", "refereeName", "Ref One",
		    "refereeRole", "Chief of Medicine", "refereeEmail", "ref.one@example.org"), r.proxy);
		assertEquals(201, r.status);
		assertEquals("not_requested", ref.get("status"));
		String uuid = (String) ref.get("uuid");
		SimpleObject m = controller.mailto(uuid);
		assertTrue(((String) m.get("href")).startsWith("mailto:ref.one@example.org?subject="));
		assertEquals(false, m.get("replyToMissing"));
		assertEquals("not_requested", controller.reference(uuid).get("status"));
		SimpleObject after = controller.requested(uuid, body("sentOn", "2026-12-23"));
		assertEquals("requested", after.get("status"));
		assertEquals("2026-12-23", after.get("requestedOn"));
		SimpleObject rec = controller.updateReference(uuid, body("status", "received", "receivedOn", "2026-12-24"));
		assertEquals("received", rec.get("status"));
		assertEquals("Ref One", rec.get("refereeName"));
		try {
			controller.updateReference(uuid, body("uuid", "x"));
			fail();
		}
		catch (IllegalRequestException expected) {}
	}

	@Test
	public void application_create_and_due() {
		Resp r = new Resp();
		SimpleObject a = controller.createApplication(body("provider", "prov-11", "kind", "recredentialing",
		    "organisation", "Test General Hospital", "nextDueOn", "2027-02-01"), r.proxy);
		assertEquals(201, r.status);
		assertEquals("draft", a.get("status"));
		assertEquals("Recredentialing", a.get("kindLabel"));
		assertEquals("60", a.get("alertLevel"));
		assertEquals((Object) 1, list(controller.applications("prov-11").get("results")).size());
	}

	static final byte[] PNG = { (byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D, 'I', 'H', 'D', 'R' };

	// ── 1.8.1: the multipart path as the live server delivers it ────────────────────────────────────────────────
	//
	// OpenMRS resolves the multipart body (CommonsMultipartResolver = a DefaultMultipartHttpServletRequest with
	// files), then legacyui 2.2.0's XSSFilter wraps it in org.openmrs.web.xss.XSSMultipartRequestWrapper. legacyui is
	// not on the test classpath, so XssMultipartStub copies that class (javap of legacyui-2.2.0: it extends
	// DefaultMultipartHttpServletRequest with no files of its own and overrides only getRequest, getParameter,
	// getParameterValues, getParameterNames, getFile, getFiles and getMultiFileMap). 1.8.0 called the inherited
	// getFileMap() and got IllegalStateException "Multipart request not initialized" = 500 on every upload.

	/** Same overrides as legacyui 2.2.0 XSSMultipartRequestWrapper (sanitising left out: no XSSUtil here). */
	static class XssMultipartStub extends DefaultMultipartHttpServletRequest {

		XssMultipartStub(DefaultMultipartHttpServletRequest resolved) {
			super(resolved);
		}

		@Override
		public DefaultMultipartHttpServletRequest getRequest() {
			return (DefaultMultipartHttpServletRequest) super.getRequest();
		}

		@Override
		public String getParameter(String name) {
			return getRequest().getParameter(name);
		}

		@Override
		public String[] getParameterValues(String name) {
			return getRequest().getParameterValues(name);
		}

		@Override
		public Enumeration<String> getParameterNames() {
			return getRequest().getParameterNames();
		}

		@Override
		public MultipartFile getFile(String name) {
			return getRequest().getFile(name);
		}

		@Override
		public List<MultipartFile> getFiles(String name) {
			return getRequest().getFiles(name);
		}

		@Override
		public MultiValueMap<String, MultipartFile> getMultiFileMap() {
			return getRequest().getMultiFileMap();
		}
	}

	/** A wrapper whose body cannot be read at all: proves which checks run before the body is touched. */
	static class BrokenMultipart extends XssMultipartStub {

		BrokenMultipart(DefaultMultipartHttpServletRequest resolved) {
			super(resolved);
		}

		@Override
		public Enumeration<String> getParameterNames() {
			throw new MultipartException("Failed to parse multipart servlet request");
		}

		@Override
		public MultipartFile getFile(String name) {
			throw new IllegalStateException("Multipart request not initialized");
		}

		@Override
		public MultiValueMap<String, MultipartFile> getMultiFileMap() {
			throw new IllegalStateException("Multipart request not initialized");
		}
	}

	static DefaultMultipartHttpServletRequest resolved(Map<String, String> form, MultipartFile... files) {
		MockHttpServletRequest raw = new MockHttpServletRequest("POST",
		        "/openmrs/ws/rest/v1/agenticmrs/credentialing/document");
		raw.setContentType("multipart/form-data; boundary=x");
		MultiValueMap<String, MultipartFile> fm = new LinkedMultiValueMap<String, MultipartFile>();
		for (MultipartFile f : files) {
			fm.add(f.getName(), f);
		}
		Map<String, String[]> params = new LinkedHashMap<String, String[]>();
		for (Map.Entry<String, String> e : form.entrySet()) {
			params.put(e.getKey(), new String[] { e.getValue() });
		}
		return new DefaultMultipartHttpServletRequest(raw, fm, params, new LinkedHashMap<String, String>());
	}

	static XssMultipartStub xss(Map<String, String> form, MultipartFile... files) {
		return new XssMultipartStub(resolved(form, files));
	}

	static Map<String, String> form(String... kv) {
		Map<String, String> m = new LinkedHashMap<String, String>();
		for (int i = 0; i < kv.length; i += 2) {
			m.put(kv[i], kv[i + 1]);
		}
		return m;
	}

	static MockMultipartFile file(String name, String fileName, byte[] bytes) {
		return new MockMultipartFile(name, fileName, "application/octet-stream", bytes);
	}

	static String code(ValidationException e) {
		return e.getErrors().getGlobalErrors().get(0).getCode();
	}

	@Test
	public void stub_isFaithful_getFileMapThrowsLikeLive() {
		XssMultipartStub r = xss(form("provider", "prov-11"), file("file", "a.png", PNG));
		assertNotNull(r.getFile("file"));
		assertEquals(1, r.getMultiFileMap().size());
		try {
			r.getFileMap();
			fail("the 1.8.0 call path must fail on this wrapper, else the stub does not model legacyui");
		}
		catch (IllegalStateException expected) {
			assertEquals("Multipart request not initialized", expected.getMessage());
		}
		try {
			r.getFileNames();
			fail();
		}
		catch (IllegalStateException expected) {}
	}

	@Test
	public void upload_throughXssWrapper_201_onCredential() throws Exception {
		createLicence(new Resp());
		Resp up = new Resp();
		SimpleObject d = controller.upload(
		    xss(form("provider", "prov-11", "credential", U1, "title", "Licence scan"), file("file", "scan.png", PNG)),
		    up.proxy);
		assertEquals(201, up.status);
		assertEquals("image/png", d.get("mimeType"));
		assertEquals("Licence scan", d.get("title"));
		assertEquals(U1, map(d.get("owner")).get("uuid"));
		assertEquals(1, service.getDocuments(doc, null, null).size());
	}

	@Test
	public void withoutManage_403_beforeTheBodyIsRead() {
		privileges.clear();
		privileges.add(CredentialingService.PRIV_VIEW); // a nurse-like user: may not even have this; still 403
		try {
			controller.upload(new BrokenMultipart(resolved(form())), new Resp().proxy);
			fail();
		}
		catch (APIAuthenticationException expected) {}
		privileges.clear();
		try {
			controller.upload(new BrokenMultipart(resolved(form())), new Resp().proxy);
			fail();
		}
		catch (APIAuthenticationException expected) {}
		try {
			controller.upload(new MockHttpServletRequest("POST", "/x"), new Resp().proxy);
			fail("not multipart and not allowed: 403 first");
		}
		catch (APIAuthenticationException expected) {}
		assertTrue(rows.isEmpty());
	}

	@Test
	public void unreadableMultipart_is400_notA500() {
		try {
			controller.upload(new BrokenMultipart(resolved(form("provider", "prov-11"), file("file", "a.png", PNG))),
			    new Resp().proxy);
			fail();
		}
		catch (ValidationException e) {
			assertEquals("agenticmrs.credentialing.fileUnreadable", code(e));
		}
		// a file whose stream cannot be opened (resolver temp file gone)
		MockMultipartFile gone = new MockMultipartFile("file", "a.png", "image/png", PNG) {

			@Override
			public java.io.InputStream getInputStream() throws java.io.IOException {
				throw new java.io.IOException("temp file removed");
			}
		};
		try {
			controller.upload(xss(form("provider", "prov-11"), gone), new Resp().proxy);
			fail();
		}
		catch (ValidationException e) {
			assertEquals("agenticmrs.credentialing.fileUnreadable", code(e));
		}
		assertTrue(rows.isEmpty());
	}

	@Test
	public void sizeTypeAndShapeChecks_stillApply() {
		// 10.5 MB with a valid PNG header: over the knowledgebase 10 MB limit
		byte[] big = Arrays.copyOf(PNG, 10 * 1024 * 1024 + 512 * 1024);
		try {
			controller.upload(xss(form("provider", "prov-11"), file("file", "big.png", big)), new Resp().proxy);
			fail();
		}
		catch (ValidationException e) {
			assertEquals("agenticmrs.credentialing.fileTooLarge", code(e));
		}
		try {
			controller.upload(xss(form("provider", "prov-11"), file("file", "evil.png", "<html>".getBytes())),
			    new Resp().proxy);
			fail();
		}
		catch (ValidationException e) {
			assertEquals("agenticmrs.credentialing.fileType", code(e));
		}
		try {
			controller.upload(xss(form("provider", "prov-11"), file("file", "empty.png", new byte[0])), new Resp().proxy);
			fail();
		}
		catch (ValidationException e) {
			assertEquals("agenticmrs.credentialing.fileEmpty", code(e));
		}
		try {
			controller.upload(xss(form("provider", "prov-11")), new Resp().proxy);
			fail();
		}
		catch (ValidationException e) {
			assertEquals("agenticmrs.credentialing.fileRequired", code(e));
		}
		try {
			controller.upload(new MockHttpServletRequest("POST", "/x"), new Resp().proxy);
			fail();
		}
		catch (ValidationException e) {
			assertEquals("agenticmrs.credentialing.fileRequired", code(e));
		}
		try {
			controller.upload(xss(form("provider", "prov-11", "role", "x"), file("file", "a.png", PNG)), new Resp().proxy);
			fail();
		}
		catch (IllegalRequestException expected) {}
		try {
			controller.upload(xss(form("provider", "prov-11"), file("file", "a.png", PNG), file("other", "b.png", PNG)),
			    new Resp().proxy);
			fail();
		}
		catch (IllegalRequestException expected) {}
		try {
			controller.upload(xss(form("provider", "prov-11"), file("file", "a.png", PNG), file("file", "b.png", PNG)),
			    new Resp().proxy);
			fail();
		}
		catch (IllegalRequestException expected) {}
		assertTrue(service.getDocuments(doc, null, null).isEmpty());
	}

	@Test
	public void lazyMultipartFailure_handler_is400() {
		Resp r = new Resp();
		SimpleObject b = controller.multipartExceptionHandler(new MaxUploadSizeExceededException(75_000_000L),
		    new MockHttpServletRequest(), r.proxy);
		assertEquals(400, r.status);
		assertEquals("agenticmrs.credentialing.fileTooLarge",
		    map(list(map(b.get("error")).get("globalErrors")).get(0)).get("code"));
		Resp r2 = new Resp();
		SimpleObject b2 = controller.multipartExceptionHandler(new MultipartException("bad boundary"),
		    new MockHttpServletRequest(), r2.proxy);
		assertEquals(400, r2.status);
		assertEquals("agenticmrs.credentialing.fileUnreadable",
		    map(list(map(b2.get("error")).get("globalErrors")).get(0)).get("code"));
	}

	@Test
	public void referenceLetter_marksReceivedToday_andThePhonesSecondCallIsHarmless() throws Exception {
		Resp c = new Resp();
		SimpleObject ref = controller.createReference(body("provider", "prov-11", "refereeName", "Ref One",
		    "refereeEmail", "ref.one@example.org"), c.proxy);
		String uuid = (String) ref.get("uuid");
		controller.requested(uuid, body("sentOn", "2026-12-20"));
		Resp up = new Resp();
		SimpleObject d = controller.upload(
		    xss(form("provider", "prov-11", "reference", uuid, "title", "Letter"), file("file", "letter.png", PNG)),
		    up.proxy);
		assertEquals(201, up.status);
		assertEquals("reference", map(d.get("owner")).get("kind"));
		CredentialReference stored = service.getReference(uuid);
		assertEquals("received", stored.getStatus());
		assertEquals("2026-12-24", controller.reference(uuid).get("receivedOn"));
		assertEquals("2026-12-20", controller.reference(uuid).get("requestedOn"));
		// what the phone sends next: same values, accepted, nothing changes
		SimpleObject after = controller.updateReference(uuid, body("status", "received", "receivedOn", "2026-12-24"));
		assertEquals("received", after.get("status"));
		assertEquals("2026-12-24", after.get("receivedOn"));
		// a second letter for an already received reference keeps the first date
		stored.setReceivedOn(Date.from(LocalDate.of(2026, 12, 22).atStartOfDay(ZONE).toInstant()));
		controller.upload(xss(form("provider", "prov-11", "reference", uuid), file("file", "letter2.png", PNG)),
		    new Resp().proxy);
		assertEquals("2026-12-22", controller.reference(uuid).get("receivedOn"));
		// documents on other owners do not touch references
		Resp c2 = new Resp();
		String other = (String) controller.createReference(body("provider", "prov-11", "refereeName", "Ref Two"), c2.proxy)
		        .get("uuid");
		controller.upload(xss(form("provider", "prov-11"), file("file", "cv.png", PNG)), new Resp().proxy);
		assertEquals("not_requested", controller.reference(other).get("status"));
	}

	// ── 1.8.3: POST /expiry/run-now ─────────────────────────────────────────────────────────────────────────────

	Credential pastExpiryLicence() {
		Credential c = new Credential();
		c.setUuid("cred-past");
		c.setProvider(doc);
		c.setType("medical_licence");
		c.setNumber("MD-PAST");
		c.setIssuingAuthority("Test Medical Board");
		c.setJurisdiction("CA");
		c.setStatus("active");
		c.setExpiresOn(Date.from(TODAY.minusDays(3).atStartOfDay(ZONE).toInstant()));
		c.setVoided(false);
		rows.add(c);
		return c;
	}

	@Test
	public void runNow_admin_runsInATransaction_returnsCounts_recordsTheRun() {
		Credential c = pastExpiryLicence();
		gps.put(CredentialingService.GP_EXPIRY_LAST_RUN, "2026-12-24T01:30:00 scheduled expired=0 providers=0");
		Resp r = new Resp();
		SimpleObject o = controller.runExpiryNow(r.proxy);
		assertEquals(200, r.status);
		assertEquals(true, o.get("ran"));
		assertEquals("ran", o.get("outcome"));
		assertEquals("manual", o.get("trigger"));
		assertEquals(Integer.valueOf(1), o.get("expired"));
		assertEquals(Integer.valueOf(1), o.get("providersResynced"));
		assertEquals("2026-12-24T10:15:30", o.get("ranAt"));
		assertEquals("run-now ignores today's earlier run", "2026-12-24T01:30:00 scheduled expired=0 providers=0",
		    o.get("previousRun"));
		assertEquals("01:30", o.get("runTime"));
		assertEquals(false, o.get("scheduled"));
		assertEquals("expired", c.getStatus());
		assertEquals("2026-12-24T10:15:30 manual expired=1 providers=1", gps.get(CredentialingService.GP_EXPIRY_LAST_RUN));
		assertEquals(Arrays.asList("begin", "commit"), txEvents);
		assertEquals("counts only: no names or numbers in the body",
		    new HashSet<String>(Arrays.asList("ran", "outcome", "trigger", "expired", "providersResynced", "ranAt",
		        "previousRun", "runTime", "scheduled")), o.keySet());
	}

	@Test
	public void runNow_withoutManage_403_beforeAnythingRuns() {
		Credential c = pastExpiryLicence();
		for (Set<String> p : Arrays.<Set<String>> asList(new HashSet<String>(),
		    new HashSet<String>(Arrays.asList(CredentialingService.PRIV_VIEW)),
		    new HashSet<String>(Arrays.asList(CredentialingService.PRIV_MANAGE)))) {
			privileges.clear();
			privileges.addAll(p);
			try {
				controller.runExpiryNow(new Resp().proxy);
				fail("run-now needs View + Manage Credentials: " + p);
			}
			catch (APIAuthenticationException expected) {}
		}
		assertEquals(0, runnerCalls);
		assertTrue(txEvents.isEmpty());
		assertEquals("active", c.getStatus());
		assertNull(gps.get(CredentialingService.GP_EXPIRY_LAST_RUN));
	}

	@Test
	public void runNow_whileTheScheduledRunHoldsTheLock_409busy() throws Exception {
		final java.util.concurrent.CountDownLatch inside = new java.util.concurrent.CountDownLatch(1);
		final java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
		final CredentialingService slow = (CredentialingService) Proxy.newProxyInstance(getClass().getClassLoader(),
		    new Class<?>[] { CredentialingService.class }, (p, m, a) -> {
			    inside.countDown();
			    release.await(10, java.util.concurrent.TimeUnit.SECONDS);
			    return CredentialingService.ExpiryRun.busy("scheduled");
		    });
		CredentialExpiryRunner held = new CredentialExpiryRunner() {

			@Override
			protected CredentialingService service() {
				return slow;
			}

			@Override
			protected <T> T inDaemon(java.util.concurrent.Callable<T> c) throws Exception {
				return c.call();
			}
		};
		held.setTransactionManager(new PlatformTransactionManager() {

			@Override
			public TransactionStatus getTransaction(TransactionDefinition d) {
				return new SimpleTransactionStatus(true);
			}

			@Override
			public void commit(TransactionStatus st) {
			}

			@Override
			public void rollback(TransactionStatus st) {
			}
		});
		held.start(new org.openmrs.module.DaemonToken("t"));
		Thread t = new Thread(() -> {
			try {
				held.runAsDaemon(CredentialingService.TRIGGER_SCHEDULED);
			}
			catch (Exception ignored) {
				// test thread
			}
		});
		t.start();
		try {
			assertTrue(inside.await(10, java.util.concurrent.TimeUnit.SECONDS));
			runner = held;
			Resp r = new Resp();
			SimpleObject o = controller.runExpiryNow(r.proxy);
			assertEquals(409, r.status);
			assertEquals("busy", o.get("outcome"));
			assertEquals(false, o.get("ran"));
		}
		finally {
			release.countDown();
			t.join(10_000);
			held.stop();
		}
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.it;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.File;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.hibernate.FlushMode;
import org.hibernate.SessionFactory;
import org.junit.jupiter.api.Test;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.ProviderAttribute;
import org.openmrs.ProviderAttributeType;
import org.openmrs.api.context.Context;
import org.openmrs.customdatatype.datatype.DateDatatype;
import org.openmrs.customdatatype.datatype.FreeTextDatatype;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingConfig;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingDao;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingServiceImpl;
import org.openmrs.module.agenticmrsepisodes.credentialing.Credential;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialHistory;
import org.openmrs.web.test.jupiter.BaseModuleWebContextSensitiveTest;
import org.springframework.beans.factory.annotation.Autowired;

import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * BUG-0380 (1.8.2): saving a licence that changes the Provider summary attributes, through the REAL ProviderService and
 * Hibernate (auto flush on), for a provider that already has the summary attributes. 1.8.1 failed with
 * "not-null property references a null or transient value: ProviderAttribute.valueReference": a type lookup auto-flushed
 * the provider while it held a new attribute without its value reference. The credentialing tables are not mapped in
 * this core test context, so the module DAO is an in-memory list; the provider side is real. Synthetic data only.
 */
public class CredentialProviderSummaryTest extends BaseModuleWebContextSensitiveTest {

	@Autowired
	SessionFactory sessions;

	static File repo() {
		File d = new File(System.getProperty("user.dir")).getAbsoluteFile();
		while (d != null && !new File(d, "knowledgebase/credentialing/credential-types.json").isFile()) {
			d = d.getParentFile();
		}
		assertNotNull(d, "repo root");
		return d;
	}

	@SuppressWarnings("unchecked")
	static Map<String, Object> kb(String name) throws Exception {
		return new ObjectMapper().readValue(new File(repo(), "knowledgebase/credentialing/" + name), Map.class);
	}

	/** The GP JSON kb-sync writes (same shape as the omod CredentialingControllerTest). */
	@SuppressWarnings("unchecked")
	static String configJson(Map<String, Object> att) throws Exception {
		Map<String, Object> t = kb("credential-types.json");
		Map<String, Object> a = kb("alerts.json");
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
		return new ObjectMapper().writeValueAsString(root);
	}

	static Date day(LocalDate d) {
		return Date.from(d.atStartOfDay(ZoneId.systemDefault()).toInstant());
	}

	@Test
	@SuppressWarnings("unchecked")
	public void licenceThatChangesSeveralSummaryAttributes_savesThroughTheRealProviderService() throws Exception {
		sessions.getCurrentSession().setHibernateFlushMode(FlushMode.AUTO);
		Map<String, Object> att = kb("attribute-types.json");
		Map<String, ProviderAttributeType> types = new LinkedHashMap<String, ProviderAttributeType>();
		for (Map<String, Object> x : (List<Map<String, Object>>) att.get("types")) {
			ProviderAttributeType pt = new ProviderAttributeType();
			pt.setUuid((String) x.get("uuid"));
			pt.setName((String) x.get("name"));
			pt.setMinOccurs(0);
			pt.setMaxOccurs(1);
			pt.setDatatypeClassname("Date".equals(x.get("datatype")) ? DateDatatype.class.getName()
			        : FreeTextDatatype.class.getName());
			Context.getProviderService().saveProviderAttributeType(pt);
			types.put((String) x.get("key"), pt);
		}
		// a synthetic provider that already carries a summary (the VERIFY40 fixture)
		Person person = new Person();
		person.setGender("F");
		person.addName(new PersonName("Test", null, "Summary-One"));
		Context.getPersonService().savePerson(person);
		Provider p = new Provider();
		p.setPerson(person);
		p.setIdentifier("AMRS-IT-0380");
		String[][] start = { { "license_number", "TEST-MED-PENDING" }, { "license_authority", "Test Board" },
		        { "credential_status", "pending" } };
		for (String[] kv : start) {
			ProviderAttribute a = new ProviderAttribute();
			a.setAttributeType(types.get(kv[0]));
			a.setValue(kv[1]);
			p.addAttribute(a);
		}
		ProviderAttribute exp = new ProviderAttribute();
		exp.setAttributeType(types.get("license_expiry"));
		exp.setValue(day(LocalDate.of(2027, 12, 31)));
		p.addAttribute(exp);
		Context.getProviderService().saveProvider(p);
		sessions.getCurrentSession().flush();
		sessions.getCurrentSession().clear();
		final Provider provider = Context.getProviderService().getProviderByUuid(p.getUuid());
		final String gp = configJson(att);
		final List<Credential> stored = new ArrayList<Credential>();
		CredentialingServiceImpl service = new CredentialingServiceImpl() {

			@Override
			protected boolean hasPrivilege(String privilege) {
				return true; // the admin (the core privileges are lent by the service itself)
			}

			@Override
			protected String globalProperty(String name) {
				return CredentialingConfig.GP.equals(name) ? gp : null;
			}
		};
		service.setDao(new CredentialingDao() {

			@Override
			public List<Credential> getCredentials(Provider x) {
				return new ArrayList<Credential>(stored);
			}

			@Override
			public Credential getCredential(String uuid) {
				return null;
			}

			@Override
			public void addHistory(CredentialHistory h) {
			}

			@Override
			public <T> T save(T e) {
				if (e instanceof Credential && !stored.contains(e)) {
					stored.add((Credential) e);
				}
				return e;
			}
		});
		CredentialingService.CredentialValues v = new CredentialingService.CredentialValues();
		v.type = "medical_licence";
		v.number = "TEST-MED-004040";
		v.issuingAuthority = "Testland Medical Board";
		v.jurisdiction = "Testland";
		v.issuedOn = LocalDate.of(2024, 1, 15);
		v.expiresOn = LocalDate.of(2028, 3, 31);
		v.verifiedOn = LocalDate.now().minusDays(1);
		v.verificationMethod = "primary_source";
		v.status = "active";
		service.saveCredential(null, provider, v);
		sessions.getCurrentSession().flush(); // the commit's flush: must not throw
		sessions.getCurrentSession().clear();
		Provider after = Context.getProviderService().getProviderByUuid(p.getUuid());
		Map<String, Object> got = new LinkedHashMap<String, Object>();
		for (ProviderAttribute a : after.getActiveAttributes()) {
			got.put(a.getAttributeType().getUuid(), a.getValue());
		}
		assertEquals("TEST-MED-004040", got.get(types.get("license_number").getUuid()));
		assertEquals("verified", got.get(types.get("credential_status").getUuid()));
		assertTrue(String.valueOf(got.get(types.get("license_authority").getUuid())).startsWith("Testland Medical Board"));
		assertEquals(day(LocalDate.of(2028, 3, 31)), got.get(types.get("license_expiry").getUuid()));
		assertNotNull(got.get(types.get("verified_on").getUuid()));
		// a second licence change (renewal): the summary moves again, still no flush failure
		v.number = "TEST-MED-004041";
		v.expiresOn = LocalDate.of(2031, 3, 31);
		service.saveCredential(stored.get(0).getUuid(), Context.getProviderService().getProviderByUuid(p.getUuid()), v);
		sessions.getCurrentSession().flush();
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web;

import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import java.io.InputStream;
import java.util.HashSet;
import java.util.Set;

import javax.xml.parsers.DocumentBuilderFactory;

import org.junit.Test;
import org.openmrs.module.agenticmrsepisodes.api.ConsultService;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

/**
 * TASK-0070 defect 3 / TASK-0072: core refuses a privilege description over 250 characters at module start, so every
 * config.xml privilege is checked here; the consult privileges, global properties and mapped classes are declared.
 */
public class ConfigXmlTest {

	private Document config() throws Exception {
		InputStream in = getClass().getClassLoader().getResourceAsStream("config.xml");
		assertNotNull("config.xml on the omod classpath", in);
		DocumentBuilderFactory f = DocumentBuilderFactory.newInstance();
		f.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
		return f.newDocumentBuilder().parse(in);
	}

	private static Set<String> texts(Document d, String parent, String child) {
		Set<String> out = new HashSet<String>();
		NodeList nodes = d.getElementsByTagName(parent);
		for (int i = 0; i < nodes.getLength(); i++) {
			NodeList c = ((Element) nodes.item(i)).getElementsByTagName(child);
			if (c.getLength() > 0) {
				out.add(c.item(0).getTextContent().trim());
			}
		}
		return out;
	}

	@Test
	public void privilegeDescriptions_fitCore_andConsultPrivilegesDeclared() throws Exception {
		Document d = config();
		NodeList privs = d.getElementsByTagName("privilege");
		for (int i = 0; i < privs.getLength(); i++) {
			Element p = (Element) privs.item(i);
			String name = p.getElementsByTagName("name").item(0).getTextContent().trim();
			String desc = p.getElementsByTagName("description").item(0).getTextContent().trim();
			assertTrue(name + " description is " + desc.length() + " characters (max 250)", desc.length() <= 250);
		}
		Set<String> names = texts(d, "privilege", "name");
		assertTrue(names.contains(ConsultService.PRIV_REQUEST));
		assertTrue(names.contains(ConsultService.PRIV_RESPOND));
	}

	@Test
	public void consultGlobalPropertiesAndClasses() throws Exception {
		Document d = config();
		Set<String> gps = texts(d, "globalProperty", "property");
		assertTrue(gps.contains(ConsultService.GP_SERVICE_SET));
		assertTrue(gps.contains(ConsultService.GP_SERVICE_ATTRIBUTE));
		assertTrue(gps.contains(ConsultService.GP_NOTE_TYPES));
		Set<String> classes = new HashSet<String>();
		NodeList mapped = d.getElementsByTagName("mappedClass");
		for (int i = 0; i < mapped.getLength(); i++) {
			classes.add(mapped.item(i).getTextContent().trim());
		}
		assertTrue(classes.contains("org.openmrs.module.agenticmrsepisodes.Consult"));
		assertTrue(classes.contains("org.openmrs.module.agenticmrsepisodes.ConsultEvent"));
	}

	@Test
	public void marPrivilegesGlobalPropertiesAndAdvice() throws Exception {
		Document d = config();
		Set<String> privileges = texts(d, "privilege", "name");
		assertTrue(privileges.contains(org.openmrs.module.agenticmrsepisodes.api.mar.MarConcepts.PRIV_ADMINISTER));
		assertTrue(privileges.contains(org.openmrs.module.agenticmrsepisodes.api.mar.MarConcepts.PRIV_CORRECT));
		Set<String> gps = texts(d, "globalProperty", "property");
		assertTrue(gps.contains(org.openmrs.module.agenticmrsepisodes.api.mar.MarConfig.GP));
		assertTrue(gps.contains(org.openmrs.module.agenticmrsepisodes.api.MarService.GP_ADT_TYPES));
		assertTrue(gps.contains(org.openmrs.module.agenticmrsepisodes.api.MarService.GP_DISCHARGE_TYPES));
		Set<String> advice = new HashSet<String>();
		NodeList nodes = d.getElementsByTagName("advice");
		for (int i = 0; i < nodes.getLength(); i++) {
			Element e = (Element) nodes.item(i);
			advice.add(e.getElementsByTagName("point").item(0).getTextContent().trim() + " "
			        + e.getElementsByTagName("class").item(0).getTextContent().trim());
		}
		String guard = "org.openmrs.module.agenticmrsepisodes.api.guard.MarGuard";
		assertTrue(advice.contains("org.openmrs.api.EncounterService " + guard));
		assertTrue(advice.contains("org.openmrs.api.ObsService " + guard));
	}

	@Test
	public void orderCompletionAndLabelTokenDeclared() throws Exception {
		Document d = config();
		assertTrue(texts(d, "privilege", "name")
		        .contains(org.openmrs.module.agenticmrsepisodes.api.OrderCompletionService.PRIV_UNDO_ANY));
		assertTrue(texts(d, "globalProperty", "property")
		        .contains(org.openmrs.module.agenticmrsepisodes.api.impl.MarServiceImpl.GP_LABEL_TOKEN_KEY_FILE));
		Set<String> classes = new HashSet<String>();
		NodeList mapped = d.getElementsByTagName("mappedClass");
		for (int i = 0; i < mapped.getLength(); i++) {
			classes.add(mapped.item(i).getTextContent().trim());
		}
		assertTrue(classes.contains("org.openmrs.module.agenticmrsepisodes.OrderCompletionEvent"));
	}
}

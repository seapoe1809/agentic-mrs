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
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import java.io.InputStream;
import java.lang.reflect.Field;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

import javax.persistence.Column;
import javax.persistence.JoinColumn;
import javax.persistence.Table;
import javax.xml.parsers.DocumentBuilderFactory;

import org.junit.Test;
import org.openmrs.module.agenticmrsepisodes.credentialing.Credential;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialApplication;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialDocument;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialReference;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

/**
 * TASK-0077: the four entities map exactly the columns liquibase.xml creates (BaseOpenmrsData audit columns
 * included), every changeset is guarded by a precondition (re-runnable), and the changelog is additive only (no drop,
 * rename or modifyDataType anywhere in the credentialing changesets).
 */
public class CredentialingSchemaTest {

	static final Set<String> AUDIT = new HashSet<String>(java.util.Arrays.asList("uuid", "creator", "date_created",
	    "changed_by", "date_changed", "voided", "voided_by", "date_voided", "void_reason"));

	Document changelog() throws Exception {
		InputStream in = getClass().getClassLoader().getResourceAsStream("liquibase.xml");
		assertNotNull(in);
		DocumentBuilderFactory f = DocumentBuilderFactory.newInstance();
		f.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
		return f.newDocumentBuilder().parse(in);
	}

	Map<String, Set<String>> tables(Document d) {
		Map<String, Set<String>> out = new HashMap<String, Set<String>>();
		NodeList ct = d.getElementsByTagName("createTable");
		for (int i = 0; i < ct.getLength(); i++) {
			Element t = (Element) ct.item(i);
			Set<String> cols = new HashSet<String>();
			NodeList c = t.getElementsByTagName("column");
			for (int j = 0; j < c.getLength(); j++) {
				cols.add(((Element) c.item(j)).getAttribute("name"));
			}
			out.put(t.getAttribute("tableName"), cols);
		}
		return out;
	}

	static Set<String> mapped(Class<?> c) {
		Set<String> cols = new HashSet<String>(AUDIT);
		for (Field f : c.getDeclaredFields()) {
			Column col = f.getAnnotation(Column.class);
			JoinColumn jc = f.getAnnotation(JoinColumn.class);
			if (col != null) {
				cols.add(col.name());
			}
			if (jc != null) {
				cols.add(jc.name());
			}
		}
		return cols;
	}

	@Test
	public void entities_matchTheChangelog() throws Exception {
		Map<String, Set<String>> t = tables(changelog());
		for (Class<?> c : new Class<?>[] { Credential.class, CredentialApplication.class, CredentialReference.class,
		        CredentialDocument.class }) {
			String name = c.getAnnotation(Table.class).name();
			assertTrue(name + " created", t.containsKey(name));
			assertEquals(name, t.get(name), mapped(c));
		}
	}

	/** SEC-1780 (1.8.2): the history entity = the changelog's table exactly (no void / audit columns: append only). */
	@Test
	public void historyEntity_matchesTheChangelog_andIsAppendOnly() throws Exception {
		Map<String, Set<String>> t = tables(changelog());
		Class<?> c = org.openmrs.module.agenticmrsepisodes.credentialing.CredentialHistory.class;
		String name = c.getAnnotation(Table.class).name();
		assertTrue(name + " created", t.containsKey(name));
		Set<String> cols = new HashSet<String>();
		for (Field f : c.getDeclaredFields()) {
			Column col = f.getAnnotation(Column.class);
			JoinColumn jc = f.getAnnotation(JoinColumn.class);
			if (col != null) {
				cols.add(col.name());
				assertTrue(f.getName() + " not updatable", !col.updatable() || "credential_history_id".equals(col.name()));
			}
			if (jc != null) {
				cols.add(jc.name());
				assertTrue(f.getName() + " not updatable", !jc.updatable());
			}
		}
		assertEquals(t.get(name), cols);
		for (java.lang.reflect.Method m : c.getDeclaredMethods()) {
			assertTrue("no setter: " + m.getName(), !m.getName().startsWith("set"));
		}
	}

	@Test
	public void credentialingChangesets_guarded_andAdditive() throws Exception {
		NodeList cs = changelog().getElementsByTagName("changeSet");
		int n = 0;
		for (int i = 0; i < cs.getLength(); i++) {
			Element e = (Element) cs.item(i);
			if (!e.getAttribute("id").startsWith("agenticmrsepisodes-20261224-")) {
				continue;
			}
			n++;
			assertEquals(e.getAttribute("id"), 1, e.getElementsByTagName("preConditions").getLength());
			boolean retire = RETIRE_TASK.equals(e.getAttribute("id"));
			for (String bad : new String[] { "dropTable", "dropColumn", "renameColumn", "renameTable", "modifyDataType",
			        "delete", "update", "sql" }) {
				boolean move = MOVE_KEYS.contains(e.getAttribute("id"));
				int allowed = (retire && "update".equals(bad)) || (move && "sql".equals(bad)) ? 1 : 0;
				assertEquals(e.getAttribute("id") + " " + bad, allowed, e.getElementsByTagName(bad).getLength());
			}
		}
		assertEquals("1.8.0: 9, 1.8.2: + history table and its constraints, 1.8.3: + retire the scheduler row, + user "
		        + "secret table, constraints, copy, remove moved",
		    16, n);
	}

	static final java.util.List<String> MOVE_KEYS = java.util.Arrays.asList(
	    "agenticmrsepisodes-20261224-38-copy-nostr-keys", "agenticmrsepisodes-20261224-39-remove-moved-nostr-keys");

	static Element changeSet(Document d, String id) {
		NodeList cs = d.getElementsByTagName("changeSet");
		for (int i = 0; i < cs.getLength(); i++) {
			if (id.equals(((Element) cs.item(i)).getAttribute("id"))) {
				return (Element) cs.item(i);
			}
		}
		return null;
	}

	/** 1.8.3 SEC-1790 / SEC-1798: table, then copy, then remove ONLY copied nsec rows; order, guards, dbms. */
	@Test
	public void userSecretMove_tableFirst_copyThenRemoveOnlyCopiedRows() throws Exception {
		Document d = changelog();
		Map<String, Set<String>> t = tables(d);
		assertEquals(new HashSet<String>(java.util.Arrays.asList("user_secret_id", "user_id", "kind", "secret_value",
		    "creator", "date_created", "changed_by", "date_changed", "uuid")), t.get("agenticmrs_user_secret"));
		NodeList cs = d.getElementsByTagName("changeSet");
		java.util.List<String> ids = new java.util.ArrayList<String>();
		for (int i = 0; i < cs.getLength(); i++) {
			ids.add(((Element) cs.item(i)).getAttribute("id"));
		}
		int create = ids.indexOf("agenticmrsepisodes-20261224-36-create-user-secret");
		assertTrue(create >= 0 && create < ids.indexOf(MOVE_KEYS.get(0)) && ids.indexOf(MOVE_KEYS.get(0)) < ids.indexOf(MOVE_KEYS.get(1)));
		Element copy = changeSet(d, MOVE_KEYS.get(0));
		assertEquals("mysql,mariadb", copy.getAttribute("dbms"));
		String copySql = copy.getElementsByTagName("sql").item(0).getTextContent();
		assertTrue(copySql.trim().startsWith("insert into agenticmrs_user_secret"));
		assertTrue(copySql.contains("from user_property up"));
		assertTrue(copySql.contains("up.property = 'agenticmrs.nostr.nsec'"));
		assertTrue(copy.getElementsByTagName("preConditions").item(0).getTextContent().contains("kind = 'nostr.nsec'"));
		Element rm = changeSet(d, MOVE_KEYS.get(1));
		assertEquals("mysql,mariadb", rm.getAttribute("dbms"));
		String rmSql = rm.getElementsByTagName("sql").item(0).getTextContent();
		assertTrue(rmSql.trim().startsWith("delete from user_property"));
		assertTrue("only the nsec property", rmSql.contains("where property = 'agenticmrs.nostr.nsec'"));
		assertTrue("only rows already copied (or empty)",
		    rmSql.contains("s.secret_value = trim(user_property.property_value)"));
		assertEquals("one statement", 1, rmSql.split(";").length);
	}

	static final String REMOVE_GP = "agenticmrsepisodes.secrets.removeUserPropertyCopies";

	/**
	 * 1.8.4: -39 deletes core-table rows, so it is OFF until the owner approves it: a global-property precondition with
	 * onFail CONTINUE (skipped and NOT recorded, re-checked every start; MARK_RAN would make the skip permanent). Module
	 * Liquibase runs with empty contexts (core ModuleFactory.runLiquibase), so a context attribute could not gate it.
	 */
	@Test
	public void removeMovedKeys_offUntilApproved_byGlobalProperty_continueNotMarkRan() throws Exception {
		Element rm = changeSet(changelog(), MOVE_KEYS.get(1));
		Element pre = (Element) rm.getElementsByTagName("preConditions").item(0);
		assertEquals("CONTINUE", pre.getAttribute("onFail"));
		assertEquals("", rm.getAttribute("context"));
		assertEquals("", rm.getAttribute("contextFilter"));
		assertEquals("", rm.getAttribute("runAlways"));
		NodeList checks = pre.getElementsByTagName("sqlCheck");
		assertEquals(1, checks.getLength());
		Element check = (Element) checks.item(0);
		assertEquals("1", check.getAttribute("expectedResult"));
		String q = check.getTextContent();
		assertTrue(q.contains("from global_property where property = '" + REMOVE_GP + "'"));
		assertTrue(q.contains("lower(trim(property_value)) = 'true'"));
		assertEquals(1, pre.getElementsByTagName("and").getLength());
		assertEquals(1, pre.getElementsByTagName("tableExists").getLength());
		// the additive changesets of 1.8.3 still run by default (no GP gate on them)
		Document d = changelog();
		for (String id : new String[] { "agenticmrsepisodes-20261224-35-retire-credential-expiry-task",
		        "agenticmrsepisodes-20261224-36-create-user-secret", "agenticmrsepisodes-20261224-37-user-secret-constraints",
		        MOVE_KEYS.get(0) }) {
			Element e = changeSet(d, id);
			Element p = (Element) e.getElementsByTagName("preConditions").item(0);
			assertEquals(id, "MARK_RAN", p.getAttribute("onFail"));
			assertFalse(id, p.getTextContent().contains(REMOVE_GP));
		}
	}

	static final String RETIRE_TASK = "agenticmrsepisodes-20261224-35-retire-credential-expiry-task";

	/** 1.8.3: the only data update: our own scheduler row, by uuid, three columns, start flags off; nothing deleted. */
	@Test
	public void retireTaskChangeset_onlyTurnsOurSchedulerRowOff() throws Exception {
		NodeList cs = changelog().getElementsByTagName("changeSet");
		Element ch = null;
		for (int i = 0; i < cs.getLength(); i++) {
			if (RETIRE_TASK.equals(((Element) cs.item(i)).getAttribute("id"))) {
				ch = (Element) cs.item(i);
			}
		}
		assertNotNull(ch);
		Element pre = (Element) ch.getElementsByTagName("preConditions").item(0);
		assertEquals("MARK_RAN", pre.getAttribute("onFail"));
		assertTrue(pre.getTextContent().contains("uuid = '5c0a1f57-0077-4a10-9a03-000000000001'"));
		Element up = (Element) ch.getElementsByTagName("update").item(0);
		assertEquals("scheduler_task_config", up.getAttribute("tableName"));
		assertEquals("uuid = '5c0a1f57-0077-4a10-9a03-000000000001'",
		    up.getElementsByTagName("where").item(0).getTextContent().trim());
		NodeList cols = up.getElementsByTagName("column");
		Map<String, String> set = new HashMap<String, String>();
		for (int i = 0; i < cols.getLength(); i++) {
			Element c = (Element) cols.item(i);
			set.put(c.getAttribute("name"), c.hasAttribute("valueBoolean") ? c.getAttribute("valueBoolean") : "text");
		}
		Map<String, String> want = new HashMap<String, String>();
		want.put("start_on_startup", "false");
		want.put("started", "false");
		want.put("description", "text");
		assertEquals(want, set);
	}
}

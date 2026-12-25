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

import java.io.File;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.Statement;

import javax.xml.parsers.DocumentBuilderFactory;
import javax.xml.transform.TransformerFactory;
import javax.xml.transform.dom.DOMSource;
import javax.xml.transform.stream.StreamResult;

import org.junit.jupiter.api.Test;
import org.w3c.dom.Document;
import org.w3c.dom.Element;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;

import liquibase.Contexts;
import liquibase.Liquibase;
import liquibase.database.Database;
import liquibase.database.DatabaseFactory;
import liquibase.database.jvm.JdbcConnection;
import liquibase.resource.DirectoryResourceAccessor;

/**
 * 1.8.4: changeset -39 (deletes the moved user_property copies of the Nostr key) is OFF until the owner approves it.
 * Runs the module's real changesets -36..-39 (taken from liquibase.xml; only the dbms filter is removed, and MySQL's
 * {@code uuid()} becomes H2's {@code random_uuid()}) with real Liquibase on an in-memory H2 database (MySQL mode),
 * using empty contexts like core's ModuleFactory: -36..-38 run, -39 is skipped and NOT recorded on every start while the
 * global property is not true, then runs once it is; the documented rollback SQL restores the deleted copies.
 * Synthetic key text only; no OpenMRS context.
 */
public class RemoveMovedKeysGateTest {

	static final String[] IDS = { "agenticmrsepisodes-20261224-36-create-user-secret",
	        "agenticmrsepisodes-20261224-37-user-secret-constraints", "agenticmrsepisodes-20261224-38-copy-nostr-keys",
	        "agenticmrsepisodes-20261224-39-remove-moved-nostr-keys" };

	static final String GP = "agenticmrsepisodes.secrets.removeUserPropertyCopies";

	/** The rollback SQL documented in TASK-0077 (1.8.4). */
	static final String ROLLBACK = "insert into user_property (user_id, property, property_value) "
	        + "select s.user_id, 'agenticmrs.nostr.nsec', s.secret_value from agenticmrs_user_secret s "
	        + "where s.kind = 'nostr.nsec' and not exists (select 1 from user_property up "
	        + "where up.user_id = s.user_id and up.property = 'agenticmrs.nostr.nsec')";

	static Path changelog() throws Exception {
		Document src;
		// the module's own file (Maven runs this module with basedir = integration-tests)
		File file = new File("../api/src/main/resources/liquibase.xml");
		try (InputStream in = Files.newInputStream(file.toPath())) {
			src = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(in);
		}
		Document out = DocumentBuilderFactory.newInstance().newDocumentBuilder().newDocument();
		Element root = (Element) out.importNode(src.getDocumentElement(), false);
		out.appendChild(root);
		NodeList cs = src.getElementsByTagName("changeSet");
		for (String id : IDS) {
			Element found = null;
			for (int i = 0; i < cs.getLength(); i++) {
				if (id.equals(((Element) cs.item(i)).getAttribute("id"))) {
					found = (Element) cs.item(i);
				}
			}
			assertNotNull(found, id);
			Element copy = (Element) out.importNode(found, true);
			copy.removeAttribute("dbms");
			NodeList sql = copy.getElementsByTagName("sql");
			for (int i = 0; i < sql.getLength(); i++) {
				Node n = sql.item(i);
				n.setTextContent(n.getTextContent().replace("uuid()", "random_uuid()"));
			}
			root.appendChild(copy);
		}
		Path dir = Files.createTempDirectory("lb39");
		File f = dir.resolve("changelog.xml").toFile();
		TransformerFactory.newInstance().newTransformer().transform(new DOMSource(out), new StreamResult(f));
		return dir;
	}

	static void update(Connection c, Path dir) throws Exception {
		Database db = DatabaseFactory.getInstance().findCorrectDatabaseImplementation(new JdbcConnection(c));
		Liquibase lb = new Liquibase("changelog.xml", new DirectoryResourceAccessor(dir.toFile()), db);
		lb.update(new Contexts()); // empty contexts, like core ModuleFactory.runLiquibase
	}

	static long count(Connection c, String sql) throws Exception {
		try (Statement st = c.createStatement(); ResultSet rs = st.executeQuery(sql)) {
			rs.next();
			return rs.getLong(1);
		}
	}

	static void exec(Connection c, String sql) throws Exception {
		try (Statement st = c.createStatement()) {
			st.execute(sql);
		}
	}

	static final String NSEC_ROWS = "select count(*) from user_property where property = 'agenticmrs.nostr.nsec'";

	static String ran(String id) {
		return "select count(*) from databasechangelog where id = '" + id + "'";
	}

	@Test
	public void deleteIsSkippedAndNotRecorded_untilTheGlobalPropertyIsTrue_thenRuns_andRollbackRestores()
	        throws Exception {
		Path dir = changelog();
		try (Connection c = DriverManager.getConnection("jdbc:h2:mem:lb39;MODE=MySQL;DB_CLOSE_DELAY=-1", "sa", "")) {
			exec(c, "create table users (user_id int primary key)");
			exec(c, "create table user_property (user_id int not null, property varchar(255) not null, "
			        + "property_value varchar(4000), primary key (user_id, property))");
			exec(c, "create table global_property (property varchar(255) primary key, property_value varchar(4000), "
			        + "uuid char(38))");
			exec(c, "insert into users values (1), (2), (3), (4)");
			exec(c, "insert into user_property values (1, 'agenticmrs.nostr.nsec', 'nsec1syntheticaaa'), "
			        + "(2, 'agenticmrs.nostr.nsec', ' '), (3, 'agenticmrs.nostr.nsec', 'nsec1syntheticccc'), "
			        + "(4, 'defaultLocale', 'en')");

			update(c, dir); // first start of 1.8.4: GP absent
			assertEquals(1, count(c, ran(IDS[0])));
			assertEquals(1, count(c, ran(IDS[1])));
			assertEquals(1, count(c, ran(IDS[2])));
			assertEquals(0, count(c, ran(IDS[3])), "-39 skipped and NOT recorded (re-checked next start)");
			assertEquals(2, count(c, "select count(*) from agenticmrs_user_secret where kind = 'nostr.nsec'"));
			assertEquals(3, count(c, NSEC_ROWS), "old copies untouched");

			exec(c, "insert into global_property values ('" + GP + "', 'false', 'x-1')");
			update(c, dir); // restart, GP false
			assertEquals(0, count(c, ran(IDS[3])));
			assertEquals(3, count(c, NSEC_ROWS));

			// user 3 set a new key after the move (table only): their old copy differs and must survive -39
			exec(c, "update agenticmrs_user_secret set secret_value = 'nsec1syntheticnew' where user_id = 3");
			exec(c, "update global_property set property_value = ' TRUE ' where property = '" + GP + "'");
			update(c, dir); // restart after approval
			assertEquals(1, count(c, ran(IDS[3])));
			assertEquals(1, count(c, NSEC_ROWS), "copied (1) and empty (2) removed; differing (3) kept");
			assertEquals(1, count(c, "select count(*) from user_property where user_id = 3 and property_value = "
			        + "'nsec1syntheticccc'"));
			assertEquals(1, count(c, "select count(*) from user_property where property = 'defaultLocale'"));

			exec(c, ROLLBACK);
			assertEquals(2, count(c, NSEC_ROWS), "user 1 restored, user 3 unchanged");
			assertEquals(1, count(c, "select count(*) from user_property where user_id = 1 and property_value = "
			        + "'nsec1syntheticaaa'"));
			update(c, dir); // -39 ran once: never again
			assertEquals(2, count(c, NSEC_ROWS));
		}
	}
}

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
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

/**
 * TASK-0077: document store rules: type by magic bytes only, size limit read without loading more than limit + 1,
 * sha256, file names never reach the path, writes / reads stay inside the store, tamper detection on read.
 */
public class DocumentStoreTest {

	@Rule
	public TemporaryFolder tmp = new TemporaryFolder();

	static final byte[] PDF = "%PDF-1.4\n%synthetic\n".getBytes(StandardCharsets.US_ASCII);

	static final byte[] JPEG = { (byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0, 0, 16, 'J', 'F', 'I', 'F' };

	static final byte[] PNG = { (byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13 };

	@Test
	public void magicBytes() {
		assertEquals(DocumentStore.PDF, DocumentStore.detectMime(PDF));
		assertEquals(DocumentStore.JPEG, DocumentStore.detectMime(JPEG));
		assertEquals(DocumentStore.PNG, DocumentStore.detectMime(PNG));
		assertNull(DocumentStore.detectMime("GIF89a".getBytes(StandardCharsets.US_ASCII)));
		assertNull(DocumentStore.detectMime("<html><script>".getBytes(StandardCharsets.US_ASCII)));
		assertNull(DocumentStore.detectMime("%PD".getBytes(StandardCharsets.US_ASCII)));
		assertNull(DocumentStore.detectMime(new byte[0]));
	}

	@Test
	public void readLimited_stopsPastTheLimit() throws IOException {
		assertEquals(10, DocumentStore.readLimited(new ByteArrayInputStream(new byte[10]), 10).length);
		assertNull(DocumentStore.readLimited(new ByteArrayInputStream(new byte[11]), 10));
		assertEquals(0, DocumentStore.readLimited(new ByteArrayInputStream(new byte[0]), 10).length);
	}

	@Test
	public void sha256_knownValue() {
		assertEquals("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", DocumentStore.sha256(new byte[0]));
	}

	@Test
	public void safeFileName_stripsPathsAndHeaderBreakers() {
		assertEquals("licence.pdf", DocumentStore.safeFileName("../../etc/licence.pdf", DocumentStore.PDF));
		assertEquals("a.pdf", DocumentStore.safeFileName("C:\\x\\a.pdf", DocumentStore.PDF));
		assertEquals("ab.jpg", DocumentStore.safeFileName("a\"\r\nb.jpg", DocumentStore.JPEG));
		assertEquals("document.png", DocumentStore.safeFileName(".htaccess", DocumentStore.PNG));
		assertEquals("document.pdf", DocumentStore.safeFileName(null, DocumentStore.PDF));
	}

	@Test
	public void relativePath_onlyFromServerValues() {
		assertEquals("prov-1/doc-1.pdf", DocumentStore.relativePath("prov-1", "doc-1", DocumentStore.PDF));
		try {
			DocumentStore.relativePath("../x", "doc", DocumentStore.PDF);
			fail();
		}
		catch (IllegalArgumentException expected) {}
	}

	@Test
	public void write_read_and_tamperDetected() throws IOException {
		File root = tmp.newFolder("credentials");
		DocumentStore s = new DocumentStore(root);
		String rel = DocumentStore.relativePath("prov-1", "doc-1", DocumentStore.PDF);
		s.write(rel, PDF);
		assertArrayEquals(PDF, s.read(rel, DocumentStore.sha256(PDF)));
		File f = new File(root, rel);
		assertTrue(f.isFile());
		assertEquals(0, new File(root, "prov-1").list((d, n) -> n.endsWith(".tmp")).length);
		Files.write(f.toPath(), "%PDF-changed".getBytes(StandardCharsets.US_ASCII));
		try {
			s.read(rel, DocumentStore.sha256(PDF));
			fail("tampered file must not be served");
		}
		catch (IOException expected) {
			assertTrue(expected.getMessage().contains("sha256"));
		}
	}

	@Test
	public void resolve_refusesEscape() {
		DocumentStore s = new DocumentStore(tmp.getRoot());
		try {
			s.read("../outside.pdf", null);
			fail();
		}
		catch (IOException expected) {
			assertTrue(expected.getMessage().contains("outside"));
		}
	}
}

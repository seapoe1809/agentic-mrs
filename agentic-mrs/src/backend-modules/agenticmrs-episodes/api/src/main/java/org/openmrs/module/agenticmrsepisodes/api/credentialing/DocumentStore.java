/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.regex.Pattern;

/**
 * Credential documents on disk (TASK-0077): one file per document under the store folder, named only from server
 * values ({@code <provider uuid>/<document uuid>.<ext>}), never from the client's file name, so no path the client
 * sends can reach the file system. Type by magic bytes only (PDF {@code %PDF-}, JPEG {@code FF D8 FF}, PNG
 * {@code 89 50 4E 47 0D 0A 1A 0A}); size 1 .. limit; sha256 kept and re-checked on read. Files are written to a temp file
 * in the same folder and moved into place (owner-only permissions where the file system supports them).
 */
// SEC[P2|PHI-AT-REST|SEC-1771]: credential documents (licence scans, DEA certificates, reference letters: staff PII) are written in clear to the app data volume; no file encryption, no retention / purge (voiding keeps the file), and backups copy them as is. Encrypt the volume or the files (key outside the data dir) and add a retention rule before production (owner: setup + security)
// SEC[P2|INPUT|SEC-1772]: uploads are checked only by magic bytes and size; no malware / active-content scan (a PDF with JavaScript or a polyglot file is stored and served back as is). Add a scanner (e.g. ClamAV) or PDF / image re-rendering before production (owner: setup + security)
public class DocumentStore {

	public static final String PDF = "application/pdf", JPEG = "image/jpeg", PNG = "image/png";

	static final Pattern SAFE_SEGMENT = Pattern.compile("^[0-9A-Za-z-]{1,40}$");

	private final File root;

	public DocumentStore(File root) {
		this.root = root;
	}

	public File getRoot() {
		return root;
	}

	/** The type by magic bytes, or null when not PDF / JPEG / PNG. */
	public static String detectMime(byte[] b) {
		if (b == null) {
			return null;
		}
		if (b.length >= 5 && b[0] == '%' && b[1] == 'P' && b[2] == 'D' && b[3] == 'F' && b[4] == '-') {
			return PDF;
		}
		if (b.length >= 3 && (b[0] & 0xFF) == 0xFF && (b[1] & 0xFF) == 0xD8 && (b[2] & 0xFF) == 0xFF) {
			return JPEG;
		}
		if (b.length >= 8 && (b[0] & 0xFF) == 0x89 && b[1] == 'P' && b[2] == 'N' && b[3] == 'G' && b[4] == 0x0D
		        && b[5] == 0x0A && b[6] == 0x1A && b[7] == 0x0A) {
			return PNG;
		}
		return null;
	}

	public static String extension(String mime) {
		return PDF.equals(mime) ? "pdf" : JPEG.equals(mime) ? "jpg" : PNG.equals(mime) ? "png" : "bin";
	}

	/**
	 * Reads at most {@code max} bytes; returns null when the stream holds more (too large), without reading further than
	 * one byte past the limit.
	 */
	public static byte[] readLimited(InputStream in, long max) throws IOException {
		ByteArrayOutputStream out = new ByteArrayOutputStream();
		byte[] buf = new byte[8192];
		long total = 0;
		int n;
		while ((n = in.read(buf, 0, (int) Math.min(buf.length, max + 1 - total))) > 0) {
			total += n;
			if (total > max) {
				return null;
			}
			out.write(buf, 0, n);
		}
		return out.toByteArray();
	}

	public static String sha256(byte[] b) {
		try {
			byte[] h = MessageDigest.getInstance("SHA-256").digest(b);
			StringBuilder s = new StringBuilder(64);
			for (byte x : h) {
				s.append(String.format("%02x", x & 0xFF));
			}
			return s.toString();
		}
		catch (NoSuchAlgorithmException e) {
			throw new IllegalStateException(e);
		}
	}

	/** A display / download file name: no folders, control characters, quotes or backslashes; at most 255 chars. */
	public static String safeFileName(String name, String mime) {
		String n = name == null ? "" : name;
		int slash = Math.max(n.lastIndexOf('/'), n.lastIndexOf('\\'));
		n = n.substring(slash + 1).replaceAll("[\\p{Cntrl}\"\\\\;]", "").trim();
		if (n.isEmpty() || n.startsWith(".")) {
			n = "document." + extension(mime);
		}
		return n.length() > 255 ? n.substring(n.length() - 255) : n;
	}

	/** Relative storage path from server values only. */
	public static String relativePath(String providerUuid, String documentUuid, String mime) {
		if (!SAFE_SEGMENT.matcher(providerUuid).matches() || !SAFE_SEGMENT.matcher(documentUuid).matches()) {
			throw new IllegalArgumentException("unsafe storage path segment");
		}
		return providerUuid + "/" + documentUuid + "." + extension(mime);
	}

	File resolve(String relative) throws IOException {
		File f = new File(root, relative).getCanonicalFile();
		if (!f.toPath().startsWith(root.getCanonicalFile().toPath())) {
			throw new IOException("path outside the credential store");
		}
		return f;
	}

	public void write(String relative, byte[] content) throws IOException {
		File target = resolve(relative);
		File dir = target.getParentFile();
		if (!dir.isDirectory() && !dir.mkdirs()) {
			throw new IOException("cannot create the credential store folder");
		}
		ownerOnly(dir.toPath(), true);
		Path tmp = Files.createTempFile(dir.toPath(), ".upload-", ".tmp");
		try {
			Files.write(tmp, content);
			ownerOnly(tmp, false);
			try {
				Files.move(tmp, target.toPath(), StandardCopyOption.ATOMIC_MOVE);
			}
			catch (AtomicMoveNotSupportedException e) {
				Files.move(tmp, target.toPath(), StandardCopyOption.REPLACE_EXISTING);
			}
		}
		finally {
			Files.deleteIfExists(tmp);
		}
	}

	/** The stored bytes; IOException when missing or when the sha256 differs from {@code expectedSha256}. */
	public byte[] read(String relative, String expectedSha256) throws IOException {
		File f = resolve(relative);
		byte[] b = Files.readAllBytes(f.toPath());
		if (expectedSha256 != null && !expectedSha256.equals(sha256(b))) {
			throw new IOException("stored document changed on disk (sha256 mismatch)");
		}
		return b;
	}

	static void ownerOnly(Path p, boolean dir) {
		try {
			Files.setPosixFilePermissions(p, PosixFilePermissions.fromString(dir ? "rwx------" : "rw-------"));
		}
		catch (UnsupportedOperationException | IOException e) {
			// not a POSIX file system: the folder's own permissions apply
		}
	}
}

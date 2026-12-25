/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.filter;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

import javax.servlet.Filter;
import javax.servlet.FilterChain;
import javax.servlet.FilterConfig;
import javax.servlet.ServletException;
import javax.servlet.ServletOutputStream;
import javax.servlet.ServletRequest;
import javax.servlet.ServletResponse;
import javax.servlet.WriteListener;
import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;
import javax.servlet.http.HttpServletResponseWrapper;

import org.openmrs.module.agenticmrsepisodes.api.session.SecretUserProperties;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;

/**
 * SEC-1786 (1.8.2), SEC-1798 (1.8.3): defence in depth behind the real fix (1.8.3 keeps the Nostr secret key in the
 * module table agenticmrs_user_secret, never in user_property, SEC-1790). Mapped on {@code /ws/rest/*}; since 1.8.3 it
 * applies to EVERY response there, whatever the path form ({@code %75ser}, {@code ;a=b}, nested creator / changedBy
 * reps of any resource): no raw-URI matching any more.
 * <ul>
 * <li>JSON (or no content type): every {@code userProperties} object at any depth loses its secret-like keys
 * ({@link SecretUserProperties#isSecret}); a JSON body that cannot be parsed but names a protected key = 500;</li>
 * <li>XML / text / HTML: a body that names a protected key = 500 (never passed through);</li>
 * <li>other types (PDF, images, octet-stream: credential documents) stream through unbuffered;</li>
 * <li>SEC-1792: a 200 whose body is a serialized Java exception (top-level {@code stackTrace} array: core REST's
 * answer for an unmapped path) becomes a plain 404 without stack frames; a {@code stackTrace} / {@code detail} inside a
 * top-level {@code error} object is removed.</li>
 * </ul>
 * The owner reads their own key only from {@code GET /ws/rest/v1/agenticmrs/me/messaging-key} (no-store; its body has
 * no {@code userProperties}).
 */
// SEC[P1|SECRETS|SEC-1798]: reopened by security 2026-12-24 (1.8.4 live): core matches module filter mappings against the RAW request URI (WebModuleUtil.getFiltersForRequest -> ModuleFilterMapping prefix regionMatches), so this filter (config.xml /ws/rest/*) never runs for /openmrs/ws/%72est/v1/..., /ws/rest;a=b/v1/..., /ws//rest/v1/..., /%77s/rest/v1/... or /openmrs//ws/rest/v1/..., which Tomcat / Spring still route to REST. With a cookie session (the phone's way; Basic auth is not processed on those forms) persona-noaccess reads the admin user's user_property key copy (location / relationshiptype creator), nurse too (person creator), and super_admin all 6 copies (user?v=full: 3 superseded by the rotation but valid on the relay, lab_tech's CURRENT key, test-clinician-a / -b never rotated), JSON and XML. Writes are safe (guard: own key or Edit Users, table only). Dev keys and synthetic data, no real PHI. Fix: map this filter on /* (or match the normalised servletPath + pathInfo here), refuse non-canonical /openmrs/ws/rest prefixes at the gateway, and remove the cause: run -39 plus the superseded-copy delete (owner approval) so user_property holds no key; then rotate every exposed holder's key (owner: schema + setup)
public class UserPropertyRedactionFilter implements Filter {

	static final String FAILED = "{\"error\":{\"message\":\"The response could not be prepared.\"}}";

	static final String NOT_FOUND = "{\"error\":{\"message\":\"Not found\"}}";

	private static final ObjectMapper MAPPER = new ObjectMapper();

	@Override
	public void init(FilterConfig filterConfig) {
	}

	@Override
	public void destroy() {
	}

	@Override
	public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain)
	        throws IOException, ServletException {
		if (!(request instanceof HttpServletRequest) || !(response instanceof HttpServletResponse)) {
			chain.doFilter(request, response);
			return;
		}
		HttpServletResponse res = (HttpServletResponse) response;
		Buffer buf = new Buffer(res);
		chain.doFilter(request, buf);
		if (buf.passedThrough()) {
			return; // a binary download streamed straight out
		}
		byte[] body = buf.bytes();
		if (res.isCommitted()) {
			return; // sendError / sendRedirect went straight out; nothing was buffered
		}
		byte[] out = redact(body, buf.getContentType());
		if (out != null && buf.status() == HttpServletResponse.SC_OK && isSerializedException(out, buf.getContentType())) {
			res.setStatus(HttpServletResponse.SC_NOT_FOUND); // SEC-1792: unmapped REST path
			res.setContentType("application/json;charset=UTF-8");
			out = NOT_FOUND.getBytes(StandardCharsets.UTF_8);
		}
		if (out == null) {
			res.setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
			res.setContentType("application/json;charset=UTF-8");
			out = FAILED.getBytes(StandardCharsets.UTF_8);
		}
		res.setContentLength(out.length);
		if (out.length > 0) {
			res.getOutputStream().write(out);
		}
	}

	/** The body without secret user properties; the same bytes when nothing changed; null = refuse to send. */
	static byte[] redact(byte[] body, String contentType) {
		if (body == null || body.length == 0) {
			return body;
		}
		boolean json = contentType == null || contentType.toLowerCase().contains("json");
		String text = new String(body, StandardCharsets.UTF_8);
		if (!json) {
			return mentionsProtected(text) ? null : body;
		}
		JsonNode root;
		try {
			root = MAPPER.readTree(body);
		}
		catch (IOException e) {
			return mentionsProtected(text) ? null : body;
		}
		boolean changed = root != null && strip(root);
		changed |= root != null && cleanError(root);
		if (!changed) {
			return body;
		}
		try {
			return MAPPER.writeValueAsBytes(root);
		}
		catch (IOException e) {
			return null;
		}
	}

	/** True for a content type that is streamed through unbuffered (documents, images): not JSON / XML / text. */
	static boolean binary(String contentType) {
		if (contentType == null) {
			return false;
		}
		String c = contentType.toLowerCase(java.util.Locale.ROOT);
		return !(c.contains("json") || c.contains("xml") || c.startsWith("text/") || c.contains("html")
		        || c.contains("javascript") || c.contains("x-www-form-urlencoded"));
	}

	/** SEC-1792: a JSON object with a top-level stackTrace array (a serialized Throwable), not a REST result. */
	static boolean isSerializedException(byte[] body, String contentType) {
		if (body == null || body.length == 0 || binary(contentType)) {
			return false;
		}
		try {
			JsonNode root = MAPPER.readTree(body);
			return root != null && root.isObject() && root.has("stackTrace") && root.get("stackTrace").isArray()
			        && !root.has("results") && !root.has("uuid");
		}
		catch (IOException e) {
			return false;
		}
	}

	/** SEC-1792 / SEC-1421: removes stack frames and Java detail from a top-level error object; true if changed. */
	static boolean cleanError(JsonNode root) {
		if (!root.isObject() || !root.has("error") || !root.get("error").isObject()) {
			return false;
		}
		ObjectNode e = (ObjectNode) root.get("error");
		boolean changed = e.remove("stackTrace") != null;
		changed |= e.remove("detail") != null;
		return changed;
	}

	static boolean mentionsProtected(String text) {
		for (String k : SecretUserProperties.PROTECTED) {
			if (text.contains(k)) {
				return true;
			}
		}
		return false;
	}

	/** Removes secret keys from every "userProperties" object under {@code n}; true if anything was removed. */
	static boolean strip(JsonNode n) {
		boolean changed = false;
		if (n.isObject()) {
			ObjectNode o = (ObjectNode) n;
			JsonNode props = o.get("userProperties");
			if (props != null && props.isObject()) {
				List<String> drop = new ArrayList<String>();
				Iterator<String> names = props.fieldNames();
				while (names.hasNext()) {
					String k = names.next();
					if (SecretUserProperties.isSecret(k)) {
						drop.add(k);
					}
				}
				if (!drop.isEmpty()) {
					((ObjectNode) props).remove(drop);
					changed = true;
				}
			}
			Iterator<Map.Entry<String, JsonNode>> it = o.fields();
			while (it.hasNext()) {
				changed |= strip(it.next().getValue());
			}
		} else if (n.isArray()) {
			for (JsonNode c : n) {
				changed |= strip(c);
			}
		}
		return changed;
	}

	/** Holds the body until the chain is done; the real Content-Length is set after redaction. */
	static final class Buffer extends HttpServletResponseWrapper {

		private final ByteArrayOutputStream bytes = new ByteArrayOutputStream();

		private ServletOutputStream stream;

		private PrintWriter writer;

		private boolean passThrough;

		private int status = HttpServletResponse.SC_OK;

		Buffer(HttpServletResponse res) {
			super(res);
		}

		boolean passedThrough() {
			return passThrough;
		}

		int status() {
			return status;
		}

		@Override
		public void setStatus(int sc) {
			status = sc;
			super.setStatus(sc);
		}

		@Override
		public void sendError(int sc) throws IOException {
			status = sc;
			super.sendError(sc);
		}

		@Override
		public void sendError(int sc, String msg) throws IOException {
			status = sc;
			super.sendError(sc, msg);
		}

		@Override
		public ServletOutputStream getOutputStream() throws IOException {
			if (stream == null && writer == null && binary(getContentType())) {
				passThrough = true; // credential documents: stream, never hold 10 MB in memory
				return super.getOutputStream();
			}
			if (passThrough) {
				return super.getOutputStream();
			}
			if (stream == null) {
				stream = new ServletOutputStream() {

					@Override
					public void write(int b) {
						bytes.write(b);
					}

					@Override
					public void write(byte[] b, int off, int len) {
						bytes.write(b, off, len);
					}

					@Override
					public boolean isReady() {
						return true;
					}

					@Override
					public void setWriteListener(WriteListener listener) {
					}
				};
			}
			return stream;
		}

		@Override
		public PrintWriter getWriter() {
			if (writer == null) {
				String enc = getCharacterEncoding();
				writer = new PrintWriter(new OutputStreamWriter(bytes,
				        enc == null ? StandardCharsets.UTF_8 : java.nio.charset.Charset.forName(enc)));
			}
			return writer;
		}

		@Override
		public void setContentLength(int len) {
			if (binary(getContentType())) {
				super.setContentLength(len);
			}
		}

		@Override
		public void setContentLengthLong(long len) {
			if (binary(getContentType())) {
				super.setContentLengthLong(len);
			}
		}

		@Override
		public void setHeader(String name, String value) {
			if (!"Content-Length".equalsIgnoreCase(name) || binary(getContentType())) {
				super.setHeader(name, value);
			}
		}

		@Override
		public void addHeader(String name, String value) {
			if (!"Content-Length".equalsIgnoreCase(name) || binary(getContentType())) {
				super.addHeader(name, value);
			}
		}

		@Override
		public void flushBuffer() throws IOException {
			if (passThrough) {
				super.flushBuffer();
			} else if (writer != null) {
				writer.flush();
			}
		}

		@Override
		public boolean isCommitted() {
			return passThrough && super.isCommitted();
		}

		@Override
		public void resetBuffer() {
			bytes.reset();
		}

		@Override
		public void reset() {
			super.reset();
			bytes.reset();
		}

		byte[] bytes() {
			if (writer != null) {
				writer.flush();
			}
			return bytes.toByteArray();
		}
	}
}

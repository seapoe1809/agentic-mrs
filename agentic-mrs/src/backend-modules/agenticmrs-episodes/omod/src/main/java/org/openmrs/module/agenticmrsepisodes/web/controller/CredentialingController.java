/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import java.io.IOException;
import java.io.InputStream;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

import org.openmrs.Person;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.APIException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialExpiryRunner;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingConfig;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.Alert;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.ApplicationValues;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.CredentialValues;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.ReferenceValues;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService.Saved;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingServiceImpl;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.ExtractionReceipt;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.StaffAccounts;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.StaffAddException;
import org.openmrs.module.agenticmrsepisodes.credentialing.Credential;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialApplication;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialDocument;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialHistory;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialReference;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.RestConstants;
import org.openmrs.module.webservices.rest.web.response.ConversionException;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ObjectNotFoundException;
import org.openmrs.module.webservices.rest.web.v1_0.controller.BaseRestController;
import org.springframework.http.HttpStatus;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.stereotype.Controller;
import org.springframework.util.MultiValueMap;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseBody;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.multipart.MultipartException;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.multipart.MultipartHttpServletRequest;
import org.springframework.web.util.WebUtils;

/**
 * Staff credentialing REST (TASK-0077, ADR 0019): {@code /ws/rest/v1/agenticmrs/credentialing/...}. Contract (paths,
 * JSON shapes, error codes): harness/board/TASK-0077.md "REST contract". Privileges are checked by the service
 * (View Credentials for reads, + Manage Credentials for writes): 401 not signed in, 403 without the privilege, 404
 * unknown / voided record, 400 rule failures ({@code error.globalErrors[].code} = {@code agenticmrs.credentialing.*}).
 */
@Controller
@RequestMapping(value = "/rest/" + RestConstants.VERSION_1 + "/agenticmrs/credentialing")
public class CredentialingController extends BaseRestController {

	static final String[] CREDENTIAL_FIELDS = { "uuid", "provider", "type", "number", "issuingAuthority", "jurisdiction",
	        "issuedOn", "expiresOn", "status", "verifiedOn", "verificationMethod", "deaSchedules", "notes" };

	static final String[] APPLICATION_FIELDS = { "uuid", "provider", "kind", "organisation", "submittedOn", "status",
	        "decisionOn", "nextDueOn", "notes" };

	static final String[] REFERENCE_FIELDS = { "uuid", "provider", "refereeName", "refereeRole", "refereeEmail",
	        "refereePhone", "relationship", "status", "requestedOn", "receivedOn", "notes" };

	/** Worst first: the staff list shows the worst effective status of a person's records. */
	static final List<String> SEVERITY = Arrays.asList("revoked", "suspended", "expired", "pending", "active");

	// ── config ─────────────────────────────────────────────────────────────────────────────────────────────────

	@RequestMapping(value = "/config", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject config() {
		CredentialingConfig c = service().getConfig();
		SimpleObject r = new SimpleObject();
		r.add("configured", c != null);
		if (c == null) {
			return r;
		}
		r.add("kbStatus", c.kbStatus);
		List<SimpleObject> types = new ArrayList<SimpleObject>();
		for (CredentialingConfig.Type t : c.types.values()) {
			SimpleObject o = new SimpleObject();
			o.add("id", t.id);
			o.add("label", t.label);
			o.add("market", t.market);
			o.add("numberCheck", t.numberCheck);
			o.add("numberRequired", t.numberRequired);
			o.add("jurisdiction", t.jurisdiction);
			o.add("expires", t.expires);
			o.add("schedules", t.schedules);
			o.add("providerSummary", t.providerSummary);
			types.add(o);
		}
		r.add("types", types);
		r.add("statuses", CredentialingConfig.STATUSES);
		r.add("verificationMethods", options(c.verificationMethods));
		r.add("deaSchedules", CredentialingConfig.DEA_SCHEDULES);
		r.add("applicationKinds", options(c.applicationKinds));
		r.add("applicationStatuses", CredentialingConfig.APPLICATION_STATUSES);
		r.add("referenceStatuses", CredentialingConfig.REFERENCE_STATUSES);
		SimpleObject al = new SimpleObject();
		al.add("thresholdsDays", c.thresholdsDays);
		al.add("includeExpired", c.includeExpired);
		r.add("alerts", al);
		SimpleObject docs = new SimpleObject();
		docs.add("maxBytes", c.maxBytes);
		docs.add("mimeTypes", new ArrayList<String>(c.mimeTypes));
		r.add("documents", docs);
		r.add("recredentialingMonths", c.recredentialingMonths);
		return r;
	}

	static List<SimpleObject> options(Map<String, CredentialingConfig.Option> m) {
		List<SimpleObject> out = new ArrayList<SimpleObject>();
		for (CredentialingConfig.Option o : m.values()) {
			SimpleObject x = new SimpleObject();
			x.add("id", o.id);
			x.add("label", o.label);
			out.add(x);
		}
		return out;
	}

	// ── staff ──────────────────────────────────────────────────────────────────────────────────────────────────

	@RequestMapping(value = "/providers", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject providers(@RequestParam(value = "q", required = false) String q,
	        @RequestParam(value = "includeInactive", required = false) Boolean includeInactive) {
		CredentialingService s = service();
		CredentialingConfig cfg = s.getConfig();
		LocalDate today = s.today();
		Map<String, List<Credential>> creds = new HashMap<String, List<Credential>>();
		for (Credential c : s.getCredentials(null)) {
			put(creds, c.getProvider(), c);
		}
		Map<String, Integer> apps = counts(s.getApplications(null));
		Map<String, Integer> refs = counts(s.getReferences(null));
		Map<String, Integer> docs = counts(s.getDocuments(null, null, null));
		Map<String, Alert> next = new HashMap<String, Alert>();
		for (Alert a : s.getAlerts(null)) {
			if (!next.containsKey(a.provider.getUuid())) {
				next.put(a.provider.getUuid(), a);
			}
		}
		List<SimpleObject> results = new ArrayList<SimpleObject>();
		for (Provider p : s.getProviders(text(q, "q", 100), Boolean.TRUE.equals(includeInactive))) {
			List<Credential> mine = creds.containsKey(p.getUuid()) ? creds.get(p.getUuid()) : new ArrayList<Credential>();
			SimpleObject r = new SimpleObject();
			r.add("provider", providerRep(p));
			String worst = null;
			for (Credential c : mine) {
				String eff = CredentialChecks.effectiveStatus(c.getStatus(), local(c.getExpiresOn()), today);
				if (worst == null || SEVERITY.indexOf(eff) < SEVERITY.indexOf(worst)) {
					worst = eff;
				}
			}
			r.add("status", worst);
			Alert a = next.get(p.getUuid());
			r.add("nextDue", a == null ? null : nextDueRep(a, cfg));
			r.add("alertLevel", a == null ? null : a.level);
			SimpleObject counts = new SimpleObject();
			counts.add("credentials", mine.size());
			counts.add("applications", get(apps, p));
			counts.add("references", get(refs, p));
			counts.add("documents", get(docs, p));
			r.add("counts", counts);
			r.add("summary", summaryRep(s.getProviderSummary(p)));
			r.add("ordering", orderingRep(s.getOrdering(p)));
			results.add(r);
		}
		return results(results);
	}

	@RequestMapping(value = "/provider/{uuid}", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject provider(@PathVariable("uuid") String uuid) {
		CredentialingService s = service();
		Provider p = loadProvider(uuid);
		CredentialingConfig cfg = s.getConfig();
		LocalDate today = s.today();
		List<CredentialDocument> docs = s.getDocuments(p, null, null);
		SimpleObject r = new SimpleObject();
		r.add("provider", providerRep(p));
		r.add("summary", summaryRep(s.getProviderSummary(p)));
		r.add("ordering", orderingRep(s.getOrdering(p)));
		r.add("persona", s.getPersona(p)); // BUG-0435: role key as in the add-staff answer, null when not certain
		List<SimpleObject> c = new ArrayList<SimpleObject>();
		for (Credential x : s.getCredentials(p)) {
			c.add(credentialRep(x, cfg, today));
		}
		r.add("credentials", c);
		List<SimpleObject> a = new ArrayList<SimpleObject>();
		for (CredentialApplication x : s.getApplications(p)) {
			a.add(applicationRep(x, cfg, today));
		}
		r.add("applications", a);
		List<SimpleObject> ref = new ArrayList<SimpleObject>();
		for (CredentialReference x : s.getReferences(p)) {
			ref.add(referenceRep(x, docs));
		}
		r.add("references", ref);
		List<SimpleObject> d = new ArrayList<SimpleObject>();
		for (CredentialDocument x : docs) {
			d.add(documentRep(x));
		}
		r.add("documents", d);
		return r;
	}

	// ── credentials ────────────────────────────────────────────────────────────────────────────────────────────

	@RequestMapping(value = "/credential", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject credentials(@RequestParam(value = "provider") String provider) {
		CredentialingService s = service();
		Provider p = loadProvider(provider);
		CredentialingConfig cfg = s.getConfig();
		LocalDate today = s.today();
		List<SimpleObject> out = new ArrayList<SimpleObject>();
		for (Credential c : s.getCredentials(p)) {
			out.add(credentialRep(c, cfg, today));
		}
		return results(out);
	}

	@RequestMapping(value = "/credential/{uuid}", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject credential(@PathVariable("uuid") String uuid) {
		return credentialRep(loadCredential(uuid), service().getConfig(), service().today());
	}

	@RequestMapping(value = "/credential", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject createCredential(@RequestBody SimpleObject body, HttpServletResponse response) {
		only(body, CREDENTIAL_FIELDS);
		String uuid = ConsultController.clientUuid(body.get("uuid"));
		Provider p = loadProvider(ConsultController.ref(body.get("provider"), "provider"));
		if (uuid != null) {
			Credential existing = service().getCredential(uuid);
			if (existing != null) {
				if (!sameProvider(existing.getProvider(), p) || Boolean.TRUE.equals(existing.getVoided())) {
					throw new IllegalRequestException("uuid already used");
				}
				return withWarnings(credentialRep(existing, service().getConfig(), service().today()),
				    new ArrayList<CredentialChecks.Issue>());
			}
		}
		CredentialValues v = credentialValues(body, new CredentialValues());
		Saved<Credential> saved = call(() -> service().saveCredential(uuid, p, v));
		response.setStatus(HttpServletResponse.SC_CREATED);
		return withWarnings(credentialRep(saved.record, service().getConfig(), service().today()), saved.warnings);
	}

	@RequestMapping(value = "/credential/{uuid}", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject updateCredential(@PathVariable("uuid") String uuid, @RequestBody SimpleObject body) {
		only(body, CREDENTIAL_FIELDS);
		Credential c = loadCredential(uuid);
		Provider p = c.getProvider();
		checkSameProvider(body, p);
		CredentialValues v = credentialValues(body, fromCredential(c));
		Saved<Credential> saved = call(() -> service().saveCredential(c.getUuid(), p, v));
		return withWarnings(credentialRep(saved.record, service().getConfig(), service().today()), saved.warnings);
	}

	@RequestMapping(value = "/credential/{uuid}", method = RequestMethod.DELETE)
	@ResponseStatus(HttpStatus.NO_CONTENT)
	public void deleteCredential(@PathVariable("uuid") String uuid,
	        @RequestParam(value = "reason", required = false) String reason) {
		Credential c = loadCredential(uuid);
		call(() -> service().voidCredential(c.getUuid(), text(reason, "reason", 255)));
	}

	@RequestMapping(value = "/credential/check", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject checkCredential(@RequestBody SimpleObject body) {
		String[] allowed = Arrays.copyOf(CREDENTIAL_FIELDS, CREDENTIAL_FIELDS.length + 1);
		allowed[allowed.length - 1] = "holderName";
		only(body, allowed);
		Provider p = loadProvider(ConsultController.ref(body.get("provider"), "provider"));
		String uuid = ConsultController.ref(body.get("uuid"), "uuid");
		Credential existing = uuid == null ? null : service().getCredential(uuid);
		CredentialValues base = existing == null ? new CredentialValues() : fromCredential(existing);
		SimpleObject b = new SimpleObject();
		b.putAll(body);
		b.remove("holderName");
		CredentialValues v = credentialValues(b, base);
		String holder = text(body.get("holderName"), "holderName", 255);
		CredentialChecks.Result r = call(
		    () -> service().checkCredential(p, v, existing == null ? null : existing.getUuid(), holder));
		SimpleObject out = new SimpleObject();
		out.add("errors", issues(r.errors));
		out.add("warnings", issues(r.warnings));
		return out;
	}

	// ── applications ───────────────────────────────────────────────────────────────────────────────────────────

	@RequestMapping(value = "/application", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject applications(@RequestParam(value = "provider") String provider) {
		CredentialingService s = service();
		Provider p = loadProvider(provider);
		List<SimpleObject> out = new ArrayList<SimpleObject>();
		for (CredentialApplication a : s.getApplications(p)) {
			out.add(applicationRep(a, s.getConfig(), s.today()));
		}
		return results(out);
	}

	@RequestMapping(value = "/application/{uuid}", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject application(@PathVariable("uuid") String uuid) {
		return applicationRep(loadApplication(uuid), service().getConfig(), service().today());
	}

	@RequestMapping(value = "/application", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject createApplication(@RequestBody SimpleObject body, HttpServletResponse response) {
		only(body, APPLICATION_FIELDS);
		String uuid = ConsultController.clientUuid(body.get("uuid"));
		Provider p = loadProvider(ConsultController.ref(body.get("provider"), "provider"));
		if (uuid != null) {
			CredentialApplication existing = service().getApplication(uuid);
			if (existing != null) {
				if (!sameProvider(existing.getProvider(), p) || Boolean.TRUE.equals(existing.getVoided())) {
					throw new IllegalRequestException("uuid already used");
				}
				return applicationRep(existing, service().getConfig(), service().today());
			}
		}
		ApplicationValues base = new ApplicationValues();
		base.status = "draft";
		ApplicationValues v = applicationValues(body, base);
		Saved<CredentialApplication> saved = call(() -> service().saveApplication(uuid, p, v));
		response.setStatus(HttpServletResponse.SC_CREATED);
		return withWarnings(applicationRep(saved.record, service().getConfig(), service().today()), saved.warnings);
	}

	@RequestMapping(value = "/application/{uuid}", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject updateApplication(@PathVariable("uuid") String uuid, @RequestBody SimpleObject body) {
		only(body, APPLICATION_FIELDS);
		CredentialApplication a = loadApplication(uuid);
		checkSameProvider(body, a.getProvider());
		ApplicationValues base = new ApplicationValues();
		base.kind = a.getKind();
		base.organisation = a.getOrganisation();
		base.submittedOn = local(a.getSubmittedOn());
		base.status = a.getStatus();
		base.decisionOn = local(a.getDecisionOn());
		base.nextDueOn = local(a.getNextDueOn());
		base.notes = a.getNotes();
		ApplicationValues v = applicationValues(body, base);
		Saved<CredentialApplication> saved = call(() -> service().saveApplication(a.getUuid(), a.getProvider(), v));
		return withWarnings(applicationRep(saved.record, service().getConfig(), service().today()), saved.warnings);
	}

	@RequestMapping(value = "/application/{uuid}", method = RequestMethod.DELETE)
	@ResponseStatus(HttpStatus.NO_CONTENT)
	public void deleteApplication(@PathVariable("uuid") String uuid,
	        @RequestParam(value = "reason", required = false) String reason) {
		CredentialApplication a = loadApplication(uuid);
		call(() -> service().voidApplication(a.getUuid(), text(reason, "reason", 255)));
	}

	// ── references ─────────────────────────────────────────────────────────────────────────────────────────────

	@RequestMapping(value = "/reference", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject references(@RequestParam(value = "provider") String provider) {
		CredentialingService s = service();
		Provider p = loadProvider(provider);
		List<CredentialDocument> docs = s.getDocuments(p, null, null);
		List<SimpleObject> out = new ArrayList<SimpleObject>();
		for (CredentialReference r : s.getReferences(p)) {
			out.add(referenceRep(r, docs));
		}
		return results(out);
	}

	@RequestMapping(value = "/reference/{uuid}", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject reference(@PathVariable("uuid") String uuid) {
		CredentialReference r = loadReference(uuid);
		return referenceRep(r, service().getDocuments(r.getProvider(), null, null));
	}

	@RequestMapping(value = "/reference", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject createReference(@RequestBody SimpleObject body, HttpServletResponse response) {
		only(body, REFERENCE_FIELDS);
		String uuid = ConsultController.clientUuid(body.get("uuid"));
		Provider p = loadProvider(ConsultController.ref(body.get("provider"), "provider"));
		if (uuid != null) {
			CredentialReference existing = service().getReference(uuid);
			if (existing != null) {
				if (!sameProvider(existing.getProvider(), p) || Boolean.TRUE.equals(existing.getVoided())) {
					throw new IllegalRequestException("uuid already used");
				}
				return referenceRep(existing, service().getDocuments(p, null, null));
			}
		}
		ReferenceValues base = new ReferenceValues();
		base.status = "not_requested";
		ReferenceValues v = referenceValues(body, base);
		Saved<CredentialReference> saved = call(() -> service().saveReference(uuid, p, v));
		response.setStatus(HttpServletResponse.SC_CREATED);
		return withWarnings(referenceRep(saved.record, service().getDocuments(p, null, null)), saved.warnings);
	}

	@RequestMapping(value = "/reference/{uuid}", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject updateReference(@PathVariable("uuid") String uuid, @RequestBody SimpleObject body) {
		only(body, REFERENCE_FIELDS);
		CredentialReference r = loadReference(uuid);
		checkSameProvider(body, r.getProvider());
		ReferenceValues base = new ReferenceValues();
		base.refereeName = r.getRefereeName();
		base.refereeRole = r.getRefereeRole();
		base.refereeEmail = r.getRefereeEmail();
		base.refereePhone = r.getRefereePhone();
		base.relationship = r.getRelationship();
		base.status = r.getStatus();
		base.requestedOn = local(r.getRequestedOn());
		base.receivedOn = local(r.getReceivedOn());
		base.notes = r.getNotes();
		ReferenceValues v = referenceValues(body, base);
		Saved<CredentialReference> saved = call(() -> service().saveReference(r.getUuid(), r.getProvider(), v));
		return withWarnings(referenceRep(saved.record, service().getDocuments(r.getProvider(), null, null)),
		    saved.warnings);
	}

	@RequestMapping(value = "/reference/{uuid}", method = RequestMethod.DELETE)
	@ResponseStatus(HttpStatus.NO_CONTENT)
	public void deleteReference(@PathVariable("uuid") String uuid,
	        @RequestParam(value = "reason", required = false) String reason) {
		CredentialReference r = loadReference(uuid);
		call(() -> service().voidReference(r.getUuid(), text(reason, "reason", 255)));
	}

	@RequestMapping(value = "/reference/{uuid}/mailto", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject mailto(@PathVariable("uuid") String uuid) {
		CredentialReference r = loadReference(uuid);
		CredentialingService.MailtoLink m = call(() -> service().referenceMailto(r.getUuid()));
		SimpleObject o = new SimpleObject();
		o.add("href", m.href);
		o.add("to", m.to);
		o.add("subject", m.subject);
		o.add("body", m.body);
		o.add("replyTo", m.replyTo);
		o.add("replyToMissing", m.replyTo == null);
		return o;
	}

	@RequestMapping(value = "/reference/{uuid}/requested", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject requested(@PathVariable("uuid") String uuid, @RequestBody(required = false) SimpleObject body) {
		SimpleObject b = body == null ? new SimpleObject() : body;
		only(b, "sentOn");
		CredentialReference r = loadReference(uuid);
		LocalDate sent = date(b.get("sentOn"), "sentOn");
		CredentialReference saved = call(() -> service().markReferenceRequested(r.getUuid(), sent));
		return referenceRep(saved, service().getDocuments(saved.getProvider(), null, null));
	}

	// ── documents ──────────────────────────────────────────────────────────────────────────────────────────────

	static final Set<String> UPLOAD_FIELDS = new HashSet<String>(
	        Arrays.asList("provider", "credential", "application", "reference", "title"));

	/**
	 * Multipart upload (field {@code file} + the form fields above). 1.8.1 (TASK-0077): the privilege check comes
	 * first (401 / 403 before the body is touched), the files are read only through {@code getMultiFileMap()} /
	 * {@code getFile()} (legacyui's XSSFilter wraps every multipart POST in {@code XSSMultipartRequestWrapper}, which
	 * delegates only getFile / getFiles / getMultiFileMap / getParameter*; the inherited getFileMap() / getFileNames()
	 * throw "Multipart request not initialized"), and any multipart failure is a 400 {@code fileUnreadable}, never a
	 * 500. Size, type (magic bytes) and owner checks stay in the service (storeDocument).
	 */
	@RequestMapping(value = "/document", method = RequestMethod.POST)
	@ResponseBody
	// SEC[P3|PHI-AT-REST|SEC-1781]: narrowed by security 2026-12-24 (1.8.4 live): through the gateway, every spelling of POST .../credentialing/document now runs nginx auth_request (ai-gateway /v1/authz/credentialing-upload, fresh session, View + Manage Credentials) before the body is read: anonymous 2 MB Content-Length = 401 in ~3 ms, Basic-auth only = 401 (cookie session needed). The module still answers 401 / 403 itself, and the Tomcat spool is RAM-backed (tmpfs). Left: core's MultipartFilter parses any multipart body before authentication on every OTHER Tomcat path (up to 1 MB via location /openmrs, 6 MB on /attachment, SEC-1410), and anything on the docker network can reach backend:8080 directly without the gateway check. Before production: backend reachable only from the gateway, a multipart resolver / size cap per path (owner: setup + schema)
	public SimpleObject upload(HttpServletRequest request, HttpServletResponse response) {
		service().checkCanManage();
		MultipartHttpServletRequest mr = WebUtils.getNativeRequest(request, MultipartHttpServletRequest.class);
		if (mr == null) {
			throw validation("fileRequired", "send the file as multipart/form-data (field 'file')");
		}
		Map<String, String> form = new HashMap<String, String>();
		MultipartFile f;
		try {
			Enumeration<String> names = mr.getParameterNames();
			while (names != null && names.hasMoreElements()) {
				String k = names.nextElement();
				if (!UPLOAD_FIELDS.contains(k)) {
					throw new IllegalRequestException("unknown field '" + k + "' (allowed: " + UPLOAD_FIELDS + ", file)");
				}
				form.put(k, mr.getParameter(k));
			}
			MultiValueMap<String, MultipartFile> files = mr.getMultiFileMap();
			if (files != null) {
				for (Map.Entry<String, List<MultipartFile>> e : files.entrySet()) {
					if (!"file".equals(e.getKey())) {
						throw new IllegalRequestException("unknown file field '" + e.getKey() + "' (only 'file')");
					}
					if (e.getValue() != null && e.getValue().size() > 1) {
						throw new IllegalRequestException("send one file per upload");
					}
				}
			}
			f = mr.getFile("file");
		}
		catch (MultipartException | IllegalStateException e) {
			throw unreadable();
		}
		if (f == null) {
			throw validation("fileRequired", "choose a file to upload");
		}
		InputStream in;
		try {
			in = f.getInputStream();
		}
		catch (IOException | MultipartException | IllegalStateException e) {
			throw unreadable();
		}
		try {
			return store(form.get("provider"), form.get("credential"), form.get("application"), form.get("reference"),
			    form.get("title"), f.getOriginalFilename(), in, response);
		}
		finally {
			try {
				in.close();
			}
			catch (IOException ignored) {
				// the upload temp file is removed by the multipart resolver
			}
		}
	}

	static ValidationException unreadable() {
		return validation("fileUnreadable", "the upload could not be read; choose the file and try again");
	}

	/** The upload after the multipart unwrap (tests call this directly). */
	SimpleObject store(String provider, String credential, String application, String reference, String title,
	        String fileName, InputStream in, HttpServletResponse response) {
		Provider p = loadProvider(ConsultController.ref(provider, "provider"));
		String kind = null, owner = null;
		int owners = 0;
		if (credential != null && !credential.trim().isEmpty()) {
			kind = CredentialingService.OWNER_CREDENTIAL;
			owner = ConsultController.ref(credential, "credential");
			owners++;
		}
		if (application != null && !application.trim().isEmpty()) {
			kind = CredentialingService.OWNER_APPLICATION;
			owner = ConsultController.ref(application, "application");
			owners++;
		}
		if (reference != null && !reference.trim().isEmpty()) {
			kind = CredentialingService.OWNER_REFERENCE;
			owner = ConsultController.ref(reference, "reference");
			owners++;
		}
		if (owners > 1) {
			throw validation("oneOwnerOnly", "attach the document to one record only");
		}
		String k = kind, o = owner;
		String t = text(title, "title", 1000);
		Saved<CredentialDocument> saved = call(() -> service().storeDocument(p, k, o, t, fileName, in));
		if (response != null) {
			response.setStatus(HttpServletResponse.SC_CREATED);
		}
		return withWarnings(documentRep(saved.record), saved.warnings);
	}

	@RequestMapping(value = "/document", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject documents(@RequestParam(value = "provider") String provider,
	        @RequestParam(value = "credential", required = false) String credential,
	        @RequestParam(value = "application", required = false) String application,
	        @RequestParam(value = "reference", required = false) String reference) {
		Provider p = loadProvider(provider);
		String kind = null, owner = null;
		if (credential != null) {
			kind = CredentialingService.OWNER_CREDENTIAL;
			owner = ConsultController.ref(credential, "credential");
		} else if (application != null) {
			kind = CredentialingService.OWNER_APPLICATION;
			owner = ConsultController.ref(application, "application");
		} else if (reference != null) {
			kind = CredentialingService.OWNER_REFERENCE;
			owner = ConsultController.ref(reference, "reference");
		}
		List<SimpleObject> out = new ArrayList<SimpleObject>();
		for (CredentialDocument d : service().getDocuments(p, kind, owner)) {
			out.add(documentRep(d));
		}
		return results(out);
	}

	@RequestMapping(value = "/document/{uuid}", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject document(@PathVariable("uuid") String uuid) {
		return documentRep(loadDocument(uuid));
	}

	@RequestMapping(value = "/document/{uuid}/file", method = RequestMethod.GET)
	public void download(@PathVariable("uuid") String uuid, HttpServletResponse response) throws IOException {
		CredentialDocument d = loadDocument(uuid);
		byte[] bytes = service().readDocument(d);
		response.setContentType(d.getMimeType());
		response.setContentLength(bytes.length);
		response.setHeader("Content-Disposition", "attachment; filename=\"" + d.getFileName() + "\"");
		response.setHeader("X-Content-Type-Options", "nosniff");
		response.setHeader("Cache-Control", "no-store");
		response.setHeader("Content-Security-Policy", "sandbox; default-src 'none'");
		response.getOutputStream().write(bytes);
		response.flushBuffer();
	}

	@RequestMapping(value = "/document/{uuid}", method = RequestMethod.DELETE)
	@ResponseStatus(HttpStatus.NO_CONTENT)
	public void deleteDocument(@PathVariable("uuid") String uuid,
	        @RequestParam(value = "reason", required = false) String reason) {
		CredentialDocument d = loadDocument(uuid);
		call(() -> service().voidDocument(d.getUuid(), text(reason, "reason", 255)));
	}

	@SuppressWarnings("unchecked")
	@RequestMapping(value = "/document/{uuid}/extraction", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject extraction(@PathVariable("uuid") String uuid, @RequestBody SimpleObject body) {
		only(body, "accepted", "engine", "model", "fields", "confidence", "sha256", "receipt");
		CredentialDocument d = loadDocument(uuid);
		Object acc = body.get("accepted");
		Boolean accepted = acc instanceof Boolean ? (Boolean) acc : null;
		Object f = body.get("fields"), c = body.get("confidence");
		if ((f != null && !(f instanceof Map)) || (c != null && !(c instanceof Map))) {
			throw validation("extractionInvalid", "fields and confidence must be objects");
		}
		String engine = text(body.get("engine"), "engine", 1000);
		String model = text(body.get("model"), "model", 1000);
		String sha = text(body.get("sha256"), "sha256", 64);
		ExtractionReceipt receipt = receipt(body.get("receipt"));
		CredentialDocument saved = call(() -> service().acceptExtraction(d.getUuid(), accepted, engine, model,
		    (Map<String, Object>) f, (Map<String, Object>) c, sha, receipt));
		return documentRep(saved);
	}

	/**
	 * 1.8.4 (SEC-1784): the ai-gateway's receipt as the client got it: {@code {sha256, engine, model, issuedAt,
	 * signature}} (issuedAt = Unix seconds); absent = null. Checked by the service.
	 */
	static ExtractionReceipt receipt(Object o) {
		if (o == null) {
			return null;
		}
		if (!(o instanceof Map)) {
			throw validation("extractionInvalid", "receipt must be an object");
		}
		Map<?, ?> m = (Map<?, ?>) o;
		for (Object k : m.keySet()) {
			if (!java.util.Arrays.asList("sha256", "engine", "model", "issuedAt", "signature").contains(k)) {
				throw validation("extractionInvalid", "unknown receipt field");
			}
		}
		Object at = m.get("issuedAt");
		if (!(at instanceof Number) || ((Number) at).doubleValue() != Math.floor(((Number) at).doubleValue())) {
			throw validation("extractionInvalid", "receipt issuedAt must be whole seconds");
		}
		return new ExtractionReceipt(text(m.get("sha256"), "receipt.sha256", 64), text(m.get("engine"), "receipt.engine",
		    100), text(m.get("model"), "receipt.model", 100), ((Number) at).longValue(),
		        text(m.get("signature"), "receipt.signature", 64));
	}

	// ── ordering privileges (TASK-0085, ADR 0022) ──────────────────────────────────────────────────────────────

	/**
	 * {@code POST /provider/{uuid}/ordering {privileges: credentialed | not_credentialed, reason}} (View + Manage
	 * Credentials): 200 with the {@code ordering} block. The same value again = 200, nothing written. 400
	 * {@code agenticmrs.credentialing.selfChange | reasonRequired | tooLong | invalid | notConfigured}.
	 */
	@RequestMapping(value = "/provider/{uuid}/ordering", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject setOrdering(@PathVariable("uuid") String uuid, @RequestBody(required = false) SimpleObject body) {
		SimpleObject b = body == null ? new SimpleObject() : body;
		service().checkCanManage();
		only(b, "privileges", "reason");
		Provider p = loadProvider(uuid);
		String privileges = text(b.get("privileges"), "privileges", 50);
		String reason = text(b.get("reason"), "reason", 1000);
		return orderingRep(call(() -> service().setOrderingPrivileges(p, privileges, reason)));
	}

	/** {@code POST /provider/{uuid}/deactivate {reason}}: core retire (Deactivated); already retired = 200, no write. */
	@RequestMapping(value = "/provider/{uuid}/deactivate", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject deactivate(@PathVariable("uuid") String uuid, @RequestBody(required = false) SimpleObject body) {
		SimpleObject b = body == null ? new SimpleObject() : body;
		service().checkCanManage();
		only(b, "reason");
		Provider p = loadProvider(uuid);
		String reason = text(b.get("reason"), "reason", 1000);
		return orderingRep(call(() -> service().deactivateProvider(p, reason)));
	}

	/** {@code POST /provider/{uuid}/reactivate {reason}}: core unretire; not retired = 200, no write. */
	@RequestMapping(value = "/provider/{uuid}/reactivate", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject reactivate(@PathVariable("uuid") String uuid, @RequestBody(required = false) SimpleObject body) {
		SimpleObject b = body == null ? new SimpleObject() : body;
		service().checkCanManage();
		only(b, "reason");
		Provider p = loadProvider(uuid);
		String reason = text(b.get("reason"), "reason", 1000);
		return orderingRep(call(() -> service().reactivateProvider(p, reason)));
	}

	/** {@code GET /provider/{uuid}/history} (View Credentials): the provider-level rows (ordering / deactivate / reactivate). */
	@RequestMapping(value = "/provider/{uuid}/history", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject providerHistory(@PathVariable("uuid") String uuid) {
		Provider p = loadProvider(uuid);
		List<SimpleObject> out = new ArrayList<SimpleObject>();
		for (CredentialHistory h : service().getHistory(CredentialingService.HIST_PROVIDER, p.getUuid())) {
			out.add(historyRep(h));
		}
		return results(out);
	}

	// ── add staff member (TASK-0088) ───────────────────────────────────────────────────────────────────────────

	static final String[] STAFF_FIELDS = { "uuid", "givenName", "middleName", "familyName", "gender", "birthdate",
	        "identifier", "category", "providerRole", "persona", "username", "email", "phone", "confirmDuplicate" };

	/**
	 * {@code POST /provider} (View + Manage Credentials): person + login + provider in one transaction; 201 with
	 * {@code {provider, person, account: {uuid, username, persona, role, temporaryPassword, forcePasswordChange},
	 * ordering, category, created, warnings}}. The temporary password is in this one response only
	 * ({@code Cache-Control: no-store}); the same client uuid again = 200, {@code created false}, password null.
	 * Contract: harness/board/TASK-0088.md.
	 */
	@RequestMapping(value = "/provider", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject addStaff(@RequestBody(required = false) SimpleObject body, HttpServletResponse response) {
		SimpleObject b = body == null ? new SimpleObject() : body;
		service().checkCanManage();
		only(b, STAFF_FIELDS);
		CredentialingService.NewStaffValues v = new CredentialingService.NewStaffValues();
		v.uuid = ConsultController.clientUuid(b.get("uuid"));
		v.givenName = text(b.get("givenName"), "givenName", 200);
		v.middleName = text(b.get("middleName"), "middleName", 200);
		v.familyName = text(b.get("familyName"), "familyName", 200);
		v.gender = text(b.get("gender"), "gender", 10);
		v.birthdate = date(b.get("birthdate"), "birthdate");
		v.identifier = text(b.get("identifier"), "identifier", 200);
		v.category = text(b.get("category"), "category", 200);
		v.providerRole = ConsultController.ref(b.get("providerRole"), "providerRole");
		v.persona = text(b.get("persona"), "persona", 50);
		v.username = text(b.get("username"), "username", 200);
		v.email = text(b.get("email"), "email", 300);
		v.phone = text(b.get("phone"), "phone", 100);
		Object c = b.get("confirmDuplicate");
		if (c != null && !(c instanceof Boolean)) {
			throw new IllegalRequestException("confirmDuplicate must be true or false");
		}
		v.confirmDuplicate = Boolean.TRUE.equals(c);
		CredentialingService.NewStaff s = call(() -> service().addStaff(v));
		response.setHeader("Cache-Control", "no-store");
		response.setHeader("Pragma", "no-cache");
		response.setStatus(s.created ? HttpServletResponse.SC_CREATED : HttpServletResponse.SC_OK);
		return staffRep(s);
	}

	/** {@code GET /provider/username-suggestion?givenName=&familyName=} (Manage): {@code {username}} (free now). */
	@RequestMapping(value = "/provider/username-suggestion", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject usernameSuggestion(@RequestParam(value = "givenName", required = false) String given,
	        @RequestParam(value = "familyName", required = false) String family) {
		service().checkCanManage();
		SimpleObject r = new SimpleObject();
		r.add("username", service().suggestUsername(text(given, "givenName", 200), text(family, "familyName", 200)));
		return r;
	}

	/** {@code GET /staff-personas} (Manage): the roles a new login may get: {@code {results: [{key, role, category}]}}. */
	@RequestMapping(value = "/staff-personas", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject staffPersonas() {
		service().checkCanManage();
		List<SimpleObject> out = new ArrayList<SimpleObject>();
		for (StaffAccounts.Persona p : StaffAccounts.PERSONAS
		        .values()) {
			SimpleObject r = new SimpleObject();
			r.add("key", p.key);
			r.add("role", PendingOrderController.ref(p.roleUuid, p.roleName));
			r.add("category", p.category);
			out.add(r);
		}
		return results(out);
	}

	SimpleObject staffRep(CredentialingService.NewStaff s) {
		SimpleObject r = new SimpleObject();
		r.add("provider", providerRep(s.provider));
		Person person = s.provider.getPerson();
		SimpleObject per = new SimpleObject();
		per.add("uuid", person == null ? null : person.getUuid());
		per.add("gender", person == null ? null : person.getGender());
		per.add("birthdate", person == null || person.getBirthdate() == null ? null
		        : new java.text.SimpleDateFormat("yyyy-MM-dd").format(person.getBirthdate()));
		r.add("person", per);
		if (s.user != null) {
			SimpleObject a = new SimpleObject();
			a.add("uuid", s.user.getUuid());
			a.add("username", s.user.getUsername());
			a.add("persona", s.persona);
			org.openmrs.Role role = s.user.getRoles().isEmpty() ? null : s.user.getRoles().iterator().next();
			a.add("role", role == null ? null : PendingOrderController.ref(role.getUuid(), role.getRole()));
			a.add("temporaryPassword", s.temporaryPassword);
			a.add("forcePasswordChange", "true".equals(s.user.getUserProperty(
			    StaffAccounts.FORCE_PASSWORD_PROPERTY)));
			r.add("account", a);
		} else {
			r.add("account", null);
		}
		r.add("ordering", orderingRep(service().getOrdering(s.provider)));
		r.add("created", s.created);
		r.add("warnings", issues(s.warnings));
		return r;
	}

	/** {@code {canOrder, state, privileges, reason, changedBy: {uuid, display} | null, changedAt}}. */
	static SimpleObject orderingRep(CredentialingService.Ordering o) {
		SimpleObject r = new SimpleObject();
		r.add("canOrder", o.canOrder);
		r.add("state", o.state);
		r.add("privileges", o.privileges);
		r.add("reason", o.reason);
		r.add("changedBy", userRef(o.changedBy));
		r.add("changedAt", PendingOrderController.date(o.changedAt));
		return r;
	}

	// ── history (1.8.2, SEC-1780) ──────────────────────────────────────────────────────────────────────────────

	/**
	 * {@code GET /credential|application|reference|document/{uuid}/history} (View Credentials): the append-only change
	 * rows of one record, oldest first: {@code {results: [{uuid, action, field, oldValue, newValue, changedBy: {uuid,
	 * display}, changedAt}]}}. A removed (voided) record keeps its history; an unknown uuid = 404.
	 */
	@RequestMapping(value = "/{kind:credential|application|reference|document}/{uuid}/history", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject history(@PathVariable("kind") String kind, @PathVariable("uuid") String uuid) {
		String u = ConsultController.ref(uuid, "uuid");
		CredentialingService s = service();
		Object record = u == null ? null
		        : CredentialingService.OWNER_CREDENTIAL.equals(kind) ? s.getCredential(u)
		                : CredentialingService.OWNER_APPLICATION.equals(kind) ? s.getApplication(u)
		                        : CredentialingService.OWNER_REFERENCE.equals(kind) ? s.getReference(u) : s.getDocument(u);
		if (record == null) {
			throw new ObjectNotFoundException();
		}
		List<SimpleObject> out = new ArrayList<SimpleObject>();
		for (CredentialHistory h : s.getHistory(kind, u)) {
			out.add(historyRep(h));
		}
		return results(out);
	}

	static SimpleObject historyRep(CredentialHistory h) {
		SimpleObject r = new SimpleObject();
		r.add("uuid", h.getUuid());
		r.add("action", h.getAction());
		r.add("field", h.getField());
		r.add("oldValue", h.getOldValue());
		r.add("newValue", h.getNewValue());
		r.add("changedBy", userRef(h.getChangedBy()));
		r.add("changedAt", PendingOrderController.date(h.getChangedAt()));
		return r;
	}

	// ── expiry job (1.8.3) ─────────────────────────────────────────────────────────────────────────────────────

	/**
	 * Admin run-now of the daily expiry job: View + Manage Credentials (403 otherwise, before anything runs). Runs as
	 * the signed-in user, guard skipped, records the last run. 200 with the counts; 409 {@code busy} when the scheduled
	 * run holds the lock. Counts only in the body, never names or numbers.
	 */
	@RequestMapping(value = "/expiry/run-now", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject runExpiryNow(HttpServletResponse response) {
		service().checkCanManage();
		CredentialExpiryRunner runner = expiryRunner();
		CredentialingService.ExpiryRun r = call(() -> runner.runNow());
		if ("busy".equals(r.outcome)) {
			response.setStatus(HttpServletResponse.SC_CONFLICT);
		}
		SimpleObject o = new SimpleObject();
		o.add("ran", r.ran);
		o.add("outcome", r.outcome);
		o.add("trigger", r.trigger);
		o.add("expired", r.expired);
		o.add("providersResynced", r.providers);
		o.add("ranAt", r.ranAt);
		o.add("previousRun", r.previousRun);
		o.add("runTime", r.runTime);
		o.add("scheduled", runner.isScheduled());
		return o;
	}

	// ── alerts ─────────────────────────────────────────────────────────────────────────────────────────────────

	@RequestMapping(value = "/alerts", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject alerts(@RequestParam(value = "provider", required = false) String provider) {
		CredentialingService s = service();
		Provider p = provider == null ? null : loadProvider(provider);
		CredentialingConfig cfg = s.getConfig();
		List<Alert> list = s.getAlerts(p);
		SimpleObject r = new SimpleObject();
		r.add("today", s.today().toString());
		r.add("thresholdsDays", cfg == null ? new ArrayList<Integer>() : cfg.thresholdsDays);
		Map<String, Integer> counts = new LinkedHashMap<String, Integer>();
		counts.put("expired", 0);
		if (cfg != null) {
			for (Integer t : cfg.thresholdsDays) {
				counts.put("d" + t, 0);
			}
		}
		List<SimpleObject> rows = new ArrayList<SimpleObject>();
		for (Alert a : list) {
			String key = "expired".equals(a.level) ? "expired" : "d" + a.level;
			counts.put(key, counts.containsKey(key) ? counts.get(key) + 1 : 1);
			SimpleObject o = new SimpleObject();
			o.add("kind", a.kind);
			o.add("level", a.level);
			o.add("daysLeft", a.daysLeft);
			o.add("dueOn", a.dueOn.toString());
			o.add("provider", providerRef(a.provider));
			o.add("record", recordRef(a, cfg));
			rows.add(o);
		}
		SimpleObject c = new SimpleObject();
		c.putAll(counts);
		c.add("total", list.size());
		r.add("counts", c);
		r.add("results", rows);
		return r;
	}

	// ── representations ────────────────────────────────────────────────────────────────────────────────────────

	SimpleObject credentialRep(Credential c, CredentialingConfig cfg, LocalDate today) {
		SimpleObject r = new SimpleObject();
		r.add("uuid", c.getUuid());
		r.add("provider", providerRef(c.getProvider()));
		r.add("type", c.getType());
		CredentialingConfig.Type t = cfg == null ? null : cfg.type(c.getType());
		r.add("typeLabel", t == null ? c.getType() : t.label);
		r.add("number", c.getNumber());
		r.add("issuingAuthority", c.getIssuingAuthority());
		r.add("jurisdiction", c.getJurisdiction());
		r.add("issuedOn", ymd(c.getIssuedOn()));
		LocalDate exp = local(c.getExpiresOn());
		r.add("expiresOn", exp == null ? null : exp.toString());
		r.add("status", c.getStatus());
		r.add("effectiveStatus", CredentialChecks.effectiveStatus(c.getStatus(), exp, today));
		Long days = exp == null ? null : ChronoUnit.DAYS.between(today, exp);
		r.add("daysLeft", days);
		r.add("alertLevel", days == null || cfg == null ? null : cfg.level(days));
		r.add("verifiedOn", ymd(c.getVerifiedOn()));
		r.add("verifiedBy", userRef(c.getVerifiedBy()));
		r.add("verificationMethod", c.getVerificationMethod());
		r.add("deaSchedules", c.getDeaSchedules() == null ? new ArrayList<String>()
		        : Arrays.asList(c.getDeaSchedules().split(",")));
		r.add("notes", c.getNotes());
		r.add("dateCreated", PendingOrderController.date(c.getDateCreated()));
		r.add("dateChanged", PendingOrderController.date(c.getDateChanged()));
		return r;
	}

	SimpleObject applicationRep(CredentialApplication a, CredentialingConfig cfg, LocalDate today) {
		SimpleObject r = new SimpleObject();
		r.add("uuid", a.getUuid());
		r.add("provider", providerRef(a.getProvider()));
		r.add("kind", a.getKind());
		CredentialingConfig.Option k = cfg == null ? null : cfg.applicationKinds.get(a.getKind());
		r.add("kindLabel", k == null ? a.getKind() : k.label);
		r.add("organisation", a.getOrganisation());
		r.add("submittedOn", ymd(a.getSubmittedOn()));
		r.add("status", a.getStatus());
		r.add("decisionOn", ymd(a.getDecisionOn()));
		LocalDate due = local(a.getNextDueOn());
		r.add("nextDueOn", due == null ? null : due.toString());
		Long days = due == null ? null : ChronoUnit.DAYS.between(today, due);
		r.add("daysLeft", days);
		boolean closed = "denied".equals(a.getStatus()) || "withdrawn".equals(a.getStatus());
		r.add("alertLevel", days == null || cfg == null || closed ? null : cfg.level(days));
		r.add("notes", a.getNotes());
		r.add("dateCreated", PendingOrderController.date(a.getDateCreated()));
		r.add("dateChanged", PendingOrderController.date(a.getDateChanged()));
		return r;
	}

	SimpleObject referenceRep(CredentialReference ref, List<CredentialDocument> docs) {
		SimpleObject r = new SimpleObject();
		r.add("uuid", ref.getUuid());
		r.add("provider", providerRef(ref.getProvider()));
		r.add("refereeName", ref.getRefereeName());
		r.add("refereeRole", ref.getRefereeRole());
		r.add("refereeEmail", ref.getRefereeEmail());
		r.add("refereePhone", ref.getRefereePhone());
		r.add("relationship", ref.getRelationship());
		r.add("requestedOn", ymd(ref.getRequestedOn()));
		r.add("receivedOn", ymd(ref.getReceivedOn()));
		r.add("status", ref.getStatus());
		r.add("notes", ref.getNotes());
		List<SimpleObject> letters = new ArrayList<SimpleObject>();
		for (CredentialDocument d : docs) {
			if (d.getReference() != null && ref.getUuid().equals(d.getReference().getUuid())) {
				letters.add(documentRep(d));
			}
		}
		r.add("documents", letters);
		r.add("dateCreated", PendingOrderController.date(ref.getDateCreated()));
		r.add("dateChanged", PendingOrderController.date(ref.getDateChanged()));
		return r;
	}

	@SuppressWarnings("unchecked")
	SimpleObject documentRep(CredentialDocument d) {
		SimpleObject r = new SimpleObject();
		r.add("uuid", d.getUuid());
		r.add("provider", providerRef(d.getProvider()));
		SimpleObject owner = new SimpleObject();
		if (d.getCredential() != null) {
			owner.add("kind", CredentialingService.OWNER_CREDENTIAL);
			owner.add("uuid", d.getCredential().getUuid());
		} else if (d.getApplication() != null) {
			owner.add("kind", CredentialingService.OWNER_APPLICATION);
			owner.add("uuid", d.getApplication().getUuid());
		} else if (d.getReference() != null) {
			owner.add("kind", CredentialingService.OWNER_REFERENCE);
			owner.add("uuid", d.getReference().getUuid());
		} else {
			owner.add("kind", CredentialingService.OWNER_PROVIDER);
			owner.add("uuid", d.getProvider().getUuid());
		}
		r.add("owner", owner);
		r.add("title", d.getTitle());
		r.add("fileName", d.getFileName());
		r.add("mimeType", d.getMimeType());
		r.add("sizeBytes", d.getSizeBytes());
		r.add("sha256", d.getSha256());
		if (Boolean.TRUE.equals(d.getExtractionAccepted()) && d.getExtractionJson() != null) {
			SimpleObject x = new SimpleObject();
			x.add("engine", d.getExtractionEngine());
			x.add("model", d.getExtractionModel());
			Map<String, Object> j;
			try {
				j = new com.fasterxml.jackson.databind.ObjectMapper().readValue(d.getExtractionJson(), Map.class);
			}
			catch (IOException e) {
				j = new HashMap<String, Object>();
			}
			x.add("fields", j.get("fields"));
			x.add("confidence", j.get("confidence"));
			x.add("notKept", j.get("notKept"));
			x.add("sha256", j.get("gatewaySha256"));
			// SEC-1784 (1.8.4): gateway-signed | client-asserted (records before 1.8.4 have none = client-asserted)
			x.add("provenance", j.get("provenance") == null ? ExtractionReceipt.ASSERTED : j.get("provenance"));
			x.add("acceptedBy", userRef(d.getExtractionAcceptedBy()));
			x.add("acceptedOn", PendingOrderController.date(d.getExtractionDate()));
			r.add("extraction", x);
		} else {
			r.add("extraction", null);
		}
		r.add("dateCreated", PendingOrderController.date(d.getDateCreated()));
		return r;
	}

	static SimpleObject providerRep(Provider p) {
		SimpleObject r = providerRef(p);
		r.add("identifier", p.getIdentifier());
		return r;
	}

	static SimpleObject providerRef(Provider p) {
		return p == null ? null : PendingOrderController.ref(p.getUuid(), CredentialingServiceImpl.displayName(p));
	}

	static SimpleObject userRef(User u) {
		return u == null ? null : PendingOrderController.ref(u.getUuid(), PendingOrderController.personName(u.getPerson()));
	}

	static SimpleObject summaryRep(Map<String, String> m) {
		SimpleObject r = new SimpleObject();
		r.add("licenseNumber", m.get("license_number"));
		r.add("licenseAuthority", m.get("license_authority"));
		r.add("licenseExpiry", m.get("license_expiry"));
		r.add("credentialStatus", m.get("credential_status"));
		r.add("npi", m.get("npi"));
		r.add("verifiedOn", m.get("verified_on"));
		return r;
	}

	static SimpleObject nextDueRep(Alert a, CredentialingConfig cfg) {
		SimpleObject r = new SimpleObject();
		r.add("date", a.dueOn.toString());
		r.add("daysLeft", a.daysLeft);
		r.add("level", a.level);
		r.add("kind", a.kind);
		r.add("label", recordRef(a, cfg).get("label"));
		return r;
	}

	static SimpleObject recordRef(Alert a, CredentialingConfig cfg) {
		SimpleObject r = new SimpleObject();
		if (a.credential != null) {
			r.add("uuid", a.credential.getUuid());
			r.add("type", a.credential.getType());
			CredentialingConfig.Type t = cfg == null ? null : cfg.type(a.credential.getType());
			r.add("label", t == null ? a.credential.getType() : t.label);
			r.add("number", a.credential.getNumber());
		} else {
			r.add("uuid", a.application.getUuid());
			r.add("kind", a.application.getKind());
			CredentialingConfig.Option k = cfg == null ? null : cfg.applicationKinds.get(a.application.getKind());
			String label = k == null ? a.application.getKind() : k.label;
			r.add("label", a.application.getOrganisation() == null ? label : label + " · " + a.application.getOrganisation());
		}
		return r;
	}

	static List<SimpleObject> issues(List<CredentialChecks.Issue> list) {
		List<SimpleObject> out = new ArrayList<SimpleObject>();
		for (CredentialChecks.Issue i : list) {
			SimpleObject o = new SimpleObject();
			o.add("code", i.fullCode());
			o.add("message", i.message);
			o.add("field", i.field);
			out.add(o);
		}
		return out;
	}

	static SimpleObject withWarnings(SimpleObject rep, List<CredentialChecks.Issue> warnings) {
		rep.add("warnings", issues(warnings));
		return rep;
	}

	static SimpleObject results(List<SimpleObject> list) {
		SimpleObject r = new SimpleObject();
		r.add("results", list);
		return r;
	}

	// ── request parsing ────────────────────────────────────────────────────────────────────────────────────────

	CredentialValues credentialValues(SimpleObject b, CredentialValues v) {
		if (b.containsKey("type")) {
			v.type = text(b.get("type"), "type", 50);
		}
		if (b.containsKey("number")) {
			v.number = text(b.get("number"), "number", 1000);
		}
		if (b.containsKey("issuingAuthority")) {
			v.issuingAuthority = text(b.get("issuingAuthority"), "issuingAuthority", 1000);
		}
		if (b.containsKey("jurisdiction")) {
			v.jurisdiction = text(b.get("jurisdiction"), "jurisdiction", 1000);
		}
		if (b.containsKey("issuedOn")) {
			v.issuedOn = date(b.get("issuedOn"), "issuedOn");
		}
		if (b.containsKey("expiresOn")) {
			v.expiresOn = date(b.get("expiresOn"), "expiresOn");
		}
		if (b.containsKey("status")) {
			v.status = text(b.get("status"), "status", 20);
		}
		if (v.status == null) {
			v.status = "active";
		}
		if (b.containsKey("verifiedOn")) {
			v.verifiedOn = date(b.get("verifiedOn"), "verifiedOn");
		}
		if (b.containsKey("verificationMethod")) {
			v.verificationMethod = text(b.get("verificationMethod"), "verificationMethod", 30);
		}
		if (b.containsKey("deaSchedules")) {
			Object o = b.get("deaSchedules");
			List<String> list = new ArrayList<String>();
			if (o != null) {
				if (!(o instanceof List)) {
					throw new IllegalRequestException("deaSchedules must be a list of text");
				}
				for (Object x : (List<?>) o) {
					if (!(x instanceof String)) {
						throw new IllegalRequestException("deaSchedules must be a list of text");
					}
					list.add(((String) x).trim().toUpperCase());
				}
			}
			v.deaSchedules = list;
		}
		if (b.containsKey("notes")) {
			v.notes = text(b.get("notes"), "notes", 10000);
		}
		return v;
	}

	CredentialValues fromCredential(Credential c) {
		CredentialValues v = new CredentialValues();
		v.type = c.getType();
		v.number = c.getNumber();
		v.issuingAuthority = c.getIssuingAuthority();
		v.jurisdiction = c.getJurisdiction();
		v.issuedOn = local(c.getIssuedOn());
		v.expiresOn = local(c.getExpiresOn());
		v.status = c.getStatus();
		v.verifiedOn = local(c.getVerifiedOn());
		v.verificationMethod = c.getVerificationMethod();
		v.deaSchedules = c.getDeaSchedules() == null ? new ArrayList<String>()
		        : new ArrayList<String>(Arrays.asList(c.getDeaSchedules().split(",")));
		v.notes = c.getNotes();
		return v;
	}

	ApplicationValues applicationValues(SimpleObject b, ApplicationValues v) {
		if (b.containsKey("kind")) {
			v.kind = text(b.get("kind"), "kind", 50);
		}
		if (b.containsKey("organisation")) {
			v.organisation = text(b.get("organisation"), "organisation", 1000);
		}
		if (b.containsKey("submittedOn")) {
			v.submittedOn = date(b.get("submittedOn"), "submittedOn");
		}
		if (b.containsKey("status")) {
			v.status = text(b.get("status"), "status", 20);
		}
		if (b.containsKey("decisionOn")) {
			v.decisionOn = date(b.get("decisionOn"), "decisionOn");
		}
		if (b.containsKey("nextDueOn")) {
			v.nextDueOn = date(b.get("nextDueOn"), "nextDueOn");
		}
		if (b.containsKey("notes")) {
			v.notes = text(b.get("notes"), "notes", 10000);
		}
		return v;
	}

	ReferenceValues referenceValues(SimpleObject b, ReferenceValues v) {
		if (b.containsKey("refereeName")) {
			v.refereeName = text(b.get("refereeName"), "refereeName", 1000);
		}
		if (b.containsKey("refereeRole")) {
			v.refereeRole = text(b.get("refereeRole"), "refereeRole", 1000);
		}
		if (b.containsKey("refereeEmail")) {
			v.refereeEmail = text(b.get("refereeEmail"), "refereeEmail", 1000);
		}
		if (b.containsKey("refereePhone")) {
			v.refereePhone = text(b.get("refereePhone"), "refereePhone", 1000);
		}
		if (b.containsKey("relationship")) {
			v.relationship = text(b.get("relationship"), "relationship", 1000);
		}
		if (b.containsKey("status")) {
			v.status = text(b.get("status"), "status", 20);
		}
		if (b.containsKey("requestedOn")) {
			v.requestedOn = date(b.get("requestedOn"), "requestedOn");
		}
		if (b.containsKey("receivedOn")) {
			v.receivedOn = date(b.get("receivedOn"), "receivedOn");
		}
		if (b.containsKey("notes")) {
			v.notes = text(b.get("notes"), "notes", 10000);
		}
		return v;
	}

	static void only(SimpleObject body, String... allowed) {
		if (body == null) {
			throw new IllegalRequestException("request body required");
		}
		Set<String> ok = new HashSet<String>(Arrays.asList(allowed));
		for (String k : body.keySet()) {
			if (!ok.contains(k)) {
				throw new IllegalRequestException("unknown field '" + k + "' (allowed: " + Arrays.toString(allowed) + ")");
			}
		}
	}

	/** Text value: null / blank = null, other shapes = 400, longer than {@code hardMax} = 400 (the service checks KB limits). */
	static String text(Object o, String what, int hardMax) {
		if (o == null) {
			return null;
		}
		if (!(o instanceof String)) {
			throw new IllegalRequestException(what + " must be text");
		}
		String s = ((String) o).trim();
		if (s.length() > hardMax) {
			throw validation("tooLong", what + " is too long");
		}
		return s.isEmpty() ? null : s;
	}

	static LocalDate date(Object o, String what) {
		String s = text(o, what, 10);
		if (s == null) {
			return null;
		}
		if (!s.matches("^\\d{4}-\\d{2}-\\d{2}$")) {
			throw new IllegalRequestException(what + " must be a date yyyy-MM-dd");
		}
		try {
			return LocalDate.parse(s);
		}
		catch (DateTimeParseException e) {
			throw new IllegalRequestException(what + " must be a real date yyyy-MM-dd");
		}
	}

	static ValidationException validation(String code, String message) {
		org.springframework.validation.Errors errors = new org.springframework.validation.MapBindingResult(
		        new HashMap<String, Object>(), "credential");
		errors.reject(CredentialChecks.PREFIX + code, message);
		return new ValidationException(message, errors);
	}

	LocalDate local(Date d) {
		if (d == null) {
			return null;
		}
		if (d instanceof java.sql.Date) {
			return ((java.sql.Date) d).toLocalDate();
		}
		return d.toInstant().atZone(java.time.ZoneId.systemDefault()).toLocalDate();
	}

	String ymd(Date d) {
		LocalDate l = local(d);
		return l == null ? null : l.toString();
	}

	static boolean sameProvider(Provider a, Provider b) {
		return a != null && b != null && a.getUuid() != null && a.getUuid().equals(b.getUuid());
	}

	void checkSameProvider(SimpleObject body, Provider p) {
		if (body.containsKey("provider")) {
			String u = ConsultController.ref(body.get("provider"), "provider");
			if (u != null && !u.equals(p.getUuid())) {
				throw validation("providerChange", "a record cannot move to another staff member");
			}
		}
		if (body.containsKey("uuid")) {
			throw new IllegalRequestException("uuid cannot be changed");
		}
	}

	static <T> void put(Map<String, List<T>> m, Provider p, T x) {
		if (p == null) {
			return;
		}
		List<T> l = m.get(p.getUuid());
		if (l == null) {
			l = new ArrayList<T>();
			m.put(p.getUuid(), l);
		}
		l.add(x);
	}

	static Map<String, Integer> counts(List<?> rows) {
		Map<String, Integer> m = new HashMap<String, Integer>();
		for (Object r : rows) {
			Provider p = r instanceof CredentialApplication ? ((CredentialApplication) r).getProvider()
			        : r instanceof CredentialReference ? ((CredentialReference) r).getProvider()
			                : r instanceof CredentialDocument ? ((CredentialDocument) r).getProvider() : null;
			if (p != null) {
				m.put(p.getUuid(), m.containsKey(p.getUuid()) ? m.get(p.getUuid()) + 1 : 1);
			}
		}
		return m;
	}

	static int get(Map<String, Integer> m, Provider p) {
		Integer n = m.get(p.getUuid());
		return n == null ? 0 : n;
	}

	// ── loads (404 when unknown or voided) ─────────────────────────────────────────────────────────────────────

	Provider loadProvider(String uuid) {
		String u = ConsultController.ref(uuid, "provider");
		if (u == null) {
			throw new IllegalRequestException("provider required");
		}
		Provider p = service().getProvider(u);
		if (p == null) {
			throw new ObjectNotFoundException();
		}
		return p;
	}

	Credential loadCredential(String uuid) {
		String u = ConsultController.ref(uuid, "uuid");
		Credential c = u == null ? null : service().getCredential(u);
		if (c == null || Boolean.TRUE.equals(c.getVoided())) {
			throw new ObjectNotFoundException();
		}
		return c;
	}

	CredentialApplication loadApplication(String uuid) {
		String u = ConsultController.ref(uuid, "uuid");
		CredentialApplication a = u == null ? null : service().getApplication(u);
		if (a == null || Boolean.TRUE.equals(a.getVoided())) {
			throw new ObjectNotFoundException();
		}
		return a;
	}

	CredentialReference loadReference(String uuid) {
		String u = ConsultController.ref(uuid, "uuid");
		CredentialReference r = u == null ? null : service().getReference(u);
		if (r == null || Boolean.TRUE.equals(r.getVoided())) {
			throw new ObjectNotFoundException();
		}
		return r;
	}

	CredentialDocument loadDocument(String uuid) {
		String u = ConsultController.ref(uuid, "uuid");
		CredentialDocument d = u == null ? null : service().getDocument(u);
		if (d == null || Boolean.TRUE.equals(d.getVoided())) {
			throw new ObjectNotFoundException();
		}
		return d;
	}

	interface Call<T> {

		T run();
	}

	/** Service call: privilege / validation errors pass through; other API errors become 400. */
	static <T> T call(Call<T> c) {
		try {
			return c.run();
		}
		catch (APIAuthenticationException | ValidationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	// ── seams (overridden in tests) ───────────────────────────────────────────────────────────────────────────

	protected CredentialingService service() {
		return Context.getService(CredentialingService.class);
	}

	protected CredentialExpiryRunner expiryRunner() {
		return Context.getRegisteredComponent(CredentialExpiryRunner.BEAN, CredentialExpiryRunner.class);
	}

	// ── error bodies: same envelope as AgenticmrsRestController (no stack trace, BUG-0021) ─────────────────────

	@Override
	@ExceptionHandler(APIAuthenticationException.class)
	@ResponseBody
	public SimpleObject apiAuthenticationExceptionHandler(Exception ex, HttpServletRequest request,
	        HttpServletResponse response) throws Exception {
		return AgenticmrsRestController.clean(super.apiAuthenticationExceptionHandler(ex, request, response));
	}

	@Override
	@ExceptionHandler(Exception.class)
	@ResponseBody
	public SimpleObject handleException(Exception ex, HttpServletRequest request, HttpServletResponse response)
	        throws Exception {
		return AgenticmrsRestController.clean(super.handleException(ex, request, response));
	}

	/** A multipart failure Spring raises lazily (resolver, size limit): 400 with the contract codes, never 500. */
	@ExceptionHandler(MultipartException.class)
	@ResponseBody
	public SimpleObject multipartExceptionHandler(MultipartException ex, HttpServletRequest request,
	        HttpServletResponse response) {
		ValidationException v = ex instanceof MaxUploadSizeExceededException
		        ? validation("fileTooLarge", "the file is too large")
		        : unreadable();
		return validationExceptionHandler(v, request, response);
	}

	@Override
	@ExceptionHandler(ValidationException.class)
	@ResponseBody
	public SimpleObject validationExceptionHandler(ValidationException ex, HttpServletRequest request,
	        HttpServletResponse response) {
		SimpleObject out = AgenticmrsRestController.clean(super.validationExceptionHandler(ex, request, response));
		if (ex instanceof StaffAddException && out != null && out.get("error") instanceof Map) {
			addStaffDetails((StaffAddException) ex, out);
		}
		return out;
	}

	/** TASK-0088: {@code error.duplicates [{provider, birthdate, active}]} / {@code error.suggestion} for the phone. */
	@SuppressWarnings("unchecked")
	static void addStaffDetails(StaffAddException ex, SimpleObject out) {
		Map<String, Object> e = (Map<String, Object>) out.get("error");
		if (!ex.duplicates.isEmpty()) {
			List<SimpleObject> d = new ArrayList<SimpleObject>();
			for (Provider p : ex.duplicates) {
				SimpleObject r = new SimpleObject();
				r.add("provider", providerRep(p));
				Date bd = p.getPerson() == null ? null : p.getPerson().getBirthdate();
				r.add("birthdate", bd == null ? null : new java.text.SimpleDateFormat("yyyy-MM-dd").format(bd));
				r.add("active", !Boolean.TRUE.equals(p.getRetired()));
				d.add(r);
			}
			e.put("duplicates", d);
		}
		if (ex.suggestion != null) {
			e.put("suggestion", ex.suggestion);
		}
	}

	@Override
	@ExceptionHandler(ConversionException.class)
	@ResponseBody
	public SimpleObject conversionExceptionHandler(ConversionException ex, HttpServletRequest request,
	        HttpServletResponse response) {
		return AgenticmrsRestController.clean(super.conversionExceptionHandler(ex, request, response));
	}

	@Override
	@ExceptionHandler(HttpMessageNotReadableException.class)
	@ResponseBody
	public SimpleObject httpMessageNotReadableExceptionHandler(HttpMessageNotReadableException ex,
	        HttpServletRequest request, HttpServletResponse response) {
		return AgenticmrsRestController.clean(super.httpMessageNotReadableExceptionHandler(ex, request, response));
	}
}

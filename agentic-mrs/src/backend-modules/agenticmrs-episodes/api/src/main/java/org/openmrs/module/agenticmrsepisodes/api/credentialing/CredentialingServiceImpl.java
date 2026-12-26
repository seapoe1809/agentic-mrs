/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Path;
import java.text.SimpleDateFormat;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.regex.Pattern;

import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.ProviderAttribute;
import org.openmrs.ProviderAttributeType;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.APIException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.api.context.Daemon;
import org.openmrs.api.impl.BaseOpenmrsService;
import org.openmrs.module.DaemonToken;
import org.openmrs.module.agenticmrsepisodes.EpisodesActivator;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks.Issue;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks.Result;
import org.openmrs.module.agenticmrsepisodes.credentialing.Credential;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialApplication;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialDocument;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialHistory;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialReference;
import org.openmrs.util.OpenmrsUtil;
import org.openmrs.util.PrivilegeConstants;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.validation.Errors;
import org.springframework.validation.MapBindingResult;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;

/** See {@link CredentialingService}. */
// SEC[P2|AUDIT|SEC-1774]: reads and downloads of staff credentials / documents are not written to an access audit log (only creator / changed_by / voided_by on the rows); who viewed or downloaded a licence scan is unknown. Add an access audit (read + download events) before production (owner: security)
public class CredentialingServiceImpl extends BaseOpenmrsService implements CredentialingService {

	private static final Logger log = LoggerFactory.getLogger(CredentialingServiceImpl.class);

	static final Pattern UUID_RX = Pattern.compile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$");

	static final Set<String> EXTRACTION_FIELDS = new LinkedHashSet<String>(Arrays.asList("type", "number", "holderName",
	    "issuingAuthority", "jurisdiction", "issuedOn", "expiresOn", "deaSchedules"));

	static final int EXTRACTION_MAX_CHARS = 16384;

	private CredentialingDao dao;

	public void setDao(CredentialingDao dao) {
		this.dao = dao;
	}

	// ── seams (overridden in tests) ────────────────────────────────────────────────────────────────────────────

	protected boolean hasPrivilege(String privilege) {
		return Context.hasPrivilege(privilege);
	}

	protected User currentUser() {
		return Context.getAuthenticatedUser();
	}

	protected String globalProperty(String name) {
		return Context.getAdministrationService().getGlobalProperty(name);
	}

	protected ZoneId zone() {
		return ZoneId.systemDefault();
	}

	protected Date nowDate() {
		return new Date();
	}

	/** 1.8.3: server-local date-time for the daily expiry job guard. */
	protected LocalDateTime now() {
		return LocalDateTime.now(zone());
	}

	/**
	 * 1.8.3: writes a module global property (the expiry job's last-run record). The daemon user holds every privilege;
	 * an admin running it now holds Manage Credentials, so the core GP privileges are lent for this one write.
	 */
	protected void saveGlobalProperty(String name, String value) {
		Context.addProxyPrivilege(PrivilegeConstants.MANAGE_GLOBAL_PROPERTIES);
		Context.addProxyPrivilege(PrivilegeConstants.GET_GLOBAL_PROPERTIES);
		try {
			org.openmrs.api.AdministrationService as = Context.getAdministrationService();
			org.openmrs.GlobalProperty gp = as.getGlobalPropertyObject(name);
			if (gp == null) {
				gp = new org.openmrs.GlobalProperty(name, value,
				        "Last run of the credential expiry job (agenticmrsepisodes 1.8.3); written by the module.");
			} else {
				gp.setPropertyValue(value);
			}
			as.saveGlobalProperty(gp);
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.MANAGE_GLOBAL_PROPERTIES);
			Context.removeProxyPrivilege(PrivilegeConstants.GET_GLOBAL_PROPERTIES);
		}
	}

	protected File appDataDir() {
		return OpenmrsUtil.getApplicationDataDirectoryAsFile();
	}

	/**
	 * 1.8.2 (SEC-1782): the store root. Empty GP = {@code <app data>/agenticmrs/credentials}. A set GP must resolve
	 * (canonical path, symlinks followed; relative = under the app data dir) to a folder strictly inside the OpenMRS
	 * application data directory; anything else = 400 notConfigured on every upload and download (the message never
	 * names a path). The same rule refuses the GP on save ({@code StorageDirGuard}) and is logged at module start.
	 */
	protected File storeRoot() {
		File base = appDataDir();
		String gp = globalProperty(GP_STORAGE_DIR);
		if (gp == null || gp.trim().isEmpty()) {
			return new File(base, DEFAULT_STORE);
		}
		File root = allowedStoreRoot(base, gp);
		if (root == null) {
			throw fail("notConfigured", null, "the credential document folder setting (" + GP_STORAGE_DIR
			        + ") is not allowed: it must be a folder inside the OpenMRS application data folder");
		}
		return root;
	}

	/** The canonical store root for a GP value, or null when it is not strictly inside {@code base}. */
	public static File allowedStoreRoot(File base, String value) {
		if (base == null || value == null || value.trim().isEmpty() || value.indexOf('\0') >= 0) {
			return null;
		}
		try {
			Path b = base.getCanonicalFile().toPath();
			File f = new File(value.trim());
			if (!f.isAbsolute()) {
				f = new File(base, value.trim());
			}
			Path p = f.getCanonicalFile().toPath();
			return p.startsWith(b) && !p.equals(b) ? p.toFile() : null;
		}
		catch (IOException | RuntimeException e) {
			return null;
		}
	}

	protected DocumentStore store() {
		return new DocumentStore(storeRoot());
	}

	protected ProviderAttributeType attributeType(String uuid) {
		return Context.getProviderService().getProviderAttributeTypeByUuid(uuid);
	}

	/**
	 * Saves the Provider (summary attributes) through core, which checks Manage Providers. The caller already holds
	 * Manage Credentials, so the core privilege is lent for this one call.
	 */
	// SEC[P3|AUTHZ|SEC-1775]: a holder of Manage Credentials writes the Provider's licence / status attributes through core saveProvider with a proxy Manage Providers privilege (narrow: only the six summary attributes are set here). Revisit when a non-admin credentialer persona gets Manage Credentials (owner: security)
	protected void saveProvider(Provider p) {
		if (LicenceGap.isOnlyProblem(p)) {
			storeWithoutLicence(p);
			return;
		}
		Context.addProxyPrivilege(PrivilegeConstants.MANAGE_PROVIDERS);
		Context.addProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
		try {
			Context.getProviderService().saveProvider(p);
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.MANAGE_PROVIDERS);
			Context.removeProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
		}
	}

	/**
	 * BUG-0460: stores a provider that core refuses only for its missing legacy licence attributes
	 * ({@link LicenceGap}, asked by the caller) through the module DAO in the caller's transaction, as
	 * {@link #insertProvider} does. The save handlers have run.
	 */
	// SEC[P3|AUTHZ|SEC-1849]: BUG-0460 saves such a provider without core ProviderService (no Manage Providers check; the caller has checked Manage Credentials). Goes away with SEC-1847 when the licence attributes become optional, BUG-0437 (owner: schema + security)
	private void storeWithoutLicence(Provider p) {
		org.openmrs.customdatatype.CustomDatatypeUtil.saveAttributesIfNecessary(p);
		dao.save(p);
	}

	// ── helpers ────────────────────────────────────────────────────────────────────────────────────────────────

	protected void require(String... privileges) {
		for (String p : privileges) {
			if (!hasPrivilege(p)) {
				throw new APIAuthenticationException("Privilege required: " + p);
			}
		}
	}

	static ValidationException fail(List<Issue> issues) {
		Map<String, Object> target = new HashMap<String, Object>();
		Errors errors = new MapBindingResult(target, "credential");
		StringBuilder msg = new StringBuilder();
		for (Issue i : issues) {
			errors.reject(i.fullCode(), i.message);
			msg.append(msg.length() == 0 ? "" : "; ").append(i.message);
		}
		return new ValidationException(msg.toString(), errors);
	}

	static ValidationException fail(String code, String field, String message) {
		return fail(Collections.singletonList(new Issue(code, message, field)));
	}

	CredentialingConfig config() {
		try {
			return CredentialingConfig.parse(globalProperty(CredentialingConfig.GP));
		}
		catch (IllegalArgumentException e) {
			return null;
		}
	}

	CredentialingConfig requireConfig() {
		CredentialingConfig c = config();
		if (c == null) {
			throw fail("notConfigured", null,
			    "credentialing is not configured (knowledgebase credentialing config missing or invalid)");
		}
		return c;
	}

	Date toDate(LocalDate d) {
		return d == null ? null : Date.from(d.atStartOfDay(zone()).toInstant());
	}

	LocalDate toLocal(Date d) {
		if (d == null) {
			return null;
		}
		if (d instanceof java.sql.Date) {
			return ((java.sql.Date) d).toLocalDate();
		}
		return d.toInstant().atZone(zone()).toLocalDate();
	}

	static String norm(String s) {
		return s == null ? "" : s.trim().toLowerCase();
	}

	static String givenName(Provider p) {
		PersonName n = p.getPerson() == null ? null : p.getPerson().getPersonName();
		return n == null ? null : n.getGivenName();
	}

	static String familyName(Provider p) {
		PersonName n = p.getPerson() == null ? null : p.getPerson().getPersonName();
		return n == null ? null : n.getFamilyName();
	}

	public static String displayName(Provider p) {
		if (p == null) {
			return null;
		}
		Person person = p.getPerson();
		if (person != null && person.getPersonName() != null) {
			return person.getPersonName().getFullName();
		}
		return p.getName();
	}

	String clientUuid(String uuid) {
		if (uuid == null) {
			return UUID.randomUUID().toString();
		}
		if (!UUID_RX.matcher(uuid).matches()) {
			throw fail("invalid", "uuid", "uuid must be a UUID (8-4-4-4-12 hex digits)");
		}
		return uuid.toLowerCase();
	}

	void stamp(org.openmrs.BaseOpenmrsData d, boolean created) {
		if (created) {
			d.setCreator(currentUser());
			d.setDateCreated(nowDate());
		} else {
			d.setChangedBy(currentUser());
			d.setDateChanged(nowDate());
		}
	}

	void voidIt(org.openmrs.BaseOpenmrsData d, String reason) {
		if (Boolean.TRUE.equals(d.getVoided())) {
			return;
		}
		d.setVoided(true);
		d.setVoidedBy(currentUser());
		d.setDateVoided(nowDate());
		String r = reason == null || reason.trim().isEmpty() ? "voided by credentialing admin" : reason.trim();
		d.setVoidReason(r.length() > 255 ? r.substring(0, 255) : r);
		dao.save(d);
		Map<String, String> after = new LinkedHashMap<String, String>();
		after.put("voided", "true");
		after.put("voidReason", d.getVoidReason());
		Map<String, String> before = new LinkedHashMap<String, String>();
		before.put("voided", "false");
		before.put("voidReason", null);
		history(d, "void", before, after);
	}

	// ── SEC-1780: append-only change history ─────────────────────────────────────────────────────────────────

	static final String HIST_DOCUMENT = "document";

	String day(Date d) {
		LocalDate l = toLocal(d);
		return l == null ? null : l.toString();
	}

	static String uuidOf(User u) {
		return u == null ? null : u.getUuid();
	}

	Map<String, String> snap(Credential c) {
		Map<String, String> m = new LinkedHashMap<String, String>();
		m.put("type", c.getType());
		m.put("number", c.getNumber());
		m.put("issuingAuthority", c.getIssuingAuthority());
		m.put("jurisdiction", c.getJurisdiction());
		m.put("issuedOn", day(c.getIssuedOn()));
		m.put("expiresOn", day(c.getExpiresOn()));
		m.put("status", c.getStatus());
		m.put("verifiedOn", day(c.getVerifiedOn()));
		m.put("verifiedBy", uuidOf(c.getVerifiedBy()));
		m.put("verificationMethod", c.getVerificationMethod());
		m.put("deaSchedules", c.getDeaSchedules());
		m.put("notes", c.getNotes());
		return m;
	}

	Map<String, String> snap(CredentialApplication a) {
		Map<String, String> m = new LinkedHashMap<String, String>();
		m.put("kind", a.getKind());
		m.put("organisation", a.getOrganisation());
		m.put("submittedOn", day(a.getSubmittedOn()));
		m.put("status", a.getStatus());
		m.put("decisionOn", day(a.getDecisionOn()));
		m.put("nextDueOn", day(a.getNextDueOn()));
		m.put("notes", a.getNotes());
		return m;
	}

	Map<String, String> snap(CredentialReference r) {
		Map<String, String> m = new LinkedHashMap<String, String>();
		m.put("refereeName", r.getRefereeName());
		m.put("refereeRole", r.getRefereeRole());
		m.put("refereeEmail", r.getRefereeEmail());
		m.put("refereePhone", r.getRefereePhone());
		m.put("relationship", r.getRelationship());
		m.put("status", r.getStatus());
		m.put("requestedOn", day(r.getRequestedOn()));
		m.put("receivedOn", day(r.getReceivedOn()));
		m.put("notes", r.getNotes());
		return m;
	}

	Map<String, String> snap(CredentialDocument d) {
		Map<String, String> m = new LinkedHashMap<String, String>();
		m.put("title", d.getTitle());
		m.put("fileName", d.getFileName());
		m.put("mimeType", d.getMimeType());
		m.put("sizeBytes", d.getSizeBytes() == null ? null : String.valueOf(d.getSizeBytes()));
		m.put("sha256", d.getSha256());
		m.put("owner", d.getCredential() != null ? OWNER_CREDENTIAL + ":" + d.getCredential().getUuid()
		        : d.getApplication() != null ? OWNER_APPLICATION + ":" + d.getApplication().getUuid()
		                : d.getReference() != null ? OWNER_REFERENCE + ":" + d.getReference().getUuid() : OWNER_PROVIDER);
		return m;
	}

	static String kindOf(Object record) {
		return record instanceof Credential ? OWNER_CREDENTIAL
		        : record instanceof CredentialApplication ? OWNER_APPLICATION
		                : record instanceof CredentialReference ? OWNER_REFERENCE
		                        : record instanceof CredentialDocument ? HIST_DOCUMENT : null;
	}

	static Provider providerOf(Object record) {
		return record instanceof Credential ? ((Credential) record).getProvider()
		        : record instanceof CredentialApplication ? ((CredentialApplication) record).getProvider()
		                : record instanceof CredentialReference ? ((CredentialReference) record).getProvider()
		                        : record instanceof CredentialDocument ? ((CredentialDocument) record).getProvider() : null;
	}

	/**
	 * One history row per field whose value differs between {@code before} (null = the record is new: every set
	 * field) and {@code after}. Same transaction as the change; append only.
	 */
	void history(org.openmrs.BaseOpenmrsData record, String action, Map<String, String> before,
	        Map<String, String> after) {
		String kind = kindOf(record);
		if (kind == null) {
			return;
		}
		User who = currentUser();
		Date when = nowDate();
		for (Map.Entry<String, String> e : after.entrySet()) {
			String old = before == null ? null : before.get(e.getKey());
			if (Objects.equals(old, e.getValue())) {
				continue;
			}
			dao.addHistory(new CredentialHistory(kind, record.getUuid(), providerOf(record), action, e.getKey(), old,
			        e.getValue(), who, when));
		}
	}

	// ── reads ──────────────────────────────────────────────────────────────────────────────────────────────────

	@Override
	public CredentialingConfig getConfig() {
		require(PRIV_VIEW);
		return config();
	}

	@Override
	public LocalDate today() {
		return LocalDate.now(zone());
	}

	@Override
	public List<Provider> getProviders(String query) {
		require(PRIV_VIEW);
		String q = query == null || query.trim().isEmpty() ? null : query.trim();
		return dao.getProviders(q);
	}

	@Override
	public Provider getProvider(String uuid) {
		require(PRIV_VIEW);
		return uuid == null ? null : dao.getProvider(uuid);
	}

	@Override
	public Map<String, String> getProviderSummary(Provider provider) {
		require(PRIV_VIEW);
		Map<String, String> out = new LinkedHashMap<String, String>();
		CredentialingConfig cfg = config();
		if (cfg == null || provider == null) {
			return out;
		}
		for (Map.Entry<String, String> e : cfg.providerAttributes.entrySet()) {
			ProviderAttribute a = activeAttribute(provider, e.getValue());
			Object v = a == null ? null : a.getValue();
			out.put(e.getKey(), v == null ? null : v instanceof Date ? ymd((Date) v) : String.valueOf(v));
		}
		return out;
	}

	static String ymd(Date d) {
		return new SimpleDateFormat("yyyy-MM-dd").format(d);
	}

	@Override
	public Credential getCredential(String uuid) {
		require(PRIV_VIEW);
		return uuid == null ? null : dao.getCredential(uuid);
	}

	@Override
	public List<Credential> getCredentials(Provider provider) {
		require(PRIV_VIEW);
		return dao.getCredentials(provider);
	}

	@Override
	public CredentialApplication getApplication(String uuid) {
		require(PRIV_VIEW);
		return uuid == null ? null : dao.getApplication(uuid);
	}

	@Override
	public List<CredentialApplication> getApplications(Provider provider) {
		require(PRIV_VIEW);
		return dao.getApplications(provider);
	}

	@Override
	public CredentialReference getReference(String uuid) {
		require(PRIV_VIEW);
		return uuid == null ? null : dao.getReference(uuid);
	}

	@Override
	public List<CredentialReference> getReferences(Provider provider) {
		require(PRIV_VIEW);
		return dao.getReferences(provider);
	}

	@Override
	public CredentialDocument getDocument(String uuid) {
		require(PRIV_VIEW);
		return uuid == null ? null : dao.getDocument(uuid);
	}

	@Override
	public List<CredentialDocument> getDocuments(Provider provider, String ownerKind, String ownerUuid) {
		require(PRIV_VIEW);
		List<CredentialDocument> all = dao.getDocuments(provider);
		if (ownerKind == null) {
			return all;
		}
		List<CredentialDocument> out = new ArrayList<CredentialDocument>();
		for (CredentialDocument d : all) {
			if (ownerUuid.equals(ownerUuidOf(d, ownerKind))) {
				out.add(d);
			}
		}
		return out;
	}

	static String ownerUuidOf(CredentialDocument d, String kind) {
		if (OWNER_CREDENTIAL.equals(kind)) {
			return d.getCredential() == null ? null : d.getCredential().getUuid();
		}
		if (OWNER_APPLICATION.equals(kind)) {
			return d.getApplication() == null ? null : d.getApplication().getUuid();
		}
		if (OWNER_REFERENCE.equals(kind)) {
			return d.getReference() == null ? null : d.getReference().getUuid();
		}
		return null;
	}

	/** 1.8.2 (SEC-1783): one fixed message for every read failure; the cause (it may name the path) is not passed on. */
	static final String READ_FAILED = "the stored file of this document cannot be read";

	@Override
	public byte[] readDocument(CredentialDocument document) {
		require(PRIV_VIEW);
		try {
			return store().read(document.getStoragePath(), document.getSha256());
		}
		catch (IOException | RuntimeException e) {
			if (e instanceof ValidationException || e instanceof APIAuthenticationException) {
				throw (RuntimeException) e;
			}
			throw new APIException(READ_FAILED);
		}
	}

	@Override
	public List<CredentialHistory> getHistory(String recordKind, String recordUuid) {
		require(PRIV_VIEW);
		if (recordKind == null || recordUuid == null) {
			return new ArrayList<CredentialHistory>();
		}
		return dao.getHistory(recordKind, recordUuid);
	}

	@Override
	public List<Alert> getAlerts(Provider provider) {
		require(PRIV_VIEW);
		CredentialingConfig cfg = config();
		List<Alert> out = new ArrayList<Alert>();
		if (cfg == null) {
			return out;
		}
		LocalDate today = today();
		LocalDate from = cfg.includeExpired ? today.minusDays(cfg.expiredLookbackDays) : today;
		LocalDate to = today.plusDays(cfg.thresholdsDays.get(0));
		Map<String, List<Credential>> byProvider = new HashMap<String, List<Credential>>();
		for (Credential c : dao.getCredentialsDue(CredentialingDao.ALERT_STATUSES, toDate(from), toDate(to))) {
			if (Boolean.TRUE.equals(c.getVoided()) || (provider != null && !same(provider, c.getProvider()))) {
				continue;
			}
			List<Credential> siblings = byProvider.get(c.getProvider().getUuid());
			if (siblings == null) {
				siblings = dao.getCredentials(c.getProvider());
				byProvider.put(c.getProvider().getUuid(), siblings);
			}
			if (superseded(c, siblings, today)) {
				continue;
			}
			LocalDate due = toLocal(c.getExpiresOn());
			long days = ChronoUnit.DAYS.between(today, due);
			String level = cfg.level(days);
			if (level == null) {
				continue;
			}
			Alert a = new Alert();
			a.kind = "credential";
			a.level = level;
			a.daysLeft = days;
			a.dueOn = due;
			a.provider = c.getProvider();
			a.credential = c;
			out.add(a);
		}
		for (CredentialApplication ap : dao.getApplicationsDue(toDate(from), toDate(to))) {
			if (Boolean.TRUE.equals(ap.getVoided()) || (provider != null && !same(provider, ap.getProvider()))) {
				continue;
			}
			LocalDate due = toLocal(ap.getNextDueOn());
			long days = ChronoUnit.DAYS.between(today, due);
			String level = cfg.level(days);
			if (level == null) {
				continue;
			}
			Alert a = new Alert();
			a.kind = "application";
			a.level = level;
			a.daysLeft = days;
			a.dueOn = due;
			a.provider = ap.getProvider();
			a.application = ap;
			out.add(a);
		}
		Collections.sort(out, new Comparator<Alert>() {

			@Override
			public int compare(Alert x, Alert y) {
				return x.daysLeft != y.daysLeft ? Long.compare(x.daysLeft, y.daysLeft) : x.kind.compareTo(y.kind);
			}
		});
		return out;
	}

	static boolean same(Provider a, Provider b) {
		return a == b || (a != null && b != null && a.getUuid() != null && a.getUuid().equals(b.getUuid()));
	}

	/** Renewed: a later-expiring (or open-ended) active / pending record of the same provider, type, jurisdiction. */
	boolean superseded(Credential c, List<Credential> siblings, LocalDate today) {
		for (Credential o : siblings) {
			if (o == c || (o.getUuid() != null && o.getUuid().equals(c.getUuid())) || Boolean.TRUE.equals(o.getVoided())) {
				continue;
			}
			if (!c.getType().equals(o.getType()) || !norm(c.getJurisdiction()).equals(norm(o.getJurisdiction()))) {
				continue;
			}
			String eff = CredentialChecks.effectiveStatus(o.getStatus(), toLocal(o.getExpiresOn()), today);
			if (!"active".equals(eff) && !"pending".equals(eff)) {
				continue;
			}
			if (o.getExpiresOn() == null || toLocal(o.getExpiresOn()).isAfter(toLocal(c.getExpiresOn()))) {
				return true;
			}
		}
		return false;
	}

	@Override
	public Result checkCredential(Provider provider, CredentialValues v, String excludeUuid, String holderName) {
		require(PRIV_VIEW);
		CredentialingConfig cfg = requireConfig();
		return check(cfg, provider, v, excludeUuid, holderName);
	}

	Result check(CredentialingConfig cfg, Provider provider, CredentialValues v, String excludeUuid, String holderName) {
		LocalDate today = today();
		CredentialingConfig.Type t = cfg.type(v.type);
		if (t != null && v.number != null && !"none".equals(t.numberCheck)) {
			v.number = CredentialChecks.compact(v.number);
		}
		Result r = CredentialChecks.check(cfg, v, today, familyName(provider));
		if (!r.hasError("unknownType")) {
			String eff = CredentialChecks.effectiveStatus(v.status, v.expiresOn, today);
			if ("active".equals(eff)) {
				for (Credential o : dao.getCredentials(provider)) {
					if (Boolean.TRUE.equals(o.getVoided()) || (excludeUuid != null && excludeUuid.equals(o.getUuid()))) {
						continue;
					}
					if (o.getType().equals(v.type) && norm(o.getJurisdiction()).equals(norm(v.jurisdiction)) && "active"
					        .equals(CredentialChecks.effectiveStatus(o.getStatus(), toLocal(o.getExpiresOn()), today))) {
						r.warn("duplicateActive", "type", "this staff member already has an active "
						        + cfg.type(v.type).label + (v.jurisdiction == null ? "" : " for " + v.jurisdiction));
						break;
					}
				}
			}
		}
		if (holderName != null && !holderName.trim().isEmpty()
		        && !CredentialChecks.nameMatches(holderName, givenName(provider), familyName(provider))) {
			r.warn("holderNameMismatch", "holderName", "the name on the document does not match " + displayName(provider));
		}
		return r;
	}

	// ── credential writes ──────────────────────────────────────────────────────────────────────────────────────

	@Override
	public Saved<Credential> saveCredential(String uuid, Provider provider, CredentialValues v) {
		require(PRIV_VIEW, PRIV_MANAGE);
		CredentialingConfig cfg = requireConfig();
		if (provider == null) {
			throw fail("invalid", "provider", "provider required");
		}
		Credential c = uuid == null ? null : dao.getCredential(uuid);
		boolean created = c == null;
		if (c != null && !same(c.getProvider(), provider)) {
			throw fail("providerChange", "provider", "a credential cannot move to another staff member");
		}
		if (c != null && Boolean.TRUE.equals(c.getVoided())) {
			throw fail("invalid", "uuid", "this credential was removed");
		}
		Result r = check(cfg, provider, v, c == null ? null : c.getUuid(), null);
		if (!r.ok()) {
			throw fail(r.errors);
		}
		if (created) {
			c = new Credential();
			c.setUuid(clientUuid(uuid));
			c.setProvider(provider);
		}
		LocalDate oldVerified = created ? null : toLocal(c.getVerifiedOn());
		Map<String, String> before = created ? null : snap(c);
		c.setType(v.type);
		c.setNumber(v.number);
		c.setIssuingAuthority(v.issuingAuthority);
		c.setJurisdiction(v.jurisdiction);
		c.setIssuedOn(toDate(v.issuedOn));
		c.setExpiresOn(toDate(v.expiresOn));
		c.setStatus(v.status);
		c.setVerifiedOn(toDate(v.verifiedOn));
		if (v.verifiedOn == null) {
			c.setVerifiedBy(null);
		} else if (created || !v.verifiedOn.equals(oldVerified) || c.getVerifiedBy() == null) {
			c.setVerifiedBy(currentUser());
		}
		c.setVerificationMethod(v.verifiedOn == null && v.verificationMethod == null ? null : v.verificationMethod);
		c.setDeaSchedules(v.deaSchedules.isEmpty() ? null : join(v.deaSchedules));
		c.setNotes(v.notes);
		stamp(c, created);
		dao.save(c);
		history(c, created ? "create" : "update", before, snap(c));
		syncProviderSummary(cfg, provider);
		Saved<Credential> s = new Saved<Credential>(c, created);
		s.warnings.addAll(r.warnings);
		return s;
	}

	static String join(List<String> l) {
		StringBuilder b = new StringBuilder();
		for (String s : new LinkedHashSet<String>(l)) {
			b.append(b.length() == 0 ? "" : ",").append(s);
		}
		return b.toString();
	}

	@Override
	public Credential voidCredential(String uuid, String reason) {
		require(PRIV_VIEW, PRIV_MANAGE);
		Credential c = dao.getCredential(uuid);
		if (c == null) {
			throw fail("invalid", "uuid", "unknown credential");
		}
		voidIt(c, reason);
		CredentialingConfig cfg = config();
		if (cfg != null) {
			syncProviderSummary(cfg, c.getProvider());
		}
		return c;
	}

	// ── Provider summary attributes ───────────────────────────────────────────────────────────────────────────

	/**
	 * The attribute values the provider should carry, from its non-voided credentials: the current licence = among
	 * types with providerSummary "licence", an effectively active / pending one first, then the latest expiry (open
	 * ended counts as latest), then the newest; the NPI = the newest non-voided NPI-type record. Keys of
	 * {@link CredentialingConfig#ATTRIBUTE_KEYS}; a key is absent when there is nothing to write (existing values stay).
	 */
	Map<String, Object> summaryFor(CredentialingConfig cfg, List<Credential> credentials, LocalDate today) {
		Credential best = null;
		int bestRank = -1;
		Credential npi = null;
		for (Credential c : credentials) {
			if (Boolean.TRUE.equals(c.getVoided())) {
				continue;
			}
			CredentialingConfig.Type t = cfg.type(c.getType());
			if (t == null) {
				continue;
			}
			if ("npi".equals(t.providerSummary) && c.getNumber() != null
			        && (npi == null || newer(c, npi))) {
				npi = c;
			}
			if (!"licence".equals(t.providerSummary)) {
				continue;
			}
			String eff = CredentialChecks.effectiveStatus(c.getStatus(), toLocal(c.getExpiresOn()), today);
			int rank = "active".equals(eff) ? 2 : "pending".equals(eff) ? 1 : 0;
			if (best == null || rank > bestRank || (rank == bestRank && laterExpiry(c, best))) {
				best = c;
				bestRank = rank;
			}
		}
		Map<String, Object> out = new LinkedHashMap<String, Object>();
		if (best != null) {
			LocalDate exp = toLocal(best.getExpiresOn());
			String eff = CredentialChecks.effectiveStatus(best.getStatus(), exp, today);
			putIf(out, "license_number", best.getNumber());
			putIf(out, "license_authority", authority(best));
			putIf(out, "license_expiry", best.getExpiresOn() == null ? null : toDate(exp));
			out.put("credential_status", CredentialChecks.summaryStatus(eff, toLocal(best.getVerifiedOn())));
			putIf(out, "verified_on", best.getVerifiedOn() == null ? null : toDate(toLocal(best.getVerifiedOn())));
		}
		if (npi != null) {
			out.put("npi", npi.getNumber());
		}
		return out;
	}

	static String authority(Credential c) {
		String a = c.getIssuingAuthority();
		String j = c.getJurisdiction();
		if (a == null) {
			return j;
		}
		if (j == null || Pattern.compile("(^|\\W)" + Pattern.quote(j) + "(\\W|$)", Pattern.CASE_INSENSITIVE).matcher(a).find()) {
			return a;
		}
		return a + " (" + j + ")";
	}

	static void putIf(Map<String, Object> m, String k, Object v) {
		if (v != null) {
			m.put(k, v);
		}
	}

	boolean laterExpiry(Credential a, Credential b) {
		if (a.getExpiresOn() == null || b.getExpiresOn() == null) {
			return a.getExpiresOn() == null && b.getExpiresOn() != null || (a.getExpiresOn() == null && newer(a, b));
		}
		int cmp = toLocal(a.getExpiresOn()).compareTo(toLocal(b.getExpiresOn()));
		return cmp > 0 || (cmp == 0 && newer(a, b));
	}

	static boolean newer(Credential a, Credential b) {
		Date x = a.getDateChanged() != null ? a.getDateChanged() : a.getDateCreated();
		Date y = b.getDateChanged() != null ? b.getDateChanged() : b.getDateCreated();
		if (x == null || y == null) {
			return y == null && x != null;
		}
		return x.after(y);
	}

	static ProviderAttribute activeAttribute(Provider p, String typeUuid) {
		if (p.getAttributes() == null) {
			return null;
		}
		for (ProviderAttribute a : p.getActiveAttributes()) {
			if (a.getAttributeType() != null && typeUuid.equals(a.getAttributeType().getUuid())) {
				return a;
			}
		}
		return null;
	}

	/**
	 * Writes the summary attributes that differ; returns true when the provider was saved. BUG-0380 (1.8.2): every
	 * lookup (credentials, attribute types) runs BEFORE the provider is touched, and each new attribute gets its value
	 * reference (the datatype's serialised value) before it is attached. 1.8.1 attached a half-built attribute and
	 * then looked up the next type, and that query auto-flushed the provider ("not-null property ...
	 * ProviderAttribute.valueReference", 500).
	 */
	boolean syncProviderSummary(CredentialingConfig cfg, Provider provider) {
		Map<String, Object> want = summaryFor(cfg, dao.getCredentials(provider), today());
		List<ProviderAttribute> changes = new ArrayList<ProviderAttribute>();
		for (Map.Entry<String, Object> e : want.entrySet()) {
			String typeUuid = cfg.providerAttributes.get(e.getKey());
			ProviderAttributeType type = typeUuid == null ? null : attributeType(typeUuid);
			if (type == null) {
				continue;
			}
			ProviderAttribute cur = activeAttribute(provider, typeUuid);
			Object curVal = cur == null ? null : cur.getValue();
			Object val = e.getValue();
			if (curVal != null && (val instanceof Date ? curVal instanceof Date && ymd((Date) curVal).equals(ymd((Date) val))
			        : val.equals(curVal))) {
				continue;
			}
			ProviderAttribute a = new ProviderAttribute();
			a.setAttributeType(type);
			a.setValue(val);
			String ref = serialize(type, val);
			if (ref != null) {
				a.setValueReferenceInternal(ref);
			}
			changes.add(a);
		}
		if (changes.isEmpty()) {
			return false;
		}
		// no query from here to the save: attach, then save at once
		for (ProviderAttribute a : changes) {
			provider.setAttribute(a);
		}
		saveProvider(provider);
		return true;
	}

	/** The attribute's stored text by its type's datatype (null = leave it to core's save). Seam for tests. */
	@SuppressWarnings({ "rawtypes", "unchecked" })
	protected String serialize(ProviderAttributeType type, Object value) {
		try {
			org.openmrs.customdatatype.CustomDatatype dt = org.openmrs.customdatatype.CustomDatatypeUtil.getDatatype(type);
			return dt == null ? null : dt.getReferenceStringForValue(value);
		}
		catch (RuntimeException e) {
			return null;
		}
	}

	// ── TASK-0085 (ADR 0022): ordering privileges, set only by an administrator ─────────────────────────────────

	/** All providers of a person, retired ones too (core lookup with the Get Providers privilege lent). Seam. */
	protected List<Provider> providersOfPerson(Person person) {
		if (person == null) {
			return new ArrayList<Provider>();
		}
		Context.addProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
		try {
			return new ArrayList<Provider>(Context.getProviderService().getProvidersByPerson(person, true));
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
		}
	}

	/** Every provider matching the text (null = all), retired ones included. Seam. */
	protected List<Provider> allProviders(String query) {
		Context.addProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
		try {
			return new ArrayList<Provider>(query == null ? Context.getProviderService().getAllProviders(true)
			        : Context.getProviderService().getProviders(query, null, null, null, true));
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
		}
	}

	/** Core retire (sets retired_by / date_retired / retire_reason), Manage Providers lent (SEC-1775 pattern). Seam. */
	protected void retireProvider(Provider p, String reason) {
		Context.addProxyPrivilege(PrivilegeConstants.MANAGE_PROVIDERS);
		Context.addProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
		try {
			Context.getProviderService().retireProvider(p, reason);
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.MANAGE_PROVIDERS);
			Context.removeProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
		}
	}

	/**
	 * Core unretire. BUG-0460: core validates the provider again there, so staff without a licence on file were refused.
	 * When the missing legacy licence attributes are the only problem the module stores the change itself; anything else
	 * goes to core and is refused as before. Only the retire fields change: the Ordering Privileges attribute and the
	 * login are not touched. Seam.
	 */
	protected void unretireProvider(Provider p) {
		User by = p.getRetiredBy();
		Date at = p.getDateRetired();
		String why = p.getRetireReason();
		setRetired(p, false, null, null, null);
		if (LicenceGap.isOnlyProblem(p)) {
			storeWithoutLicence(p);
			return;
		}
		setRetired(p, true, by, at, why);
		Context.addProxyPrivilege(PrivilegeConstants.MANAGE_PROVIDERS);
		Context.addProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
		try {
			Context.getProviderService().unretireProvider(p);
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.MANAGE_PROVIDERS);
			Context.removeProxyPrivilege(PrivilegeConstants.GET_PROVIDERS);
		}
	}

	private static void setRetired(Provider p, boolean retired, User by, Date at, String why) {
		p.setRetired(retired);
		p.setRetiredBy(by);
		p.setDateRetired(at);
		p.setRetireReason(why);
	}

	/**
	 * Stores the new Ordering Privileges attribute (and voids the old one) directly, not through core saveProvider:
	 * core's ProviderValidator refuses a provider that lacks any attribute type with min occurs 1 (licence number,
	 * category ...), and staff without a licence on file must still be markable. Value reference set before it is
	 * attached (BUG-0380); no query between attach and save. Seam.
	 */
	// SEC[P3|AUDIT|SEC-1824]: a Manage Providers holder (super_admin today) can still edit the Ordering Privileges attribute or retire / unretire the provider through stock REST /provider or the legacy admin UI; those changes take effect for the guard but write no agenticmrs_credential_history row (only core's creator / retired_by columns). Add a ProviderService advice that records them, or deny the attribute type to stock edits, before production (owner: schema + security)
	protected void writeOrderingAttribute(Provider p, ProviderAttributeType type, String value, String ref,
	        ProviderAttribute old) {
		User who = currentUser();
		Date when = nowDate();
		if (old != null) {
			old.setVoided(true);
			old.setVoidedBy(who);
			old.setDateVoided(when);
			old.setVoidReason("ordering privileges changed (TASK-0085)");
		}
		ProviderAttribute a = new ProviderAttribute();
		a.setAttributeType(type);
		a.setValue(value);
		a.setValueReferenceInternal(ref != null ? ref : value);
		a.setCreator(who);
		a.setDateCreated(when);
		p.addAttribute(a);
		dao.save(a);
	}

	static boolean samePerson(Person a, Person b) {
		if (a == null || b == null) {
			return false;
		}
		if (a == b) {
			return true;
		}
		if (a.getPersonId() != null && b.getPersonId() != null) {
			return a.getPersonId().equals(b.getPersonId());
		}
		return a.getUuid() != null && a.getUuid().equals(b.getUuid());
	}

	static String requireReason(String reason) {
		String r = reason == null ? null : reason.trim();
		if (r == null || r.isEmpty()) {
			throw fail("reasonRequired", "reason", "a reason is required");
		}
		if (r.length() > REASON_MAX) {
			throw fail("tooLong", "reason", "the reason is longer than " + REASON_MAX + " characters");
		}
		return r;
	}

	void notSelf(Provider p) {
		User me = currentUser();
		if (me != null && samePerson(p.getPerson(), me.getPerson())) {
			throw fail("selfChange", null,
			    "you can't turn ordering off or on, or deactivate, your own provider record; ask another clinic admin or credentialer");
		}
	}

	void requireProvider(Provider p) {
		if (p == null) {
			throw fail("invalid", "provider", "provider is required");
		}
	}

	void providerHistory(Provider p, String action, String field, String old, String now, String reason) {
		providerHistory(p, action, field, old, now, reason, currentUser());
	}

	void providerHistory(Provider p, String action, String field, String old, String now, String reason, User who) {
		Date when = nowDate();
		dao.addHistory(new CredentialHistory(HIST_PROVIDER, p.getUuid(), p, action, field, old, now, who, when));
		dao.addHistory(new CredentialHistory(HIST_PROVIDER, p.getUuid(), p, action, FIELD_REASON, null, reason, who, when));
	}

	@Override
	public List<Provider> getProviders(String query, boolean includeInactive) {
		List<Provider> active = getProviders(query);
		if (!includeInactive) {
			return active;
		}
		String q = query == null || query.trim().isEmpty() ? null : query.trim();
		List<Provider> out = new ArrayList<Provider>(active);
		Set<String> seen = new LinkedHashSet<String>();
		for (Provider p : active) {
			seen.add(p.getUuid());
		}
		for (Provider p : allProviders(q)) {
			if (Boolean.TRUE.equals(p.getRetired()) && seen.add(p.getUuid())) {
				out.add(p);
			}
		}
		return out;
	}

	@Override
	public Ordering getOrdering(Provider provider) {
		require(PRIV_VIEW);
		requireProvider(provider);
		return fillOrdering(new Ordering(), provider);
	}

	/** State from the provider; who / when / why from the latest history row that set it (else core's columns). */
	<T extends Ordering> T fillOrdering(T o, Provider p) {
		o.state = CredentialChecks.orderingState(p);
		o.canOrder = CredentialChecks.STATE_ACTIVE.equals(o.state);
		String priv = CredentialChecks.orderingPrivileges(p);
		o.privileges = priv == null ? CredentialChecks.PRIVILEGES_CREDENTIALED : priv;
		List<CredentialHistory> h = p.getUuid() == null ? new ArrayList<CredentialHistory>()
		        : dao.getHistory(HIST_PROVIDER, p.getUuid());
		for (int i = h.size() - 1; i >= 0; i--) {
			CredentialHistory x = h.get(i);
			if (FIELD_REASON.equals(x.getField()) || !sets(x, o.state)) {
				continue;
			}
			o.changedBy = x.getChangedBy();
			o.changedAt = x.getChangedAt();
			if (i + 1 < h.size() && FIELD_REASON.equals(h.get(i + 1).getField())
			        && Objects.equals(x.getAction(), h.get(i + 1).getAction())) {
				o.reason = h.get(i + 1).getNewValue();
			}
			return o;
		}
		if (CredentialChecks.STATE_DEACTIVATED.equals(o.state)) {
			o.reason = p.getRetireReason();
			o.changedBy = p.getRetiredBy();
			o.changedAt = p.getDateRetired();
		} else if (CredentialChecks.STATE_NOT_CREDENTIALED.equals(o.state)) {
			ProviderAttribute a = activeAttribute(p, CredentialChecks.ORDERING_ATTRIBUTE_UUID);
			o.changedBy = a == null ? null : a.getCreator();
			o.changedAt = a == null ? null : a.getDateCreated();
		}
		return o;
	}

	/** Does this history row set the given state? */
	static boolean sets(CredentialHistory x, String state) {
		if (CredentialChecks.STATE_DEACTIVATED.equals(state)) {
			return ACTION_DEACTIVATE.equals(x.getAction());
		}
		if (CredentialChecks.STATE_NOT_CREDENTIALED.equals(state)) {
			return ACTION_ORDERING.equals(x.getAction())
			        && CredentialChecks.PRIVILEGES_NOT_CREDENTIALED.equals(x.getNewValue());
		}
		return ACTION_REACTIVATE.equals(x.getAction()) || (ACTION_ORDERING.equals(x.getAction())
		        && CredentialChecks.PRIVILEGES_CREDENTIALED.equals(x.getNewValue()));
	}

	@Override
	public Ordering setOrderingPrivileges(Provider provider, String privileges, String reason) {
		require(PRIV_VIEW, PRIV_MANAGE);
		requireProvider(provider);
		String v = privileges == null ? null : privileges.trim().toLowerCase(java.util.Locale.ROOT);
		if (!CredentialChecks.PRIVILEGES_CREDENTIALED.equals(v) && !CredentialChecks.PRIVILEGES_NOT_CREDENTIALED.equals(v)) {
			throw fail("invalid", "privileges", "privileges must be " + CredentialChecks.PRIVILEGES_CREDENTIALED + " or "
			        + CredentialChecks.PRIVILEGES_NOT_CREDENTIALED);
		}
		String r = requireReason(reason);
		notSelf(provider);
		String cur = CredentialChecks.orderingPrivileges(provider);
		String was = cur == null ? CredentialChecks.PRIVILEGES_CREDENTIALED : cur;
		if (was.equals(v)) {
			return fillOrdering(new Ordering(), provider); // same value again: nothing written, no history
		}
		ProviderAttributeType type = attributeType(CredentialChecks.ORDERING_ATTRIBUTE_UUID);
		if (type == null) {
			throw fail("notConfigured", null, "the Ordering Privileges provider attribute type is not set up"
			        + " (knowledgebase credentialing/attribute-types.json, loaded by kb-sync)");
		}
		String ref = serialize(type, v);
		ProviderAttribute old = activeAttribute(provider, CredentialChecks.ORDERING_ATTRIBUTE_UUID);
		writeOrderingAttribute(provider, type, v, ref, old);
		providerHistory(provider, ACTION_ORDERING, FIELD_ORDERING, was, v, r);
		return fillOrdering(new Ordering(), provider);
	}

	@Override
	public Ordering deactivateProvider(Provider provider, String reason) {
		require(PRIV_VIEW, PRIV_MANAGE);
		requireProvider(provider);
		String r = requireReason(reason);
		notSelf(provider);
		if (!Boolean.TRUE.equals(provider.getRetired())) {
			retireProvider(provider, r);
			providerHistory(provider, ACTION_DEACTIVATE, FIELD_ACTIVE, "true", "false", r);
		}
		return fillOrdering(new Ordering(), provider);
	}

	@Override
	public Ordering reactivateProvider(Provider provider, String reason) {
		require(PRIV_VIEW, PRIV_MANAGE);
		requireProvider(provider);
		String r = requireReason(reason);
		notSelf(provider);
		if (Boolean.TRUE.equals(provider.getRetired())) {
			unretireProvider(provider);
			providerHistory(provider, ACTION_REACTIVATE, FIELD_ACTIVE, "false", "true", r);
		}
		return fillOrdering(new Ordering(), provider);
	}

	/**
	 * The provider the signed-in user orders as: the first that can order, else the first non-retired one, else the
	 * first (all retired = deactivated). Null when the user has no provider record.
	 */
	public static Provider orderingProvider(List<Provider> mine) {
		Provider firstActive = null;
		for (Provider p : mine) {
			if (CredentialChecks.canOrder(p)) {
				return p;
			}
			if (firstActive == null && !Boolean.TRUE.equals(p.getRetired())) {
				firstActive = p;
			}
		}
		return firstActive != null ? firstActive : mine.isEmpty() ? null : mine.get(0);
	}

	@Override
	public OrderingStatus getMyOrderingStatus() {
		User me = currentUser();
		if (me == null) {
			throw new APIAuthenticationException("not logged in");
		}
		OrderingStatus s = new OrderingStatus();
		Provider p = orderingProvider(providersOfPerson(me.getPerson()));
		if (p == null) {
			s.state = STATE_NO_PROVIDER;
			s.canOrder = false;
			return s;
		}
		fillOrdering(s, p);
		s.provider = p;
		s.notices.addAll(notices(config(), dao.getCredentials(p), today()));
		return s;
	}

	/**
	 * Licence / DEA notices (never blocking): an expired (effective status) record, or one expiring within the first
	 * alert threshold. Renewed (superseded) and voided records are skipped. Licence = a type with
	 * {@code provider_summary: licence}; DEA = {@code number_check: dea}.
	 */
	List<Notice> notices(CredentialingConfig cfg, List<Credential> creds, LocalDate today) {
		List<Notice> out = new ArrayList<Notice>();
		if (cfg == null || creds == null) {
			return out;
		}
		int horizon = cfg.thresholdsDays.isEmpty() ? 0 : cfg.thresholdsDays.get(0);
		for (Credential c : creds) {
			CredentialingConfig.Type t = Boolean.TRUE.equals(c.getVoided()) ? null : cfg.type(c.getType());
			if (t == null) {
				continue;
			}
			boolean dea = "dea".equals(t.numberCheck);
			if (!dea && !"licence".equals(t.providerSummary)) {
				continue;
			}
			LocalDate exp = toLocal(c.getExpiresOn());
			String eff = CredentialChecks.effectiveStatus(c.getStatus(), exp, today);
			if (exp != null && superseded(c, creds, today)) {
				continue;
			}
			if ("expired".equals(eff)) {
				out.add(new Notice(dea ? NOTICE_DEA_EXPIRED : NOTICE_LICENCE_EXPIRED, exp));
			} else if (("active".equals(eff) || "pending".equals(eff)) && exp != null
			        && !exp.isAfter(today.plusDays(horizon))) {
				out.add(new Notice(dea ? NOTICE_DEA_EXPIRING : NOTICE_LICENCE_EXPIRING, exp));
			}
		}
		return out;
	}

	@Override
	public int runExpiryUpdate() {
		require(PRIV_VIEW, PRIV_MANAGE);
		return expire(config(), today())[0];
	}

	/** Past-expiry active / pending credentials become expired; returns {credentials changed, providers re-synced}. */
	int[] expire(CredentialingConfig cfg, LocalDate today) {
		int n = 0;
		Map<String, Provider> touched = new LinkedHashMap<String, Provider>();
		for (Credential c : dao.getCredentialsPastExpiry(toDate(today))) {
			if (!"expired".equals(CredentialChecks.effectiveStatus(c.getStatus(), toLocal(c.getExpiresOn()), today))) {
				continue;
			}
			String was = c.getStatus();
			c.setStatus("expired");
			stamp(c, false);
			dao.save(c);
			history(c, "expiry", Collections.singletonMap("status", was), Collections.singletonMap("status", "expired"));
			touched.put(c.getProvider().getUuid(), c.getProvider());
			n++;
		}
		if (cfg != null) {
			for (Provider p : touched.values()) {
				syncProviderSummary(cfg, p);
			}
		}
		return new int[] { n, cfg == null ? 0 : touched.size() };
	}

	static final Set<String> TRIGGERS = new LinkedHashSet<String>(
	        Arrays.asList(TRIGGER_SCHEDULED, TRIGGER_MANUAL, TRIGGER_LEGACY));

	@Override
	public ExpiryRun runExpiryJob(String trigger, boolean force) {
		require(PRIV_VIEW, PRIV_MANAGE);
		if (!TRIGGERS.contains(trigger)) {
			throw new IllegalArgumentException("unknown expiry trigger");
		}
		CredentialingConfig cfg = config();
		LocalTime runTime = cfg != null && cfg.expiryRunTime != null ? cfg.expiryRunTime
		        : LocalTime.parse(DEFAULT_EXPIRY_RUN_TIME);
		LocalDateTime now = now().withNano(0);
		String prev = globalProperty(GP_EXPIRY_LAST_RUN);
		ExpiryRun r = new ExpiryRun();
		r.trigger = trigger;
		r.runTime = runTime.toString();
		r.previousRun = prev == null || prev.trim().isEmpty() ? null : prev.trim();
		if (!force) {
			r.outcome = CredentialExpiryRunner.notDue(now, runTime, CredentialExpiryRunner.lastRunDate(prev));
			if (r.outcome != null) {
				return r;
			}
		}
		int[] counts = expire(cfg, now.toLocalDate());
		r.ran = true;
		r.outcome = "ran";
		r.expired = counts[0];
		r.providers = counts[1];
		r.ranAt = CredentialExpiryRunner.stamp(now);
		saveGlobalProperty(GP_EXPIRY_LAST_RUN, CredentialExpiryRunner.formatLastRun(now, trigger, counts[0], counts[1]));
		return r;
	}

	// ── applications ───────────────────────────────────────────────────────────────────────────────────────────

	@Override
	public Saved<CredentialApplication> saveApplication(String uuid, Provider provider, ApplicationValues v) {
		require(PRIV_VIEW, PRIV_MANAGE);
		CredentialingConfig cfg = requireConfig();
		if (provider == null) {
			throw fail("invalid", "provider", "provider required");
		}
		CredentialApplication a = uuid == null ? null : dao.getApplication(uuid);
		boolean created = a == null;
		if (a != null && !same(a.getProvider(), provider)) {
			throw fail("providerChange", "provider", "an application cannot move to another staff member");
		}
		if (a != null && Boolean.TRUE.equals(a.getVoided())) {
			throw fail("invalid", "uuid", "this application was removed");
		}
		Result r = new Result();
		LocalDate today = today();
		if (v.kind == null || !cfg.applicationKinds.containsKey(v.kind)) {
			r.error("unknownKind", "kind", "kind must be one of " + cfg.applicationKinds.keySet());
		}
		if (v.status == null || !CredentialingConfig.APPLICATION_STATUSES.contains(v.status)) {
			r.error("unknownApplicationStatus", "status", "status must be one of " + CredentialingConfig.APPLICATION_STATUSES);
		}
		CredentialChecks.length(r, "organisation", v.organisation, cfg.textMax);
		CredentialChecks.length(r, "notes", v.notes, cfg.notesMax);
		if (v.submittedOn != null && v.submittedOn.isAfter(today)) {
			r.error("invalid", "submittedOn", "the submission date is in the future");
		}
		if (v.submittedOn != null && v.decisionOn != null && v.decisionOn.isBefore(v.submittedOn)) {
			r.error("decisionBeforeSubmit", "decisionOn", "the decision date is before the submission date");
		}
		if (!r.ok()) {
			throw fail(r.errors);
		}
		Map<String, String> before = created ? null : snap(a);
		if (created) {
			a = new CredentialApplication();
			a.setUuid(clientUuid(uuid));
			a.setProvider(provider);
		}
		a.setKind(v.kind);
		a.setOrganisation(v.organisation);
		a.setSubmittedOn(toDate(v.submittedOn));
		a.setStatus(v.status);
		a.setDecisionOn(toDate(v.decisionOn));
		a.setNextDueOn(toDate(v.nextDueOn));
		a.setNotes(v.notes);
		stamp(a, created);
		dao.save(a);
		history(a, created ? "create" : "update", before, snap(a));
		return new Saved<CredentialApplication>(a, created);
	}

	@Override
	public CredentialApplication voidApplication(String uuid, String reason) {
		require(PRIV_VIEW, PRIV_MANAGE);
		CredentialApplication a = dao.getApplication(uuid);
		if (a == null) {
			throw fail("invalid", "uuid", "unknown application");
		}
		voidIt(a, reason);
		return a;
	}

	// ── references ─────────────────────────────────────────────────────────────────────────────────────────────

	@Override
	public Saved<CredentialReference> saveReference(String uuid, Provider provider, ReferenceValues v) {
		require(PRIV_VIEW, PRIV_MANAGE);
		CredentialingConfig cfg = requireConfig();
		if (provider == null) {
			throw fail("invalid", "provider", "provider required");
		}
		CredentialReference ref = uuid == null ? null : dao.getReference(uuid);
		boolean created = ref == null;
		if (ref != null && !same(ref.getProvider(), provider)) {
			throw fail("providerChange", "provider", "a reference cannot move to another staff member");
		}
		if (ref != null && Boolean.TRUE.equals(ref.getVoided())) {
			throw fail("invalid", "uuid", "this reference was removed");
		}
		Result r = new Result();
		LocalDate today = today();
		if (v.refereeName == null) {
			r.error("invalid", "refereeName", "the referee's name is required");
		}
		CredentialChecks.length(r, "refereeName", v.refereeName, cfg.textMax);
		CredentialChecks.length(r, "refereeRole", v.refereeRole, cfg.textMax);
		CredentialChecks.length(r, "relationship", v.relationship, cfg.textMax);
		CredentialChecks.length(r, "refereePhone", v.refereePhone, cfg.phoneMax);
		CredentialChecks.length(r, "notes", v.notes, cfg.notesMax);
		if (v.refereeEmail != null && !CredentialChecks.email(v.refereeEmail)) {
			r.error("badEmail", "refereeEmail", "enter one plain email address (name@example.org)");
		}
		if (v.status == null || !CredentialingConfig.REFERENCE_STATUSES.contains(v.status)) {
			r.error("unknownReferenceStatus", "status", "status must be one of " + CredentialingConfig.REFERENCE_STATUSES);
		}
		if (v.requestedOn != null && v.requestedOn.isAfter(today)) {
			r.error("invalid", "requestedOn", "the request date is in the future");
		}
		if (v.receivedOn != null && v.receivedOn.isAfter(today)) {
			r.error("invalid", "receivedOn", "the received date is in the future");
		}
		if (v.requestedOn != null && v.receivedOn != null && v.receivedOn.isBefore(v.requestedOn)) {
			r.error("receivedBeforeRequested", "receivedOn", "the received date is before the request date");
		}
		if (!r.ok()) {
			throw fail(r.errors);
		}
		Map<String, String> before = created ? null : snap(ref);
		if (created) {
			ref = new CredentialReference();
			ref.setUuid(clientUuid(uuid));
			ref.setProvider(provider);
		}
		ref.setRefereeName(v.refereeName);
		ref.setRefereeRole(v.refereeRole);
		ref.setRefereeEmail(v.refereeEmail);
		ref.setRefereePhone(v.refereePhone);
		ref.setRelationship(v.relationship);
		ref.setStatus(v.status);
		ref.setRequestedOn(toDate(v.requestedOn));
		ref.setReceivedOn(toDate(v.receivedOn));
		ref.setNotes(v.notes);
		stamp(ref, created);
		dao.save(ref);
		history(ref, created ? "create" : "update", before, snap(ref));
		return new Saved<CredentialReference>(ref, created);
	}

	@Override
	public CredentialReference voidReference(String uuid, String reason) {
		require(PRIV_VIEW, PRIV_MANAGE);
		CredentialReference r = dao.getReference(uuid);
		if (r == null) {
			throw fail("invalid", "uuid", "unknown reference");
		}
		voidIt(r, reason);
		return r;
	}

	@Override
	public CredentialReference markReferenceRequested(String uuid, LocalDate sentOn) {
		require(PRIV_VIEW, PRIV_MANAGE);
		CredentialReference r = dao.getReference(uuid);
		if (r == null || Boolean.TRUE.equals(r.getVoided())) {
			throw fail("invalid", "uuid", "unknown reference");
		}
		LocalDate today = today();
		LocalDate d = sentOn == null ? today : sentOn;
		if (d.isAfter(today)) {
			throw fail("invalid", "sentOn", "the sent date is in the future");
		}
		if ("received".equals(r.getStatus()) || "declined".equals(r.getStatus())) {
			throw fail("unknownReferenceStatus", "status", "this reference is already " + r.getStatus());
		}
		Map<String, String> before = snap(r);
		r.setStatus("requested");
		r.setRequestedOn(toDate(d));
		stamp(r, false);
		dao.save(r);
		history(r, "requested", before, snap(r));
		return r;
	}

	@Override
	public MailtoLink referenceMailto(String uuid) {
		require(PRIV_VIEW, PRIV_MANAGE);
		CredentialingConfig cfg = requireConfig();
		CredentialReference r = dao.getReference(uuid);
		if (r == null || Boolean.TRUE.equals(r.getVoided())) {
			throw fail("invalid", "uuid", "unknown reference");
		}
		if (r.getRefereeEmail() == null) {
			throw fail("noRefereeEmail", "refereeEmail", "add the referee's email address first");
		}
		if (!CredentialChecks.email(r.getRefereeEmail())) {
			throw fail("badEmail", "refereeEmail", "the referee's email address is not a plain address");
		}
		User me = currentUser();
		String reply = me == null ? null : me.getEmail();
		if (reply != null && !CredentialChecks.email(reply)) {
			reply = null;
		}
		Map<String, String> vals = new HashMap<String, String>();
		vals.put("provider", displayName(r.getProvider()));
		vals.put("referee", r.getRefereeName());
		vals.put("organisation", r.getRefereeRole());
		vals.put("reply_to", reply == null ? "" : reply);
		vals.put("sender", me == null || me.getPersonName() == null ? "" : me.getPersonName().getFullName());
		MailtoLink m = new MailtoLink();
		m.to = r.getRefereeEmail();
		m.subject = Mailto.fill(cfg.referenceSubject, vals, true);
		m.body = Mailto.fill(cfg.referenceBody, vals, false);
		m.replyTo = reply;
		m.href = Mailto.href(m.to, m.subject, m.body);
		return m;
	}

	// ── documents ──────────────────────────────────────────────────────────────────────────────────────────────

	@Override
	public void checkCanManage() {
		require(PRIV_VIEW, PRIV_MANAGE);
	}

	@Override
	public Saved<CredentialDocument> storeDocument(Provider provider, String ownerKind, String ownerUuid, String title,
	        String fileName, InputStream content) {
		require(PRIV_VIEW, PRIV_MANAGE);
		CredentialingConfig cfg = requireConfig();
		if (provider == null) {
			throw fail("invalid", "provider", "provider required");
		}
		if (content == null) {
			throw fail("fileRequired", "file", "choose a file to upload");
		}
		CredentialDocument d = new CredentialDocument();
		d.setProvider(provider);
		if (ownerKind != null && !OWNER_PROVIDER.equals(ownerKind)) {
			if (OWNER_CREDENTIAL.equals(ownerKind)) {
				Credential c = dao.getCredential(ownerUuid);
				checkOwner(c == null ? null : c.getProvider(), c != null && Boolean.TRUE.equals(c.getVoided()), provider);
				d.setCredential(c);
			} else if (OWNER_APPLICATION.equals(ownerKind)) {
				CredentialApplication a = dao.getApplication(ownerUuid);
				checkOwner(a == null ? null : a.getProvider(), a != null && Boolean.TRUE.equals(a.getVoided()), provider);
				d.setApplication(a);
			} else if (OWNER_REFERENCE.equals(ownerKind)) {
				CredentialReference r = dao.getReference(ownerUuid);
				checkOwner(r == null ? null : r.getProvider(), r != null && Boolean.TRUE.equals(r.getVoided()), provider);
				d.setReference(r);
			} else {
				throw fail("invalid", "owner", "owner must be credential, application or reference");
			}
		}
		if (title != null && title.length() > cfg.textMax) {
			throw fail("tooLong", "title", "title is longer than " + cfg.textMax + " characters");
		}
		byte[] bytes;
		try {
			bytes = DocumentStore.readLimited(content, cfg.maxBytes);
		}
		catch (IOException e) {
			throw new APIException("upload could not be read");
		}
		if (bytes == null) {
			throw fail("fileTooLarge", "file", "the file is larger than " + (cfg.maxBytes / (1024 * 1024)) + " MB");
		}
		if (bytes.length == 0) {
			throw fail("fileEmpty", "file", "the file is empty");
		}
		String mime = DocumentStore.detectMime(bytes);
		if (mime == null || !cfg.mimeTypes.contains(mime)) {
			throw fail("fileType", "file", "only PDF, JPEG or PNG files can be stored");
		}
		String sha = DocumentStore.sha256(bytes);
		boolean duplicate = !dao.getDocumentsBySha(provider, sha).isEmpty();
		d.setUuid(UUID.randomUUID().toString());
		d.setTitle(title);
		d.setFileName(DocumentStore.safeFileName(fileName, mime));
		d.setMimeType(mime);
		d.setSizeBytes((long) bytes.length);
		d.setSha256(sha);
		d.setStoragePath(DocumentStore.relativePath(provider.getUuid(), d.getUuid(), mime));
		stamp(d, true);
		dao.save(d);
		history(d, "create", null, snap(d));
		CredentialReference letterFor = d.getReference();
		if (letterFor != null && !"received".equals(letterFor.getStatus())) {
			// a letter arrived: received today (same transaction as the document row; the phone's follow-up PUT
			// with the same values is then a no-op)
			Map<String, String> before = snap(letterFor);
			letterFor.setStatus("received");
			letterFor.setReceivedOn(toDate(today()));
			stamp(letterFor, false);
			dao.save(letterFor);
			history(letterFor, "received", before, snap(letterFor));
		}
		try {
			store().write(d.getStoragePath(), bytes);
		}
		catch (IOException e) {
			throw new APIException("credential document could not be stored");
		}
		Saved<CredentialDocument> s = new Saved<CredentialDocument>(d, true);
		if (duplicate) {
			s.warnings.add(new Issue("duplicateDocument", "the same file is already stored for this staff member", "file"));
		}
		return s;
	}

	static void checkOwner(Provider ownerProvider, boolean voided, Provider provider) {
		if (ownerProvider == null || voided) {
			throw fail("invalid", "owner", "unknown record to attach the document to");
		}
		if (!same(ownerProvider, provider)) {
			throw fail("ownerMismatch", "owner", "that record belongs to another staff member");
		}
	}

	@Override
	public CredentialDocument voidDocument(String uuid, String reason) {
		require(PRIV_VIEW, PRIV_MANAGE);
		CredentialDocument d = dao.getDocument(uuid);
		if (d == null) {
			throw fail("invalid", "uuid", "unknown document");
		}
		voidIt(d, reason);
		return d;
	}

	static final Pattern SHA256_RX = Pattern.compile("^[0-9a-f]{64}$");

	/**
	 * 1.8.2 (SEC-1784): the client sends the AI suggestions it says the admin kept; the server keeps only those whose
	 * value equals the saved credential this document belongs to (holderName: matches the staff member's name). The
	 * rest are listed under {@code notKept}. A document of no credential can only keep holderName. The gateway's sha256,
	 * when sent, must be this document's sha256. 1.8.4: with a receipt key configured, a valid gateway receipt is
	 * required ({@link ExtractionReceipt}).
	 */
	// SEC[P4|AI-OUTPUT|SEC-1784]: narrowed by schema 1.8.4; module side reviewed by security 2026-12-24 (constant-time compare, strict hex, 24 h / 5 min window, key >= 32 chars never logged): with a receipt key set (runtime property agenticmrsepisodes.gateway.receipt_key or env AGENTICMRS_GATEWAY_RECEIPT_KEY) a gateway-signed receipt is required and engine / model / sha256 come from it (provenance gateway-signed). Left: the ai-gateway does not issue receipts yet and no key is configured (live: every record client-asserted); the signed message covers sha256 + engine + model + issuedAt only, NOT the extracted fields / confidence or the user, so a holder of one valid receipt can still claim any field values and confidences as "read by the AI" for that file, and replay it for 24 h. Before production: the gateway signs a hash of fields + confidence + user uuid too, the key is set on gateway + backend only (owner: setup + schema)
	@Override
	public CredentialDocument acceptExtraction(String documentUuid, Boolean accepted, String engine, String model,
	        Map<String, Object> fields, Map<String, Object> confidence, String gatewaySha256) {
		return acceptExtraction(documentUuid, accepted, engine, model, fields, confidence, gatewaySha256, null);
	}

	/** SEC-1784 (1.8.4): the shared receipt key (runtime property, else environment); null when not set. */
	protected String receiptKey() {
		String k = null;
		try {
			java.util.Properties p = org.openmrs.api.context.Context.getRuntimeProperties();
			k = p == null ? null : p.getProperty(ExtractionReceipt.KEY_PROPERTY);
		}
		catch (RuntimeException ignored) {
			// no runtime properties (tests)
		}
		if (k == null || k.trim().isEmpty()) {
			k = System.getenv(ExtractionReceipt.KEY_ENV);
		}
		return k == null || k.trim().isEmpty() ? null : k.trim();
	}

	@Override
	public CredentialDocument acceptExtraction(String documentUuid, Boolean accepted, String engine, String model,
	        Map<String, Object> fields, Map<String, Object> confidence, String gatewaySha256, ExtractionReceipt receipt) {
		require(PRIV_VIEW, PRIV_MANAGE);
		if (!Boolean.TRUE.equals(accepted)) {
			throw fail("extractionNotAccepted", "accepted",
			    "an AI extraction is stored only after you review it and press Save (accepted: true)");
		}
		CredentialDocument d = dao.getDocument(documentUuid);
		if (d == null || Boolean.TRUE.equals(d.getVoided())) {
			throw fail("invalid", "uuid", "unknown document");
		}
		if (engine == null || engine.trim().isEmpty() || engine.length() > 100 || model == null
		        || model.trim().isEmpty() || model.length() > 100) {
			throw fail("extractionInvalid", "engine", "engine and model are required (at most 100 characters)");
		}
		String sha = gatewaySha256 == null || gatewaySha256.trim().isEmpty() ? null
		        : gatewaySha256.trim().toLowerCase(java.util.Locale.ROOT);
		if (sha != null && (!SHA256_RX.matcher(sha).matches() || !sha.equals(d.getSha256()))) {
			throw fail("extractionInvalid", "sha256", "this AI reading was made from a different file than this document");
		}
		String key = receiptKey();
		String provenance = ExtractionReceipt.ASSERTED;
		Long receiptIssuedAt = null;
		if (ExtractionReceipt.usableKey(key)) {
			if (receipt == null) {
				throw fail("extractionUnsigned", "receipt",
				    "this AI reading has no receipt from the AI service; read the document again");
			}
			String problem = receipt.problem(key, d.getSha256(), nowDate().getTime() / 1000L);
			if (problem != null) {
				throw fail("extractionInvalid", "receipt", problem);
			}
			engine = receipt.engine;
			model = receipt.model;
			sha = receipt.sha256;
			provenance = ExtractionReceipt.SIGNED;
			receiptIssuedAt = receipt.issuedAt;
		}
		if (fields == null) {
			throw fail("extractionInvalid", "fields", "fields required");
		}
		Map<String, Object> f = new LinkedHashMap<String, Object>();
		for (Map.Entry<String, Object> e : fields.entrySet()) {
			if (!EXTRACTION_FIELDS.contains(e.getKey())) {
				throw fail("extractionInvalid", "fields", "unknown field '" + e.getKey() + "'");
			}
			Object v = e.getValue();
			if ("deaSchedules".equals(e.getKey())) {
				if (v != null && !(v instanceof List)) {
					throw fail("extractionInvalid", "fields", "deaSchedules must be a list");
				}
				if (v != null) {
					for (Object x : (List<?>) v) {
						if (!CredentialingConfig.DEA_SCHEDULES.contains(x)) {
							throw fail("extractionInvalid", "fields", "unknown DEA schedule");
						}
					}
				}
			} else if (v != null && (!(v instanceof String) || ((String) v).length() > 255)) {
				throw fail("extractionInvalid", "fields", e.getKey() + " must be text of at most 255 characters");
			}
			f.put(e.getKey(), v);
		}
		Map<String, Object> conf = new LinkedHashMap<String, Object>();
		if (confidence != null) {
			for (Map.Entry<String, Object> e : confidence.entrySet()) {
				Object v = e.getValue();
				if (!EXTRACTION_FIELDS.contains(e.getKey()) || !(v instanceof Number) || ((Number) v).doubleValue() < 0
				        || ((Number) v).doubleValue() > 1) {
					throw fail("extractionInvalid", "confidence", "confidence must map known fields to 0..1");
				}
				conf.put(e.getKey(), ((Number) v).doubleValue());
			}
		}
		Credential c = d.getCredential() == null || Boolean.TRUE.equals(d.getCredential().getVoided()) ? null
		        : d.getCredential();
		Map<String, Object> kept = new LinkedHashMap<String, Object>();
		List<String> notKept = new ArrayList<String>();
		Map<String, Object> keptConf = new LinkedHashMap<String, Object>();
		for (Map.Entry<String, Object> e : f.entrySet()) {
			if (e.getValue() != null && kept(c, d.getProvider(), e.getKey(), e.getValue())) {
				kept.put(e.getKey(), e.getValue());
				if (conf.containsKey(e.getKey())) {
					keptConf.put(e.getKey(), conf.get(e.getKey()));
				}
			} else {
				notKept.add(e.getKey());
			}
		}
		Map<String, Object> json = new LinkedHashMap<String, Object>();
		json.put("fields", kept);
		json.put("confidence", keptConf);
		json.put("notKept", notKept);
		json.put("verifiedAgainst", c == null ? OWNER_PROVIDER : OWNER_CREDENTIAL);
		json.put("gatewaySha256", sha);
		json.put("provenance", provenance);
		if (receiptIssuedAt != null) {
			json.put("receiptIssuedAt", receiptIssuedAt);
		}
		String text;
		try {
			text = new ObjectMapper().writeValueAsString(json);
		}
		catch (JsonProcessingException e) {
			throw fail("extractionInvalid", "fields", "fields cannot be stored");
		}
		if (text.length() > EXTRACTION_MAX_CHARS) {
			throw fail("extractionInvalid", "fields", "extraction too large");
		}
		// TASK-0089: History names the engine and model of every reading (first: a history value is cut at 4000 characters)
		Map<String, Object> readBy = new LinkedHashMap<String, Object>();
		readBy.put("engine", engine.trim());
		readBy.put("model", model.trim());
		readBy.putAll(json);
		String historyText;
		try {
			historyText = new ObjectMapper().writeValueAsString(readBy);
		}
		catch (JsonProcessingException e) {
			throw fail("extractionInvalid", "fields", "fields cannot be stored");
		}
		String beforeJson = d.getExtractionJson();
		d.setExtractionJson(text);
		d.setExtractionEngine(engine.trim());
		d.setExtractionModel(model.trim());
		d.setExtractionAccepted(true);
		d.setExtractionAcceptedBy(currentUser());
		d.setExtractionDate(nowDate());
		stamp(d, false);
		dao.save(d);
		history(d, "extraction", Collections.singletonMap("extraction", beforeJson),
		    Collections.singletonMap("extraction", historyText));
		return d;
	}

	/** Whether the suggested value equals what was saved (the server's view of "the admin kept it"). */
	boolean kept(Credential c, Provider provider, String field, Object value) {
		if ("holderName".equals(field)) {
			return value instanceof String && CredentialChecks.nameMatches((String) value, givenName(provider),
			    familyName(provider));
		}
		if (c == null) {
			return false;
		}
		if ("deaSchedules".equals(field)) {
			Set<Object> want = new java.util.HashSet<Object>((List<?>) value);
			Set<Object> have = new java.util.HashSet<Object>();
			if (c.getDeaSchedules() != null && !c.getDeaSchedules().isEmpty()) {
				have.addAll(Arrays.asList(c.getDeaSchedules().split(",")));
			}
			return !want.isEmpty() && want.equals(have);
		}
		String v = ((String) value).trim();
		switch (field) {
			case "type":
				return v.equals(c.getType());
			case "number":
				return c.getNumber() != null && CredentialChecks.compact(v).equals(CredentialChecks.compact(c.getNumber()));
			case "issuingAuthority":
				return c.getIssuingAuthority() != null && v.equalsIgnoreCase(c.getIssuingAuthority().trim());
			case "jurisdiction":
				return c.getJurisdiction() != null && v.equalsIgnoreCase(c.getJurisdiction().trim());
			case "issuedOn":
				return v.equals(day(c.getIssuedOn()));
			case "expiresOn":
				return v.equals(day(c.getExpiresOn()));
			default:
				return false;
		}
	}

	// ── TASK-0088: add a staff member (person + login + provider, one transaction) ──────────────────────────────

	static final Pattern STAFF_NAME_RX = Pattern.compile("^[^\\x00-\\x1f<>{}\\[\\]\\\\]{1,50}$");

	static final Pattern IDENTIFIER_RX = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,49}$");

	static final Pattern EMAIL_RX = Pattern.compile("^[^@\\s<>]{1,64}@[A-Za-z0-9.-]{1,190}\\.[A-Za-z]{2,24}$");

	static final Pattern PHONE_RX = Pattern.compile("^\\+?[0-9 ()-]{3,30}$");

	static final Set<String> GENDERS = new LinkedHashSet<String>(Arrays.asList("M", "F", "O", "U"));

	static final String NEW_STAFF_REASON = "New staff member: ordering stays off until credentialed";

	static final LocalDate EARLIEST_BIRTHDATE = LocalDate.of(1900, 1, 1);

	static final String GET_PROVIDER_ROLES = "Get Provider Roles";

	/** Seam: providers (retired too) with this identifier. */
	protected List<Provider> providersByIdentifier(String identifier) {
		return dao.getProvidersByIdentifier(identifier);
	}

	/** Seam: providers (retired too) whose person has this given + family name. */
	protected List<Provider> providersByName(String given, String family) {
		return dao.getProvidersByName(given, family);
	}

	/** Seam: any user (retired too) with this username / system id. */
	protected boolean usernameTaken(String username) {
		return dao.isUsernameTaken(username);
	}

	protected List<User> usersOfPerson(Person person) {
		return dao.getUsersOfPerson(person);
	}

	/** Seam: core role lookup with Get Roles lent. */
	protected org.openmrs.Role roleByUuid(String uuid) {
		Context.addProxyPrivilege(PrivilegeConstants.GET_ROLES);
		try {
			return Context.getUserService().getRoleByUuid(uuid);
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.GET_ROLES);
		}
	}

	/** Seam: core provider role lookup with Get Provider Roles lent. */
	protected org.openmrs.ProviderRole providerRoleByUuid(String uuid) {
		Context.addProxyPrivilege(GET_PROVIDER_ROLES);
		try {
			return Context.getProviderService().getProviderRoleByUuid(uuid);
		}
		finally {
			Context.removeProxyPrivilege(GET_PROVIDER_ROLES);
		}
	}

	/** Seam: a person attribute type by uuid, else by name (Get Person Attribute Types lent); null when not set up. */
	protected org.openmrs.PersonAttributeType personAttributeType(String uuid, String name) {
		Context.addProxyPrivilege(PrivilegeConstants.GET_PERSON_ATTRIBUTE_TYPES);
		try {
			org.openmrs.api.PersonService ps = Context.getPersonService();
			org.openmrs.PersonAttributeType t = uuid == null ? null : ps.getPersonAttributeTypeByUuid(uuid);
			if (t == null && name != null) {
				t = ps.getPersonAttributeTypeByName(name);
			}
			return t == null || Boolean.TRUE.equals(t.getRetired()) ? null : t;
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.GET_PERSON_ATTRIBUTE_TYPES);
		}
	}

	/**
	 * Seam: core savePerson (PersonValidator runs) with Add People + Get People lent, and Get Global Properties
	 * (PersonNameValidator reads the name-format GPs; without it core reports error.privilegesRequired).
	 */
	// SEC[P2|AUTHZ|SEC-1846]: TASK-0088 lends core Add People / Get People to any Manage Credentials holder (credentialer, non-admin) to create the staff member's person; the lent privilege is scoped to this one savePerson call but the person itself is not marked as staff-only, so the credentialing path can create person rows outside the registration flow. Review with SEC-1775 before production (owner: security)
	protected void savePerson(Person person) {
		Context.addProxyPrivilege(PrivilegeConstants.ADD_PERSONS);
		Context.addProxyPrivilege(PrivilegeConstants.GET_PERSONS);
		Context.addProxyPrivilege(PrivilegeConstants.GET_GLOBAL_PROPERTIES);
		try {
			Context.getPersonService().savePerson(person);
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.ADD_PERSONS);
			Context.removeProxyPrivilege(PrivilegeConstants.GET_PERSONS);
			Context.removeProxyPrivilege(PrivilegeConstants.GET_GLOBAL_PROPERTIES);
		}
	}

	/**
	 * Seam: stores the new provider and its attributes directly (the module DAO, caller's transaction), not through core
	 * saveProvider: ProviderValidator refuses a provider without the min-1 licence attributes (licence no., authority,
	 * expiry), and a new staff member has no licence on file yet (the same reason as TASK-0085's attribute write).
	 */
	// SEC[P3|AUTHZ|SEC-1847]: TASK-0088 inserts the provider row and its attributes through the module DAO, bypassing core ProviderService (no Manage Providers check, no ProviderValidator min-occurs, no save handlers); the service validates identifier, names and the attribute values itself. The provider stays invalid for core (missing licence attributes) until the first licence is saved, so a stock REST edit of it by an admin fails validation. Before production: a ProviderService path with a validator exemption for "pending credentialing", or relax min occurs in attribute-types.json (owner: schema + security)
	protected void insertProvider(Provider provider, List<ProviderAttribute> attributes) {
		dao.save(provider);
		for (ProviderAttribute a : attributes) {
			dao.save(a);
		}
	}

	/**
	 * Seam: core createUser. 1.9.4: called only inside {@link #asSystem} (core daemon thread), where core's privilege
	 * checks pass: the 1.9.3 way (Add Users plus every privilege of the role lent as proxy privileges) is refused by
	 * core 2.9, whose role-assignment checks ignore proxy privileges. See SEC-1848 on asSystem.
	 */
	protected void createUser(User user, String password, org.openmrs.Role role) {
		Context.getUserService().createUser(user, password);
	}

	/** Seam (BUG-0438): waits for any other add-staff transaction, see {@link CredentialingDao#lockStaffAdds}. */
	protected void lockStaffAdds() {
		if (!dao.lockStaffAdds()) {
			throw new APIException("add staff: the setting " + CredentialingConfig.GP + " is gone, nothing to lock on");
		}
	}

	/** Seam: the highest user id. */
	protected int maxUserId() {
		return dao.getMaxUserId();
	}

	/**
	 * BUG-0438: the new login's system id, "S" + number + "-" + Luhn check digit. Core would give max(user id) + 1 with a
	 * check digit, read before the insert: two open transactions get the same one. Called under {@link #lockStaffAdds},
	 * so no other add can pick the same id; core's own ids are digits only, so a user created at the same moment through
	 * core (which does not take the lock) cannot get it either.
	 */
	String newSystemId() {
		org.openmrs.patient.impl.LuhnIdentifierValidator luhn = new org.openmrs.patient.impl.LuhnIdentifierValidator();
		int n = maxUserId();
		String id;
		do {
			id = luhn.getValidIdentifier(SYSTEM_ID_PREFIX + ++n);
		} while (usernameTaken(id)); // usernames and system ids, retired logins too
		return id;
	}

	static final String SYSTEM_ID_PREFIX = "S";

	/** Seam: the temporary password. */
	protected String newPassword() {
		return StaffAccounts.temporaryPassword();
	}

	@Override
	public String suggestUsername(String givenName, String familyName) {
		require(PRIV_VIEW, PRIV_MANAGE);
		return freeUsername(StaffAccounts.usernameBase(givenName, familyName));
	}

	String freeUsername(String base) {
		if (!usernameTaken(base)) {
			return base;
		}
		for (int i = 2; i < 1000; i++) {
			String c = base + i;
			if (!usernameTaken(c)) {
				return c;
			}
		}
		return base + "." + UUID.randomUUID().toString().substring(0, 6);
	}

	static String staffName(String v, String field, boolean required, List<Issue> issues) {
		String s = v == null ? null : v.trim();
		if (s == null || s.isEmpty()) {
			if (required) {
				issues.add(new Issue("required", field + " is required", field));
			}
			return null;
		}
		if (s.length() > 50) {
			issues.add(new Issue("tooLong", field + " is longer than 50 characters", field));
		} else if (!STAFF_NAME_RX.matcher(s).matches()) {
			issues.add(new Issue("invalid", field + " has characters that are not allowed", field));
		}
		return s;
	}

	static String blankToNull(String v) {
		String s = v == null ? null : v.trim();
		return s == null || s.isEmpty() ? null : s;
	}

	static boolean sameDayOrUnknown(Date a, LocalDate b, CredentialingServiceImpl s) {
		return a == null || b == null || b.equals(s.toLocal(a));
	}

	ProviderAttribute newAttribute(ProviderAttributeType type, String value, User who, Date when) {
		ProviderAttribute a = new ProviderAttribute();
		a.setAttributeType(type);
		a.setValue(value);
		String ref = serialize(type, value);
		a.setValueReferenceInternal(ref != null ? ref : value);
		a.setCreator(who);
		a.setDateCreated(when);
		return a;
	}

	static String usernameOf(User u) {
		return u == null ? null : u.getUsername() != null ? u.getUsername() : u.getSystemId();
	}

	@Override
	public NewStaff addStaff(NewStaffValues v) {
		require(PRIV_VIEW, PRIV_MANAGE);
		if (v == null) {
			throw fail("required", null, "the new staff member's details are required");
		}
		String uuid = v.uuid == null ? null : clientUuid(v.uuid);
		if (uuid != null) {
			Provider existing = dao.getProvider(uuid);
			if (existing != null) {
				return replay(existing, v);
			}
		}
		List<Issue> issues = new ArrayList<Issue>();
		String given = staffName(v.givenName, "givenName", true, issues);
		String middle = staffName(v.middleName, "middleName", false, issues);
		String family = staffName(v.familyName, "familyName", true, issues);
		String gender = blankToNull(v.gender) == null ? "U" : v.gender.trim().toUpperCase(java.util.Locale.ROOT);
		if (!GENDERS.contains(gender)) {
			issues.add(new Issue("invalid", "gender must be M, F, O or U", "gender"));
		}
		if (v.birthdate != null && (v.birthdate.isAfter(today()) || v.birthdate.isBefore(EARLIEST_BIRTHDATE))) {
			issues.add(new Issue("invalid", "birthdate must be between 1900-01-01 and today", "birthdate"));
		}
		String identifier = blankToNull(v.identifier);
		if (identifier == null) {
			issues.add(new Issue("required", "identifier is required", "identifier"));
		} else if (identifier.length() > 50) {
			issues.add(new Issue("tooLong", "identifier is longer than 50 characters", "identifier"));
		} else if (!IDENTIFIER_RX.matcher(identifier).matches()) {
			issues.add(new Issue("invalid", "identifier may only hold letters, digits, space . _ / -", "identifier"));
		}
		StaffAccounts.Persona persona = null;
		if (blankToNull(v.persona) == null) {
			issues.add(new Issue("required", "persona (the login's role) is required", "persona"));
		} else {
			persona = StaffAccounts.persona(v.persona);
			if (persona == null) {
				issues.add(new Issue("roleNotAllowed", "persona must be one of " + StaffAccounts.PERSONAS.keySet()
				        + "; admin roles are never given here", "persona"));
			}
		}
		String category = staffName(v.category, "category", false, issues);
		String username = blankToNull(v.username);
		if (username != null) {
			username = username.toLowerCase(java.util.Locale.ROOT);
			if (!StaffAccounts.USERNAME_RX.matcher(username).matches()) {
				issues.add(new Issue("invalid",
				        "username: 3 to 50 of a-z 0-9 . _ - starting with a letter", "username"));
			}
		}
		String email = blankToNull(v.email);
		if (email != null && (email.length() > 255 || !EMAIL_RX.matcher(email).matches())) {
			issues.add(new Issue("invalid", "email is not an email address", "email"));
		}
		String phone = blankToNull(v.phone);
		if (phone != null && !PHONE_RX.matcher(phone).matches()) {
			issues.add(new Issue("invalid", "phone: 3 to 30 of digits, space ( ) - and a leading +", "phone"));
		}
		String providerRoleUuid = blankToNull(v.providerRole);
		if (providerRoleUuid != null && !UUID_RX.matcher(providerRoleUuid).matches()) {
			issues.add(new Issue("invalid", "providerRole must be a uuid", "providerRole"));
		}
		if (!issues.isEmpty()) {
			throw fail(issues);
		}
		CredentialingConfig cfg = requireConfig();
		ProviderAttributeType orderingType = attributeType(CredentialChecks.ORDERING_ATTRIBUTE_UUID);
		if (orderingType == null) {
			throw fail("notConfigured", null, "the Ordering Privileges provider attribute type is not set up"
			        + " (knowledgebase credentialing/attribute-types.json, loaded by kb-sync); a new staff member"
			        + " must start not credentialed");
		}
		if (!providersByIdentifier(identifier).isEmpty()) {
			throw fail("duplicateIdentifier", "identifier", "a staff member with identifier " + identifier
			        + " already exists (inactive ones count)");
		}
		if (username == null) {
			username = freeUsername(StaffAccounts.usernameBase(given, family));
		} else if (usernameTaken(username)) {
			String suggestion = freeUsername(StaffAccounts.usernameBase(given, family));
			throw staffFail("usernameTaken", "username", "the username " + username
			        + " is already used (retired logins count); try " + suggestion, null, suggestion);
		}
		org.openmrs.Role role = roleByUuid(persona.roleUuid);
		if (role == null || Boolean.TRUE.equals(role.getRetired())) {
			throw fail("roleNotAvailable", "persona", "the role " + persona.roleName
			        + " is not set up on this server (roles release)");
		}
		String adminWhy = StaffAccounts.adminClass(role);
		if (adminWhy != null) {
			throw fail("roleNotAllowed", "persona", "refused: " + adminWhy + "; admin roles are never given here");
		}
		org.openmrs.ProviderRole providerRole = null;
		if (providerRoleUuid != null) {
			providerRole = providerRoleByUuid(providerRoleUuid);
			if (providerRole == null || Boolean.TRUE.equals(providerRole.getRetired())) {
				throw fail("invalid", "providerRole", "unknown provider role");
			}
		}
		List<Provider> matches = new ArrayList<Provider>();
		for (Provider p : providersByName(given, family)) {
			Person per = p.getPerson();
			if (per != null && sameDayOrUnknown(per.getBirthdate(), v.birthdate, this)) {
				matches.add(p);
			}
		}
		NewStaff out = new NewStaff();
		if (!matches.isEmpty()) {
			if (!v.confirmDuplicate) {
				throw staffFail("possibleDuplicate", null, "possible duplicate: " + matches.size()
				        + " staff member(s) with the same name" + (v.birthdate == null ? "" : " and birth date")
				        + "; check them, then send confirmDuplicate true to add anyway", matches, null);
			}
			out.warnings.add(new Issue("possibleDuplicateConfirmed",
			        "added although a staff member with the same name exists (confirmed)", null));
		}
		org.openmrs.PersonAttributeType phoneType = phone == null ? null
		        : personAttributeType(PHONE_ATTRIBUTE_UUID, "Telephone Number");
		org.openmrs.PersonAttributeType emailType = email == null ? null
		        : personAttributeType(null, EMAIL_ATTRIBUTE_NAME);
		if (phone != null && phoneType == null) {
			out.warnings.add(new Issue("contactNotStored", "phone not stored: no Telephone Number person attribute",
			        "phone"));
		}
		if (email != null && emailType == null) {
			out.warnings.add(new Issue("contactNotStored", "email not stored: no Email person attribute", "email"));
		}

		// ── writes (1.9.4): one transaction in a core daemon thread (asSystem); a failure anywhere stores nothing ──
		final User me = currentUser();
		final StaffPlan plan = new StaffPlan();
		plan.uuid = uuid;
		plan.given = given;
		plan.middle = middle;
		plan.family = family;
		plan.gender = gender;
		plan.birthdate = v.birthdate;
		plan.identifier = identifier;
		plan.username = username;
		plan.persona = persona;
		plan.providerRoleUuid = providerRole == null ? null : providerRole.getUuid();
		plan.category = category != null ? category : persona.category;
		plan.phone = phoneType == null ? null : phone;
		plan.phoneTypeUuid = phoneType == null ? null : phoneType.getUuid();
		plan.email = emailType == null ? null : email;
		plan.emailTypeUuid = emailType == null ? null : emailType.getUuid();
		plan.statusTypeUuid = cfg.providerAttributes.get("credential_status");
		plan.approval = "joiner: added in credentialing by " + usernameOf(me) + " on " + today() + " (TASK-0088, persona "
		        + persona.key + ")";
		plan.password = newPassword();
		final NewStaffValues values = v;
		final NewStaff result = out;
		try {
			return asSystem(() -> storeStaff(plan, me, values, result));
		}
		catch (RuntimeException e) {
			throw storeFailure(e);
		}
	}

	/** The checked values of a new staff member, handed to {@link #storeStaff} (plain values and uuids only). */
	static final class StaffPlan {

		String uuid, given, middle, family, gender, identifier, username, providerRoleUuid, category, phone, phoneTypeUuid,
		        email, emailTypeUuid, statusTypeUuid, approval, password;

		LocalDate birthdate;

		StaffAccounts.Persona persona;
	}

	/** Contract code of a store that core (or the database) refused: nothing was stored. */
	public static final String CODE_SAVE_FAILED = "saveFailed";

	static final String SAVE_FAILED_MESSAGE = "the new staff member could not be saved on this server and nothing was"
	        + " stored; ask your system administrator to check the server log (TASK-0088)";

	static final String PASSWORD_REFUSED_MESSAGE = "this server's password rules (security.password* settings) refused"
	        + " the generated temporary password and nothing was stored; ask your system administrator (TASK-0088)";

	/**
	 * 1.9.4: a contract 400 ({@code agenticmrs.credentialing.saveFailed}) for anything core or the database refused
	 * while storing; the module's own 400s and 403s pass unchanged. The core text goes to the server log only (core
	 * messages never hold the password: createUser's password argument is excluded from core logging too).
	 */
	RuntimeException storeFailure(RuntimeException e) {
		if (e instanceof ValidationException || e instanceof APIAuthenticationException) {
			return e;
		}
		log.warn("add staff member: store refused, rolled back: {}: {}", e.getClass().getName(), e.getMessage());
		boolean password = false;
		for (Throwable t = e; t != null && !password; t = t.getCause() == t ? null : t.getCause()) {
			password = t instanceof org.openmrs.api.PasswordException;
		}
		return fail(CODE_SAVE_FAILED, null, password ? PASSWORD_REFUSED_MESSAGE : SAVE_FAILED_MESSAGE);
	}

	/**
	 * The writes of {@link #addStaff}, in the {@link #asSystem} block, one add at a time (BUG-0438): the checks that a concurrent add could break
	 * are made again here (client uuid, identifier, username, the role and its admin class), then person -> provider ->
	 * login -> history. Everything records the caller (creator of the person, its name / attributes, the provider, its
	 * attributes and the login; changedBy of every history row; the approval user property), never the daemon user.
	 */
	NewStaff storeStaff(StaffPlan plan, User caller, NewStaffValues values, NewStaff out) {
		lockStaffAdds(); // first statement of the transaction
		User me = sameUser(caller);
		Date now = nowDate();
		if (plan.uuid != null) {
			Provider existing = dao.getProvider(plan.uuid);
			if (existing != null) {
				return replay(existing, values);
			}
		}
		org.openmrs.Role role = roleByUuid(plan.persona.roleUuid);
		if (role == null || Boolean.TRUE.equals(role.getRetired())) {
			throw fail("roleNotAvailable", "persona", "the role " + plan.persona.roleName
			        + " is not set up on this server (roles release)");
		}
		// again inside the block: core skips its own "only a superuser may give a superuser role" check for a daemon
		String adminWhy = StaffAccounts.adminClass(role);
		if (adminWhy != null) {
			throw fail("roleNotAllowed", "persona", "refused: " + adminWhy + "; admin roles are never given here");
		}
		if (!providersByIdentifier(plan.identifier).isEmpty()) {
			throw fail("duplicateIdentifier", "identifier", "a staff member with identifier " + plan.identifier
			        + " already exists (inactive ones count)");
		}
		if (usernameTaken(plan.username)) {
			String suggestion = freeUsername(StaffAccounts.usernameBase(plan.given, plan.family));
			throw staffFail("usernameTaken", "username", "the username " + plan.username
			        + " is already used (retired logins count); try " + suggestion, null, suggestion);
		}
		ProviderAttributeType orderingType = attributeType(CredentialChecks.ORDERING_ATTRIBUTE_UUID);
		if (orderingType == null) {
			throw fail("notConfigured", null, "the Ordering Privileges provider attribute type is not set up");
		}
		org.openmrs.ProviderRole providerRole = plan.providerRoleUuid == null ? null
		        : providerRoleByUuid(plan.providerRoleUuid);
		if (plan.providerRoleUuid != null && providerRole == null) {
			throw fail("invalid", "providerRole", "unknown provider role");
		}

		Person person = new Person();
		person.setGender(plan.gender);
		person.setPersonCreator(me); // person.creator (Person maps its own creator column)
		person.setPersonDateCreated(now);
		PersonName name = new PersonName(plan.given, plan.middle, plan.family);
		name.setPreferred(true);
		name.setCreator(me);
		name.setDateCreated(now);
		person.addName(name);
		if (plan.birthdate != null) {
			person.setBirthdate(toDate(plan.birthdate));
			person.setBirthdateEstimated(false);
		}
		addContact(person, plan.phoneTypeUuid, plan.phone, me, now);
		addContact(person, plan.emailTypeUuid, plan.email, me, now);
		savePerson(person);

		Provider provider = new Provider();
		if (plan.uuid != null) {
			provider.setUuid(plan.uuid);
		}
		provider.setPerson(person);
		provider.setIdentifier(plan.identifier);
		provider.setProviderRole(providerRole);
		provider.setRetired(false);
		provider.setCreator(me);
		provider.setDateCreated(now);
		List<ProviderAttribute> attrs = new ArrayList<ProviderAttribute>();
		attrs.add(newAttribute(orderingType, CredentialChecks.PRIVILEGES_NOT_CREDENTIALED, me, now));
		ProviderAttributeType catType = attributeType(CATEGORY_ATTRIBUTE_UUID);
		if (catType != null) {
			attrs.add(newAttribute(catType, plan.category, me, now));
		}
		ProviderAttributeType statusType = plan.statusTypeUuid == null ? null : attributeType(plan.statusTypeUuid);
		if (statusType != null) {
			attrs.add(newAttribute(statusType, "pending", me, now));
		}
		for (ProviderAttribute a : attrs) {
			provider.addAttribute(a);
		}
		insertProvider(provider, attrs);

		User user = new User(person);
		user.setUsername(plan.username);
		user.setSystemId(newSystemId());
		user.addRole(role);
		user.setCreator(me);
		user.setDateCreated(now);
		user.setUserProperty(StaffAccounts.FORCE_PASSWORD_PROPERTY, "true");
		user.setUserProperty(StaffAccounts.APPROVAL_PROPERTY, plan.approval);
		createUser(user, plan.password, role);

		String fullName = name.getFullName();
		dao.addHistory(new CredentialHistory(HIST_PROVIDER, provider.getUuid(), provider, ACTION_CREATE, FIELD_IDENTIFIER,
		        null, plan.identifier, me, now));
		dao.addHistory(new CredentialHistory(HIST_PROVIDER, provider.getUuid(), provider, ACTION_CREATE, FIELD_NAME, null,
		        fullName, me, now));
		dao.addHistory(new CredentialHistory(HIST_PROVIDER, provider.getUuid(), provider, ACTION_CREATE, FIELD_CATEGORY,
		        null, plan.category, me, now));
		dao.addHistory(new CredentialHistory(HIST_PROVIDER, provider.getUuid(), provider, ACTION_CREATE, FIELD_USERNAME,
		        null, plan.username, me, now));
		dao.addHistory(new CredentialHistory(HIST_PROVIDER, provider.getUuid(), provider, ACTION_CREATE, FIELD_ROLE, null,
		        role.getRole(), me, now));
		providerHistory(provider, ACTION_ORDERING, FIELD_ORDERING, null, CredentialChecks.PRIVILEGES_NOT_CREDENTIALED,
		    NEW_STAFF_REASON, me);

		out.provider = provider;
		out.user = user;
		out.persona = plan.persona.key;
		out.temporaryPassword = plan.password;
		out.created = true;
		return out;
	}

	void addContact(Person person, String typeUuid, String value, User me, Date now) {
		if (typeUuid == null || value == null) {
			return;
		}
		org.openmrs.PersonAttributeType t = personAttributeType(typeUuid, null);
		if (t == null) {
			throw fail("notConfigured", null, "a contact person attribute type went away while saving");
		}
		org.openmrs.PersonAttribute a = new org.openmrs.PersonAttribute(t, value);
		a.setCreator(me);
		a.setDateCreated(now);
		person.addAttribute(a);
	}

	/** The caller as an object of the current session (the daemon block has its own session); else the same object. */
	protected User sameUser(User u) {
		if (u == null || u.getUserId() == null || !Daemon.isDaemonThread()) {
			return u;
		}
		User inSession = Context.getUserService().getUser(u.getUserId());
		return inSession != null ? inSession : u;
	}

	static final long SYSTEM_TIMEOUT_SECONDS = 120;

	private PlatformTransactionManager transactionManager;

	public void setTransactionManager(PlatformTransactionManager transactionManager) {
		this.transactionManager = transactionManager;
	}

	PlatformTransactionManager transactionManager() {
		return transactionManager != null ? transactionManager
		        : Context.getRegisteredComponent("transactionManager", PlatformTransactionManager.class);
	}

	/**
	 * 1.9.4 (TASK-0088): runs the add-staff writes in a core daemon thread ({@code Daemon.runInDaemonThread} with the
	 * module's token: own session, the daemon user) inside ONE transaction, and waits for it. Why: core 2.9's
	 * role-assignment guard ({@code RoleAssignments.missingPrivileges}, used by {@code UserServiceImpl.checkPrivileges}
	 * and by the flush-time {@code RoleWriteGuardListener}, which also requires Add Users / Edit Users) checks only the
	 * privileges the caller's own roles hold ({@code Context.hasPrivilege(p, false)}: proxy privileges do not count) and
	 * is skipped for daemon threads only. So no set of lent proxy privileges lets a credentialer create a login on 2.9.
	 * The person and provider are written in the same block because the login references the person (a separate
	 * transaction would wait on the request's uncommitted person row). The caller stays on every row (see
	 * {@link #storeStaff}). Errors come back unchanged (the cause of the daemon's failure); {@link #storeFailure} maps
	 * them. Already in a daemon thread: runs here.
	 */
	// SEC[P1|AUTHZ|SEC-1848]: 1.9.4: the add-staff writes (person, provider, login with ONE allow-listed persona role, history) run as the core daemon user (Daemon.runInDaemonThread + module token): core 2.9 skips its role-assignment guard (UserServiceImpl.checkPrivileges, RoleWriteGuardListener Add / Edit Users, superuser-role check) for daemon threads only, so the module's persona allow-list + StaffAccounts.adminClass (checked before and again inside the block) is the ONLY barrier between a Manage Credentials holder (non-admin) and any role; a bug there lets a credentialer mint any login. The block is limited to storeStaff (no caller code runs in it) and records the caller as creator / changedBy / approval. Before production: a core-sanctioned "delegated role assignment" privilege instead of the daemon (or an admin second approval that activates the login), temporary password out of band (not shown to the creator), an account-creation audit event (owner: security; roles / authentication = human approval)
	protected <T> T asSystem(Callable<T> work) {
		if (Daemon.isDaemonThread()) {
			return inTransaction(work);
		}
		DaemonToken token = EpisodesActivator.daemonToken();
		if (token == null) {
			log.error("add staff member: the module has no daemon token (module not started by core)");
			throw new APIException("no daemon token");
		}
		Future<T> f = Daemon.runInDaemonThread(() -> inTransaction(work), token);
		try {
			return f.get(SYSTEM_TIMEOUT_SECONDS, TimeUnit.SECONDS);
		}
		catch (ExecutionException e) {
			Throwable c = e.getCause();
			throw c instanceof RuntimeException ? (RuntimeException) c : new APIException("store failed", c);
		}
		catch (TimeoutException e) {
			// SEC[P3|AUDIT|SEC-1892]: 1.9.4: after 120 s the request answers saveFailed while the daemon block may still commit later; a retry with the same client uuid then replays (created false, no password shown). Acceptable for dev; before production: cancel / compensate (owner: schema)
			throw new APIException("store timed out", e);
		}
		catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			throw new APIException("store interrupted", e);
		}
	}

	protected <T> T inTransaction(Callable<T> work) {
		TransactionTemplate tx = new TransactionTemplate(transactionManager());
		tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRED);
		tx.setName("agenticmrs-add-staff");
		return tx.execute(status -> {
			try {
				return work.call();
			}
			catch (RuntimeException e) {
				throw e;
			}
			catch (Exception e) {
				throw new APIException("store failed", e);
			}
		});
	}

	/** The same client uuid again: the stored staff member, no password, nothing written. */
	NewStaff replay(Provider existing, NewStaffValues v) {
		String identifier = blankToNull(v.identifier);
		if (identifier == null || existing.getIdentifier() == null
		        || !identifier.equalsIgnoreCase(existing.getIdentifier())) {
			throw fail("uuidUsed", "uuid", "uuid already used by another staff member");
		}
		NewStaff out = new NewStaff();
		out.provider = existing;
		List<User> users = existing.getPerson() == null ? new ArrayList<User>() : usersOfPerson(existing.getPerson());
		out.user = users.isEmpty() ? null : users.get(0);
		if (out.user != null) {
			for (StaffAccounts.Persona p : StaffAccounts.PERSONAS.values()) {
				for (org.openmrs.Role r : out.user.getRoles()) {
					if (p.roleUuid.equals(r.getUuid())) {
						out.persona = p.key;
					}
				}
			}
		}
		out.created = false;
		return out;
	}

	@Override
	public String getPersona(Provider provider) {
		require(PRIV_VIEW);
		requireProvider(provider);
		return provider.getPerson() == null ? null : personaOf(usersOfPerson(provider.getPerson()));
	}

	/** The persona key when there is exactly one active login and its one role is a persona role; else null. */
	static String personaOf(List<User> logins) {
		User login = null;
		for (User u : logins) {
			if (Boolean.TRUE.equals(u.getRetired())) {
				continue;
			}
			if (login != null) {
				return null;
			}
			login = u;
		}
		if (login == null || login.getRoles() == null || login.getRoles().size() != 1) {
			return null;
		}
		String role = login.getRoles().iterator().next().getUuid();
		for (StaffAccounts.Persona p : StaffAccounts.PERSONAS.values()) {
			if (p.roleUuid.equals(role)) {
				return p.key;
			}
		}
		return null;
	}

	static StaffAddException staffFail(String code, String field, String message, List<Provider> duplicates,
	        String suggestion) {
		Errors errors = new MapBindingResult(new HashMap<String, Object>(), "staff");
		errors.reject(new Issue(code, message, field).fullCode(), message);
		return new StaffAddException(message, errors, duplicates, suggestion);
	}
}

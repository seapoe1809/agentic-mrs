/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import java.io.InputStream;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Map;

import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.annotation.Authorized;
import org.openmrs.api.OpenmrsService;
import org.openmrs.module.agenticmrsepisodes.credentialing.Credential;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialApplication;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialDocument;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialHistory;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialReference;
import org.springframework.transaction.annotation.Transactional;

/**
 * Staff credentialing (TASK-0077, ADR 0019), admin only for now: credentials (licence, DEA, certifications, NPI, ...),
 * applications, references (with the mailto: request link) and documents, the deterministic checks, the expiry status,
 * the alerts list and the Provider summary attributes. REST {@code /agenticmrs/credentialing/...}; contract in
 * harness/board/TASK-0077.md "REST contract".
 * <p>
 * Every method needs {@link #PRIV_VIEW}; every write also {@link #PRIV_MANAGE} (checked by @Authorized and again
 * inside the implementation). Rule failures = {@link org.openmrs.api.ValidationException} with one global error per
 * failed check (codes {@code agenticmrs.credentialing.*}). No AI path writes here: an AI extraction is stored only
 * with {@code accepted == true}, and it never changes a credential by itself.
 */
@Transactional
public interface CredentialingService extends OpenmrsService {

	String PRIV_VIEW = "AgenticMRS: View Credentials";

	String PRIV_MANAGE = "AgenticMRS: Manage Credentials";

	String GP_STORAGE_DIR = "agenticmrsepisodes.credentialing.storageDir";

	/**
	 * 1.8.3: last run of the daily expiry job, written by {@link #runExpiryJob}: {@code <yyyy-MM-ddTHH:mm:ss>
	 * <trigger> expired=<n> providers=<m>} (server-local time; counts only). The once-per-day guard reads its date.
	 */
	String GP_EXPIRY_LAST_RUN = "agenticmrsepisodes.credentialing.expiryLastRun";

	/** 1.8.3: run time of the daily expiry job when alerts.json has no {@code expiry_run_time} (server time). */
	String DEFAULT_EXPIRY_RUN_TIME = "01:30";

	/** 1.8.3: who started an expiry run. */
	String TRIGGER_SCHEDULED = "scheduled", TRIGGER_MANUAL = "manual", TRIGGER_LEGACY = "legacy-task";

	/** Default store folder under the OpenMRS application data directory. */
	String DEFAULT_STORE = "agenticmrs/credentials";

	String OWNER_CREDENTIAL = "credential", OWNER_APPLICATION = "application", OWNER_REFERENCE = "reference",
	        OWNER_PROVIDER = "provider";

	/** Values of a credential (the complete record: the REST layer merges a partial update first). */
	class CredentialValues extends CredentialChecks.Values {
	}

	class ApplicationValues {

		public String kind, organisation, status, notes;

		public LocalDate submittedOn, decisionOn, nextDueOn;
	}

	class ReferenceValues {

		public String refereeName, refereeRole, refereeEmail, refereePhone, relationship, status, notes;

		public LocalDate requestedOn, receivedOn;
	}

	/** A saved record and the warnings of its checks. */
	class Saved<T> {

		public final T record;

		public final boolean created;

		public final List<CredentialChecks.Issue> warnings = new ArrayList<CredentialChecks.Issue>();

		public Saved(T record, boolean created) {
			this.record = record;
			this.created = created;
		}
	}

	/** One alerts row: a credential expiring / expired or an application due. */
	class Alert {

		public String kind, level;

		public long daysLeft;

		public LocalDate dueOn;

		public Provider provider;

		public Credential credential;

		public CredentialApplication application;
	}

	/**
	 * 1.8.3: result of one expiry job call. {@code outcome}: {@code ran}, {@code alreadyRanToday} / {@code notDue}
	 * (scheduled guard, nothing changed) or {@code busy} (another run holds the lock, nothing changed).
	 */
	class ExpiryRun {

		public boolean ran;

		public String outcome, trigger, runTime, ranAt, previousRun;

		public int expired, providers;

		public static ExpiryRun busy(String trigger) {
			ExpiryRun r = new ExpiryRun();
			r.outcome = "busy";
			r.trigger = trigger;
			return r;
		}
	}

	/** The reference-request link (the server sends nothing). */
	class MailtoLink {

		public String href, to, subject, body, replyTo;
	}

	// ── TASK-0085 (ADR 0022): ordering privileges, set only by an administrator ──────────────────────────────

	/** History record kind and actions of the provider-level changes (agenticmrs_credential_history). */
	String HIST_PROVIDER = OWNER_PROVIDER, ACTION_ORDERING = "ordering", ACTION_DEACTIVATE = "deactivate",
	        ACTION_REACTIVATE = "reactivate", FIELD_ORDERING = "orderingPrivileges", FIELD_ACTIVE = "active",
	        FIELD_REASON = "reason";

	/** Max length of the reason of an ordering / deactivate / reactivate change. */
	int REASON_MAX = 255;

	/**
	 * A provider's ordering block: {@code state} = active | not_credentialed | deactivated ({@link CredentialChecks});
	 * reason / changedBy / changedAt of the change that set the current state (null when never changed here).
	 */
	class Ordering {

		public boolean canOrder;

		public String state, privileges, reason;

		public User changedBy;

		public Date changedAt;
	}

	/** A non-blocking licence / DEA notice for the signed-in clinician (never changes canOrder). */
	class Notice {

		public final String code;

		public final LocalDate date;

		public Notice(String code, LocalDate date) {
			this.code = code;
			this.date = date;
		}
	}

	/**
	 * GET /agenticmrs/ordering/status: the signed-in user's own state. {@code provider} = the provider the state is
	 * for (null and state {@value #STATE_NO_PROVIDER} when the user has no provider record).
	 */
	class OrderingStatus extends Ordering {

		public Provider provider;

		public final List<Notice> notices = new ArrayList<Notice>();
	}

	String STATE_NO_PROVIDER = "noProvider";

	// ── TASK-0088: add a staff member (person + login + provider) ────────────────────────────────────────────

	/** History action / fields of "Add staff member" (record kind provider). */
	String ACTION_CREATE = "create", FIELD_IDENTIFIER = "identifier", FIELD_NAME = "name", FIELD_CATEGORY = "category",
	        FIELD_USERNAME = "username", FIELD_ROLE = "role";

	/** Staff Category provider attribute type (knowledgebase/credentialing/attribute-types.json "category", min 1). */
	String CATEGORY_ATTRIBUTE_UUID = "a9e1c005-0000-4000-8000-000000000001";

	/** Stock person attribute type "Telephone Number" (O3 reference application). */
	String PHONE_ATTRIBUTE_UUID = "14d4f066-15f5-102d-96e4-000c29c2a5d7";

	/** Person attribute type name looked up for the optional email. */
	String EMAIL_ATTRIBUTE_NAME = "Email";

	/** The values of a new staff member (the REST layer parses; the service validates everything). */
	class NewStaffValues {

		public String uuid, givenName, middleName, familyName, gender, identifier, category, providerRole, persona,
		        username, email, phone;

		public java.time.LocalDate birthdate;

		public boolean confirmDuplicate;
	}

	/**
	 * Result of {@link #addStaff}: the provider, its person and login; {@code temporaryPassword} only on the call that
	 * created the login (a replay of the same client uuid returns null), {@code created} false on such a replay.
	 */
	class NewStaff {

		public Provider provider;

		public User user;

		public String persona, temporaryPassword;

		public boolean created;

		public final List<CredentialChecks.Issue> warnings = new ArrayList<CredentialChecks.Issue>();
	}

	/** A free username from the name (given.family, then given.family2 ...); never a retired one. */
	@Transactional(readOnly = true)
	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	String suggestUsername(String givenName, String familyName);

	String NOTICE_LICENCE_EXPIRED = "licenceExpired", NOTICE_LICENCE_EXPIRING = "licenceExpiring",
	        NOTICE_DEA_EXPIRED = "deaExpired", NOTICE_DEA_EXPIRING = "deaExpiring";

	// ── reads ────────────────────────────────────────────────────────────────────────────────────────────────

	/** The parsed knowledgebase configuration, or null when the global property is missing / invalid. */
	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	CredentialingConfig getConfig();

	/** Server today (the server's time zone). */
	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	LocalDate today();

	/** Non-retired providers, optionally filtered by name / identifier text. */
	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	List<Provider> getProviders(String query);

	/** TASK-0085: as {@link #getProviders(String)}; {@code includeInactive} adds retired (deactivated) providers. */
	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	List<Provider> getProviders(String query, boolean includeInactive);

	/** TASK-0085: the provider's ordering block (state + who / when / why it was last set here). */
	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	Ordering getOrdering(Provider provider);

	/**
	 * BUG-0435: the persona key ({@link StaffAccounts#PERSONAS}) of the staff member's login, or null when it can't be
	 * told for certain: no active login, several active logins, several roles, or a role that is not a persona role.
	 */
	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	String getPersona(Provider provider);

	/**
	 * TASK-0085: the signed-in user's own ordering state plus licence / DEA notices (never blocking). Any signed-in
	 * user; only their own provider record(s) are read.
	 */
	@Transactional(readOnly = true)
	@Authorized
	OrderingStatus getMyOrderingStatus();

	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	Provider getProvider(String uuid);

	/** The Provider summary attributes (license_number, ...; values as text / yyyy-MM-dd) of the configured types. */
	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	Map<String, String> getProviderSummary(Provider provider);

	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	Credential getCredential(String uuid);

	/** Non-voided; {@code provider} null = everybody's. */
	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	List<Credential> getCredentials(Provider provider);

	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	CredentialApplication getApplication(String uuid);

	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	List<CredentialApplication> getApplications(Provider provider);

	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	CredentialReference getReference(String uuid);

	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	List<CredentialReference> getReferences(Provider provider);

	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	CredentialDocument getDocument(String uuid);

	/** Non-voided documents of the provider; {@code ownerKind} / {@code ownerUuid} narrow to one record (optional). */
	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	List<CredentialDocument> getDocuments(Provider provider, String ownerKind, String ownerUuid);

	/** The stored bytes after the sha256 re-check. */
	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	byte[] readDocument(CredentialDocument document);

	/**
	 * SEC-1780 (1.8.2): the append-only change history of one record ({@code recordKind} credential | application |
	 * reference | document | provider (TASK-0085: ordering / deactivate / reactivate)), oldest first: field, old value, new value, who, when, action.
	 */
	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	List<CredentialHistory> getHistory(String recordKind, String recordUuid);

	/** Expiring / expired credentials and due applications (see the REST contract), soonest first. */
	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	List<Alert> getAlerts(Provider provider);

	/**
	 * The checks of a credential without saving: field rules, duplicate active record (excluding {@code excludeUuid}),
	 * DEA last-name initial, and holder name vs the provider when {@code holderName} is given (AI pre-fill).
	 */
	@Transactional(readOnly = true)
	@Authorized(PRIV_VIEW)
	CredentialChecks.Result checkCredential(Provider provider, CredentialValues values, String excludeUuid,
	        String holderName);

	// ── writes ───────────────────────────────────────────────────────────────────────────────────────────────

	/**
	 * Creates ({@code uuid} unknown or null; a client uuid is kept) or replaces the values of a credential. Errors =
	 * ValidationException; the same client uuid again for the same provider returns the stored record unchanged.
	 * A licence / NPI type then updates the Provider summary attributes.
	 */
	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	Saved<Credential> saveCredential(String uuid, Provider provider, CredentialValues values);

	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	Credential voidCredential(String uuid, String reason);

	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	Saved<CredentialApplication> saveApplication(String uuid, Provider provider, ApplicationValues values);

	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	CredentialApplication voidApplication(String uuid, String reason);

	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	Saved<CredentialReference> saveReference(String uuid, Provider provider, ReferenceValues values);

	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	CredentialReference voidReference(String uuid, String reason);

	/** Status requested + requested on {@code sentOn} (default today); only after the user confirmed sending. */
	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	CredentialReference markReferenceRequested(String uuid, LocalDate sentOn);

	/** The mailto: link for a reference (knowledgebase template); saves nothing. */
	@Transactional(readOnly = true)
	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	MailtoLink referenceMailto(String uuid);

	/**
	 * Throws APIAuthenticationException (401 not signed in / 403 without the privileges) unless the user may write
	 * credentialing records. The upload controller calls it before it touches the multipart body (1.8.1).
	 */
	@Transactional(readOnly = true)
	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	void checkCanManage();

	/**
	 * Stores a document: magic-byte type check, size limit, sha256, file under the store, row. {@code ownerKind} =
	 * credential | application | reference | null (the provider's file); the owner must be the same provider's.
	 * A reference-owned document (a letter) also marks that reference received, received on today, in the same
	 * transaction (an already received reference keeps its date).
	 */
	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	Saved<CredentialDocument> storeDocument(Provider provider, String ownerKind, String ownerUuid, String title,
	        String fileName, InputStream content);

	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	CredentialDocument voidDocument(String uuid, String reason);

	/**
	 * Stores the AI extraction the user accepted ({@code accepted} must be TRUE; else 400 extractionNotAccepted).
	 * {@code fields} keys: type, number, holderName, issuingAuthority, jurisdiction, issuedOn, expiresOn, deaSchedules;
	 * {@code confidence}: same keys, 0..1. 1.8.2 (SEC-1784): the server decides which suggestions were kept: a field
	 * counts as kept only when its value equals the saved credential the document belongs to (holderName: matches the
	 * staff member's name); the others are recorded as not kept, never stored as accepted. {@code gatewaySha256} = the
	 * sha256 the ai-gateway returned for the file it read; when given it must equal the stored document's sha256
	 * (else 400 extractionInvalid), and it is kept in the record.
	 */
	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	CredentialDocument acceptExtraction(String documentUuid, Boolean accepted, String engine, String model,
	        Map<String, Object> fields, Map<String, Object> confidence, String gatewaySha256);

	/**
	 * 1.8.4 (SEC-1784): as above, with the ai-gateway's signed receipt ({@link ExtractionReceipt}). When a receipt key is
	 * configured ({@link ExtractionReceipt#KEY_PROPERTY} / {@link ExtractionReceipt#KEY_ENV}), the receipt is required
	 * and must verify for this document's sha256 (else 400 extractionUnsigned / extractionInvalid); engine, model and
	 * sha256 are then taken from the receipt, and the record says {@code provenance: gateway-signed}. Without a key the
	 * record says {@code provenance: client-asserted} (dev).
	 */
	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	CredentialDocument acceptExtraction(String documentUuid, Boolean accepted, String engine, String model,
	        Map<String, Object> fields, Map<String, Object> confidence, String gatewaySha256, ExtractionReceipt receipt);

	/**
	 * Nightly task: active / pending credentials past expiry become expired; their providers' summary attributes are
	 * re-synced. Returns the number of credentials changed.
	 */
	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	int runExpiryUpdate();

	/**
	 * TASK-0085: sets the provider's Ordering Privileges ({@code credentialed | not_credentialed}) with a reason
	 * (1..{@value #REASON_MAX}); history rows {@code ordering / orderingPrivileges} + {@code reason}. The same value again
	 * = no write, no history. 400 selfChange for the admin's own provider, notConfigured without the attribute type.
	 */
	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	Ordering setOrderingPrivileges(Provider provider, String privileges, String reason);

	/** TASK-0085: retires the provider (core retire, reason) = Deactivated; history {@code deactivate / active}. */
	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	Ordering deactivateProvider(Provider provider, String reason);

	/** TASK-0085: unretires the provider; history {@code reactivate / active} with the reason. */
	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	Ordering reactivateProvider(Provider provider, String reason);

	/**
	 * TASK-0088: one transaction: a person (names, gender, optional birth date / phone / email), a login (username,
	 * server-made temporary password, forced change at first sign-in, exactly one persona role from
	 * {@link StaffAccounts#PERSONAS}, never admin-class) and a provider (identifier, Staff Category, Ordering Privileges
	 * {@code not_credentialed}, Credential Status {@code pending}, optional core provider role), plus history rows
	 * (kind provider). 400 {@code agenticmrs.credentialing.*}: required, invalid, tooLong, duplicateIdentifier,
	 * usernameTaken (with a suggestion), roleNotAllowed, roleNotAvailable, possibleDuplicate (same name and birth date,
	 * or one of them has no birth date; with the matches; {@code confirmDuplicate} adds anyway), notConfigured,
	 * uuidUsed. The same client uuid again returns the stored staff member, no password.
	 */
	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	NewStaff addStaff(NewStaffValues values);

	/**
	 * 1.8.3: the daily expiry job (module-owned schedule, {@link CredentialExpiryRunner}). Without {@code force} it runs
	 * only when the server-local time is at or past the run time ({@code expiry_run_time} or
	 * {@link #DEFAULT_EXPIRY_RUN_TIME}) and {@link #GP_EXPIRY_LAST_RUN} holds no run of today; {@code force} (admin
	 * run-now) skips that guard. A run = {@link #runExpiryUpdate} + the last-run record, in the caller's transaction.
	 */
	@Authorized(value = { PRIV_VIEW, PRIV_MANAGE }, requireAll = true)
	ExpiryRun runExpiryJob(String trigger, boolean force);
}

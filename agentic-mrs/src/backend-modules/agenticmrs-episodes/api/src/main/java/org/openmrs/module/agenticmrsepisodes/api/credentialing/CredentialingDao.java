/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import java.util.Arrays;
import java.util.Collection;
import java.util.Date;
import java.util.List;

import org.hibernate.Query;
import org.openmrs.Provider;
import org.openmrs.api.db.hibernate.DbSessionFactory;
import org.openmrs.module.agenticmrsepisodes.credentialing.Credential;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialApplication;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialDocument;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialHistory;
import org.openmrs.module.agenticmrsepisodes.credentialing.CredentialReference;

/** Hibernate DAO for the agenticmrs_credential* tables (TASK-0077). Fixed HQL, bound values only. */
public class CredentialingDao {

	static final String PROVIDERS_HQL = "from Provider p where p.retired = false order by p.providerId";

	static final String PROVIDERS_Q_HQL = "select distinct p from Provider p left join p.person per left join per.names n"
	        + " where p.retired = false and (lower(p.identifier) like :q or lower(p.name) like :q"
	        + " or lower(n.givenName) like :q or lower(n.familyName) like :q) order by p.providerId";

	static final String CRED_BY_PROVIDER_HQL = "from Credential c where c.voided = false and c.provider = :p"
	        + " order by c.expiresOn desc, c.id desc";

	static final String CRED_ALL_HQL = "from Credential c where c.voided = false order by c.id";

	static final String CRED_DUE_HQL = "from Credential c where c.voided = false and c.status in (:st)"
	        + " and c.expiresOn is not null and c.expiresOn >= :from and c.expiresOn <= :to order by c.expiresOn";

	static final String CRED_PAST_HQL = "from Credential c where c.voided = false and c.status in ('active', 'pending')"
	        + " and c.expiresOn is not null and c.expiresOn < :today";

	static final String APP_BY_PROVIDER_HQL = "from CredentialApplication a where a.voided = false and a.provider = :p"
	        + " order by a.id desc";

	static final String APP_ALL_HQL = "from CredentialApplication a where a.voided = false order by a.id";

	static final String APP_DUE_HQL = "from CredentialApplication a where a.voided = false"
	        + " and a.status not in ('denied', 'withdrawn') and a.nextDueOn is not null and a.nextDueOn >= :from"
	        + " and a.nextDueOn <= :to order by a.nextDueOn";

	static final String REF_BY_PROVIDER_HQL = "from CredentialReference r where r.voided = false and r.provider = :p"
	        + " order by r.id desc";

	static final String REF_ALL_HQL = "from CredentialReference r where r.voided = false order by r.id";

	static final String DOC_BY_PROVIDER_HQL = "from CredentialDocument d where d.voided = false and d.provider = :p"
	        + " order by d.id desc";

	static final String DOC_ALL_HQL = "from CredentialDocument d where d.voided = false order by d.id";

	static final String DOC_BY_SHA_HQL = "from CredentialDocument d where d.voided = false and d.provider = :p"
	        + " and d.sha256 = :s";

	static final String HISTORY_HQL = "from CredentialHistory h where h.recordKind = :k and h.recordUuid = :u"
	        + " order by h.changedAt, h.id";

	private DbSessionFactory sessionFactory;

	public void setSessionFactory(DbSessionFactory sessionFactory) {
		this.sessionFactory = sessionFactory;
	}

	Query q(String hql) {
		return sessionFactory.getCurrentSession().createQuery(hql);
	}

	@SuppressWarnings("unchecked")
	<T> T byUuid(Class<T> c, String uuid) {
		return (T) sessionFactory.getCurrentSession().createQuery("from " + c.getSimpleName() + " x where x.uuid = :u")
		        .setParameter("u", uuid).uniqueResult();
	}

	public Provider getProvider(String uuid) {
		return byUuid(Provider.class, uuid);
	}

	@SuppressWarnings("unchecked")
	public List<Provider> getProviders(String query) {
		if (query == null) {
			return q(PROVIDERS_HQL).list();
		}
		String like = "%" + query.toLowerCase().replace("\\", "").replace("%", "").replace("_", "") + "%";
		return q(PROVIDERS_Q_HQL).setParameter("q", like).list();
	}

	public Credential getCredential(String uuid) {
		return byUuid(Credential.class, uuid);
	}

	@SuppressWarnings("unchecked")
	public List<Credential> getCredentials(Provider p) {
		return p == null ? q(CRED_ALL_HQL).list() : q(CRED_BY_PROVIDER_HQL).setParameter("p", p).list();
	}

	/** Non-voided credentials of the given stored statuses expiring between {@code from} and {@code to}. */
	@SuppressWarnings("unchecked")
	public List<Credential> getCredentialsDue(Collection<String> statuses, Date from, Date to) {
		return q(CRED_DUE_HQL).setParameterList("st", statuses).setParameter("from", from).setParameter("to", to).list();
	}

	@SuppressWarnings("unchecked")
	public List<Credential> getCredentialsPastExpiry(Date today) {
		return q(CRED_PAST_HQL).setParameter("today", today).list();
	}

	public CredentialApplication getApplication(String uuid) {
		return byUuid(CredentialApplication.class, uuid);
	}

	@SuppressWarnings("unchecked")
	public List<CredentialApplication> getApplications(Provider p) {
		return p == null ? q(APP_ALL_HQL).list() : q(APP_BY_PROVIDER_HQL).setParameter("p", p).list();
	}

	@SuppressWarnings("unchecked")
	public List<CredentialApplication> getApplicationsDue(Date from, Date to) {
		return q(APP_DUE_HQL).setParameter("from", from).setParameter("to", to).list();
	}

	public CredentialReference getReference(String uuid) {
		return byUuid(CredentialReference.class, uuid);
	}

	@SuppressWarnings("unchecked")
	public List<CredentialReference> getReferences(Provider p) {
		return p == null ? q(REF_ALL_HQL).list() : q(REF_BY_PROVIDER_HQL).setParameter("p", p).list();
	}

	public CredentialDocument getDocument(String uuid) {
		return byUuid(CredentialDocument.class, uuid);
	}

	@SuppressWarnings("unchecked")
	public List<CredentialDocument> getDocuments(Provider p) {
		return p == null ? q(DOC_ALL_HQL).list() : q(DOC_BY_PROVIDER_HQL).setParameter("p", p).list();
	}

	@SuppressWarnings("unchecked")
	public List<CredentialDocument> getDocumentsBySha(Provider p, String sha256) {
		return q(DOC_BY_SHA_HQL).setParameter("p", p).setParameter("s", sha256).list();
	}

	/** Saves in the caller's transaction and flushes (constraint errors surface inside the service call). */
	public <T> T save(T entity) {
		sessionFactory.getCurrentSession().saveOrUpdate(entity);
		sessionFactory.getCurrentSession().flush();
		return entity;
	}

	/** SEC-1780: append only (insert; the module never updates or deletes a history row). */
	public void addHistory(CredentialHistory h) {
		sessionFactory.getCurrentSession().save(h);
	}

	@SuppressWarnings("unchecked")
	public List<CredentialHistory> getHistory(String recordKind, String recordUuid) {
		return q(HISTORY_HQL).setParameter("k", recordKind).setParameter("u", recordUuid).list();
	}

	static final List<String> ALERT_STATUSES = Arrays.asList("active", "pending", "expired");

	// ── TASK-0088: add staff member (duplicate / username checks; retired rows count) ──────────────────────────

	static final String PROVIDER_BY_IDENTIFIER_HQL = "from Provider p where lower(p.identifier) = :i order by p.providerId";

	static final String PROVIDER_BY_NAME_HQL = "select distinct p from Provider p join p.person per join per.names n"
	        + " where n.voided = false and lower(n.givenName) = :g and lower(n.familyName) = :f order by p.providerId";

	static final String USERNAME_COUNT_HQL = "select count(u) from User u where lower(u.username) = :u"
	        + " or lower(u.systemId) = :u";

	static final String USERS_OF_PERSON_HQL = "from User u where u.person = :p order by u.userId";

	/** Providers (retired too) whose identifier equals {@code identifier}, case-insensitive. */
	@SuppressWarnings("unchecked")
	public List<Provider> getProvidersByIdentifier(String identifier) {
		return q(PROVIDER_BY_IDENTIFIER_HQL).setParameter("i", identifier.toLowerCase()).list();
	}

	/** Providers (retired too) whose person has a non-voided name with this given and family name (case-insensitive). */
	@SuppressWarnings("unchecked")
	public List<Provider> getProvidersByName(String given, String family) {
		return q(PROVIDER_BY_NAME_HQL).setParameter("g", given.toLowerCase()).setParameter("f", family.toLowerCase())
		        .list();
	}

	/** True when any user (retired too) has this username or system id (usernames are never reused). */
	public boolean isUsernameTaken(String username) {
		Number n = (Number) q(USERNAME_COUNT_HQL).setParameter("u", username.toLowerCase()).uniqueResult();
		return n != null && n.longValue() > 0;
	}

	static final String STAFF_ADD_LOCK_SQL = "select property from global_property where property = :p for update";

	static final String MAX_USER_ID_HQL = "select max(u.userId) from User u";

	/**
	 * BUG-0438: one add-staff transaction at a time, on every server node that shares this database: a row lock on the
	 * module's credentialing setting, held until the transaction ends. users.system_id, users.username and
	 * provider.identifier have no unique key in core, so "check, then insert" is only safe one after the other. Must be
	 * the first statement of the transaction: the checks after it then see what the previous holder committed.
	 *
	 * @return false when the row does not exist (nothing is locked then)
	 */
	public boolean lockStaffAdds() {
		return !sessionFactory.getCurrentSession().createSQLQuery(STAFF_ADD_LOCK_SQL)
		        .setParameter("p", CredentialingConfig.GP).list().isEmpty();
	}

	/** The highest user id, 0 when there is none. */
	public int getMaxUserId() {
		Number n = (Number) q(MAX_USER_ID_HQL).uniqueResult();
		return n == null ? 0 : n.intValue();
	}

	@SuppressWarnings("unchecked")
	public List<org.openmrs.User> getUsersOfPerson(org.openmrs.Person person) {
		return q(USERS_OF_PERSON_HQL).setParameter("p", person).list();
	}
}

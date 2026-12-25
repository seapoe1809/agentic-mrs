/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.credentialing;

import java.util.Date;

import javax.persistence.Column;
import javax.persistence.Entity;
import javax.persistence.GeneratedValue;
import javax.persistence.GenerationType;
import javax.persistence.Id;
import javax.persistence.JoinColumn;
import javax.persistence.ManyToOne;
import javax.persistence.Table;

import org.openmrs.BaseOpenmrsData;
import org.openmrs.Provider;
import org.openmrs.User;

/**
 * A stored credential document (TASK-0077): a PDF / JPEG / PNG (type checked by magic bytes, at most 10 MB) of a
 * licence, DEA certificate, insurance face sheet or reference letter. Always belongs to a {@link #provider}; at most one
 * of {@link #credential} / {@link #application} / {@link #reference} names the record it supports (none = the
 * provider's general file). {@link #storagePath} is relative to the credential store folder (GP
 * agenticmrsepisodes.credentialing.storageDir, default agenticmrs/credentials under the application data directory)
 * and is never sent to clients; {@link #sha256} is re-checked on every download. {@link #extractionJson} is an AI
 * suggestion (ai-gateway /v1/credential-extract) stored only after the user accepted it ({@link #extractionAccepted}).
 * Classification PII. Void only (the file stays).
 */
@Entity
@Table(name = "agenticmrs_credential_document")
public class CredentialDocument extends BaseOpenmrsData {

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	@Column(name = "credential_document_id")
	private Integer id;

	@ManyToOne(optional = false)
	@JoinColumn(name = "provider_id", nullable = false)
	private Provider provider;

	@ManyToOne
	@JoinColumn(name = "credential_id")
	private Credential credential;

	@ManyToOne
	@JoinColumn(name = "application_id")
	private CredentialApplication application;

	@ManyToOne
	@JoinColumn(name = "reference_id")
	private CredentialReference reference;

	@Column(name = "title", length = 255)
	private String title;

	@Column(name = "file_name", nullable = false, length = 255)
	private String fileName;

	@Column(name = "mime_type", nullable = false, length = 50)
	private String mimeType;

	@Column(name = "size_bytes", nullable = false)
	private Long sizeBytes;

	@Column(name = "sha256", nullable = false, length = 64)
	private String sha256;

	@Column(name = "storage_path", nullable = false, length = 512)
	private String storagePath;

	@Column(name = "extraction_json", length = 65535)
	private String extractionJson;

	@Column(name = "extraction_engine", length = 100)
	private String extractionEngine;

	@Column(name = "extraction_model", length = 100)
	private String extractionModel;

	@Column(name = "extraction_accepted")
	private Boolean extractionAccepted;

	@ManyToOne
	@JoinColumn(name = "extraction_accepted_by")
	private User extractionAcceptedBy;

	@Column(name = "extraction_date")
	private Date extractionDate;

	@Override
	public Integer getId() {
		return id;
	}

	@Override
	public void setId(Integer id) {
		this.id = id;
	}

	public Provider getProvider() {
		return provider;
	}

	public void setProvider(Provider provider) {
		this.provider = provider;
	}

	public Credential getCredential() {
		return credential;
	}

	public void setCredential(Credential credential) {
		this.credential = credential;
	}

	public CredentialApplication getApplication() {
		return application;
	}

	public void setApplication(CredentialApplication application) {
		this.application = application;
	}

	public CredentialReference getReference() {
		return reference;
	}

	public void setReference(CredentialReference reference) {
		this.reference = reference;
	}

	public String getTitle() {
		return title;
	}

	public void setTitle(String title) {
		this.title = title;
	}

	public String getFileName() {
		return fileName;
	}

	public void setFileName(String fileName) {
		this.fileName = fileName;
	}

	public String getMimeType() {
		return mimeType;
	}

	public void setMimeType(String mimeType) {
		this.mimeType = mimeType;
	}

	public Long getSizeBytes() {
		return sizeBytes;
	}

	public void setSizeBytes(Long sizeBytes) {
		this.sizeBytes = sizeBytes;
	}

	public String getSha256() {
		return sha256;
	}

	public void setSha256(String sha256) {
		this.sha256 = sha256;
	}

	public String getStoragePath() {
		return storagePath;
	}

	public void setStoragePath(String storagePath) {
		this.storagePath = storagePath;
	}

	public String getExtractionJson() {
		return extractionJson;
	}

	public void setExtractionJson(String extractionJson) {
		this.extractionJson = extractionJson;
	}

	public String getExtractionEngine() {
		return extractionEngine;
	}

	public void setExtractionEngine(String extractionEngine) {
		this.extractionEngine = extractionEngine;
	}

	public String getExtractionModel() {
		return extractionModel;
	}

	public void setExtractionModel(String extractionModel) {
		this.extractionModel = extractionModel;
	}

	public Boolean getExtractionAccepted() {
		return extractionAccepted;
	}

	public void setExtractionAccepted(Boolean extractionAccepted) {
		this.extractionAccepted = extractionAccepted;
	}

	public User getExtractionAcceptedBy() {
		return extractionAcceptedBy;
	}

	public void setExtractionAcceptedBy(User extractionAcceptedBy) {
		this.extractionAcceptedBy = extractionAcceptedBy;
	}

	public Date getExtractionDate() {
		return extractionDate;
	}

	public void setExtractionDate(Date extractionDate) {
		this.extractionDate = extractionDate;
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes;

import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.List;

import javax.persistence.Column;
import javax.persistence.Entity;
import javax.persistence.GeneratedValue;
import javax.persistence.GenerationType;
import javax.persistence.Id;
import javax.persistence.JoinColumn;
import javax.persistence.ManyToOne;
import javax.persistence.Table;

import org.openmrs.BaseOpenmrsData;
import org.openmrs.Concept;
import org.openmrs.Encounter;
import org.openmrs.Patient;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.Visit;

/**
 * An internal consult (TASK-0072, PERSONAS.md §9, ADR 0017): a requester asks a SERVICE (a member concept of the
 * consult-services concept set, knowledgebase {@code clinical/consult-services.json}) or a named CONSULTANT (a
 * provider whose user holds "AgenticMRS: Respond To Consults") to see a patient, with a question and an urgency.
 * <p>
 * {@link #assignee} is who owns it now: the consultant from the start, or for a service consult nobody until a
 * service member accepts it (then that member). The answer is a normal note encounter saved by the consultant
 * through POST /encounter (the visit-note path, so the mid-level supervisor rule applies), linked here as
 * {@link #responseEncounter}. Every transition is also a row in {@link ConsultEvent} (append only).
 * <p>
 * PHI: patient, question, context note, decline reason, the response encounter link.
 */
@Entity
@Table(name = "agenticmrs_consult")
public class Consult extends BaseOpenmrsData {

	public static final String REQUESTED = "REQUESTED";

	public static final String ACCEPTED = "ACCEPTED";

	public static final String DECLINED = "DECLINED";

	public static final String ANSWERED = "ANSWERED";

	public static final String CLOSED = "CLOSED";

	public static final String WITHDRAWN = "WITHDRAWN";

	public static final List<String> STATUSES = Collections
	        .unmodifiableList(Arrays.asList(REQUESTED, ACCEPTED, DECLINED, ANSWERED, CLOSED, WITHDRAWN));

	public static final String ROUTINE = "ROUTINE";

	public static final String URGENT = "URGENT";

	public static final String EMERGENCY = "EMERGENCY";

	/** FHIR ServiceRequest.priority: routine / urgent / stat (ADR 0017). */
	public static final List<String> URGENCIES = Collections.unmodifiableList(Arrays.asList(ROUTINE, URGENT, EMERGENCY));

	public static final int QUESTION_MAX = 2048;

	public static final int REASON_MAX = 1024;

	@Id
	@GeneratedValue(strategy = GenerationType.IDENTITY)
	@Column(name = "consult_id")
	private Integer id;

	@ManyToOne(optional = false)
	@JoinColumn(name = "patient_id", nullable = false)
	private Patient patient;

	@ManyToOne
	@JoinColumn(name = "visit_id")
	private Visit visit;

	@ManyToOne(optional = false)
	@JoinColumn(name = "requested_by", nullable = false)
	private User requestedBy;

	@ManyToOne(optional = false)
	@JoinColumn(name = "requester_provider_id", nullable = false)
	private Provider requesterProvider;

	/** Target = a service (exactly one of service / consultant is set). */
	@ManyToOne
	@JoinColumn(name = "service_concept_id")
	private Concept serviceConcept;

	/** Target = a named colleague (eligible at request time). */
	@ManyToOne
	@JoinColumn(name = "consultant_provider_id")
	private Provider consultant;

	/** Who owns it now: the consultant, or the service member who accepted it; null = waiting in the service queue. */
	@ManyToOne
	@JoinColumn(name = "assignee_provider_id")
	private Provider assignee;

	@Column(name = "question", nullable = false, length = QUESTION_MAX)
	private String question;

	@Column(name = "urgency", nullable = false, length = 20)
	private String urgency = ROUTINE;

	@Column(name = "context_note", length = QUESTION_MAX)
	private String contextNote;

	@Column(name = "status", nullable = false, length = 20)
	private String status = REQUESTED;

	@Column(name = "date_requested", nullable = false)
	private Date dateRequested;

	@Column(name = "date_accepted")
	private Date dateAccepted;

	@ManyToOne
	@JoinColumn(name = "accepted_by")
	private User acceptedBy;

	@Column(name = "decline_reason", length = REASON_MAX)
	private String declineReason;

	@Column(name = "date_answered")
	private Date dateAnswered;

	@ManyToOne
	@JoinColumn(name = "answered_by")
	private User answeredBy;

	@ManyToOne
	@JoinColumn(name = "response_encounter_id")
	private Encounter responseEncounter;

	/** When it left the open lists: CLOSED, DECLINED or WITHDRAWN (the event row says which). */
	@Column(name = "date_closed")
	private Date dateClosed;

	@ManyToOne
	@JoinColumn(name = "closed_by")
	private User closedBy;

	@Override
	public Integer getId() {
		return id;
	}

	@Override
	public void setId(Integer id) {
		this.id = id;
	}

	public Patient getPatient() {
		return patient;
	}

	public void setPatient(Patient patient) {
		this.patient = patient;
	}

	public Visit getVisit() {
		return visit;
	}

	public void setVisit(Visit visit) {
		this.visit = visit;
	}

	public User getRequestedBy() {
		return requestedBy;
	}

	public void setRequestedBy(User requestedBy) {
		this.requestedBy = requestedBy;
	}

	public Provider getRequesterProvider() {
		return requesterProvider;
	}

	public void setRequesterProvider(Provider requesterProvider) {
		this.requesterProvider = requesterProvider;
	}

	public Concept getServiceConcept() {
		return serviceConcept;
	}

	public void setServiceConcept(Concept serviceConcept) {
		this.serviceConcept = serviceConcept;
	}

	public Provider getConsultant() {
		return consultant;
	}

	public void setConsultant(Provider consultant) {
		this.consultant = consultant;
	}

	public Provider getAssignee() {
		return assignee;
	}

	public void setAssignee(Provider assignee) {
		this.assignee = assignee;
	}

	public String getQuestion() {
		return question;
	}

	public void setQuestion(String question) {
		this.question = question;
	}

	public String getUrgency() {
		return urgency;
	}

	public void setUrgency(String urgency) {
		this.urgency = urgency;
	}

	public String getContextNote() {
		return contextNote;
	}

	public void setContextNote(String contextNote) {
		this.contextNote = contextNote;
	}

	public String getStatus() {
		return status;
	}

	public void setStatus(String status) {
		this.status = status;
	}

	public Date getDateRequested() {
		return dateRequested;
	}

	public void setDateRequested(Date dateRequested) {
		this.dateRequested = dateRequested;
	}

	public Date getDateAccepted() {
		return dateAccepted;
	}

	public void setDateAccepted(Date dateAccepted) {
		this.dateAccepted = dateAccepted;
	}

	public User getAcceptedBy() {
		return acceptedBy;
	}

	public void setAcceptedBy(User acceptedBy) {
		this.acceptedBy = acceptedBy;
	}

	public String getDeclineReason() {
		return declineReason;
	}

	public void setDeclineReason(String declineReason) {
		this.declineReason = declineReason;
	}

	public Date getDateAnswered() {
		return dateAnswered;
	}

	public void setDateAnswered(Date dateAnswered) {
		this.dateAnswered = dateAnswered;
	}

	public User getAnsweredBy() {
		return answeredBy;
	}

	public void setAnsweredBy(User answeredBy) {
		this.answeredBy = answeredBy;
	}

	public Encounter getResponseEncounter() {
		return responseEncounter;
	}

	public void setResponseEncounter(Encounter responseEncounter) {
		this.responseEncounter = responseEncounter;
	}

	public Date getDateClosed() {
		return dateClosed;
	}

	public void setDateClosed(Date dateClosed) {
		this.dateClosed = dateClosed;
	}

	public User getClosedBy() {
		return closedBy;
	}

	public void setClosedBy(User closedBy) {
		this.closedBy = closedBy;
	}
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.resource;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.openmrs.Concept;
import org.openmrs.Drug;
import org.openmrs.Order;
import org.openmrs.Patient;
import org.openmrs.Visit;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.APIException;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.MedReview;
import org.openmrs.module.agenticmrsepisodes.MedReviewItem;
import org.openmrs.module.agenticmrsepisodes.api.MedReviewService;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.RequestContext;
import org.openmrs.module.webservices.rest.web.RestConstants;
import org.openmrs.module.webservices.rest.web.annotation.PropertyGetter;
import org.openmrs.module.webservices.rest.web.annotation.PropertySetter;
import org.openmrs.module.webservices.rest.web.annotation.Resource;
import org.openmrs.module.webservices.rest.web.representation.CustomRepresentation;
import org.openmrs.module.webservices.rest.web.representation.FullRepresentation;
import org.openmrs.module.webservices.rest.web.representation.Representation;
import org.openmrs.module.webservices.rest.web.resource.impl.AlreadyPaged;
import org.openmrs.module.webservices.rest.web.resource.impl.DataDelegatingCrudResource;
import org.openmrs.module.webservices.rest.web.resource.impl.DelegatingResourceDescription;
import org.openmrs.module.webservices.rest.web.resource.impl.NeedsPaging;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ResourceDoesNotSupportOperationException;
import org.openmrs.module.webservices.rest.web.response.ResponseException;

/**
 * REST: /ws/rest/v1/agenticmrs/medreview (TASK-0041 item 5, ADR 0009 amendment 2026-12-10b). Medicine reconciliation at a
 * visit: POST {patient, visit?, encounter?, note?, items:[{order | drug/concept/medicineName, status, source?, doseText?,
 * prescriber?, note?}]} records a review as the logged-in user, now; GET ?patient=[&visit=] newest first (DB paging,
 * includeAll); DELETE voids. Reviews are not edited (POST /{uuid} = 400).
 */
@Resource(name = RestConstants.VERSION_1 + "/agenticmrs/medreview", supportedClass = MedReview.class,
        supportedOpenmrsVersions = { "2.0.* - 9.*" })
public class MedReviewResource extends DataDelegatingCrudResource<MedReview> {

	static final String USER_REP = "(uuid,display,person:(uuid,display))";

	static final String REF_REP = "(uuid,display)";

	protected MedReviewService service() {
		return Context.getService(MedReviewService.class);
	}

	@Override
	public MedReview getByUniqueId(String uuid) {
		return service().getReviewByUuid(uuid);
	}

	@Override
	public MedReview newDelegate() {
		return new MedReview();
	}

	@Override
	public MedReview save(MedReview delegate) {
		if (delegate.getId() != null) {
			Context.refreshEntity(delegate);
			throw new IllegalRequestException(
			        "a saved review is not edited; save a new review (or DELETE this one and save a new one)");
		}
		try {
			return service().saveReview(delegate);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	@Override
	protected void delete(MedReview delegate, String reason, RequestContext context) throws ResponseException {
		service().voidReview(delegate, reason == null || reason.trim().isEmpty() ? "voided" : reason);
	}

	@Override
	public void purge(MedReview delegate, RequestContext context) throws ResponseException {
		throw new ResourceDoesNotSupportOperationException("purge is not supported; DELETE voids the review");
	}

	@Override
	public DelegatingResourceDescription getRepresentationDescription(Representation rep) {
		DelegatingResourceDescription d = new DelegatingResourceDescription();
		d.addProperty("uuid");
		d.addProperty("display");
		d.addProperty("patient", new CustomRepresentation(REF_REP));
		d.addProperty("visit", new CustomRepresentation(REF_REP));
		d.addProperty("encounter", new CustomRepresentation(REF_REP));
		d.addProperty("reviewedBy", new CustomRepresentation(USER_REP));
		d.addProperty("dateReviewed");
		d.addProperty("note");
		d.addProperty("voided");
		d.addProperty("items");
		if (rep instanceof FullRepresentation) {
			d.addProperty("auditInfo");
		}
		d.addSelfLink();
		return d;
	}

	@Override
	public DelegatingResourceDescription getCreatableProperties() {
		DelegatingResourceDescription d = new DelegatingResourceDescription();
		d.addRequiredProperty("patient");
		d.addProperty("visit");
		d.addProperty("encounter");
		d.addProperty("note");
		d.addProperty("items");
		return d;
	}

	@Override
	public DelegatingResourceDescription getUpdatableProperties() {
		return new DelegatingResourceDescription(); // reviews are not edited; save() refuses
	}

	@PropertyGetter("display")
	public String getDisplayString(MedReview review) {
		return "Medicines reviewed";
	}

	/** Lines as plain objects (no item sub-resource): order / drug / concept as {uuid, display}. */
	@PropertyGetter("items")
	public List<SimpleObject> getItems(MedReview review) {
		List<SimpleObject> out = new ArrayList<SimpleObject>();
		for (MedReviewItem i : review.getItems()) {
			if (Boolean.TRUE.equals(i.getVoided()) && !Boolean.TRUE.equals(review.getVoided())) {
				continue;
			}
			SimpleObject o = new SimpleObject();
			o.add("uuid", i.getUuid());
			o.add("order", orderRef(i.getOrder()));
			o.add("drug", i.getDrug() == null ? null : ref(i.getDrug().getUuid(), i.getDrug().getDisplayName()));
			o.add("concept", i.getConcept() == null ? null : ref(i.getConcept().getUuid(), conceptName(i.getConcept())));
			o.add("medicineName", i.getMedicineName());
			o.add("doseText", i.getDoseText());
			o.add("prescriber", i.getPrescriber());
			o.add("status", i.getStatus());
			o.add("source", i.getSource());
			o.add("note", i.getNote());
			o.add("outside", i.isOutside());
			out.add(o);
		}
		return out;
	}

	static SimpleObject ref(String uuid, String display) {
		SimpleObject o = new SimpleObject();
		o.add("uuid", uuid);
		o.add("display", display);
		return o;
	}

	static String conceptName(Concept c) {
		return c.getName() == null ? null : c.getName().getName();
	}

	static SimpleObject orderRef(Order order) {
		if (order == null) {
			return null;
		}
		Order o = (Order) org.openmrs.api.db.hibernate.HibernateUtil.getRealObjectFromProxy(order);
		SimpleObject s = ref(o.getUuid(), o.getConcept() == null ? null : conceptName(o.getConcept()));
		s.add("orderNumber", o.getOrderNumber());
		Drug drug = o instanceof org.openmrs.DrugOrder ? ((org.openmrs.DrugOrder) o).getDrug() : null;
		s.add("drug", drug == null ? null : ref(drug.getUuid(), drug.getDisplayName()));
		if (drug != null) {
			s.put("display", drug.getDisplayName());
		}
		return s;
	}

	/** Creates the lines from the POSTed list of objects; unknown uuids or wrong shapes = 400. */
	@PropertySetter("items")
	public void setItems(MedReview review, Object value) {
		if (value == null) {
			return;
		}
		if (!(value instanceof List)) {
			throw new IllegalRequestException("items must be a list");
		}
		int n = 0;
		for (Object raw : (List<?>) value) {
			n++;
			if (!(raw instanceof Map)) {
				throw new IllegalRequestException("items[" + n + "] must be an object");
			}
			review.addItem(toItem((Map<?, ?>) raw, n));
		}
	}

	MedReviewItem toItem(Map<?, ?> m, int n) {
		String at = "items[" + n + "].";
		for (Object k : m.keySet()) {
			if (!ITEM_FIELDS.contains(String.valueOf(k))) {
				throw new IllegalRequestException(at + k + " is not a field (allowed: " + ITEM_FIELDS + ")");
			}
		}
		MedReviewItem i = new MedReviewItem();
		String order = str(m, "order", at);
		if (order != null) {
			Order o = findOrder(order);
			if (o == null) {
				throw new IllegalRequestException(at + "order " + order + " not found");
			}
			i.setOrder(o);
		}
		String drug = str(m, "drug", at);
		if (drug != null) {
			Drug d = findDrug(drug);
			if (d == null) {
				throw new IllegalRequestException(at + "drug " + drug + " not found");
			}
			i.setDrug(d);
		}
		String concept = str(m, "concept", at);
		if (concept != null) {
			Concept c = findConcept(concept);
			if (c == null) {
				throw new IllegalRequestException(at + "concept " + concept + " not found");
			}
			i.setConcept(c);
		}
		i.setMedicineName(str(m, "medicineName", at));
		i.setDoseText(str(m, "doseText", at));
		i.setPrescriber(str(m, "prescriber", at));
		i.setStatus(str(m, "status", at));
		i.setSource(str(m, "source", at));
		i.setNote(str(m, "note", at));
		return i;
	}

	static final List<String> ITEM_FIELDS = java.util.Arrays.asList("order", "drug", "concept", "medicineName", "doseText",
	    "prescriber", "status", "source", "note");

	/** A string, or a {uuid: ...} object for references; anything else = 400. */
	static String str(Map<?, ?> m, String key, String at) {
		Object v = m.get(key);
		if (v == null) {
			return null;
		}
		if (v instanceof Map && ((Map<?, ?>) v).get("uuid") instanceof String) {
			return (String) ((Map<?, ?>) v).get("uuid");
		}
		if (!(v instanceof String)) {
			throw new IllegalRequestException(at + key + " must be a string");
		}
		return (String) v;
	}

	protected Order findOrder(String uuid) {
		return Context.getOrderService().getOrderByUuid(uuid);
	}

	protected Drug findDrug(String uuid) {
		return Context.getConceptService().getDrugByUuid(uuid);
	}

	protected Concept findConcept(String uuid) {
		return Context.getConceptService().getConceptByUuid(uuid);
	}

	// SEC[P2|AUDIT|SEC-1002]: reads of a patient's medicine reconciliation (PHI, incl. outside medicines and free-text notes) are not written to an access audit log; add with W-20 (audit log) before production
	@Override
	protected AlreadyPaged<MedReview> doSearch(RequestContext context) {
		String patientUuid = context.getParameter("patient");
		if (patientUuid == null || patientUuid.trim().isEmpty()) {
			throw new IllegalRequestException("patient is required");
		}
		Patient p = findPatient(patientUuid);
		if (p == null) {
			throw new IllegalRequestException("patient " + patientUuid + " not found");
		}
		Visit v = null;
		String visitUuid = context.getParameter("visit");
		if (visitUuid != null && !visitUuid.trim().isEmpty()) {
			v = findVisit(visitUuid);
			if (v == null) {
				throw new IllegalRequestException("visit " + visitUuid + " not found");
			}
		}
		boolean all = Boolean.TRUE.equals(context.getIncludeAll());
		int start = context.getStartIndex() == null ? 0 : context.getStartIndex();
		int limit = context.getLimit() == null ? 50 : context.getLimit();
		// ask for one more row to know whether there is a next page
		List<MedReview> rows = service().getReviews(p, v, all, start, limit + 1);
		boolean more = rows.size() > limit;
		if (more) {
			rows = new ArrayList<MedReview>(rows.subList(0, limit));
		}
		Long total = "true".equalsIgnoreCase(context.getParameter("totalCount")) ? service().countReviews(p, v, all) : null;
		return new AlreadyPaged<MedReview>(context, rows, more, total);
	}

	/** GET with no search parameter: the list is always per patient. */
	@Override
	protected NeedsPaging<MedReview> doGetAll(RequestContext context) throws ResponseException {
		throw new IllegalRequestException("patient is required");
	}

	protected Patient findPatient(String uuid) {
		return Context.getPatientService().getPatientByUuid(uuid);
	}

	protected Visit findVisit(String uuid) {
		return Context.getVisitService().getVisitByUuid(uuid);
	}
}

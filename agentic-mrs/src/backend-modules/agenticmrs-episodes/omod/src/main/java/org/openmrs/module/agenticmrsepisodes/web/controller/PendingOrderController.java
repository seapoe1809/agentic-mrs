/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.controller;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.List;
import java.util.Map;

import javax.servlet.http.HttpServletRequest;
import javax.servlet.http.HttpServletResponse;

import org.openmrs.DrugOrder;
import org.openmrs.Encounter;
import org.openmrs.Location;
import org.openmrs.Order;
import org.openmrs.Patient;
import org.openmrs.Person;
import org.openmrs.PersonName;
import org.openmrs.Provider;
import org.openmrs.User;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.APIException;
import org.openmrs.api.ValidationException;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.PendingOrder;
import org.openmrs.module.agenticmrsepisodes.PendingOrderEvent;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService.CosignResult;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialChecks;
import org.openmrs.module.agenticmrsepisodes.api.guard.OrderingPrivilegeGuard;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService.DefaultCosigner;
import org.openmrs.module.agenticmrsepisodes.api.PendingOrderService.EncounterBuilder;
import org.openmrs.module.agenticmrsepisodes.api.impl.BasketJson;
import org.openmrs.module.webservices.rest.SimpleObject;
import org.openmrs.module.webservices.rest.web.RestConstants;
import org.openmrs.module.webservices.rest.web.api.RestService;
import org.openmrs.module.webservices.rest.web.resource.impl.BaseDelegatingResource;
import org.openmrs.module.webservices.rest.web.resource.impl.DelegatingCrudResource;
import org.openmrs.module.webservices.rest.web.response.ConversionException;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ObjectNotFoundException;
import org.openmrs.module.webservices.rest.web.v1_0.controller.BaseRestController;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseBody;

/**
 * Pending orders and cosign (TASK-0070, PERSONAS.md §5): {@code /ws/rest/v1/agenticmrs/pendingorder}.
 * <ul>
 * <li>{@code POST} {"uuid"?, "cosigner", "basket", "patient"?, "note"?, "previousPendingOrder"?}: submit</li>
 * <li>{@code GET ?cosigner=me | ?submitter=me | ?patient=<uuid>} (+ status=PENDING,RETURNED, startIndex, limit)</li>
 * <li>{@code GET /{uuid}} (with the event trail)</li>
 * <li>{@code POST /{uuid}/cosign} {"basket"?}, {@code /return} {"reason"}, {@code /withdraw} {"reason"?}</li>
 * <li>{@code GET /cosigners?q=} and {@code GET /cosigners/default?visit=}</li>
 * </ul>
 * TASK-0078: a basket line may be {@code action: "DISCONTINUE"} (Request stop); contract in harness/board/TASK-0078.md.
 * The full contract (request / response JSON) is in harness/board/TASK-0070.md. Literal paths win over the
 * {resource}/{uuid} patterns of {@link AgenticmrsRestController}. 400 = validation, 403 = privilege / wrong user
 * (signed in), 401 = not signed in, 404 = unknown pending order.
 */
@Controller
@RequestMapping(value = "/rest/" + RestConstants.VERSION_1 + "/agenticmrs/pendingorder")
public class PendingOrderController extends BaseRestController {

	static final int DEFAULT_LIMIT = 50;

	static final String ME = "me";

	// ── submit / list ─────────────────────────────────────────────────────────────────────────────────────────

	@RequestMapping(method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject submit(@RequestBody SimpleObject body) {
		MySettingsController.onlyFields(body, "uuid", "patient", "cosigner", "basket", "note", "previousPendingOrder");
		Map<String, Object> basket = basket(body.get("basket"));
		if (basket == null) {
			throw new IllegalRequestException("basket is required");
		}
		try {
			PendingOrder p = service().submit(str(body.get("uuid")), str(body.get("patient")), str(body.get("cosigner")),
			    basket, str(body.get("note")), str(body.get("previousPendingOrder")));
			return rep(p, true);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw badRequest(e);
		}
	}

	@RequestMapping(method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject list(@RequestParam(value = "cosigner", required = false) String cosigner,
	        @RequestParam(value = "submitter", required = false) String submitter,
	        @RequestParam(value = "patient", required = false) String patientUuid,
	        @RequestParam(value = "status", required = false) String status,
	        @RequestParam(value = "startIndex", required = false) Integer startIndex,
	        @RequestParam(value = "limit", required = false) Integer limit) {
		int given = (blank(cosigner) ? 0 : 1) + (blank(submitter) ? 0 : 1) + (blank(patientUuid) ? 0 : 1);
		if (given != 1) {
			throw new IllegalRequestException("give exactly one of cosigner=me, submitter=me or patient=<uuid>");
		}
		List<String> statuses = blank(status) ? null : Arrays.asList(status.split(","));
		int start = startIndex == null ? 0 : Math.max(0, startIndex);
		int size = limit == null || limit <= 0 ? DEFAULT_LIMIT : Math.min(limit, PendingOrderService.MAX_PAGE);
		List<PendingOrder> rows;
		long total;
		try {
			if (!blank(cosigner)) {
				requireMe(cosigner, "cosigner");
				rows = service().getForMeAsCosigner(statuses, start, size);
				total = service().countForMeAsCosigner(statuses);
			} else if (!blank(submitter)) {
				requireMe(submitter, "submitter");
				rows = service().getForMeAsSubmitter(statuses, start, size);
				total = service().countForMeAsSubmitter(statuses);
			} else {
				Patient patient = findPatient(patientUuid.trim());
				if (patient == null) {
					throw new IllegalRequestException("unknown patient " + patientUuid.trim());
				}
				rows = service().getForPatient(patient, statuses, start, size);
				total = service().countForPatient(patient, statuses);
			}
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw badRequest(e);
		}
		List<Object> out = new ArrayList<Object>();
		for (PendingOrder p : rows) {
			out.add(rep(p, false));
		}
		SimpleObject r = new SimpleObject();
		r.add("results", out);
		r.add("totalCount", total);
		r.add("startIndex", start);
		r.add("limit", size);
		return r;
	}

	// ── cosigner picker ───────────────────────────────────────────────────────────────────────────────────────

	@RequestMapping(value = "/cosigners", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject cosigners(@RequestParam(value = "q", required = false) String q,
	        @RequestParam(value = "limit", required = false) Integer limit) {
		List<Provider> found;
		try {
			found = service().searchCosigners(q, limit == null ? PendingOrderService.MAX_COSIGNERS : limit);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw badRequest(e);
		}
		List<Object> out = new ArrayList<Object>();
		for (Provider p : found) {
			out.add(cosignerRep(p));
		}
		SimpleObject r = new SimpleObject();
		r.add("results", out);
		return r;
	}

	@RequestMapping(value = "/cosigners/default", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject defaultCosigner(@RequestParam(value = "visit", required = false) String visit) {
		DefaultCosigner d = service().getDefaultCosigner(visit);
		SimpleObject r = new SimpleObject();
		r.add("cosigner", d == null ? null : cosignerRep(d.getProvider()));
		r.add("source", d == null ? null : d.getSource());
		return r;
	}

	// ── one pending order ─────────────────────────────────────────────────────────────────────────────────────

	@RequestMapping(value = "/{uuid}", method = RequestMethod.GET)
	@ResponseBody
	public SimpleObject get(@PathVariable("uuid") String uuid) {
		return rep(load(uuid), true);
	}

	@RequestMapping(value = "/{uuid}/cosign", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject cosign(@PathVariable("uuid") String uuid, @RequestBody(required = false) SimpleObject body) {
		SimpleObject b = body == null ? new SimpleObject() : body;
		MySettingsController.onlyFields(b, "basket");
		PendingOrder p = load(uuid);
		CosignResult res;
		try {
			res = service().cosign(p, basket(b.get("basket")), encounterBuilder());
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw badRequest(e);
		}
		List<Object> orders = new ArrayList<Object>();
		for (Order o : res.getOrders()) {
			SimpleObject so = new SimpleObject();
			so.add("uuid", o.getUuid());
			so.add("orderNumber", o.getOrderNumber());
			so.add("type", o instanceof DrugOrder ? "drugorder" : "testorder");
			orders.add(so);
		}
		SimpleObject r = new SimpleObject();
		r.add("pendingOrder", rep(res.getPendingOrder(), true));
		r.add("encounter", res.getEncounter() == null ? null : ref(res.getEncounter().getUuid(), null));
		r.add("orders", orders);
		r.add("alreadyCosigned", res.isAlreadyCosigned());
		r.add("warnings", cosignWarnings(res.getPendingOrder()));
		return r;
	}

	@RequestMapping(value = "/{uuid}/return", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject returnToSubmitter(@PathVariable("uuid") String uuid, @RequestBody(required = false) SimpleObject body) {
		SimpleObject b = body == null ? new SimpleObject() : body;
		MySettingsController.onlyFields(b, "reason");
		PendingOrder p = load(uuid);
		try {
			return rep(service().returnToSubmitter(p, str(b.get("reason"))), true);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw badRequest(e);
		}
	}

	@RequestMapping(value = "/{uuid}/withdraw", method = RequestMethod.POST)
	@ResponseBody
	public SimpleObject withdraw(@PathVariable("uuid") String uuid, @RequestBody(required = false) SimpleObject body) {
		SimpleObject b = body == null ? new SimpleObject() : body;
		MySettingsController.onlyFields(b, "reason");
		PendingOrder p = load(uuid);
		try {
			return rep(service().withdraw(p, str(b.get("reason"))), true);
		}
		catch (APIAuthenticationException e) {
			throw e;
		}
		catch (APIException e) {
			throw badRequest(e);
		}
	}

	// ── representation ────────────────────────────────────────────────────────────────────────────────────────

	SimpleObject rep(PendingOrder p, boolean full) {
		SimpleObject r = new SimpleObject();
		r.add("uuid", p.getUuid());
		r.add("status", p.getStatus());
		r.add("patient", p.getPatient() == null ? null : ref(p.getPatient().getUuid(), personName(p.getPatient())));
		r.add("visit", p.getVisit() == null ? null : ref(p.getVisit().getUuid(), null));
		Location l = p.getLocation();
		r.add("location", l == null ? null : ref(l.getUuid(), l.getName()));
		r.add("submitter", userRep(p.getSubmittedBy(), p.getSubmitterProvider()));
		r.add("cosigner", providerRef(p.getCosigner()));
		r.add("note", p.getNote());
		r.add("dateSubmitted", date(p.getDateSubmitted()));
		r.add("dateDecided", date(p.getDateDecided()));
		r.add("decidedBy", p.getDecidedBy() == null ? null : userRep(p.getDecidedBy(), p.getDecidedProvider()));
		r.add("returnReason", p.getReturnReason());
		Map<String, Object> basket = BasketJson.parse(p.getBasketJson());
		Map<String, Object> cosigned = BasketJson.parse(p.getCosignedBasketJson());
		r.add("basket", basket);
		r.add("cosignedBasket", cosigned);
		r.add("changes", BasketJson.parse(p.getChangesJson()));
		r.add("lines", service().describeBasket(cosigned != null ? cosigned : basket));
		r.add("cosignedEncounter", p.getCosignedEncounter() == null ? null : ref(p.getCosignedEncounter().getUuid(), null));
		r.add("orders", BasketJson.parseList(p.getCreatedOrders()));
		r.add("previousPendingOrder", p.getPreviousPendingOrder() == null ? null : p.getPreviousPendingOrder().getUuid());
		if (full) {
			List<Object> events = new ArrayList<Object>();
			for (PendingOrderEvent e : service().getEvents(p)) {
				SimpleObject so = new SimpleObject();
				so.add("action", e.getAction());
				so.add("user", userRep(e.getUser(), null));
				so.add("provider", providerRef(e.getProvider()));
				so.add("date", date(e.getDateOccurred()));
				so.add("detail", PendingOrderEvent.EDITED.equals(e.getAction()) ? BasketJson.parse(e.getDetail()) : e.getDetail());
				events.add(so);
			}
			r.add("events", events);
		}
		return r;
	}

	SimpleObject cosignerRep(Provider p) {
		SimpleObject r = new SimpleObject();
		r.add("uuid", p.getUuid());
		r.add("display", providerName(p));
		Person person = p.getPerson();
		PersonName n = person == null ? null : person.getPersonName();
		r.add("familyName", n == null ? null : n.getFamilyName());
		r.add("givenName", n == null ? null : n.getGivenName());
		r.add("person", person == null ? null : ref(person.getUuid(), n == null ? null : n.getFullName()));
		r.add("identifier", p.getIdentifier());
		r.add("label", service().roleLabel(p));
		return r;
	}

	static SimpleObject ref(String uuid, String display) {
		SimpleObject r = new SimpleObject();
		r.add("uuid", uuid);
		if (display != null) {
			r.add("display", display);
		}
		return r;
	}

	static String personName(Person person) {
		return person == null || person.getPersonName() == null ? null : person.getPersonName().getFullName();
	}

	static String providerName(Provider p) {
		String n = p == null ? null : personName(p.getPerson());
		return n != null ? n : p == null ? null : p.getName();
	}

	static SimpleObject providerRef(Provider p) {
		return p == null ? null : ref(p.getUuid(), providerName(p));
	}

	static SimpleObject userRep(User u, Provider provider) {
		if (u == null) {
			return null;
		}
		SimpleObject r = ref(u.getUuid(), personName(u.getPerson()));
		r.add("provider", providerRef(provider));
		return r;
	}

	static String date(Date d) {
		return d == null ? null : new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSZ").format(d);
	}

	// ── helpers ───────────────────────────────────────────────────────────────────────────────────────────────

	static boolean blank(String s) {
		return s == null || s.trim().isEmpty();
	}

	static void requireMe(String v, String what) {
		if (!ME.equalsIgnoreCase(v.trim())) {
			throw new IllegalRequestException(what + " must be 'me'");
		}
	}

	static String str(Object o) {
		if (o == null) {
			return null;
		}
		if (o instanceof Map) {
			return str(((Map<?, ?>) o).get("uuid"));
		}
		if (!(o instanceof String)) {
			throw new IllegalRequestException("expected a string, got " + o.getClass().getSimpleName());
		}
		String s = ((String) o).trim();
		return s.isEmpty() ? null : s;
	}

	@SuppressWarnings("unchecked")
	static Map<String, Object> basket(Object o) {
		if (o == null) {
			return null;
		}
		if (!(o instanceof Map)) {
			throw new IllegalRequestException("basket must be an object (the /encounter payload with orders)");
		}
		return (Map<String, Object>) o;
	}

	PendingOrder load(String uuid) {
		PendingOrder p = service().getByUuid(uuid);
		if (p == null || Boolean.TRUE.equals(p.getVoided())) {
			throw new ObjectNotFoundException();
		}
		return p;
	}

	/**
	 * 400 for a service refusal. TASK-0078: a refusal with an {@code agenticmrs.pendingOrder.*} code (stop requests:
	 * invalid, duplicateStopRequest, stopNotActive) keeps it, so core REST answers 400 with
	 * {@code error.globalErrors[0] = {code, message}} (the module's convention, as agenticmrs.mar.* / supervisor.*);
	 * every other refusal stays the plain {@code error.message} it was before.
	 */
	static RuntimeException badRequest(APIException e) {
		if (e instanceof ValidationException && ((ValidationException) e).getErrors() != null
		        && ((ValidationException) e).getErrors().getGlobalError() != null) {
			String code = ((ValidationException) e).getErrors().getGlobalError().getCode();
			// TASK-0085: agenticmrs.ordering.* (submitter / cosigner / supervisor / orderer blocked by an admin) too
			if (code != null && (code.startsWith("agenticmrs.pendingOrder.") || code.startsWith("agenticmrs.ordering."))) {
				return e;
			}
		}
		return new IllegalRequestException(e.getMessage());
	}

	/**
	 * TASK-0085: the submitter was blocked by an admin after sending (deactivated / not credentialed): the cosign
	 * still goes through (the cosigner is the orderer of record), and the response says so:
	 * {@code [{code: agenticmrs.ordering.submitterNotPrivileged, message}]}. Empty otherwise.
	 */
	static List<Object> cosignWarnings(PendingOrder p) {
		List<Object> out = new ArrayList<Object>();
		Provider s = p == null ? null : p.getSubmitterProvider();
		if (s != null && !CredentialChecks.canOrder(s)) {
			SimpleObject w = new SimpleObject();
			w.add("code", OrderingPrivilegeGuard.CODE_SUBMITTER);
			w.add("message", OrderingPrivilegeGuard.name(s) + " sent this order and can't order now: "
			        + OrderingPrivilegeGuard.because(CredentialChecks.orderingState(s))
			        + ". Your cosign was saved; you are the orderer.");
			out.add(w);
		}
		return out;
	}

	// ── seams (overridden in tests) ───────────────────────────────────────────────────────────────────────────

	protected PendingOrderService service() {
		return Context.getService(PendingOrderService.class);
	}

	protected Patient findPatient(String uuid) {
		return Context.getPatientService().getPatientByUuid(uuid);
	}

	/**
	 * The REST module's own Encounter resource converts the payload with {@code DelegatingCrudResource.convert}, the
	 * first half of POST /encounter (orders by "type", care setting, dosing, encounter providers). The second half,
	 * {@code EncounterResource1_9.save()}, is "link every encounter provider to the encounter, then core
	 * saveEncounter"; the service does exactly that ({@code PendingOrderServiceImpl.linkToEncounter}) inside its own
	 * transaction, after its orderer / patient checks (TASK-0070 defect 2).
	 */
	protected EncounterBuilder encounterBuilder() {
		return new EncounterBuilder() {

			@Override
			public Encounter build(Map<String, Object> payload) {
				return convertEncounter(Context.getService(RestService.class).getResourceBySupportedClass(Encounter.class),
				    payload);
			}
		};
	}

	// SEC[P1|INPUT|SEC-1484]: P2 -> P1 by security 2026-12-22 (SEC-REVIEW-2026-12-22): confirmed in an H2 test. Platform-wide, stock webservices.rest 3.6.0 (this call, and every core REST POST): when a body gives a reference as an object with a uuid, ConversionUtil.convertMap loads that persistent entity and sets every other key, and the next commit writes it with no privilege check for that entity. A login with only Add / Edit Visits re-dated another patient's encounter and renamed a Location through POST /visit/{uuid}. Block it before production (servlet filter or convert wrapper refusing non-uuid keys in nested references) (owner: setup + schema)
	/** POST /encounter's conversion step on {@code resource} (the REST Encounter resource). */
	@SuppressWarnings("unchecked")
	static Encounter convertEncounter(Object resource, Map<String, Object> payload) {
		SimpleObject post = new SimpleObject();
		post.putAll(payload);
		if (resource instanceof DelegatingCrudResource) {
			return ((DelegatingCrudResource<Encounter>) resource).convert(post);
		}
		BaseDelegatingResource<Encounter> res = (BaseDelegatingResource<Encounter>) resource;
		Encounter e = res.newDelegate();
		res.setConvertedProperties(e, post, res.getCreatableProperties(), true);
		return e;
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

	@Override
	@ExceptionHandler(ValidationException.class)
	@ResponseBody
	public SimpleObject validationExceptionHandler(ValidationException ex, HttpServletRequest request,
	        HttpServletResponse response) {
		return AgenticmrsRestController.clean(super.validationExceptionHandler(ex, request, response));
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

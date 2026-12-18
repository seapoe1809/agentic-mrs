/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.web.resource;

import java.util.Collections;
import java.util.List;

import org.openmrs.Order;
import org.openmrs.api.APIAuthenticationException;
import org.openmrs.api.APIException;
import org.openmrs.api.context.Context;
import org.openmrs.module.agenticmrsepisodes.OrderAck;
import org.openmrs.module.agenticmrsepisodes.api.OrderAckService;
import org.openmrs.module.webservices.rest.web.RequestContext;
import org.openmrs.module.webservices.rest.web.RestConstants;
import org.openmrs.module.webservices.rest.web.annotation.PropertyGetter;
import org.openmrs.module.webservices.rest.web.annotation.Resource;
import org.openmrs.module.webservices.rest.web.representation.CustomRepresentation;
import org.openmrs.module.webservices.rest.web.representation.FullRepresentation;
import org.openmrs.module.webservices.rest.web.representation.Representation;
import org.openmrs.module.webservices.rest.web.resource.impl.DataDelegatingCrudResource;
import org.openmrs.module.webservices.rest.web.resource.impl.DelegatingResourceDescription;
import org.openmrs.module.webservices.rest.web.resource.impl.NeedsPaging;
import org.openmrs.module.webservices.rest.web.response.IllegalRequestException;
import org.openmrs.module.webservices.rest.web.response.ResourceDoesNotSupportOperationException;
import org.openmrs.module.webservices.rest.web.response.ResponseException;

/**
 * REST: /ws/rest/v1/agenticmrs/orderack (TASK-0065, PERSONAS.md §7). POST {"order","scope","note"?,"uuid"?}
 * acknowledges as the signed-in user (duplicate-safe with a client uuid, ADR 0014; idempotent per order + user +
 * scope); DELETE /{uuid} voids it (undo, own ack only); GET ?order= (+ includeAll=true for undone rows). An ack is not
 * edited: POST /{uuid} = 400. The pending (Tasks) list is GET /agenticmrs/orderack/pending (OrderAckPendingController).
 */
@Resource(name = RestConstants.VERSION_1 + "/agenticmrs/orderack", supportedClass = OrderAck.class,
        supportedOpenmrsVersions = { "2.0.* - 9.*" })
public class OrderAckResource extends DataDelegatingCrudResource<OrderAck> {

	static final String ORDER_REP = "(uuid,display,orderNumber)";

	static final String USER_REP = "(uuid,display,person:(uuid,display))";

	static final String REF_REP = "(uuid,display)";

	protected OrderAckService service() {
		return Context.getService(OrderAckService.class);
	}

	@Override
	public OrderAck getByUniqueId(String uuid) {
		return service().getAckByUuid(uuid);
	}

	@Override
	public OrderAck newDelegate() {
		return new OrderAck();
	}

	@Override
	public OrderAck save(OrderAck delegate) {
		if (delegate.getId() != null) {
			revert(delegate);
			throw new IllegalRequestException(
			        "an acknowledgement is not edited; DELETE it (undo) and acknowledge again");
		}
		try {
			// the REST layer has already put the posted "uuid" (if any) on the delegate: it is the client uuid
			return service().acknowledge(delegate.getOrder(), delegate.getScope(), delegate.getNote(), delegate.getUuid());
		}
		catch (APIAuthenticationException e) {
			throw e; // 403 when signed in without the privileges, 401 when not signed in (BaseRestController)
		}
		catch (APIException e) {
			throw new IllegalRequestException(e.getMessage());
		}
	}

	protected void revert(OrderAck delegate) {
		Context.refreshEntity(delegate);
	}

	@Override
	protected void delete(OrderAck delegate, String reason, RequestContext context) throws ResponseException {
		service().voidAck(delegate, reason);
	}

	@Override
	public void purge(OrderAck delegate, RequestContext context) throws ResponseException {
		throw new ResourceDoesNotSupportOperationException("purge is not supported; DELETE undoes (voids) the acknowledgement");
	}

	@Override
	public DelegatingResourceDescription getRepresentationDescription(Representation rep) {
		DelegatingResourceDescription d = new DelegatingResourceDescription();
		d.addProperty("uuid");
		d.addProperty("display");
		d.addProperty("order", new CustomRepresentation(ORDER_REP));
		d.addProperty("scope");
		d.addProperty("acknowledgedBy", new CustomRepresentation(USER_REP));
		d.addProperty("provider", new CustomRepresentation(REF_REP));
		d.addProperty("dateAcknowledged");
		d.addProperty("note");
		d.addProperty("voided");
		if (rep instanceof FullRepresentation) {
			d.addProperty("voidReason");
			d.addProperty("auditInfo");
		}
		d.addSelfLink();
		return d;
	}

	@Override
	public DelegatingResourceDescription getCreatableProperties() {
		DelegatingResourceDescription d = new DelegatingResourceDescription();
		d.addRequiredProperty("order");
		d.addRequiredProperty("scope");
		d.addProperty("note");
		return d;
	}

	@Override
	public DelegatingResourceDescription getUpdatableProperties() {
		return new DelegatingResourceDescription(); // not edited (save() refuses an existing row)
	}

	@PropertyGetter("display")
	public String getDisplayString(OrderAck ack) {
		return "Order acknowledged (" + ack.getScope() + ")";
	}

	// SEC[P2|AUDIT|SEC-1371]: reads of a patient's order acknowledgements (PHI: who acted on which order, free-text note) and of the pending list are not written to an access audit log; add with W-20 (audit log) before production
	@Override
	protected NeedsPaging<OrderAck> doSearch(RequestContext context) {
		return new NeedsPaging<OrderAck>(search(context.getParameter("order"), Boolean.TRUE.equals(context.getIncludeAll())),
		        context);
	}

	List<OrderAck> search(String orderUuid, boolean includeVoided) {
		if (orderUuid == null || orderUuid.trim().isEmpty()) {
			throw new IllegalRequestException("order is required (the pending list is GET agenticmrs/orderack/pending)");
		}
		Order o = findOrder(orderUuid.trim());
		return o == null ? Collections.<OrderAck> emptyList() : service().getAcksByOrder(o, includeVoided);
	}

	protected Order findOrder(String uuid) {
		return Context.getOrderService().getOrderByUuid(uuid);
	}
}

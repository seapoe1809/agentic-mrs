/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.credentialing;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import org.openmrs.Provider;
import org.openmrs.ProviderAttributeType;
import org.openmrs.aop.RequiredDataAdvice;
import org.openmrs.api.context.Context;
import org.openmrs.api.handler.RequiredDataHandler;
import org.openmrs.api.handler.SaveHandler;
import org.openmrs.OpenmrsObject;
import org.openmrs.util.PrivilegeConstants;
import org.openmrs.validator.ValidateUtil;
import org.springframework.validation.BindException;
import org.springframework.validation.FieldError;
import org.springframework.validation.ObjectError;

/**
 * BUG-0460: staff added with "Add staff member" have no licence on file, so core's ProviderValidator refuses every
 * later save of their provider: the three legacy licence attributes have min occurs 1 (BUG-0437). This decides whether
 * those missing attributes are the ONLY thing core would refuse. The validator itself is run, so any other failure
 * (another required attribute, an invalid value, a field too long) still counts.
 */
public final class LicenceGap {

	/** Registration/Licence No., Registration Authority, Licence Expiry Date (knowledgebase attribute-types.json). */
	public static final Set<String> TYPE_UUIDS = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList(
	    "a9e1c005-0000-4000-8000-000000000004", "a9e1c005-0000-4000-8000-000000000005",
	    "a9e1c005-0000-4000-8000-000000000006")));

	static final Set<String> MIN_OCCURS_CODES = Collections.unmodifiableSet(new HashSet<String>(Arrays.asList(
	    "error.required", "attribute.error.minOccurs")));

	private LicenceGap() {
	}

	/**
	 * True when core would refuse to save {@code p} as it is now, and only because required legacy licence attributes
	 * are absent. False when core would accept it, or refuse it for anything else.
	 */
	public static boolean isOnlyProblem(Provider p) {
		// what core's save does first (creator, dates): the lookups below may flush a newly attached attribute
		handleSave(p);
		Context.addProxyPrivilege(PrivilegeConstants.GET_PROVIDER_ATTRIBUTE_TYPES);
		try {
			List<String> missing = new ArrayList<String>();
			for (ProviderAttributeType t : Context.getProviderService().getAllProviderAttributeTypes()) {
				if (TYPE_UUIDS.contains(t.getUuid()) && !Boolean.TRUE.equals(t.getRetired()) && t.getMinOccurs() != null
				        && t.getMinOccurs() > 0 && CredentialingServiceImpl.activeAttribute(p, t.getUuid()) == null) {
					missing.add(t.getName());
				}
			}
			if (missing.isEmpty()) {
				return false;
			}
			BindException errors = new BindException(p, "provider");
			ValidateUtil.validate(p, errors);
			return onlyMissing(errors.getAllErrors(), missing);
		}
		finally {
			Context.removeProxyPrivilege(PrivilegeConstants.GET_PROVIDER_ATTRIBUTE_TYPES);
		}
	}

	/** Exactly one min-occurs error per missing type and nothing else (a second type of the same name is one too many). */
	static boolean onlyMissing(List<ObjectError> errors, List<String> missing) {
		List<String> left = new ArrayList<String>(missing);
		for (ObjectError e : errors) {
			Object[] args = e.getArguments();
			if (!(e instanceof FieldError) || !"activeAttributes".equals(((FieldError) e).getField())
			        || !MIN_OCCURS_CODES.contains(e.getCode()) || args == null || args.length == 0
			        || !left.remove(args[0])) {
				return false;
			}
		}
		return left.isEmpty();
	}

	@SuppressWarnings({ "unchecked", "rawtypes" })
	private static void handleSave(Provider p) {
		RequiredDataAdvice.recursivelyHandle((Class<RequiredDataHandler<OpenmrsObject>>) (Class) SaveHandler.class, p, null);
	}
}

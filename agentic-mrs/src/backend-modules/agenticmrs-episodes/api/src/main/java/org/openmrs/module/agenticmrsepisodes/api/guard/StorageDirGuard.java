/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
package org.openmrs.module.agenticmrsepisodes.api.guard;

import java.io.File;
import java.util.Collection;

import org.aopalliance.intercept.MethodInterceptor;
import org.aopalliance.intercept.MethodInvocation;
import org.openmrs.GlobalProperty;
import org.openmrs.api.ValidationException;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingService;
import org.openmrs.module.agenticmrsepisodes.api.credentialing.CredentialingServiceImpl;
import org.openmrs.util.OpenmrsUtil;

/**
 * SEC-1782 (1.8.2): refuses to save GP {@code agenticmrsepisodes.credentialing.storageDir} unless it is empty or
 * resolves (canonical path) to a folder strictly inside the OpenMRS application data directory. Advice on
 * {@code org.openmrs.api.AdministrationService} (saveGlobalProperty, saveGlobalProperties, setGlobalProperty,
 * updateGlobalProperty); every other property passes untouched. The credentialing service applies the same rule on
 * every use, so a value written around the API (SQL) is refused there too.
 */
public class StorageDirGuard implements MethodInterceptor {

	static final String MESSAGE = CredentialingService.GP_STORAGE_DIR
	        + " must be empty or a folder inside the OpenMRS application data folder";

	protected File appDataDir() {
		return OpenmrsUtil.getApplicationDataDirectoryAsFile();
	}

	void check(String name, String value) {
		if (!CredentialingService.GP_STORAGE_DIR.equals(name) || value == null || value.trim().isEmpty()) {
			return;
		}
		if (CredentialingServiceImpl.allowedStoreRoot(appDataDir(), value) == null) {
			throw new ValidationException(MESSAGE);
		}
	}

	@Override
	public Object invoke(MethodInvocation invocation) throws Throwable {
		String m = invocation.getMethod().getName();
		Object[] a = invocation.getArguments();
		if ("saveGlobalProperty".equals(m) && a.length == 1 && a[0] instanceof GlobalProperty) {
			GlobalProperty gp = (GlobalProperty) a[0];
			check(gp.getProperty(), gp.getPropertyValue());
		} else if ("saveGlobalProperties".equals(m) && a.length == 1 && a[0] instanceof Collection) {
			for (Object o : (Collection<?>) a[0]) {
				if (o instanceof GlobalProperty) {
					check(((GlobalProperty) o).getProperty(), ((GlobalProperty) o).getPropertyValue());
				}
			}
		} else if (("setGlobalProperty".equals(m) || "updateGlobalProperty".equals(m)) && a.length == 2
		        && a[0] instanceof String && (a[1] == null || a[1] instanceof String)) {
			check((String) a[0], (String) a[1]);
		}
		return invocation.proceed();
	}
}

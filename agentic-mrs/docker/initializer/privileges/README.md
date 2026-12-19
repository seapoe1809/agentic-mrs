<!-- MPL 2.0 + Healthcare Disclaimer (LICENSE). Copyright (C) AgenticMRS contributors. -->
# Initializer privileges (AgenticMRS)

Mounted as `openmrs_config/privileges/zz-agenticmrs` (see `docker/compose.agenticmrs.yml`). Initializer loads only
`*.csv`; `*.v6-draft` is not loaded. Initializer loads `privileges` before `roles`.

- `agenticmrs-privileges.csv(.v6-draft)`: `Get Patient Program Attribute Types` (TASK-0064 v6, BUG-0222). Core 2.9
  `ProgramWorkflowService.getProgramAttributeTypeByUuid` is `@Authorized("Get Patient Program Attribute Types")`, and
  the REST conversion of `POST /programenrollment {attributes}` calls it, but no core changeset creates the privilege,
  so only a superuser could pass the check. Rollback note: Initializer never deletes a privilege; removing the file
  leaves the row (harmless: no role holds it after a roles rollback).

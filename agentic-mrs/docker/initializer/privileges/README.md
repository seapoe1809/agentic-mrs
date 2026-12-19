<!-- MPL 2.0 + Healthcare Disclaimer (LICENSE). Copyright (C) AgenticMRS contributors. -->
# Initializer privileges (AgenticMRS)

Mounted as `openmrs_config/privileges/zz-agenticmrs` (see `docker/compose.agenticmrs.yml`). Initializer loads only
`*.csv`; `*.v6-draft` is not loaded. Initializer loads `privileges` before `roles`.

- `agenticmrs-privileges.csv(.v6-draft)`: `Get Patient Program Attribute Types` (TASK-0064 v6, BUG-0222). Core 2.9
  `ProgramWorkflowService.getProgramAttributeTypeByUuid` is `@Authorized("Get Patient Program Attribute Types")`, and
  the REST conversion of `POST /programenrollment {attributes}` calls it, but no core changeset creates the privilege,
  so only a superuser could pass the check. Rollback note: Initializer never deletes a privilege; removing the file
  leaves the row (harmless: no role holds it after a roles rollback).
- `AgenticMRS: Acknowledge Orders` and `AgenticMRS: Submit Orders For Cosign` (TASK-0070, setup, 2026-12-19). The
  agenticmrsepisodes 1.4.0 `config.xml` declares both, but their descriptions are 256 and 262 characters and core's
  privilege validator allows 250, so core's module privilege loop throws ("Error while setting core privileges",
  `description: This value exceeds the maximum length of 250`) and neither row is created. These rows create them
  with shorter text. Once they exist, core skips them. Handoff to schema: shorten both descriptions in `config.xml`
  (the rows here can then stay or go; Initializer never deletes a privilege).

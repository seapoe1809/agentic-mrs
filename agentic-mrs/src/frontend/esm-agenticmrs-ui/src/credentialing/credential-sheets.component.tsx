/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import classNames from 'classnames';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
import { useDiscardGuard } from '../components/discard-guard.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Field, TextAreaField } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { newClientUuid } from '../utils/client-uuid';
import {
  type Application,
  type ApplicationBody,
  type CheckIssue,
  type CredConfig,
  type CredGroup,
  type Credential,
  type CredentialBody,
  type ExtractOutcome,
  type ExtractReply,
  type Reference,
  type ReferenceBody,
  type VoidKind,
  type Warning,
  CredError,
  EXTRACT_FORM_FIELDS,
  FORM_TO_EXTRACTION,
  LOW_CONFIDENCE,
  checkCredential,
  checkDocumentFile,
  credGroup,
  docMime,
  extractCredential,
  formatBytes,
  saveApplication,
  saveCredential,
  saveExtraction,
  saveReference,
  todayIso,
  typeFromDocType,
  uploadDocument,
  voidRecord,
} from '../resources/credentialing.resource';
import { SelectField, issueText, useCredT } from './shared.component';
import styles from './credentialing.scss';

// TASK-0077 add / edit sheets (docs/design/screens/credentialing.md §4-5). One rule for all of them: nothing is
// written until the admin presses Save (the AI pre-fill only fills the form; CLAUDE.md rule 3).

/** Every server call the sheets make, injectable for tests. */
export interface CredApi {
  check: typeof checkCredential;
  saveCredential: typeof saveCredential;
  saveApplication: typeof saveApplication;
  saveReference: typeof saveReference;
  upload: typeof uploadDocument;
  saveExtraction: typeof saveExtraction;
  extract: (file: Blob, mime: string, signal?: AbortSignal) => Promise<ExtractOutcome>;
  voidRecord: typeof voidRecord;
}
export const credApi = (gatewayBaseUrl?: string): CredApi => ({
  check: checkCredential,
  saveCredential,
  saveApplication,
  saveReference,
  upload: uploadDocument,
  saveExtraction,
  extract: (file, mime, signal) => extractCredential(gatewayBaseUrl, file, mime, signal),
  voidRecord,
});

type T = ReturnType<typeof useCredT>;

/** Why a write could not run, as one of the phone's own codes (BUG-0396: never a text, so no server text can slip in). */
function refusalCode(e: unknown): string {
  switch (e instanceof CredError ? e.kind : undefined) {
    case 'forbidden':
      return '_forbidden';
    case 'notFound':
      return '_notFound';
    case 'tooLarge':
      return 'fileTooLarge';
    case 'signIn':
      return '_signIn';
    default:
      return '_failed';
  }
}
const refusalText = (e: unknown, t: T): string => issueText({ code: refusalCode(e) }, t);

/** The record saved but its file did not upload. BUG-0385: a 401 says why (the sign-in sheet opens with the same words). */
function savedNoDocText(why: true | 'signIn', t: T): string {
  return why === 'signIn'
    ? t('credSavedNoDocSignIn', "Saved. The document didn't upload because your sign-in ended. Sign in, then add it again from Documents.")
    : t('credSavedNoDoc', "Saved. The document didn't upload: add it again from Documents.");
}

/** The issues of a refused save: every check the server listed (or one line saying why). */
const issuesOf = (e: unknown): Array<CheckIssue> =>
  e instanceof CredError && e.kind === 'invalid' && e.issues.length ? e.issues : [{ code: refusalCode(e) }];

/** One list of what is wrong (errors) or worth a look (warnings), in plain words. */
export function IssueList({ errors, warnings }: { errors: Array<CheckIssue>; warnings: Array<Warning> }) {
  const t = useCredT();
  return (
    <>
      {errors.length ? (
        <Alert level="critical" role="alert" title={t('credFixThese', 'Fix this before saving:')}>
          <ul className={styles.issues}>
            {errors.map((i, n) => (
              <li key={`${i.code}-${n}`}>{issueText(i, t)}</li>
            ))}
          </ul>
        </Alert>
      ) : null}
      {warnings.length ? (
        <Alert level="warning" role="status" title={t('credCheckThese', 'Check this. You can still save:')}>
          <ul className={styles.issues}>
            {warnings.map((i, n) => (
              <li key={`${i.code}-${n}`}>{issueText(i, t)}</li>
            ))}
          </ul>
        </Alert>
      ) : null}
    </>
  );
}

/**
 * BUG-0382: next to Save, so a refused save is seen where the tap was (the summary is at the top of a long sheet).
 * One problem: its words; several: how many. Icon + words, not colour alone.
 */
export function SaveRefusedNote({ errors }: { errors: Array<CheckIssue> }) {
  const t = useCredT();
  return (
    <p className={styles.saveRefused} role="alert" data-testid="save-refused">
      <span aria-hidden="true">⚠ </span>
      {errors.length === 1
        ? t('credNotSavedOne', 'Not saved. {{issue}}', { issue: issueText(errors[0], t) })
        : t('credNotSavedMany', 'Not saved. Fix the {{count}} problems listed at the top, then press Save.', { count: errors.length })}
    </p>
  );
}

// ---------------------------------------------------------------- document picker ("Scan document")

export function DocumentPicker({
  file,
  onFile,
  rules,
  busy,
  label,
  note,
}: {
  file: File | null;
  onFile: (f: File | null) => void;
  rules: CredConfig['documents'];
  busy?: boolean;
  /** Button words ("Scan document", "Upload letter", "Attach document"). */
  label: string;
  note?: string;
}) {
  const t = useCredT();
  const input = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const mb = Math.round(rules.maxBytes / 1_048_576);
  return (
    <div className={styles.picker}>
      <input
        ref={input}
        type="file"
        className={kitStyles.srOnly}
        aria-label={t('credDocFile', 'Document file')}
        tabIndex={-1}
        // no `capture`: the phone offers camera OR files in one chooser (one tap)
        accept={rules.mimeTypes.join(',')}
        onChange={(e) => {
          const f = e.target.files?.[0] ?? null;
          e.target.value = '';
          if (!f) {
            return;
          }
          const p = checkDocumentFile(f, rules);
          if (p) {
            setProblem(
              p === 'size'
                ? t('credFileTooBig', 'This file is too big. The limit is {{mb}} MB.', { mb })
                : p === 'type'
                  ? t('credFileWrongType', 'Use a PDF, JPG or PNG file.')
                  : t('credErrFileEmpty', 'This file is empty.'),
            );
            return;
          }
          setProblem(null);
          onFile(f);
        }}
      />
      {file ? (
        <div className={styles.fileRow}>
          <span className={styles.fileName}>
            <b>{file.name || t('credDocument', 'Document')}</b>
            <small>{formatBytes(file.size)}</small>
          </span>
          <Button size="sm" variant="ghost" onClick={() => onFile(null)} disabled={busy}>
            {t('remove', 'Remove')}
          </Button>
        </div>
      ) : (
        <Button variant="moss" block onClick={() => input.current?.click()} disabled={busy}>
          {label}
        </Button>
      )}
      <small className={styles.pickerNote}>{note ?? t('credFileRules', 'PDF, JPG or PNG, up to {{mb}} MB. Take a photo or choose a file.', { mb })}</small>
      {problem ? (
        <p className={classNames(kitStyles.hint, kitStyles.hintError)} role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- void (remove with a reason)

export function VoidSheet({
  open,
  onClose,
  kind,
  uuid,
  what,
  api,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  kind: VoidKind;
  uuid: string;
  what: string;
  api: Pick<CredApi, 'voidRecord'>;
  onDone: () => void;
}) {
  const t = useCredT();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setReason('');
      setErr(null);
    }
  }, [open]);
  const go = async () => {
    if (!reason.trim() || busy) {
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await api.voidRecord(kind, uuid, reason);
      showToast(t('credVoided', 'Removed. It stays in the audit history.'));
      onDone();
    } catch (e) {
      setErr(refusalText(e, t));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('credVoidQ', 'Remove {{what}}?', { what })}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('cancel', 'Cancel')}
          </Button>
          <Button variant="danger" onClick={go} disabled={busy || !reason.trim()}>
            {busy ? t('saving', 'Saving…') : t('credVoid', 'Remove')}
          </Button>
        </>
      }
    >
      <p className={kitStyles.small}>{t('credVoidNote', 'It is hidden from lists but kept with the reason, for the audit history. Nothing is deleted.')}</p>
      <TextAreaField label={t('credVoidReason', 'Reason')} value={reason} maxLength={255} onChange={(e) => setReason(e.target.value)} disabled={busy} />
      {err ? <Alert level="critical" role="alert" title={err} /> : null}
    </Sheet>
  );
}

// ---------------------------------------------------------------- credential sheet

interface CredForm {
  type: string;
  number: string;
  issuingAuthority: string;
  jurisdiction: string;
  issuedOn: string;
  expiresOn: string;
  status: string;
  verifiedOn: string;
  verificationMethod: string;
  deaSchedules: Array<string>;
  notes: string;
}
type FormKey = keyof CredForm;
const SUGGESTABLE: Array<FormKey> = ['type', 'number', 'issuingAuthority', 'jurisdiction', 'issuedOn', 'expiresOn', 'deaSchedules'];

const blankForm = (c: Credential | undefined, type: string): CredForm => ({
  type: c?.type ?? type,
  number: c?.number ?? '',
  issuingAuthority: c?.issuingAuthority ?? '',
  jurisdiction: c?.jurisdiction ?? '',
  issuedOn: c?.issuedOn ?? '',
  expiresOn: c?.expiresOn ?? '',
  status: c?.status ?? 'active',
  verifiedOn: c?.verifiedOn ?? '',
  verificationMethod: c?.verificationMethod ?? '',
  deaSchedules: c?.deaSchedules ?? [],
  notes: c?.notes ?? '',
});

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Suggestion state: what the AI put in each field, and how sure it was. */
interface Suggestion {
  values: Partial<Record<FormKey, unknown>>;
  confidence: Partial<Record<FormKey, number>>;
  reply: ExtractReply;
  holderName?: string;
  /** The credential type the AI's doc_type means (also when it equals the type already chosen: then no hint). */
  typeAs?: string;
}

/** The AI reply → form values (only non-empty fields; type only when unambiguous). Pure, exported for tests. */
export function suggestionFrom(reply: ExtractReply, current: CredForm, config: CredConfig): Suggestion {
  const values: Suggestion['values'] = {};
  const confidence: Suggestion['confidence'] = {};
  const type = typeFromDocType(reply.fields.doc_type, current.type, config.types);
  if (type && type !== current.type) {
    values.type = type;
    confidence.type = reply.confidence.doc_type ?? 0;
  }
  (Object.keys(EXTRACT_FORM_FIELDS) as Array<keyof typeof EXTRACT_FORM_FIELDS>).forEach((k) => {
    const v = reply.fields[k];
    const formKey = EXTRACT_FORM_FIELDS[k] as FormKey;
    if (v === null || v === undefined || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length)) {
      return;
    }
    values[formKey] = Array.isArray(v) ? v.filter((s) => config.deaSchedules.includes(s)) : String(v).trim();
    confidence[formKey] = reply.confidence[k] ?? 0;
  });
  return { values, confidence, reply, holderName: reply.fields.holder_name?.trim() || undefined, typeAs: type };
}

/** The suggestions the admin kept unchanged at Save (field names of the extraction record). Empty = not accepted. */
export function keptSuggestion(s: Suggestion | null, form: CredForm): { fields: Record<string, unknown>; confidence: Record<string, number> } | null {
  if (!s) {
    return null;
  }
  const fields: Record<string, unknown> = {};
  const confidence: Record<string, number> = {};
  (Object.keys(s.values) as Array<FormKey>).forEach((k) => {
    if (same(s.values[k], form[k])) {
      fields[FORM_TO_EXTRACTION[k]] = s.values[k];
      confidence[FORM_TO_EXTRACTION[k]] = s.confidence[k] ?? 0;
    }
  });
  // a type the admin had already chosen is not "kept" on its own: only together with a kept field
  if (!Object.keys(fields).length) {
    return null;
  }
  if (!('type' in fields) && s.typeAs && s.typeAs === form.type) {
    fields.type = form.type;
    confidence.type = s.reply.confidence.doc_type ?? 0;
  }
  if (s.holderName) {
    fields.holderName = s.holderName;
  }
  return { fields, confidence };
}

function bodyFrom(form: CredForm, config: CredConfig, provider: string, editing: boolean): CredentialBody {
  const ty = config.types.find((x) => x.id === form.type);
  const v = (s: string) => (s.trim() ? s.trim() : editing ? null : undefined);
  const b: CredentialBody = {
    provider,
    type: form.type,
    number: v(form.number),
    issuingAuthority: v(form.issuingAuthority),
    jurisdiction: ty?.jurisdiction === 'none' ? undefined : v(form.jurisdiction),
    issuedOn: v(form.issuedOn),
    expiresOn: ty?.expires === 'none' ? undefined : v(form.expiresOn),
    status: form.status as Credential['status'],
    verifiedOn: v(form.verifiedOn),
    verificationMethod: v(form.verificationMethod),
    deaSchedules: ty?.schedules ? form.deaSchedules : undefined,
    notes: v(form.notes),
  };
  if (editing) {
    delete b.provider; // providerChange is refused; the record keeps its provider
  }
  return Object.fromEntries(Object.entries(b).filter(([, x]) => x !== undefined)) as CredentialBody;
}

export interface CredentialSheetProps {
  open: boolean;
  onClose: () => void;
  providerUuid: string;
  providerName: string;
  config: CredConfig;
  existing?: Credential;
  /** Add from a section: the type list starts with that section's types. */
  group?: CredGroup;
  /** Reading the document with AI (gateway features.credentialExtract). */
  extractFeature: 'on' | 'off' | 'checking';
  api: CredApi;
  onSaved: () => void;
  /** Editing: "History" opens the record's change list over this sheet (episodes 1.8.2). */
  onShowHistory?: (c: Credential) => void;
}

export function CredentialSheet(props: CredentialSheetProps) {
  // a fresh form (and a fresh client uuid, ADR 0014) every time the sheet opens
  return props.open ? <CredentialSheetBody {...props} /> : null;
}

function CredentialSheetBody({ onClose, providerUuid, providerName, config, existing, group, extractFeature, api, onSaved, onShowHistory }: CredentialSheetProps) {
  const { t: rawT } = useTranslation();
  const t = useCredT();
  const editing = Boolean(existing);
  const typeOptions = useMemo(() => {
    const list = config.types.map((x) => ({ value: x.id, label: x.label, g: credGroup(x) }));
    return group ? [...list.filter((o) => o.g === group), ...list.filter((o) => o.g !== group)] : list;
  }, [config.types, group]);
  const firstOfGroup = group ? typeOptions.find((o) => o.g === group)?.value ?? '' : '';
  const [uuid] = useState(() => existing?.uuid ?? newClientUuid());
  const [initial] = useState(() => blankForm(existing, firstOfGroup));
  const [form, setForm] = useState<CredForm>(initial);
  const [file, setFile] = useState<File | null>(null);
  const [reading, setReading] = useState<'idle' | 'reading' | 'read' | 'unreadable' | 'unavailable'>('idle');
  const [suggest, setSuggest] = useState<Suggestion | null>(null);
  const [errors, setErrors] = useState<Array<CheckIssue>>([]);
  const [warnings, setWarnings] = useState<Array<Warning>>([]);
  const [warnedFor, setWarnedFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const readCtl = useRef<AbortController | null>(null);
  useEffect(() => () => readCtl.current?.abort(), []);

  const ty = config.types.find((x) => x.id === form.type);
  const dirty = Boolean(file) || !same(form, initial);
  const guard = useDiscardGuard(dirty && !busy, onClose);
  const set = <K extends FormKey>(k: K, v: CredForm[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    setWarnedFor(null);
  };
  const today = todayIso();

  const runCheck = async (f: CredForm, holderName?: string) => {
    try {
      const r = await api.check({ ...bodyFrom(f, config, providerUuid, false), provider: providerUuid, ...(editing ? { uuid } : {}), ...(holderName ? { holderName } : {}) });
      setErrors(r.errors);
      setWarnings(r.warnings);
      return r;
    } catch (e) {
      setErrors(issuesOf(e));
      setWarnings([]);
      return null;
    }
  };

  const onFile = async (f: File | null) => {
    readCtl.current?.abort();
    setFile(f);
    setSuggest(null);
    setReading('idle');
    if (!f || extractFeature !== 'on') {
      return;
    }
    const ctl = new AbortController();
    readCtl.current = ctl;
    setReading('reading');
    const out = await api.extract(f, docMime(f), ctl.signal);
    if (ctl.signal.aborted) {
      return;
    }
    if (out.kind !== 'read') {
      setReading('unavailable');
      return;
    }
    if (!out.reply.readable) {
      setReading('unreadable');
      return;
    }
    const s = suggestionFrom(out.reply, form, config);
    const next = { ...form, ...(s.values as Partial<CredForm>) };
    setForm(next);
    setSuggest(s);
    setReading('read');
    setWarnedFor(null);
    // the deterministic checks (DEA / NPI / dates / holder name) on the pre-filled values; saves nothing
    await runCheck(next, s.holderName);
  };

  const fieldHint = (k: FormKey, hint?: React.ReactNode): { hint?: React.ReactNode; className?: string } => {
    // BUG-0382: a failed check wins over "Suggested": the field is drawn as an error (red), never in the suggestion style
    if (!suggest || !(k in suggest.values) || !same(suggest.values[k], form[k]) || errors.some((e) => e.field === k)) {
      return { hint };
    }
    const low = (suggest.confidence[k] ?? 0) < LOW_CONFIDENCE;
    return {
      hint: low ? t('credSuggestedLow', 'Suggested, not sure — check it carefully') : t('credSuggested', 'Suggested — check it'),
      className: low ? styles.lowConfidence : styles.suggested,
    };
  };
  // the gateway could not read the printed date for sure (e.g. 03/04/2028): show it, the admin enters the date
  const printedHint = (k: 'issued_on' | 'expires_on') => {
    const p = reading === 'read' ? suggest?.reply.printed?.[k] : null;
    return p ? t('credPrintedDate', 'Printed on the document: {{text}}. Enter the date.', { text: p }) : undefined;
  };
  const errorFor = (k: FormKey) => {
    const hit = errors.find((e) => e.field === k);
    return hit ? issueText(hit, t) : undefined;
  };

  const save = async () => {
    if (busy) {
      return;
    }
    if (!form.type) {
      setErrors([{ code: 'unknownType', field: 'type' }]);
      return;
    }
    setBusy(true);
    try {
      const r = await runCheck(form, suggest?.holderName);
      if (!r || r.errors.length) {
        return;
      }
      const key = JSON.stringify(form);
      if (r.warnings.length && warnedFor !== key) {
        // warnings never block: show them once, the next Save tap saves
        setWarnedFor(key);
        return;
      }
      const body = bodyFrom(form, config, providerUuid, editing);
      const saved = await api.saveCredential(editing ? body : { ...body, uuid }, editing ? uuid : undefined);
      const credUuid = saved?.uuid ?? uuid;
      let docFailed: false | true | 'signIn' = false;
      if (file) {
        try {
          const doc = await api.upload({ provider: providerUuid, file, owner: { kind: 'credential', uuid: credUuid }, title: ty?.label });
          const kept = keptSuggestion(suggest, form);
          if (kept && doc?.uuid) {
            // accepted: true ONLY here, from the Save tap, and only with the suggestions the admin kept
            await api.saveExtraction(doc.uuid, { engine: suggest?.reply.engine, model: suggest?.reply.model, sha256: suggest?.reply.sha256, ...kept }).catch(() => undefined);
          }
        } catch (e) {
          docFailed = e instanceof CredError && e.kind === 'signIn' ? 'signIn' : true;
        }
      }
      showToast(docFailed ? savedNoDocText(docFailed, t) : t('credSaved', 'Saved.'), docFailed ? 'warning' : 'success');
      onSaved();
    } catch (e) {
      setErrors(issuesOf(e));
    } finally {
      setBusy(false);
    }
  };

  const title = editing
    ? rawT('credEditTitle', 'Edit {{what}}', { what: existing?.typeLabel ?? ty?.label ?? '' })
    : group === 'licence'
      ? t('credAddLicence', 'Add licence')
      : group === 'dea'
        ? t('credAddDea', 'Add DEA or controlled-substance registration')
        : group === 'board'
          ? t('credAddBoard', 'Add board certification')
          : t('credAddCredential', 'Add credential');
  const numberLabel = ty?.numberCheck === 'dea' ? t('credDeaNumber', 'DEA number') : ty?.numberCheck === 'npi' ? t('credNpiNumber', 'NPI number') : t('credNumber', 'Number');
  const warnedNow = warnedFor === JSON.stringify(form);

  return (
    <>
      <Sheet
        open
        onClose={guard.requestClose}
        title={title}
        kicker={providerName}
        footer={
          <>
            <Button onClick={guard.requestClose} disabled={busy}>
              {t('cancel', 'Cancel')}
            </Button>
            <Button variant="primary" onClick={save} disabled={busy || reading === 'reading' || !config.configured}>
              {busy ? t('saving', 'Saving…') : warnedNow ? t('credSaveAnyway', 'Save anyway') : t('save', 'Save')}
            </Button>
            {errors.length && !busy ? <SaveRefusedNote errors={errors} /> : null}
          </>
        }
      >
        <div className={styles.form}>
          {!config.configured ? <Alert level="warning" title={issueText({ code: 'notConfigured' }, t)} /> : null}
          <DocumentPicker
            file={file}
            onFile={onFile}
            rules={config.documents}
            busy={busy}
            label={t('credScan', 'Scan document')}
            note={
              extractFeature === 'on'
                ? t('credScanNoteAi', 'PDF, JPG or PNG, up to {{mb}} MB. The AI reads it and fills in the form for you to check.', { mb: Math.round(config.documents.maxBytes / 1_048_576) })
                : undefined
            }
          />
          {reading === 'reading' ? (
            <Alert level="info" role="status" title={t('credReading', 'Reading the document…')}>
              {t('credReadingNote', 'This can take up to a minute. Nothing is saved.')}
            </Alert>
          ) : reading === 'read' ? (
            <Alert level="info" role="status" title={t('credReadDone', 'Filled in from the document. Check every field marked Suggested, then press Save.')}>
              {suggest?.holderName ? t('credNameOnDoc', 'Name on the document: {{name}}', { name: suggest.holderName }) : null}
            </Alert>
          ) : null}
          {reading === 'read' && suggest?.reply.fields.doc_type === 'reference_letter' ? (
            <Alert level="warning" role="status" title={t('credLooksLikeLetter', 'This looks like a reference letter. Save it from References › Upload letter instead.')} />
          ) : null}
          {reading === 'read' ? null : reading === 'unreadable' ? (
            <Alert level="warning" role="status" title={t('credUnreadable', "Couldn't read this document. Fill in the form; the file is still attached.")} />
          ) : reading === 'unavailable' ? (
            <Alert level="warning" role="status" title={t('credReadUnavailable', 'Reading documents is not available right now. Fill in the form; the file is still attached.')} />
          ) : file && extractFeature === 'off' ? (
            <p className={kitStyles.small}>{t('credReadOff', 'Reading documents is off on this server. Fill in the form; the file is saved with it.')}</p>
          ) : null}

          {/* BUG-0382: every error, field ones too (they are also shown under their field) */}
          <IssueList errors={errors} warnings={warnings} />

          <div className={fieldHint('type').className}>
            <SelectField
              label={t('credType', 'Type')}
              value={form.type}
              onChange={(v) => set('type', v)}
              placeholder={t('choose', 'Choose…')}
              options={typeOptions}
              disabled={busy || editing}
              error={errorFor('type')}
              hint={fieldHint('type').hint}
            />
          </div>
          <Field
            label={numberLabel}
            value={form.number}
            maxLength={60}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            onChange={(e) => set('number', e.target.value)}
            disabled={busy}
            error={errorFor('number')}
            {...fieldHint('number', ty?.numberRequired === false ? t('credOptional', 'Optional') : undefined)}
          />
          <Field
            label={t('credAuthority', 'Issued by')}
            value={form.issuingAuthority}
            maxLength={160}
            onChange={(e) => set('issuingAuthority', e.target.value)}
            disabled={busy}
            {...fieldHint('issuingAuthority', t('credAuthorityHint', 'e.g. State medical board, NMC'))}
          />
          {ty?.jurisdiction !== 'none' ? (
            <Field
              label={t('credJurisdiction', 'State or country')}
              value={form.jurisdiction}
              maxLength={80}
              onChange={(e) => set('jurisdiction', e.target.value)}
              disabled={busy}
              error={errorFor('jurisdiction')}
              {...fieldHint('jurisdiction', ty?.jurisdiction === 'optional' ? t('credOptional', 'Optional') : undefined)}
            />
          ) : null}
          <div className={styles.twoCol}>
            <Field label={t('credIssuedOn', 'Issued on')} type="date" value={form.issuedOn} max={today} onChange={(e) => set('issuedOn', e.target.value)} disabled={busy} error={errorFor('issuedOn')} {...fieldHint('issuedOn', printedHint('issued_on'))} />
            {ty?.expires !== 'none' ? (
              <Field label={t('credExpiresOn', 'Expires on')} type="date" value={form.expiresOn} onChange={(e) => set('expiresOn', e.target.value)} disabled={busy} error={errorFor('expiresOn')} {...fieldHint('expiresOn', printedHint('expires_on'))} />
            ) : null}
          </div>
          {ty?.schedules ? (
            <fieldset className={classNames(styles.schedules, fieldHint('deaSchedules').className)}>
              <legend className={kitStyles.fieldLabel}>{t('credSchedules', 'Schedules')}</legend>
              <div className={styles.chips} role="group" aria-label={t('credSchedules', 'Schedules')}>
                {config.deaSchedules.map((s) => {
                  const on = form.deaSchedules.includes(s);
                  return (
                    <button
                      key={s}
                      type="button"
                      className={styles.toggle}
                      aria-pressed={on}
                      aria-label={t('credScheduleN', 'Schedule {{s}}', { s })}
                      disabled={busy}
                      onClick={() => set('deaSchedules', on ? form.deaSchedules.filter((x) => x !== s) : [...form.deaSchedules, s])}
                    >
                      {on ? <span aria-hidden="true">✓ </span> : null}
                      {s}
                    </button>
                  );
                })}
              </div>
              {errorFor('deaSchedules') ? <span className={classNames(kitStyles.hint, kitStyles.hintError)}>{errorFor('deaSchedules')}</span> : fieldHint('deaSchedules').hint ? <span className={kitStyles.hint}>{fieldHint('deaSchedules').hint}</span> : null}
            </fieldset>
          ) : null}
          <SelectField
            label={t('credStatus', 'Status')}
            value={form.status}
            onChange={(v) => set('status', v)}
            options={config.statuses.map((s) => ({ value: s, label: statusWord(s, t) }))}
            disabled={busy}
          />
          <div className={styles.twoCol}>
            <Field label={t('credVerifiedOn', 'Verified on')} type="date" value={form.verifiedOn} max={today} onChange={(e) => set('verifiedOn', e.target.value)} disabled={busy} error={errorFor('verifiedOn')} hint={t('credOptional', 'Optional')} />
            <SelectField
              label={t('credVerifiedHow', 'Verified how')}
              value={form.verificationMethod}
              onChange={(v) => set('verificationMethod', v)}
              placeholder={t('credNotVerified', 'Not verified')}
              options={config.verificationMethods.map((m) => ({ value: m.id, label: m.label }))}
              disabled={busy}
            />
          </div>
          <TextAreaField label={t('credNotes', 'Notes')} value={form.notes} maxLength={1000} rows={2} onChange={(e) => set('notes', e.target.value)} disabled={busy} />
          {editing && existing && onShowHistory ? (
            <Button variant="ghost" block onClick={() => onShowHistory(existing)} disabled={busy}>
              {t('credHistory', 'History')}
            </Button>
          ) : null}
          {editing ? (
            <Button variant="ghost" block onClick={() => setVoiding(true)} disabled={busy} style={{ color: 'var(--danger)' }}>
              {t('credRemoveRecord', 'Remove this record')}
            </Button>
          ) : null}
        </div>
      </Sheet>
      {guard.prompt}
      {existing ? (
        <VoidSheet open={voiding} onClose={() => setVoiding(false)} kind="credential" uuid={existing.uuid} what={existing.typeLabel ?? ty?.label ?? ''} api={api} onDone={onSaved} />
      ) : null}
    </>
  );
}

export function statusWord(s: string, t: T): string {
  const m: Record<string, string> = {
    active: t('credActive', 'Active'),
    pending: t('credPending', 'Pending'),
    expired: t('credExpired', 'Expired'),
    suspended: t('credSuspended', 'Suspended'),
    revoked: t('credRevoked', 'Revoked'),
    draft: t('appDraft', 'Draft'),
    submitted: t('appSubmitted', 'Submitted'),
    in_review: t('appInReview', 'In review'),
    approved: t('appApproved', 'Approved'),
    denied: t('appDenied', 'Denied'),
    withdrawn: t('appWithdrawn', 'Withdrawn'),
    not_requested: t('refNotRequested', 'Not requested'),
    requested: t('refRequested', 'Requested'),
    received: t('refReceived', 'Received'),
    declined: t('refDeclined', 'Declined'),
  };
  return m[s] ?? s;
}

// ---------------------------------------------------------------- application sheet

export interface ApplicationSheetProps {
  open: boolean;
  onClose: () => void;
  providerUuid: string;
  providerName: string;
  config: CredConfig;
  existing?: Application;
  api: CredApi;
  onSaved: () => void;
}

export function ApplicationSheet(props: ApplicationSheetProps) {
  return props.open ? <ApplicationSheetBody {...props} /> : null;
}

function ApplicationSheetBody({ onClose, providerUuid, providerName, config, existing, api, onSaved }: ApplicationSheetProps) {
  const t = useCredT();
  const editing = Boolean(existing);
  const [uuid] = useState(() => existing?.uuid ?? newClientUuid());
  const init = {
    kind: existing?.kind ?? '',
    organisation: existing?.organisation ?? '',
    submittedOn: existing?.submittedOn ?? '',
    status: existing?.status ?? 'draft',
    decisionOn: existing?.decisionOn ?? '',
    nextDueOn: existing?.nextDueOn ?? '',
    notes: existing?.notes ?? '',
  };
  const [initial] = useState(init);
  const [f, setF] = useState(init);
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<Array<CheckIssue>>([]);
  const [busy, setBusy] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const guard = useDiscardGuard((Boolean(file) || !same(f, initial)) && !busy, onClose);
  const set = (k: keyof typeof init, v: string) => setF((x) => ({ ...x, [k]: v }));
  const v = (s: string) => (s.trim() ? s.trim() : editing ? null : undefined);

  const save = async () => {
    if (busy) {
      return;
    }
    if (!f.kind) {
      setErrors([{ code: '_chooseKind' }]);
      return;
    }
    setBusy(true);
    setErrors([]);
    try {
      const body: ApplicationBody = Object.fromEntries(
        Object.entries({
          ...(editing ? {} : { uuid, provider: providerUuid }),
          kind: f.kind,
          organisation: v(f.organisation),
          submittedOn: v(f.submittedOn),
          status: f.status,
          decisionOn: v(f.decisionOn),
          nextDueOn: v(f.nextDueOn),
          notes: v(f.notes),
        }).filter(([, x]) => x !== undefined),
      );
      const saved = await api.saveApplication(body, editing ? uuid : undefined);
      let docFailed: false | true | 'signIn' = false;
      if (file) {
        await api.upload({ provider: providerUuid, file, owner: { kind: 'application', uuid: saved?.uuid ?? uuid } }).catch((e) => {
          docFailed = e instanceof CredError && e.kind === 'signIn' ? 'signIn' : true;
        });
      }
      showToast(docFailed ? savedNoDocText(docFailed, t) : t('credSaved', 'Saved.'), docFailed ? 'warning' : 'success');
      onSaved();
    } catch (e) {
      setErrors(issuesOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Sheet
        open
        onClose={guard.requestClose}
        title={editing ? t('credEditApplication', 'Edit application') : t('credAddApplication', 'Add application')}
        kicker={providerName}
        footer={
          <>
            <Button onClick={guard.requestClose} disabled={busy}>
              {t('cancel', 'Cancel')}
            </Button>
            <Button variant="primary" onClick={save} disabled={busy || !config.configured}>
              {busy ? t('saving', 'Saving…') : t('save', 'Save')}
            </Button>
          </>
        }
      >
        <div className={styles.form}>
          <IssueList errors={errors} warnings={[]} />
          <SelectField
            label={t('credAppKind', 'For')}
            value={f.kind}
            onChange={(x) => set('kind', x)}
            placeholder={t('choose', 'Choose…')}
            options={config.applicationKinds.map((k) => ({ value: k.id, label: k.label }))}
            disabled={busy || editing}
          />
          <Field label={t('credAppOrg', 'Hospital or payer')} value={f.organisation} maxLength={160} onChange={(e) => set('organisation', e.target.value)} disabled={busy} />
          <SelectField label={t('credStatus', 'Status')} value={f.status} onChange={(x) => set('status', x)} options={config.applicationStatuses.map((s) => ({ value: s, label: statusWord(s, t) }))} disabled={busy} />
          <div className={styles.twoCol}>
            <Field label={t('credAppSubmitted', 'Submitted on')} type="date" value={f.submittedOn} max={todayIso()} onChange={(e) => set('submittedOn', e.target.value)} disabled={busy} />
            <Field label={t('credAppDecision', 'Decision on')} type="date" value={f.decisionOn} onChange={(e) => set('decisionOn', e.target.value)} disabled={busy} error={errors.find((e) => e.field === 'decisionOn') ? issueText({ code: 'decisionBeforeSubmit' }, t) : undefined} />
          </div>
          <Field label={t('credAppNextDue', 'Next due on')} type="date" value={f.nextDueOn} onChange={(e) => set('nextDueOn', e.target.value)} disabled={busy} hint={t('credAppNextDueHint', 'For example the recredentialing date. Alerts start 90 days before.')} />
          <TextAreaField label={t('credNotes', 'Notes')} value={f.notes} maxLength={1000} rows={2} onChange={(e) => set('notes', e.target.value)} disabled={busy} />
          <DocumentPicker file={file} onFile={setFile} rules={config.documents} busy={busy} label={t('credAttach', 'Attach document')} />
          {editing ? (
            <Button variant="ghost" block onClick={() => setVoiding(true)} disabled={busy} style={{ color: 'var(--danger)' }}>
              {t('credRemoveRecord', 'Remove this record')}
            </Button>
          ) : null}
        </div>
      </Sheet>
      {guard.prompt}
      {existing ? <VoidSheet open={voiding} onClose={() => setVoiding(false)} kind="application" uuid={existing.uuid} what={existing.kindLabel ?? t('credApplication', 'application')} api={api} onDone={onSaved} /> : null}
    </>
  );
}

// ---------------------------------------------------------------- reference sheet (referee details)

export interface ReferenceSheetProps {
  open: boolean;
  onClose: () => void;
  providerUuid: string;
  providerName: string;
  config: CredConfig;
  existing?: Reference;
  api: CredApi;
  onSaved: () => void;
}

export function ReferenceSheet(props: ReferenceSheetProps) {
  return props.open ? <ReferenceSheetBody {...props} /> : null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function ReferenceSheetBody({ onClose, providerUuid, providerName, config, existing, api, onSaved }: ReferenceSheetProps) {
  const t = useCredT();
  const editing = Boolean(existing);
  const [uuid] = useState(() => existing?.uuid ?? newClientUuid());
  const init = {
    refereeName: existing?.refereeName ?? '',
    refereeRole: existing?.refereeRole ?? '',
    refereeEmail: existing?.refereeEmail ?? '',
    refereePhone: existing?.refereePhone ?? '',
    relationship: existing?.relationship ?? '',
    notes: existing?.notes ?? '',
  };
  const [initial] = useState(init);
  const [f, setF] = useState(init);
  const [errors, setErrors] = useState<Array<CheckIssue>>([]);
  const [busy, setBusy] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const guard = useDiscardGuard(!same(f, initial) && !busy, onClose);
  const set = (k: keyof typeof init, v: string) => setF((x) => ({ ...x, [k]: v }));
  const emailBad = f.refereeEmail.trim() !== '' && !EMAIL.test(f.refereeEmail.trim());
  const v = (s: string) => (s.trim() ? s.trim() : editing ? null : undefined);

  const save = async () => {
    if (busy) {
      return;
    }
    if (!f.refereeName.trim() || emailBad) {
      setErrors(!f.refereeName.trim() ? [{ code: '_refereeName' }] : [{ code: 'badEmail', field: 'refereeEmail' }]);
      return;
    }
    setBusy(true);
    setErrors([]);
    try {
      const body: ReferenceBody = Object.fromEntries(
        Object.entries({
          ...(editing ? {} : { uuid, provider: providerUuid }),
          refereeName: f.refereeName.trim(),
          refereeRole: v(f.refereeRole),
          refereeEmail: v(f.refereeEmail),
          refereePhone: v(f.refereePhone),
          relationship: v(f.relationship),
          notes: v(f.notes),
        }).filter(([, x]) => x !== undefined),
      );
      await api.saveReference(body, editing ? uuid : undefined);
      showToast(t('credSaved', 'Saved.'));
      onSaved();
    } catch (e) {
      setErrors(issuesOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Sheet
        open
        onClose={guard.requestClose}
        title={editing ? t('credEditReference', 'Edit reference') : t('credAddReference', 'Add reference')}
        kicker={providerName}
        footer={
          <>
            <Button onClick={guard.requestClose} disabled={busy}>
              {t('cancel', 'Cancel')}
            </Button>
            <Button variant="primary" onClick={save} disabled={busy || !config.configured}>
              {busy ? t('saving', 'Saving…') : t('save', 'Save')}
            </Button>
          </>
        }
      >
        <div className={styles.form}>
          <IssueList errors={errors.filter((e) => e.field !== 'refereeEmail')} warnings={[]} />
          <Field label={t('credRefName', 'Referee name')} value={f.refereeName} maxLength={120} autoComplete="off" onChange={(e) => set('refereeName', e.target.value)} disabled={busy} />
          <Field label={t('credRefRole', 'Role and organisation')} value={f.refereeRole} maxLength={160} onChange={(e) => set('refereeRole', e.target.value)} disabled={busy} hint={t('credRefRoleHint', 'e.g. Head of Surgery, City Hospital')} />
          <Field
            label={t('credRefEmail', 'Email')}
            type="email"
            inputMode="email"
            autoComplete="off"
            value={f.refereeEmail}
            maxLength={254}
            onChange={(e) => set('refereeEmail', e.target.value)}
            disabled={busy}
            error={emailBad || errors.some((e) => e.field === 'refereeEmail') ? issueText({ code: 'badEmail' }, t) : undefined}
            hint={t('credRefEmailHint', 'Needed to request the reference by email.')}
          />
          <Field label={t('credRefPhone', 'Phone')} type="tel" inputMode="tel" autoComplete="off" value={f.refereePhone} maxLength={40} onChange={(e) => set('refereePhone', e.target.value)} disabled={busy} hint={t('credOptional', 'Optional')} />
          <Field label={t('credRefRelationship', 'How they know this person')} value={f.relationship} maxLength={120} onChange={(e) => set('relationship', e.target.value)} disabled={busy} hint={t('credRefRelationshipHint', 'e.g. Supervisor during residency')} />
          <TextAreaField label={t('credNotes', 'Notes')} value={f.notes} maxLength={1000} rows={2} onChange={(e) => set('notes', e.target.value)} disabled={busy} />
          {editing ? (
            <Button variant="ghost" block onClick={() => setVoiding(true)} disabled={busy} style={{ color: 'var(--danger)' }}>
              {t('credRemoveRecord', 'Remove this record')}
            </Button>
          ) : null}
        </div>
      </Sheet>
      {guard.prompt}
      {existing ? <VoidSheet open={voiding} onClose={() => setVoiding(false)} kind="reference" uuid={existing.uuid} what={t('credRefFrom', 'the reference from {{name}}', { name: existing.refereeName })} api={api} onDone={onSaved} /> : null}
    </>
  );
}

/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { AddResultMenu, TypeResultPicker, UploadResultSheet } from './chart/results-add.component';
import { AttachSheet } from './notes-ai/attachments.component';
import {
  CAPTION_MAX,
  clampCaption,
  findSavedAttachment,
  normalizeFileType,
  preparePickedFile,
  uploadAttachment,
  uploadCaption,
  uploadFailure,
} from './resources/attachments.resource';
import { prepareImageForUpload } from './utils/image';
import { ATTACHMENT_UPLOAD, BUTTON_PRIVILEGES, attachmentUploadAllowed, buttonAllowed } from './shell/button-privileges';
import { ok } from './design-gallery/fixtures';

// BUG-0211: Results "Upload" (photo / PDF) must work without error. Synthetic data only.

const fetchMock = openmrsFetch as jest.Mock;
const P1 = 'patient-uuid-1';
const err = (status: number, message?: string) => ({ response: { status }, responseBody: message ? { error: { message } } : null });
const rules = { maxBytes: 5 * 1048576, mimeTypes: ['image/jpeg', 'image/png', 'application/pdf'], photoMaxBytes: 900 * 1024, photoMaxPx: 2048 };

beforeEach(() => fetchMock.mockReset());

describe('BUG-0211 error mapping: plain words, never the server text', () => {
  it('413 from the gateway and the module "exceeds the maximum size" = too large', () => {
    expect(uploadFailure(err(413))).toBe('tooLarge');
    expect(uploadFailure(err(400, 'The file exceeds the maximum size'))).toBe('tooLarge');
  });
  it('wrong extension / content type / unreadable image = bad file; 403 and privilege text = forbidden; rest = failed', () => {
    expect(uploadFailure(err(400, 'The extension heic is not valid'))).toBe('badFile');
    expect(uploadFailure(err(400, 'The file content type text/plain is not allowed'))).toBe('badFile');
    expect(uploadFailure(err(400, 'The file has invalid content'))).toBe('badFile');
    expect(uploadFailure(err(403))).toBe('forbidden');
    expect(uploadFailure(err(500, 'Privileges required: Add Observations'))).toBe('forbidden');
    expect(uploadFailure(err(500, 'Data too long for column comments'))).toBe('failed');
    expect(uploadFailure(new Error('network'))).toBe('unknown'); // BUG-0451: no answer is not "Not uploaded"
    expect(uploadFailure({ response: { status: 500 } })).toBe('failed');
  });
});

describe('BUG-0211 caption fits obs.comment (255) as stored by the server', () => {
  it('cuts long text, counting & < > " \' as their encoded length', () => {
    expect(clampCaption('a'.repeat(300))).toHaveLength(CAPTION_MAX);
    expect(clampCaption('&'.repeat(100))).toBe('&'.repeat(51)); // 51 x "&amp;" = 255
    expect(clampCaption('short & sweet')).toBe('short & sweet');
  });
  it('a Records caption at the old 255-character limit plus the type/date prefix no longer overflows', () => {
    const file = new File(['x'], 'r.pdf', { type: 'application/pdf' });
    const caption = uploadCaption({ recordType: 'discharge', documentDate: '2026-12-02', caption: 'x'.repeat(255), file });
    expect(caption.startsWith('[Discharge summary 2026-12-02] ')).toBe(true);
    expect(caption.length).toBeLessThanOrEqual(CAPTION_MAX);
  });
  it('the lost-reply read-back compares with the same clamped caption (TASK-0052)', async () => {
    const file = new File(['x'], 'report.pdf', { type: 'application/pdf' });
    const args = { patientUuid: P1, caption: 'Lab result: ' + 'y'.repeat(300), file };
    const stored = uploadCaption(args);
    const since = Date.parse('2026-12-19T10:00:00Z');
    fetchMock.mockResolvedValueOnce({ data: { results: [{ uuid: 'att-9', comment: stored, filename: 'report.pdf', dateTime: '2026-12-19T10:00:30Z' }] } });
    await expect(findSavedAttachment(args, since)).resolves.toEqual({ uuid: 'att-9' });
  });
});

describe('BUG-0211 multipart body (attachments omod 4.1.0 contract)', () => {
  it('fields file / patient / visit / fileCaption, no manual Content-Type (the browser sets the boundary)', async () => {
    fetchMock.mockResolvedValueOnce({ data: { uuid: 'att-1' } });
    await uploadAttachment({ patientUuid: P1, visitUuid: 'v1', caption: 'Lab result: CBC', file: new File(['jpg'], 'IMG 0001.JPG', { type: 'image/jpeg' }) });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/ws/rest/v1/attachment');
    expect(init.headers?.['Content-Type']).toBeUndefined();
    const form = init.body as FormData;
    expect([...form.keys()].sort()).toEqual(['file', 'fileCaption', 'patient', 'visit']);
    expect((form.get('file') as File).name).toBe('IMG_0001.jpg'); // the server checks the NAME's extension
  });
});

describe('BUG-0211 file type: empty or non-standard types from phone browsers', () => {
  it('empty type takes the name; image/jpg becomes image/jpeg; a good type is left alone', () => {
    expect(normalizeFileType(new File(['x'], 'scan.PDF', { type: '' })).type).toBe('application/pdf');
    expect(normalizeFileType(new File(['x'], 'cam.jpg', { type: 'image/jpg' })).type).toBe('image/jpeg');
    const f = new File(['x'], 'a.png', { type: 'image/png' });
    expect(normalizeFileType(f)).toBe(f);
  });
});

describe('BUG-0211 photos are resized under the photo limit before upload', () => {
  const realCreate = (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
  const realGetContext = HTMLCanvasElement.prototype.getContext;
  const realToBlob = HTMLCanvasElement.prototype.toBlob;
  let sizes: Array<number>;
  beforeEach(() => {
    sizes = [];
    (globalThis as { createImageBitmap?: unknown }).createImageBitmap = jest.fn(async () => ({ width: 4032, height: 3024, close: jest.fn() }));
    HTMLCanvasElement.prototype.getContext = jest.fn(() => ({ drawImage: jest.fn() })) as unknown as typeof realGetContext;
    HTMLCanvasElement.prototype.toBlob = function (this: HTMLCanvasElement, cb: BlobCallback, _type?: string, quality?: number) {
      sizes.push(this.width);
      // fake encoder: bytes ~ pixels x quality / 8
      const bytes = Math.round((this.width * this.height * (quality ?? 1)) / 8);
      cb(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }));
    };
  });
  afterEach(() => {
    (globalThis as { createImageBitmap?: unknown }).createImageBitmap = realCreate;
    HTMLCanvasElement.prototype.getContext = realGetContext;
    HTMLCanvasElement.prototype.toBlob = realToBlob;
  });

  it('a 1.9 MB camera JPEG (the owner\'s 413) comes back as a JPEG under the limit, at most 2048 px', async () => {
    const photo = new File([new Uint8Array(1987014)], 'IMG_0420.JPG', { type: 'image/jpeg' });
    const out = await prepareImageForUpload(photo, { maxBytes: 900 * 1024, maxPx: 2048 });
    expect(out.type).toBe('image/jpeg');
    expect(out.name).toBe('IMG_0420.jpg');
    expect(out.size).toBeLessThanOrEqual(900 * 1024);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(2048);
  });
  it('a HEIC the browser can decode becomes a JPEG; a small JPEG is sent as taken; a PDF is untouched', async () => {
    const heic = new File([new Uint8Array(1000)], 'IMG_1.HEIC', { type: '' });
    const out = await preparePickedFile(heic, rules);
    expect([out.type, out.name]).toEqual(['image/jpeg', 'IMG_1.jpg']);
    const small = new File([new Uint8Array(1000)], 'ok.jpg', { type: 'image/jpeg' });
    expect(await preparePickedFile(small, rules)).toBe(small);
    const pdf = new File([new Uint8Array(3 * 1048576)], 'report.pdf', { type: 'application/pdf' });
    expect(await preparePickedFile(pdf, rules)).toBe(pdf);
  });
  it('the browser cannot decode it: the original comes back (the type / size checks decide)', async () => {
    (globalThis as { createImageBitmap?: unknown }).createImageBitmap = jest.fn(async () => {
      throw new Error('decode');
    });
    const heic = new File([new Uint8Array(2000000)], 'x.heic', { type: 'image/heic' });
    expect(await prepareImageForUpload(heic, { maxBytes: 900 * 1024, maxPx: 2048 })).toBe(heic);
  });

  it('Results photo sheet uploads the RESIZED file', async () => {
    const onUpload = jest.fn(() => Promise.resolve());
    renderInApp(<UploadResultSheet mode="photo" onClose={jest.fn()} online rules={rules} onUpload={onUpload} />);
    const dlg = screen.getByRole('dialog', { name: 'Photo of a result' });
    await userEvent.upload(screen.getByTestId('result-file'), new File([new Uint8Array(1987014)], 'IMG_0420.JPG', { type: 'image/jpeg' }));
    await waitFor(() => expect(within(dlg).getByText(/IMG_0420\.jpg/)).toBeInTheDocument());
    await userEvent.type(within(dlg).getByLabelText('What is it?'), 'CBC from City Lab');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Upload' }));
    await waitFor(() => expect(onUpload).toHaveBeenCalledTimes(1));
    const sent = (onUpload.mock.calls[0] as unknown as [File])[0];
    expect(sent.size).toBeLessThanOrEqual(900 * 1024);
  });
});

describe('BUG-0211 sheets show the copy-guide words for a refused upload', () => {
  it('Results: 413 says too large (no "Try again" loop), no raw server text; 400 bad file', async () => {
    const onUpload = jest.fn().mockRejectedValueOnce(err(413)).mockRejectedValueOnce(err(400, 'The extension x is not valid'));
    renderInApp(<UploadResultSheet mode="pdf" onClose={jest.fn()} online rules={rules} onUpload={onUpload} />);
    const dlg = screen.getByRole('dialog', { name: 'Upload a result PDF' });
    await userEvent.upload(screen.getByTestId('result-file'), new File(['%PDF'], 'report.pdf', { type: 'application/pdf' }));
    await userEvent.type(within(dlg).getByLabelText('What is it?'), 'Discharge letter');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Upload' }));
    expect(await within(dlg).findByText(/Not uploaded\. The file is too large\./)).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole('button', { name: 'Upload' }));
    expect(await within(dlg).findByText(/Not uploaded\. The file could not be read\./)).toBeInTheDocument();
    expect(within(dlg).queryByText(/extension x is not valid/)).not.toBeInTheDocument();
  });

  it('Records: 413 from the POST says too large', async () => {
    fetchMock.mockRejectedValueOnce(err(413));
    renderInApp(<AttachSheet open onClose={jest.fn()} patientUuid={P1} visitUuid="v1" online onUploaded={jest.fn()} />);
    await userEvent.upload(screen.getByTestId('attach-file'), new File(['%PDF'], 'letter.pdf', { type: 'application/pdf' }));
    await waitFor(() => expect(screen.getByText(/letter\.pdf/)).toBeInTheDocument());
    await userEvent.type(screen.getByLabelText('Description'), 'Referral letter');
    await userEvent.click(screen.getByRole('button', { name: 'Upload' }));
    expect(await screen.findByText(/Not uploaded\. The file is too large\./)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1); // a 413 is a refusal, not a lost reply: no read-back, no resend
    expect((screen.getByLabelText('Description') as HTMLInputElement).maxLength).toBe(200);
  });
});

describe('BUG-0211 privileges: upload buttons only for a session the server lets upload', () => {
  const user = (privileges: Array<string>) => ({ privileges: privileges.map((display) => ({ display })), roles: [{ display: 'Organizational: Nurse' }] });

  it('record.add needs Create Attachments + Add Observations + Add Encounters (POST /attachment saves an obs in a new encounter)', () => {
    // TASK-0064 v5: + the reads of the visit-linked upload (ATTACHMENT_UPLOAD_VISIT in write-path-privileges.json);
    // v6 (BUG-0228): + Get Observations (the JSON reply reads the saved obs)
    expect(ATTACHMENT_UPLOAD).toEqual(['Create Attachments', 'Add Observations', 'Get Observations', 'Add Encounters', 'Get Patients', 'Get Concepts', 'Get Visits', 'Get Encounter Roles', 'Get Providers']);
    expect(BUTTON_PRIVILEGES['record.add']).toEqual([ATTACHMENT_UPLOAD]);
    expect(buttonAllowed(user(['Create Attachments']), 'record.add')).toBe(false);
    expect(buttonAllowed(user(ATTACHMENT_UPLOAD), 'record.add')).toBe(true);
  });

  it('result.add (type a result) stays a new encounter (Add Encounters + Add Observations + Get Visits + Get Concepts + Get Observations); photo / PDF also need Create Attachments', () => {
    const labtech = user(['Add Encounters', 'Add Observations', 'Get Visits', 'Get Concepts', 'Get Observations']);
    expect(buttonAllowed(labtech, 'result.add')).toBe(true);
    expect(attachmentUploadAllowed(labtech)).toBe(false);
    expect(attachmentUploadAllowed(user(ATTACHMENT_UPLOAD))).toBe(true);
    expect(attachmentUploadAllowed(undefined)).toBe(true); // unknown = shown, the server decides
    expect(attachmentUploadAllowed({ privileges: [], roles: [{ display: 'System Developer' }] })).toBe(true);
  });

  it('Add a result without upload: only "Type the values", and no "take a photo instead" advice', async () => {
    renderInApp(<AddResultMenu open onClose={jest.fn()} onChoose={jest.fn()} canUpload={false} />);
    const menu = screen.getByRole('dialog', { name: 'Add a result' });
    expect(within(menu).getByRole('radio', { name: /Type the values/ })).toBeInTheDocument();
    expect(within(menu).queryByRole('radio', { name: /Take a photo/ })).not.toBeInTheDocument();
    expect(within(menu).queryByRole('radio', { name: /Upload a PDF/ })).not.toBeInTheDocument();
  });

  it('test search with no match and no upload says check the spelling', async () => {
    renderInApp(
      <TypeResultPicker
        open
        onClose={jest.fn()}
        pending={ok([])}
        labTests={ok([{ uuid: 'CRP', display: 'C-reactive protein', panel: false }])}
        canEnterOrdered={false}
        onPickOrder={jest.fn()}
        onPickTest={jest.fn()}
        canUpload={false}
      />,
    );
    const dlg = screen.getByRole('dialog', { name: 'Which test?' });
    await waitFor(() => expect(dlg).toHaveFocus());
    await userEvent.type(within(dlg).getByLabelText('Search tests'), 'zzz');
    expect(await within(dlg).findByText(/No test matches "zzz"\. Check the spelling/)).toBeInTheDocument();
  });
});

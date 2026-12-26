/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from '../utils/i18n';
import { Button } from '../kit/primitives.component';
import { leftSaves, setSpotNavigate } from '../hooks/useSaveSpot';
import { useSession } from '../utils/server-text';
import { Alert } from './alert.component';

/**
 * BUG-0450: saves that failed, or got no answer, after the user left the form. On every screen, until closed. It keeps
 * what was entered, also after "Open the form", so it can be read while it is entered again.
 */
export default function LeftSaves() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const user = useSession()?.user?.uuid;
  const items = useSyncExternalStore(leftSaves.subscribe, leftSaves.get, leftSaves.get).filter((x) => x.by === user);
  useEffect(() => setSpotNavigate(navigate), [navigate]);
  if (!items.length) {
    return null;
  }
  return (
    <div style={{ display: 'grid', gap: 12, marginBottom: 12 }}>
      {items.map((x) => {
        const v = { what: x.what, name: x.patientName, interpolation: { escapeValue: false } };
        const unsure = x.state === 'not-confirmed';
        const saving = x.state === 'saving';
        const partly = x.state === 'partly';
        const elsewhere = Boolean(x.record) && !(location.pathname + location.search).endsWith(x.record!);
        return (
          <div key={x.id} data-testid="left-save">
            <Alert
              level={saving ? 'info' : unsure || partly ? 'warning' : 'critical'}
              role={saving ? 'status' : 'alert'}
              word={saving ? t('leftSavingWord', 'Still saving') : partly ? t('leftPartlyWord', 'Partly saved') : unsure ? t('notConfirmedWord', 'Not confirmed') : t('notSavedWord', 'Not saved')}
              title={x.patientName ? t('leftTitle', '{{what}} for {{name}}', v) : x.what}
              actions={
                saving ? undefined : <>
                  {(unsure || partly) && elsewhere ? (
                    <Button variant="moss" onClick={() => navigate(x.record!)}>
                      {t('leftCheck', 'Check the list')}
                    </Button>
                  ) : null}
                  {x.state === 'not-saved' && x.form ? (
                    <Button variant="moss" onClick={() => navigate(x.form!)}>
                      {t('leftOpenForm', 'Open the form')}
                    </Button>
                  ) : null}
                  <Button variant="ghost" onClick={() => leftSaves.close(x.id)} aria-label={t('leftCloseNamed', 'Close this message: {{what}}', v)}>
                    {t('close', 'Close')}
                  </Button>
                </>
              }
            >
              <p style={{ margin: 0 }}>
                {saving
                  ? t('leftSaving', 'The server has not answered yet, so this is not saved for certain. Keep the app open: the result is shown here.')
                  : partly
                  ? t('leftPartly', 'It is saved, but one step is still to do.')
                  : unsure
                  ? t('leftNotConfirmed', 'You left before the server answered, and it did not. This may already be saved: check before you enter it again.')
                  : t('leftNotSaved', 'You left before the server answered, and it was not saved. Enter it again if it is still needed.')}
              </p>
              {x.detail ? <p style={{ margin: '4px 0 0' }}>{x.detail}</p> : null}
              {x.typed ? (
                <details style={{ marginTop: 4 }}>
                  <summary style={{ minHeight: 48, display: 'flex', alignItems: 'center', cursor: 'pointer', textDecoration: 'underline' }}>{t('leftTyped', 'What you entered')}</summary>
                  <p style={{ margin: 0, whiteSpace: 'pre-wrap', userSelect: 'text', overflowWrap: 'anywhere' }}>{x.typed}</p>
                </details>
              ) : null}
            </Alert>
          </div>
        );
      })}
    </div>
  );
}

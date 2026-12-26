/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { useTranslation } from '../utils/i18n';
import { Button } from '../kit/primitives.component';

type ButtonProps = React.ComponentProps<typeof Button>;

/**
 * BUG-0475: the button beside Save (Cancel, Keep order, Back). It is never off because a save has no answer. While the
 * save runs it says what it does then: "Don't wait" closes the sheet, the save goes on, and its result is told where
 * the user is by then (hooks/useSaveSpot). "Cancel" or "Keep order" would promise to undo what has already been sent.
 */
export function LeaveButton({ saving, onLeave, onClick, children, ...rest }: Omit<ButtonProps, 'onClick' | 'disabled'> & {
  saving: boolean;
  /** Closes the sheet or leaves the form. */
  onLeave: () => void;
  /** While nothing is being saved, when it is not the same as `onLeave` (one step back). */
  onClick?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Button {...rest} onClick={saving ? onLeave : (onClick ?? onLeave)}>
      {saving ? t('dontWait', "Don't wait") : children}
    </Button>
  );
}

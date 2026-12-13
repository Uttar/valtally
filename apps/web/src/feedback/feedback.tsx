import { useId, useRef, useState, type ReactNode } from 'react';
import { defineMessages, useIntl, type MessageDescriptor } from 'react-intl';
import { useQuery } from '@tanstack/react-query';
import { getFeedbackAvailability, sendFeedback } from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { problemMessage } from '../auth/problems.js';
import { FormAlert } from '../routes/credential-form.js';
import { OperationDrawer } from '../routes/operation-drawer.js';
import form from '../styles/form.module.css';
import styles from './feedback.module.css';
import { applicationBuild } from '../build-info.js';

const m = defineMessages({
  title: {
    defaultMessage: 'Feedback or bug report',
    description: 'Feedback dialog title and icon accessible name.',
  },
  message: {
    defaultMessage: 'What would you like to tell us?',
    description: 'Feedback message field label.',
  },
  hint: {
    defaultMessage: 'Describe your idea or what went wrong (up to 5,000 characters).',
    description: 'Feedback text field guidance.',
  },
  screenshot: {
    defaultMessage: 'Attach a screenshot (optional)',
    description: 'Feedback image upload label.',
  },
  imageHint: {
    defaultMessage:
      'PNG or JPEG, up to 5 MB. Check that the screenshot contains only information you want to share.',
    description: 'Feedback attachment limits and disclosure reminder.',
  },
  imageError: {
    defaultMessage: 'Choose a PNG or JPEG screenshot up to 5 MB.',
    description: 'Invalid feedback attachment size or type.',
  },
  preview: {
    defaultMessage: 'Screenshot to attach',
    description: 'Alternative text for feedback attachment preview.',
  },
  remove: {
    defaultMessage: 'Remove screenshot',
    description: 'Remove selected feedback attachment.',
  },
  send: { defaultMessage: 'Send feedback', description: 'Submit feedback email.' },
  sending: { defaultMessage: 'Sending…', description: 'Feedback delivery is pending.' },
  sent: {
    defaultMessage: 'Thank you! Your feedback has been sent.',
    description: 'Feedback SMTP acceptance confirmation.',
  },
  loading: { defaultMessage: 'Loading…', description: 'Loading feedback email availability.' },
  retry: {
    defaultMessage: 'Try again',
    description: 'Reload feedback configuration after a network failure.',
  },
  failed: {
    defaultMessage:
      'Delivery could not be confirmed. Your draft is kept. Please wait a minute before trying again.',
    description: 'Feedback email delivery failed or its outcome is uncertain.',
  },
});

interface Screenshot {
  readonly contentType: 'image/png' | 'image/jpeg';
  readonly dataUrl: string;
}

/** Drafts live only in this mounted session surface, never browser storage. */
export function FeedbackButton(): ReactNode {
  const intl = useIntl();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [screenshot, setScreenshot] = useState<Screenshot>();
  const [error, setError] = useState<MessageDescriptor>();
  const [imageError, setImageError] = useState(false);
  const [reading, setReading] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const pending = useRef(false);
  const availability = useQuery({
    queryKey: ['feedback-availability'],
    queryFn: () => getFeedbackAvailability(),
    enabled: open,
    retry: false,
  });
  const config = availability.data?.status === 200 ? availability.data.data : undefined;
  const busy = reading || sending;
  const chooseImage = (file: File | undefined): void => {
    setImageError(false);
    if (!file) return;
    if (
      !['image/png', 'image/jpeg'].includes(file.type) ||
      file.size === 0 ||
      file.size > 5 * 1024 * 1024
    ) {
      setImageError(true);
      return;
    }
    setReading(true);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setScreenshot({
          contentType: file.type as Screenshot['contentType'],
          dataUrl: reader.result,
        });
      } else setImageError(true);
      setReading(false);
    };
    reader.onerror = () => {
      setImageError(true);
      setReading(false);
    };
    reader.readAsDataURL(file);
  };
  const submit = async (): Promise<void> => {
    if (pending.current || reading || !message.trim() || !config?.enabled) return;
    pending.current = true;
    setSending(true);
    setError(undefined);
    try {
      await sendFeedback({
        message: message.trim(),
        application: applicationBuild,
        ...(screenshot
          ? {
              screenshot: {
                content_type: screenshot.contentType,
                data: screenshot.dataUrl.split(',')[1]!,
              },
            }
          : {}),
      });
      setMessage('');
      setScreenshot(undefined);
      setImageError(false);
      setSent(true);
    } catch (failure) {
      setError(failure instanceof ApiProblem ? problemMessage(failure.code) : m.failed);
    } finally {
      pending.current = false;
      setSending(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className={styles['trigger']}
        aria-label={intl.formatMessage(m.title)}
        title={intl.formatMessage(m.title)}
        onClick={() => {
          setSent(false);
          setOpen(true);
        }}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5Z" />
          <path d="M8 10h8M8 14h5" />
        </svg>
      </button>
      {open ? (
        <OperationDrawer
          compact
          title={intl.formatMessage(m.title)}
          onClose={() => setOpen(false)}
          canClose={!busy}
        >
          {sent ? (
            <p role="status">{intl.formatMessage(m.sent)}</p>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              {availability.isPending ? <p role="status">{intl.formatMessage(m.loading)}</p> : null}
              {availability.isError ? (
                <>
                  <FormAlert message={problemMessage('unexpected')} />
                  <button type="button" onClick={() => void availability.refetch()}>
                    {intl.formatMessage(m.retry)}
                  </button>
                </>
              ) : null}
              {config && !config.enabled ? (
                <FormAlert message={problemMessage('feedback_unavailable')} />
              ) : null}
              <div className={form['field']}>
                <label htmlFor={`${id}-message`} className={form['label']}>
                  {intl.formatMessage(m.message)}
                </label>
                <span id={`${id}-hint`} className={form['hint']}>
                  {intl.formatMessage(m.hint)}
                </span>
                <textarea
                  id={`${id}-message`}
                  className={`${form['input']} ${styles['message']}`}
                  aria-describedby={`${id}-hint`}
                  required
                  maxLength={5000}
                  rows={5}
                  value={message}
                  disabled={busy}
                  onChange={(event) => setMessage(event.target.value)}
                />
              </div>
              <div className={form['field']}>
                <label htmlFor={`${id}-image`} className={form['label']}>
                  {intl.formatMessage(m.screenshot)}
                </label>
                <span id={`${id}-image-hint`} className={form['hint']}>
                  {intl.formatMessage(m.imageHint)}
                </span>
                <input
                  id={`${id}-image`}
                  className={styles['file']}
                  type="file"
                  accept="image/png,image/jpeg"
                  disabled={busy}
                  aria-describedby={`${id}-image-hint`}
                  aria-invalid={imageError}
                  onChange={(event) => {
                    chooseImage(event.target.files?.[0]);
                    event.target.value = '';
                  }}
                />
                {imageError ? <FormAlert message={m.imageError} /> : null}
                {screenshot ? (
                  <>
                    <img
                      className={styles['preview']}
                      src={screenshot.dataUrl}
                      alt={intl.formatMessage(m.preview)}
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setScreenshot(undefined);
                        setImageError(false);
                      }}
                    >
                      {intl.formatMessage(m.remove)}
                    </button>
                  </>
                ) : null}
              </div>
              {error ? <FormAlert message={error} /> : null}
              <button
                className={form['submit']}
                type="submit"
                disabled={busy || !message.trim() || !config?.enabled}
              >
                {intl.formatMessage(sending ? m.sending : m.send)}
              </button>
            </form>
          )}
        </OperationDrawer>
      ) : null}
    </>
  );
}

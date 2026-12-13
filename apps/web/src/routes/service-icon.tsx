import { useState } from 'react';
import styles from './workspace.module.css';

/** Brand assets are bundled locally; never load a provider-controlled URL at runtime. */
export function ServiceIcon({
  name,
  url,
  compact = false,
}: {
  name: string;
  url?: string | null | undefined;
  compact?: boolean;
}) {
  const [failed, setFailed] = useState<string>();
  const local = url && /^\/assets\/service-icons\/[a-f0-9]{64}\.png$/.test(url);
  return (
    <span
      className={`${styles['accountIcon']} ${compact ? styles['accountIconCompact'] : ''}`}
      aria-hidden="true"
    >
      {local && failed !== url ? (
        <img
          src={url}
          alt=""
          width={compact ? 20 : 32}
          height={compact ? 20 : 32}
          loading="lazy"
          onError={() => setFailed(url)}
        />
      ) : (
        Array.from(name)[0]
      )}
    </span>
  );
}

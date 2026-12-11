import {Camera} from 'lucide-react';
import {useEffect, useState} from 'react';
import {getAuthToken} from '../../api/client';

export function AuthenticatedImage({
  src,
  alt,
  className = '',
}: {
  src: string;
  alt: string;
  className?: string;
}) {
  const isInlineOrBlob = src.startsWith('data:image/') || src.startsWith('blob:');
  const [objectUrl, setObjectUrl] = useState<string | null>(isInlineOrBlob ? src : null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (isInlineOrBlob) {
      setObjectUrl(src);
      setFailed(false);
      return;
    }

    let active = true;
    let createdUrl: string | null = null;
    const token = getAuthToken();

    fetch(src, {
      headers: token ? {Authorization: `Bearer ${token}`} : {},
      credentials: 'same-origin',
    })
      .then((res) => {
        if (!res.ok) throw new Error('Image fetch failed');
        return res.blob();
      })
      .then((blob) => {
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setObjectUrl(createdUrl);
        setFailed(false);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [src, isInlineOrBlob]);

  if (failed || !objectUrl) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-slate-100 text-slate-400 ${className}`}
        aria-label={alt}
      >
        <Camera className="h-5 w-5 mb-1" aria-hidden="true" />
        <span className="text-[11px]">{failed ? 'Unavailable' : 'Loading...'}</span>
      </div>
    );
  }

  return (
    <img
      src={objectUrl}
      alt={alt}
      referrerPolicy="no-referrer"
      className={className}
      onError={() => setFailed(true)}
    />
  );
}
